/*
 * gps_bridge.ino - Arduino Uno R4 WiFi between a u-blox GPS and the car's USB (Track Dash external GPS).
 *
 *   u-blox NEO-M9N / M10 (UART) --pins 0/1 (Serial1)--> Uno R4 WiFi --USB-C (cdc_acm, /dev/ttyACM0)--> head unit
 *
 * Checked on the car (2026-12-02): the head unit loads cdc_acm for the R4 and makes /dev/ttyACM0.
 *
 * What it does (u-blox M9 / M10 by CFG-VALSET; older u-blox 6 / 7 / 8 by the legacy CFG-PRT / RATE / MSG; any other
 *   NMEA GPS just passes through at its own rate and baud 9600 / 38400 / 115200 / 230400)
 *   - finds the GPS's baud (38400 = M9N / M10 factory default, else 9600 / 115200 / 230400)
 *   - sets the GPS, in its RAM only (nothing permanent: a power cycle gives the factory setup back, and this sketch
 *     sets it again at every start):  UART1 115200 baud, RATE_HZ position fixes a second, NMEA GGA + RMC only
 *   - passes every GPS line to USB unchanged
 *   - once a second adds its own status line (a proprietary NMEA sentence with a checksum, ignored by NMEA readers):
 *       $PMDEV,<version>,<state>,<baud>,<rate Hz>,<lines last s>,<ms since last GPS byte>*CS
 *     state: OK (lines arriving) / NOGPS (nothing from the GPS)
 *   - takes one command from USB:  $PMDEV,RATE,<1..25>   (new fix rate, RAM only)
 *   - built-in LED: on while GPS lines arrive, off when the GPS is silent
 *   - LED matrix (R4 WiFi, 12 x 8): "GPS" steady while GPS lines arrive, blinking when the GPS is silent; a full
 *     bottom line once the GPS has a position fix (GGA fix quality > 0)
 *
 * Wiring (check the GPS board's labels):
 *   GPS VCC -> 5V or 3V3 (as the board says)        GPS GND -> GND
 *   GPS TX  -> R4 pin 0 (RX)                         (3.3 V into the R4: fine)
 *   R4 pin 1 (TX) -> 1 kOhm -> GPS RX, and GPS RX -> 2 kOhm -> GND   (5 V -> 3.3 V divider; skip only if the
 *                                                                     board says its RX takes 5 V)
 *   antenna on the board's SMA / u.FL, where it sees the sky
 *
 * Board: "Arduino UNO R4 WiFi" (Arduino UNO R4 Boards core). Read-only towards the car: the car only receives text.
 */

#include <Arduino.h>
#include "Arduino_LED_Matrix.h"   // part of the UNO R4 board package, nothing to install

#define BRIDGE_VERSION "0.1.7"
#define USB_BAUD 115200UL      // the R4 WiFi's USB goes through its ESP32-S3 bridge at this speed (~11 KB/s)
#define GPS_BAUD 115200UL      // what the GPS is switched to
#define RATE_HZ 10             // default fix rate (NEO-M9N: up to 25; M10: up to ~18 with fewer systems)

// u-blox configuration keys (u-blox M9 / M10 interface description, UBX-CFG-VALSET)
static const uint32_t KEY_UART1_BAUD = 0x40520001UL;  // U4
static const uint32_t KEY_RATE_MEAS  = 0x30210001UL;  // U2, ms between fixes
static const uint32_t KEY_GGA = 0x209100bbUL, KEY_RMC = 0x209100acUL;           // U1, per fix
static const uint32_t KEY_GSV = 0x209100c5UL, KEY_GSA = 0x209100c0UL;
static const uint32_t KEY_GLL = 0x209100caUL, KEY_VTG = 0x209100b1UL;

// declared before any function: the Arduino IDE puts its own function prototypes above the first function, and
// valset(const KV *, ...)'s prototype needs KV known there ("'KV' does not name a type" otherwise)
struct KV { uint32_t key; uint32_t value; uint8_t size; };

static unsigned long gpsBaud = 0;
static uint8_t rateHz = RATE_HZ;
static unsigned long lastByteMs = 0, lastStatusMs = 0;
static bool midLine = false;   // a GPS line is half passed to USB: the status waits for its end (0.1.6)
static unsigned int linesThisSecond = 0, linesLastSecond = 0;
static char usbLine[48];
static char gpsLine[100];          // the GPS line being received (to read GGA's fix quality)
static uint8_t gpsLen = 0;
static bool hasFix = false;
static unsigned long fixMs = 0;    // last GGA with a fix
static uint8_t usbLen = 0;

// ---- UBX frames ------------------------------------------------------------------------------------------
static void ubxSend(uint8_t cls, uint8_t id, const uint8_t *payload, uint16_t len) {
  uint8_t ckA = 0, ckB = 0;
  uint8_t head[4] = { cls, id, (uint8_t)(len & 0xFF), (uint8_t)(len >> 8) };
  Serial1.write(0xB5); Serial1.write(0x62);
  for (uint8_t i = 0; i < 4; i++) { Serial1.write(head[i]); ckA += head[i]; ckB += ckA; }
  for (uint16_t i = 0; i < len; i++) { Serial1.write(payload[i]); ckA += payload[i]; ckB += ckA; }
  Serial1.write(ckA); Serial1.write(ckB);
  Serial1.flush();
}

// VALSET into RAM: up to 8 key / value pairs, values little endian, sizes 1, 2 or 4 bytes (struct KV above)
static void valset(const KV *kv, uint8_t n) {
  uint8_t p[4 + 8 * 8];
  uint16_t len = 0;
  p[len++] = 0x00;          // version
  p[len++] = 0x01;          // layer: RAM only
  p[len++] = 0x00; p[len++] = 0x00;
  for (uint8_t i = 0; i < n; i++) {
    for (uint8_t b = 0; b < 4; b++) p[len++] = (kv[i].key >> (8 * b)) & 0xFF;
    for (uint8_t b = 0; b < kv[i].size; b++) p[len++] = (kv[i].value >> (8 * b)) & 0xFF;
  }
  ubxSend(0x06, 0x8A, p, len);
}

// (re)open the GPS port at a baud. Serial1.end() on a port that was never begun crashes the UNO R4 (Renesas core:
// bus fault in the interrupt controller, seen on the owner's board with 0.1.4), so end() only after a begin().
static bool gpsOpen = false;
static void gpsPort(unsigned long baud) {
  if (gpsOpen) Serial1.end();
  Serial1.begin(baud);
  gpsOpen = true;
}

// ---- NMEA helpers --------------------------------------------------------------------------------------
static void sendStatus(unsigned long now) {
  char body[96];
  const char *state = (lastByteMs && now - lastByteMs < 2000) ? "OK" : "NOGPS";
  unsigned long age = lastByteMs ? now - lastByteMs : 0;
  snprintf(body, sizeof(body), "PMDEV,%s,%s,%lu,%u,%u,%lu", BRIDGE_VERSION, state, gpsBaud, rateHz, linesLastSecond, age);
  uint8_t cs = 0;
  for (const char *c = body; *c; c++) cs ^= (uint8_t)*c;
  char out[110];
  snprintf(out, sizeof(out), "$%s*%02X\r\n", body, cs);
  Serial.print(out);
}

// does the GPS answer at this baud? (a '$' line within 1.5 s)
static bool hears(unsigned long baud) {
  gpsPort(baud);
  unsigned long t0 = millis();
  uint8_t good = 0;
  while (millis() - t0 < 1500) {
    if (Serial1.available()) {
      int c = Serial1.read();
      if (c == '$' || c == 0xB5) { if (++good >= 2) return true; }
    }
  }
  return false;
}

// ---- older u-blox (6 / 7 / 8, e.g. a 2017 Freematics puck): legacy UBX-CFG messages; M9 / M10 ignore them, and the
//      older ones ignore VALSET, so both are sent
static void legacyRate(uint16_t ms) {
  uint8_t p[6] = { (uint8_t)(ms & 0xFF), (uint8_t)(ms >> 8), 1, 0, 1, 0 };   // measRate, navRate 1, timeRef UTC
  ubxSend(0x06, 0x08, p, 6);                                                   // CFG-RATE
}
static void legacyMsg(uint8_t nmeaId, uint8_t rate) {
  uint8_t p[3] = { 0xF0, nmeaId, rate };                                       // NMEA class F0, on the current port
  ubxSend(0x06, 0x01, p, 3);                                                   // CFG-MSG
}
static void legacyBaud(unsigned long baud) {
  uint8_t p[20] = { 1, 0, 0, 0,  0xD0, 0x08, 0, 0,                             // UART1, 8N1
                    (uint8_t)(baud & 0xFF), (uint8_t)((baud >> 8) & 0xFF), (uint8_t)((baud >> 16) & 0xFF), (uint8_t)(baud >> 24),
                    0x07, 0, 0x03, 0,  0, 0, 0, 0 };                           // in: UBX+NMEA+RTCM, out: UBX+NMEA
  ubxSend(0x06, 0x00, p, 20);                                                  // CFG-PRT
}

static void setRate(uint8_t hz) {
  if (hz < 1) hz = 1;
  if (hz > 25) hz = 25;
  rateHz = hz;
  KV kv[] = { { KEY_RATE_MEAS, (uint32_t)(1000 / hz), 2 } };
  valset(kv, 1);
  legacyRate((uint16_t)(1000 / hz));
}

static void configureGps() {
  const unsigned long tries[] = { 38400UL, 9600UL, 115200UL, 230400UL };
  gpsBaud = 0;
  for (uint8_t i = 0; i < 4 && !gpsBaud; i++) if (hears(tries[i])) gpsBaud = tries[i];
  if (!gpsBaud) { gpsPort(GPS_BAUD); return; }      // none yet: keep listening at 115200
  if (gpsBaud != GPS_BAUD) {
    KV b[] = { { KEY_UART1_BAUD, GPS_BAUD, 4 } };
    valset(b, 1);
    legacyBaud(GPS_BAUD);
    delay(100);
    gpsPort(GPS_BAUD);
    gpsBaud = GPS_BAUD;
  }
  // only the two sentences a position needs: GGA (fix, satellites, height) and RMC (time, speed, course)
  KV m[] = { { KEY_GGA, 1, 1 }, { KEY_RMC, 1, 1 }, { KEY_GSV, 0, 1 }, { KEY_GSA, 0, 1 }, { KEY_GLL, 0, 1 }, { KEY_VTG, 0, 1 } };
  valset(m, 6);
  legacyMsg(0x00, 1); legacyMsg(0x04, 1);                                     // GGA, RMC on
  legacyMsg(0x01, 0); legacyMsg(0x02, 0); legacyMsg(0x03, 0); legacyMsg(0x05, 0);   // GLL, GSA, GSV, VTG off
  setRate(rateHz);
}

// ---- LED matrix: "GPS" (3 x 5 letters, rows 1-5), fix bar on row 7 -------------------------------------
static ArduinoLEDMatrix matrix;
static const char *const LETTERS[5] = {   // G (cols 0-2), P (4-6), S (8-10)
  ".##.##...##",
  "#...#.#.#..",
  "#.#.##...#.",
  "#.#.#.....#",
  ".##.#...##.",
};
static int lastShown = -1;
static void showMatrix(bool on, bool fix) {
  int key = (on ? 1 : 0) | (fix ? 2 : 0);
  if (key == lastShown) return;          // redraw only on a change
  lastShown = key;
  uint8_t f[8][12] = { { 0 } };
  if (on) for (uint8_t r = 0; r < 5; r++) for (uint8_t c = 0; c < 11; c++) f[r + 1][c] = LETTERS[r][c] == '#';
  if (fix) for (uint8_t c = 0; c < 12; c++) f[7][c] = 1;
  matrix.renderBitmap(f, 8, 12);
}

// a whole GPS line: $..GGA field 6 = fix quality (0 = none)
static void gpsLineDone() {
  gpsLine[gpsLen] = 0;
  if (gpsLen > 6 && gpsLine[0] == '$' && strncmp(gpsLine + 3, "GGA", 3) == 0) {
    const char *q = gpsLine;
    for (uint8_t k = 0; k < 6 && q; k++) { q = strchr(q, ','); if (q) q++; }
    if (q && *q >= '1' && *q <= '9') { hasFix = true; fixMs = millis(); }
    else hasFix = false;
  }
  gpsLen = 0;
}

// ---- USB commands ---------------------------------------------------------------------------------------
static void usbCommand(const char *line) {
  // $PMDEV,RATE,<n>   (checksum optional)
  if (strncmp(line, "$PMDEV,RATE,", 12) == 0) setRate((uint8_t)atoi(line + 12));
}

void setup() {
  pinMode(LED_BUILTIN, OUTPUT);
  matrix.begin();
  showMatrix(true, false);
  Serial.begin(USB_BAUD);
  configureGps();
  lastStatusMs = millis();
}

void loop() {
  unsigned long now = millis();

  // GPS -> USB, unchanged; count whole lines
  while (Serial1.available()) {
    int c = Serial1.read();
    Serial.write((uint8_t)c);
    lastByteMs = now;
    midLine = (c != '\n');
    if (c == '\n') { linesThisSecond++; gpsLineDone(); }
    else if (c != '\r' && gpsLen < sizeof(gpsLine) - 1) gpsLine[gpsLen++] = (char)c;
  }

  // USB -> commands
  while (Serial.available()) {
    char c = (char)Serial.read();
    if (c == '\r') continue;
    if (c == '\n') { usbLine[usbLen] = 0; usbCommand(usbLine); usbLen = 0; }
    else if (usbLen < sizeof(usbLine) - 1) usbLine[usbLen++] = c;
    else usbLen = 0;
  }

  // the status line goes out only between whole GPS lines (0.1.6: before, it could land inside one and spoil both).
  // A GPS that stopped mid-line for 200 ms gets its line ended first.
  bool waitLine = midLine && now - lastByteMs < 200;
  if (now - lastStatusMs >= 1000 && !waitLine) {
    if (midLine) { Serial.print("\r\n"); midLine = false; }
    lastStatusMs = now;
    linesLastSecond = linesThisSecond; linesThisSecond = 0;
    sendStatus(now);
    // GPS silent for 5 s (unplugged, or not found at start): look for it again
    if (!lastByteMs || now - lastByteMs > 5000) { static unsigned long lastScan = 0; if (now - lastScan > 10000) { lastScan = now; configureGps(); } }
  }
  bool live = lastByteMs && now - lastByteMs < 2000;
  digitalWrite(LED_BUILTIN, live ? HIGH : LOW);
  if (hasFix && now - fixMs > 3000) hasFix = false;                     // no GGA with a fix for 3 s
  showMatrix(live || (now / 500) % 2 == 0, live && hasFix);             // silent GPS: "GPS" blinks
}
