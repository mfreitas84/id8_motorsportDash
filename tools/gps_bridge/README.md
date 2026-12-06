# GPS bridge (Arduino Uno R4 WiFi)

External GPS for Track Dash: a u-blox GPS module (NEO-M9N, M10, ...) on the R4's serial pins, the R4 on the car's
USB. The head unit sees the R4 as a USB serial port (`cdc_acm`, `/dev/ttyACM0`; checked on the car 2026-12-02).

```
u-blox GPS --(pins 0/1)--> Uno R4 WiFi --(USB-C)--> head unit /dev/ttyACM0 --> root helper --> Track Dash
```

## Flash
Arduino IDE: board "Arduino UNO R4 WiFi" (Boards Manager: "Arduino UNO R4 Boards"), open `gps_bridge.ino`, Upload.
Check on a PC with the Serial Monitor at 115200: one `$PMDEV,...,NOGPS,...` line a second with no GPS; with a GPS,
`$GNRMC` / `$GNGGA` lines at the fix rate, `$GNGSA` / `$GNGST` about twice a second, `$G?GSV` once a second and
`$PMDEV,0.1.10,OK,230400,10,<lines>,...`.

## Wiring
| GPS board | Uno R4 WiFi |
|---|---|
| VCC | 5V or 3V3, as the GPS board says |
| GND | GND |
| TX | pin 0 (RX) |
| RX | pin 1 (TX) through a divider: 1 kOhm from pin 1, 2 kOhm to GND (5 V -> 3.3 V). Skip it only if the board's RX takes 5 V |

Antenna on the board's SMA / u.FL socket, where it sees the sky (roof or rear shelf).

## What the sketch does
- Listens at 230400 (0.1.10; 115200 before); while no correct NMEA line arrives for 3 s it tries 9600, 115200, 38400,
  57600 and 4800 in turn (1.2 s each, without stopping), then switches the GPS to 230400 (0.1.9: the puck powers up at
  its own speed). 230400 is twice the USB side, so the extra sentences below never hold a fix up inside the GPS.
- Passes only whole NMEA lines with a correct checksum to USB.
- **0.1.11 power-up:** waits 2 s after power-on before it touches the GPS lines, and drives pin 1 (TX -> GPS RX) only
  while the GPS is heard; otherwise pin 1 is a plain input. Why (owner's bench, 2026-12-06): the GPS stayed silent
  (`NOGPS`, not a byte at any speed) when the R4 was powered by the car's USB, a lighter charger or 12 V into VIN, and
  worked from a PC or a wall charger: a 5 V TX line driven while the GPS's supply rises slowly can feed the GPS through
  its RX input so it never starts. A 10 kOhm resistor in series in that wire (instead of the 1 kOhm) helps the same
  way in hardware. The status line's last field says whether TX is driven (1) or not (0).
- **0.1.12 voltmeter:** the status line ends with A0 and A1 in mV (once a second). Jumper the GPS's 3.3 V supply to
  A0 and the GPS's TX wire to A1: 3.3 V should read ~3300; the GPS TX idles at ~3300 while the GPS is alive, ~0 when
  it is not. Unconnected pins read noise. Reference = the board's own 5 V.
- **0.1.13:** A2 = the board's 5 V, through a divider: 5V pin -> 10 kOhm -> A2 -> 2.2 kOhm -> GND (any pair with the bottom <= 1/4 of the total, e.g. 3 x 1 k in series
  on top, 1 k at the bottom; set `R_TOP` / `R_BOTTOM`). It is read against the R4's built-in 1.5 V reference, so it is
  a real voltage, and A0 / A1 are corrected by it. Status line ends `...,<A0 mV>,<A1 mV>,<A2 = 5 V in mV>`.
- **0.1.14:** default divider 10 k / 2.2 k; fixes the A2 maths overflowing the R4's 32-bit numbers (0.1.13 read
  ~1175 mV for 5 V).
- Re-sends its setup (rate, GGA + RMC) whenever the GPS speaks again after a pause (a GPS that restarted is back at 1 Hz).
- Sets the fix rate (10 Hz default, `RATE_HZ`) and the sentences: GGA + RMC every fix (position, time, speed: what lap
  timing uses); 0.1.10 adds GSA + GST about twice a second and GSV once a second (fix type, satellites per
  constellation, signal, DOP, accuracy: Track Dash's Settings > GPS diagnostics). GSV stays off above 12 Hz (it no
  longer fits in one fix's slot). **RAM only**: nothing is stored in the GPS; the sketch sets it again at every start.
- **Timing first (0.1.10):** RMC / GGA go to USB the moment they arrive. The extra sentences and the status line wait
  in a small queue and go out only in the gap before the next fix is due (12 ms margin); if the queue is full an extra
  is dropped (counted), never a fix line. Simulated on a PC at 10 and 25 Hz: fix lines leave exactly as early with the
  extras as without (mean 7.8 ms, max 10 ms = the line's own time on the USB wire), every extra delivered.
- Adds a status line each second:
  `$PMDEV,<version>,<OK|SEARCH|NOGPS>,<baud>,<rate Hz>,<lines last s>,<ms since last good line>,<uptime s>,<speed searches>,<setups sent>,<extras dropped>*CS`
  (SEARCH = bytes but no correct lines: looking for the GPS speed; the last four from 0.1.10, counted since power-on:
  uptime falling back = the R4 restarted, e.g. a power dip). It goes out only between whole GPS lines, in a gap.
- LED matrix (R4 WiFi): "GPS" steady while correct GPS lines arrive, blinking otherwise; a full bottom row
  once the GPS has a position fix.
- USB command `$PMDEV,RATE,<1..25>` changes the fix rate.
- Built-in LED on while GPS lines arrive.

The car only ever receives text from it: nothing is sent to the car.

## Older or unknown GPS (e.g. the 2017 Freematics ONE+ puck)
The sketch also sends the legacy u-blox commands (CFG-PRT / CFG-RATE / CFG-MSG), so a u-blox 6 / 7 / 8 is set to
10 Hz too. A GPS of another make keeps its own rate: its NMEA still passes through, and the `$PMDEV` line shows how many
lines a second arrive.

Finding a 4-wire plug's pins without a pinout (no cutting: push jumper wires into the plug):
1. GND: the wire that has continuity to the host board's ground (USB socket shell).
2. Power: with the host board powered, the pin that sits at a steady 3.3 V (or 5 V). Feed the GPS the SAME voltage
   from the R4 (3V3 or 5V pin).
3. Of the two left, connect one at a time to R4 pin 0 only (nothing on pin 1): the one that brings `$G...` lines in the
   Serial Monitor is the GPS TX. Trying the wrong one is harmless (both are inputs then).
4. The other is the GPS RX: R4 pin 1 through the 1 kOhm + 2 kOhm divider (only needed for the rate setup).

Hardware: `hat_v2/` = the GPS module on the hat (MAX-M10S or NEO-M9N, SMA antenna jack, board-house assembled); `hat/` = rev A shield for the R4 (Molex to the GPS unit, 74AHCT125 level shifter, own 3.3 V).
