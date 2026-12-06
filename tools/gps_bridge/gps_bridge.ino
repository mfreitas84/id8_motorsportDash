/*
 * gps_bridge.ino - Arduino Uno R4 WiFi between a u-blox GPS and the car's USB (Track Dash external GPS).
 *
 *   u-blox NEO-M9N / M10 (UART) --pins 0/1 (Serial1)--> Uno R4 WiFi --USB-C (cdc_acm, /dev/ttyACM0)--> head unit
 *
 * Checked on the car (2026-12-02): the head unit loads cdc_acm for the R4 and makes /dev/ttyACM0.
 *
 * What it does (u-blox M9 / M10 by CFG-VALSET; older u-blox 6 / 7 / 8 by the legacy CFG-PRT / RATE / MSG; any other
 *   NMEA GPS just passes through at its own rate)
 *   - listens at GPS_BAUD (115200). While no whole, checksum-correct NMEA line arrives for 3 s it tries the other
 *     speeds in turn, 1.2 s each, WITHOUT stopping (0.1.9: the owner's car logs with 0.1.8 showed the puck back at
 *     its power-on speed after a power dip, read as garbage at 115200). Found at another speed: the GPS is switched to
 *     GPS_BAUD and the port follows.
 *   - sets the GPS, in its RAM only (nothing permanent): RATE_HZ position fixes a second, NMEA GGA + RMC; sent
 *     when it is found and again whenever its lines come back after a pause (a GPS that restarted runs at its
 *     factory 1 Hz with every sentence on)
 *   - passes only WHOLE lines with a correct checksum to USB (garbage, half lines and the GPS's binary UBX answers
 *     stay out); its own status line goes between them
 *   - 0.1.10: also GSA + GST (~2 a second) and GSV (once a second) for Track Dash's GPS diagnostics page. Timing comes
 *     first: RMC / GGA go to USB the moment they arrive; the extras (and the status line) wait and go out only in the
 *     gap before the next fix is due (GUARD_MS); a full queue drops extras, never a fix line. The GPS link runs at
 *     230400 (twice the USB side) so the extras never hold a fix up inside the GPS either.
 *   - once a second adds its own status line (a proprietary NMEA sentence with a checksum, ignored by NMEA readers):
 *       $PMDEV,<version>,<state>,<baud>,<rate Hz>,<lines last s>,<ms since last good line>,<uptime s>,<speed searches>,
 *              <setups sent>,<extras dropped>*CS
 *     state: OK (good lines arriving) / SEARCH (bytes, but no good lines: looking for the GPS's speed) /
 *            NOGPS (nothing at all from the GPS)
 *   - 0.1.11: nothing touches the GPS lines for START_MS (2 s) after power-on, and pin 1 (TX -> GPS RX) is only
 *     DRIVEN while the GPS is heard (else a plain input): a 5 V TX line driven while the GPS's supply comes up slowly
 *     (car USB, lighter charger, 12 V into VIN) can feed the GPS through its RX input so it never starts. No setup is
 *     sent until the GPS has been heard. Status adds a last field: TX driven 1 / 0.
 *   - 0.1.12 (bench test, no voltmeter): the status line ends with A0 and A1 in mV, read once a second. Jumper the
 *     GPS's 3.3 V supply to A0 and the GPS's TX wire to A1 (it idles at ~3300 when the GPS is alive, ~0 when it is not);
 *     unconnected pins read noise. Reference = the board's 5 V rail.
 *   - 0.1.13: A2 = the board's 5 V in mV, through a divider (5V -> 10 k -> A2 -> 2.2 k -> GND; R_TOP / R_BOTTOM),
 *     read against the built-in 1.5 V reference; A0 / A1 are then corrected by that measured 5 V.
 *   - 0.1.14: divider default 10 k / 2.2 k; fixed A2 overflowing 32 bits (0.1.13 showed ~1175 for 5 V).
 *   - takes one command from USB:  $PMDEV,RATE,<1..25>   (new fix rate, RAM only)
 *   - built-in LED: on while good GPS lines arrive
 *   - LED matrix (R4 WiFi, 12 x 8): "GPS" steady while good lines arrive, blinking otherwise; a full bottom line once
 *     the GPS has a position fix (GGA fix quality > 0)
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

#define BRIDGE_VERSION "0.1.14"
#define USB_BAUD 115200UL      // the R4 WiFi's USB goes through its ESP32-S3 bridge at this speed (~11 KB/s)
#define GPS_BAUD 230400UL      // the speed the GPS is run at (it is switched to it once found at another). 0.1.10:
                               // twice the USB side, so a second's extra sentences (GSV ~1 KB) never hold up a fix
#define RATE_HZ 10             // default fix rate (NEO-M9N: up to 25; M10: up to ~18 with fewer systems)
#define LOST_MS 3000           // no good line for this long: look for the GPS's speed
#define TRY_MS 1200            // time given to each speed while looking
#define GUARD_MS 12            // an extra sentence goes out only if it is done this long before the next fix is due
#define START_MS 2000          // after power-on: this long before the R4 touches the GPS lines at all (0.1.11)
// 0.1.13: the board's 5 V on A2 through a divider (5V -> R_TOP -> A2 -> R_BOTTOM -> GND), read against the built-in
// 1.5 V reference so it is an absolute value (against the 5 V reference itself it would always read 5000)
#define R_TOP 10000UL          // ohms (10 k + 2.2 k: 5 V -> 0.90 V on A2, measures up to ~8.3 V); bottom <= 1/4 of the total
#define R_BOTTOM 2200UL
#define VREF_INT_MV 1500UL     // UNO R4: AR_INTERNAL = 1.5 V
#define QN 24                  // extra sentences waiting for a gap (more: the newest are dropped, never a fix line)

// the speeds tried, GPS_BAUD first (9600 = most u-blox 6 / 7 / 8 at power-on; 38400 = M9N / M10)
static const unsigned long BAUDS[] = { GPS_BAUD, 9600UL, 115200UL, 38400UL, 57600UL, 4800UL };
static const uint8_t NBAUDS = sizeof(BAUDS) / sizeof(BAUDS[0]);

// u-blox configuration keys (u-blox M9 / M10 interface description, UBX-CFG-VALSET)
static const uint32_t KEY_UART1_BAUD = 0x40520001UL;  // U4
static const uint32_t KEY_RATE_MEAS  = 0x30210001UL;  // U2, ms between fixes
static const uint32_t KEY_GGA = 0x209100bbUL, KEY_RMC = 0x209100acUL;           // U1, per fix
static const uint32_t KEY_GSV = 0x209100c5UL, KEY_GSA = 0x209100c0UL;
static const uint32_t KEY_GLL = 0x209100caUL, KEY_VTG = 0x209100b1UL;
static const uint32_t KEY_GST = 0x209100d4UL;

// declared before any function: the Arduino IDE puts its own function prototypes above the first function, and
// valset(const KV *, ...)'s prototype needs KV known there ("'KV' does not name a type" otherwise)
struct KV { uint32_t key; uint32_t value; uint8_t size; };

static unsigned long portBaud = 0;     // the speed Serial1 listens at now
static uint8_t tryIdx = 0;             // while looking: which of BAUDS
static unsigned long tryMs = 0;        // ... since when
static unsigned long setupMs = 0;      // when the setup was last sent to the GPS
static uint8_t rateHz = RATE_HZ;
static unsigned long lastByteMs = 0, lastGoodMs = 0, lastStatusMs = 0;
static unsigned int linesThisSecond = 0, linesLastSecond = 0;
static char usbLine[48];
static uint8_t usbLen = 0;
static char gpsLine[128];              // the GPS line being received (NMEA lines are at most 82 characters)
static uint8_t gpsLen = 0;
static bool gpsOverflow = false;
static bool hasFix = false;
static unsigned long fixMs = 0;        // last GGA with a fix
// 0.1.10: the fix lines (RMC, GGA) go to USB at once; the extra sentences (GSA, GSV, GST: diagnostics only) wait
// here and go out only in the gap before the next fix is due, so they never delay a fix line
static char q[QN][84];
static uint8_t qHead = 0, qCount = 0;
static unsigned long epochMs = 0;      // when the newest epoch's first fix line arrived
static unsigned long rmcMs = 0, ggaMs = 0;
static bool statusDue = false;
// counters for the status line: uptime, speed searches, setups sent, extra sentences dropped (all since power-on)
static unsigned long nSearch = 0, nSetup = 0, nDropped = 0;

// ---- UBX frames ------------------------------------------------------------------------------------------
static void driveTx();
static void ubxSend(uint8_t cls, uint8_t id, const uint8_t *payload, uint16_t len) {
  driveTx();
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

// (re)open the GPS port at a speed. Serial1.end() on a port that was never begun crashes the UNO R4 (Renesas core:
// bus fault in the interrupt controller, seen on the owner's board with 0.1.4), so end() only after a begin().
static bool gpsOpen = false;
// 0.1.11 (owner: the GPS stayed silent when powered by the car's USB, a lighter charger or 12 V, fine on a PC or a wall
// charger): pin 1 (R4 TX -> GPS RX) idles at 5 V; driven while the GPS's own supply is still coming up, it can feed the
// GPS through its RX input so the chip never starts cleanly. So pin 1 is only DRIVEN while the GPS has been heard
// (or for the moment a setup goes out); otherwise it is an input (not driven), and nothing touches the GPS lines for
// START_MS after power-on.
static bool txParked = false;
static bool heard = false;             // a good line from the GPS since it was last lost
static void parkTx() { pinMode(1, INPUT); txParked = true; }   // pin 1 back to a plain input: TX no longer driven

static void gpsPort(unsigned long baud) {
  if (gpsOpen) Serial1.end();
  Serial1.begin(baud);
  gpsOpen = true;
  portBaud = baud;
  gpsLen = 0; gpsOverflow = false;
  txParked = false;
  if (!heard) parkTx();
}

// before sending to the GPS: TX driven again (begin() gives pin 1 back to the UART)
static void driveTx() {
  if (!txParked) return;
  Serial1.end();
  Serial1.begin(portBaud);
  txParked = false;
}

// ---- older u-blox (6 / 7 / 8, e.g. the Freematics puck): legacy UBX-CFG messages; M9 / M10 ignore them, and the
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

// the sentences, each "every n-th fix": GGA + RMC every fix (position, time, speed); GSA + GST about 2 a second and
// GSV once a second (diagnostics: satellites, DOP, accuracy); GLL / VTG off (nothing new). Above 12 fixes a second
// GSV (~1 KB) no longer fits in one fix's slot even at 230400 and would hold the next fix up inside the GPS: off then.
static void setMsgs() {
  uint8_t gsa = rateHz >= 2 ? rateHz / 2 : 1, gsv = rateHz <= 12 ? rateHz : 0;
  KV m[] = { { KEY_GGA, 1, 1 }, { KEY_RMC, 1, 1 }, { KEY_GSA, gsa, 1 }, { KEY_GST, gsa, 1 }, { KEY_GSV, gsv, 1 },
             { KEY_GLL, 0, 1 }, { KEY_VTG, 0, 1 } };
  valset(m, 7);
  legacyMsg(0x00, 1); legacyMsg(0x04, 1);                                     // GGA, RMC
  legacyMsg(0x02, gsa); legacyMsg(0x07, gsa); legacyMsg(0x03, gsv);           // GSA, GST, GSV
  legacyMsg(0x01, 0); legacyMsg(0x05, 0);                                     // GLL, VTG off
}

static void setRate(uint8_t hz) {
  if (hz < 1) hz = 1;
  if (hz > 25) hz = 25;
  rateHz = hz;
  KV kv[] = { { KEY_RATE_MEAS, (uint32_t)(1000 / hz), 2 } };
  valset(kv, 1);
  legacyRate((uint16_t)(1000 / hz));
  setMsgs();                        // the extras' "every n-th fix" follows the rate
}

// rate + sentences, in the GPS's RAM (UBX frames only; nothing waits for an answer)
static void configureGps() {
  setupMs = millis();
  nSetup++;
  setRate(rateHz);
}

// the GPS answers at a speed that is not GPS_BAUD: switch it (both ways of saying it), then follow it
static void switchToGpsBaud() {
  KV b[] = { { KEY_UART1_BAUD, GPS_BAUD, 4 } };
  valset(b, 1);
  legacyBaud(GPS_BAUD);
  delay(100);                       // the GPS changes speed after its answer has gone out
  gpsPort(GPS_BAUD);
}

// ---- NMEA ------------------------------------------------------------------------------------------------
static int hexVal(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  return -1;
}
// "$....*HH": whole, and its checksum right (XOR of everything between '$' and '*')
static bool nmeaOk(const char *s, uint8_t n) {
  if (n < 6 || s[0] != '$') return false;
  uint8_t cs = 0;
  for (uint8_t i = 1; i < n; i++) {
    if (s[i] == '*') {
      if (i + 3 != n) return false;                // exactly two hex digits after '*', then the line ends
      int h = hexVal(s[i + 1]), l = hexVal(s[i + 2]);
      return h >= 0 && l >= 0 && (uint8_t)(h * 16 + l) == cs;
    }
    if ((uint8_t)s[i] < 0x20 || (uint8_t)s[i] > 0x7E) return false;
    cs ^= (uint8_t)s[i];
  }
  return false;
}

static void sendLine(const char *s) { Serial.print(s); Serial.print("\r\n"); }

static void sendStatus(unsigned long now) {
  char body[128];
  const char *state = (lastGoodMs && now - lastGoodMs < 2000) ? "OK" : (lastByteMs && now - lastByteMs < 2000) ? "SEARCH" : "NOGPS";
  unsigned long age = lastGoodMs ? now - lastGoodMs : 0;
  // 0.1.10 adds, at the end (older readers ignore them): uptime s, speed searches, setups sent, extras dropped
  // 0.1.11 adds: TX to the GPS driven (1) or not (0); 0.1.12: A0 and A1 in mV (a voltmeter without one: a jumper from
  // the GPS's 3.3 V supply to A0, another from the GPS's TX wire to A1; 5 V reference = the board's own 5 V rail)
  // 0.1.13: A2 = the 5 V itself (divider, 1.5 V reference); A0 / A1 then scaled by that measured 5 V. A2 not wired
  // (reads outside 3.5-6 V): A0 / A1 scaled by 5000 as in 0.1.12.
  analogReference(AR_INTERNAL);
  analogRead(A2);                                                            // first read after a switch: settling
  // pin mV first, then the divider: 32-bit unsigned long on the R4 (raw x 1500 x 12200 in one go would overflow)
  unsigned long a2pin = (unsigned long)analogRead(A2) * VREF_INT_MV / 1023UL;
  unsigned long a2 = a2pin * (R_TOP + R_BOTTOM) / R_BOTTOM;
  analogReference(AR_DEFAULT);
  analogRead(A0);
  unsigned long v5 = (a2 >= 3500 && a2 <= 6000) ? a2 : 5000UL;
  unsigned long a0 = (unsigned long)analogRead(A0) * v5 / 1023UL, a1 = (unsigned long)analogRead(A1) * v5 / 1023UL;
  snprintf(body, sizeof(body), "PMDEV,%s,%s,%lu,%u,%u,%lu,%lu,%lu,%lu,%lu,%u,%lu,%lu,%lu", BRIDGE_VERSION, state, portBaud, rateHz,
           linesLastSecond, age, now / 1000, nSearch, nSetup, nDropped, (gpsOpen && !txParked) ? 1 : 0, a0, a1, a2);
  uint8_t cs = 0;
  for (const char *c = body; *c; c++) cs ^= (uint8_t)*c;
  char out[140];
  snprintf(out, sizeof(out), "$%s*%02X", body, cs);
  sendLine(out);
}

// ms the USB side needs for n characters + CR LF (10 bits each)
static unsigned long txMs(uint8_t n) { return ((unsigned long)(n + 2) * 10UL * 1000UL) / USB_BAUD + 1; }

// may a line of n characters go out now without being on the wire when the next fix arrives?
static bool gapFor(unsigned long now, uint8_t n) {
  unsigned long period = 1000UL / rateHz;
  if (!epochMs || now - epochMs > 2 * period + 50) return true;   // no fixes coming: nothing to protect
  if (rmcMs && now - rmcMs < 30 && rmcMs > ggaMs) return false;    // this epoch's GGA is still coming after its RMC
  unsigned long next = epochMs + period;
  return now + txMs(n) + GUARD_MS <= next;
}

static void queueLine(const char *s, uint8_t n) {
  if (qCount >= QN || n >= sizeof(q[0])) { nDropped++; return; }
  uint8_t i = (qHead + qCount) % QN;
  memcpy(q[i], s, n); q[i][n] = 0;
  qCount++;
}

// the waiting extras (and the status line), while the gap lasts
static void sendWaiting(unsigned long now) {
  while (qCount && gapFor(now, (uint8_t)strlen(q[qHead]))) {
    sendLine(q[qHead]);
    qHead = (qHead + 1) % QN; qCount--;
    now = millis();
  }
  if (statusDue && gapFor(now, 100)) { statusDue = false; sendStatus(now); }
}

// a good GPS line: fix lines (RMC, GGA) to USB at once, any other sentence waits for a gap; GGA field 6 = fix quality
static void goodLine(unsigned long now) {
  bool afterPause = !lastGoodMs || now - lastGoodMs >= 500;   // between 10 Hz fixes the pause is ~0.1 s
  lastGoodMs = now;
  heard = true;
  linesThisSecond++;
  bool rmc = strncmp(gpsLine + 3, "RMC", 3) == 0, gga = strncmp(gpsLine + 3, "GGA", 3) == 0;
  // an epoch starts with its RMC (u-blox sends RMC first), or with a GGA that has no RMC just before it
  // A line is read a little late when the loop was busy sending, never early: so the epoch keeps the EARLIEST phase
  // seen (the one expected from the last epoch, when this one was read later than that), and resets when far off.
  bool start = rmc || (gga && (!rmcMs || now - rmcMs > 500UL / rateHz));
  if (start) {
    unsigned long period = 1000UL / rateHz, expect = epochMs + period;
    long off = (long)(now - expect);
    epochMs = (epochMs && off >= 0 && off < (long)(period / 4)) ? expect : now;
  }
  if (rmc) rmcMs = now;
  if (rmc || gga) { sendLine(gpsLine); if (gga) ggaMs = millis(); }
  else queueLine(gpsLine, gpsLen);
  if (gga) {
    const char *q = gpsLine;
    for (uint8_t k = 0; k < 6 && q; k++) { q = strchr(q, ','); if (q) q++; }
    if (q && *q >= '1' && *q <= '9') { hasFix = true; fixMs = now; }
    else hasFix = false;
  }
  if (portBaud != GPS_BAUD) { switchToGpsBaud(); configureGps(); return; }   // found at another speed
  // lines back after a pause (start, restart, or still the factory 1 Hz): the setup again, at most every 2 s
  if (afterPause && now - setupMs >= 2000) configureGps();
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

// ---- USB commands ---------------------------------------------------------------------------------------
static void usbCommand(const char *line) {
  // $PMDEV,RATE,<n>   (checksum optional)
  if (strncmp(line, "$PMDEV,RATE,", 12) == 0) {
    int hz = atoi(line + 12);
    rateHz = (uint8_t)(hz < 1 ? 1 : hz > 25 ? 25 : hz);
    if (heard) setRate(rateHz);                                               // else it goes with the setup
  }
}

void setup() {
  pinMode(LED_BUILTIN, OUTPUT);
  matrix.begin();
  showMatrix(true, false);
  Serial.begin(USB_BAUD);
  // the GPS port opens after START_MS (loop), TX not driven; no setup until the GPS has been heard (goodLine sends it:
  // a setup at 230400 to a GPS still at its power-on speed did nothing anyway)
  tryIdx = 0; tryMs = millis();
  lastStatusMs = millis();
}

void loop() {
  unsigned long now = millis();

  if (!gpsOpen && now >= START_MS) { gpsPort(GPS_BAUD); tryMs = now; }

  // GPS -> whole lines; only good ones go on to USB
  while (gpsOpen && Serial1.available()) {
    int c = Serial1.read();
    lastByteMs = now;
    if (c == '$') { gpsLen = 0; gpsOverflow = false; }                       // a line starts (drops any junk before it)
    if (c == '\n' || c == '\r') {
      if (gpsLen && !gpsOverflow) { gpsLine[gpsLen] = 0; if (nmeaOk(gpsLine, gpsLen)) goodLine(millis()); }   // millis(): now goes stale while lines are sent
      gpsLen = 0; gpsOverflow = false;
    } else if (gpsLen < sizeof(gpsLine) - 1) gpsLine[gpsLen++] = (char)c;
    else gpsOverflow = true;
  }

  // USB -> commands
  while (Serial.available()) {
    char c = (char)Serial.read();
    if (c == '\r') continue;
    if (c == '\n') { usbLine[usbLen] = 0; usbCommand(usbLine); usbLen = 0; }
    else if (usbLen < sizeof(usbLine) - 1) usbLine[usbLen++] = c;
    else usbLen = 0;
  }

  // the time again: reading / sending lines above took a while, and lastGoodMs may be newer than the loop's start
  // (0.1.11: with the old stamp now - lastGoodMs wrapped around and the GPS looked lost for an instant)
  now = millis();

  // no good line for LOST_MS: the next speed, TRY_MS each (never blocks: the status keeps going out)
  bool lost = !lastGoodMs || now - lastGoodMs > LOST_MS;
  if (lost && heard) { heard = false; parkTx(); }                      // GPS gone: stop driving its RX
  if (gpsOpen && lost && now - tryMs >= TRY_MS) {
    if (tryIdx == 0) nSearch++;                                           // a new round of looking
    tryIdx = (tryIdx + 1) % NBAUDS;
    tryMs = now;
    gpsPort(BAUDS[tryIdx]);
  }
  if (!lost) { tryIdx = 0; tryMs = now; }

  // the status line, once a second (whole lines only go out, so it never lands inside one)
  if (now - lastStatusMs >= 1000) {
    lastStatusMs = now;
    linesLastSecond = linesThisSecond; linesThisSecond = 0;
    statusDue = true;                                                    // goes out in the next gap
  }
  sendWaiting(millis());
  bool live = lastGoodMs && now - lastGoodMs < 2000;
  digitalWrite(LED_BUILTIN, live ? HIGH : LOW);
  if (hasFix && now - fixMs > 3000) hasFix = false;                     // no GGA with a fix for 3 s
  showMatrix(live || (now / 500) % 2 == 0, live && hasFix);             // no good lines: "GPS" blinks
}
