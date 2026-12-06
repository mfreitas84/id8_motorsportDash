# GPS hat for the Arduino Uno R4 WiFi (rev A)

A small board that sits on top of the R4 (an Uno proto shield with stacking headers) and gives the GPS unit one
latching Molex connector. It makes the bench fix permanent, done properly:

- **74AHCT125 level shifter** GPS TX -> R4 RX. The R4 (5 V logic) did not read the GPS's ~3.0 V highs once its rail
  was a full 5 V (car USB, 12 V into VIN). The bench fix (1N4148 + 10 k) works, but only lifts the high to ~4.1 V and
  pushes ~0.14 mA back into the GPS TX pin. The AHCT buffer reads anything above 2.0 V as high and drives a full 5 V.
- **Own 3.3 V regulator** (LD1117V33, 800 mA): the UM980 board needs more current than the R4's 3.3 V pin should give.
- **Molex Micro-Fit 3.0, 2 x 3**: latching, rated for vibration, with a spare PPS line for later.
- **The voltage check stays**: A0 = GPS supply, A1 = GPS TX level, A2 = the 5 V rail (10 k / 2.2 k).

Schematic: `hat_schematic.svg` (made by `python3 make_schematic.py`). PCB to order: `pcb/` (Gerber zip, KiCad project,
previews). Firmware: `../gps_bridge.ino` 0.1.14, unchanged.

## Connector J1 (Micro-Fit 3.0, 2 x 3)

| Pin | Name | Freematics puck now | UM980 board later |
|---|---|---|---|
| 1 | GND | black | GND |
| 2 | 3V3 (from U1) | red | 3V3 / VCC |
| 3 | TX in | the puck's TX wire | its TX (COM1) |
| 4 | RX out | the puck's RX wire | its RX (COM1) |
| 5 | PPS | - | its PPS |
| 6 | 5V opt (JP1, default open) | - (never: the puck runs on 3.3 V) | only if that board wants 5 V in |

Check the pin numbers against the housing: Micro-Fit numbers are moulded next to each cavity.

## Parts

| Ref | Part | Notes |
|---|---|---|
| - | Arduino Uno proto shield + stacking headers | any Uno R3-layout prototyping shield |
| U1 | LD1117V33 (TO-220) | 3.3 V LDO, 800 mA |
| U2 | 74AHCT125N (DIP-14) + DIP-14 socket | **AHCT** (or HCT), not AHC / HC: those need ~3.5 V for a high at 5 V |
| J1 | Molex Micro-Fit 3.0 vertical PCB header, 2 x 3 (43045 series) | mating: housing 43025-0600 + 6 x crimp 43030-0001 |
| C1 | 100 uF 16 V electrolytic | +5V bulk |
| C2, C3 | 10 uF (ceramic or electrolytic, >= 10 V) | U1 in / out (U1 is unstable without the 10 uF on OUT) |
| C4, C5 | 100 nF ceramic | C4 at U1 out, C5 at U2 pin 14 |
| R1 | 1 k | R4 TX -> GPS RX divider (top) |
| R2 | 2 k | divider (bottom) -> ~3.3 V |
| R3 | 100 k | GPS_TX pull-up to 3V3_GPS (no data when unplugged) |
| R4 | 100 k | PPS pull-down |
| R5, R6 | 1 k | series into A0 / A1 (pin protection) |
| R7 | 10 k | A2 divider top |
| R8 | 2.2 k | A2 divider bottom |
| R10 | 1 k | power LED |
| D1 | green 3 mm LED | 3V3_GPS on |
| F1 | 500 mA PTC fuse | only in the 5 V option line |
| JP1 | 2-pin header + jumper | 5 V to J1 pin 6, leave OPEN |

## Wiring summary

- +5V (R4 5V pin) -> U1 IN, U2 VCC (14), C1, C2, C5, R7, F1.
- U1 OUT = 3V3_GPS -> J1-2, C3, C4, R3, R5, R10.
- GPS_TX (J1-3) -> U2 1A (2), R3, R6. U2 1Y (3) -> R4 **D0**.
- R4 **D1** -> R1 -> GPS_RX node -> J1-4; R2 from that node to GND.
- PPS (J1-5) -> U2 2A (5), R4 to GND. U2 2Y (6) -> R4 **D2** (for later lap timing to the PPS edge).
- U2 1OE (1), 2OE (4), 3A (9), 4A (12), GND (7) -> GND. U2 3OE (10), 4OE (13) -> +5V. 3Y (8), 4Y (11) open.
- A0 <- R5 <- 3V3_GPS; A1 <- R6 <- GPS_TX; A2 = R7 / R8 node.
- R4's own 3.3V and VIN pins are not used by the hat.

## Build and check

1. Solder the low parts first (resistors, socket, caps), then U1, J1, the stacking headers. Keep C3 / C4 at U1 and
   C5 at U2. U1 runs cool (~6 mW with the puck, ~0.25 W with a UM980); no heat sink needed.
2. Before the chip and the GPS go in: hat on the R4, USB on. Measure (or read A0 / A2 in the `$PMDEV` line once the
   sketch runs): 3V3_GPS 3.2-3.4 V, J1-6 0 V (JP1 open), U2 socket pin 14 = ~5 V.
3. Unplug, insert U2 (notch the right way), plug the GPS into J1.
4. PC USB: `$PMDEV,0.1.14,OK,...` about 28 lines/s; A1 now reads the GPS TX at its own ~3.0-3.3 V (no more ~3.5 V).
5. PC USB + 12 V into VIN: still OK. Then the car.

## Later (not on rev A)

- PPS on D2: the sketch does not use it yet (UM980 step).
- A 5 V UART GPS board: close JP1 only if that board takes 5 V in AND its TX is 3.3 V or 5 V (the AHCT reads both).
