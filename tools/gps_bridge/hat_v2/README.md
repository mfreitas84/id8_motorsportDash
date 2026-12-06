# GPS hat V2: u-blox module on the hat, SMA for the antenna

Rev A (`../hat/`) is a connector board for an external GPS unit. V2 puts the GPS module on the hat itself: one board,
no GPS wiring, the antenna screws straight onto an SMA jack. Same Uno shield outline, same Arduino pins, same sketch.

Two variants of the same board (pick one, or order both):

| | `max`: u-blox MAX-M10S | `neo`: u-blox NEO-M9N |
|---|---|---|
| Size | 10.1 x 9.7 mm | 12.2 x 16 mm |
| Rate | 10 Hz with 4 systems (18 Hz with GPS only) | 25 Hz with 4 systems |
| Power | ~25 mA | ~35 mA |
| Default UART | 9600 | 38400 |
| Note | current u-blox part, cheaper | u-blox marks the M9N end of life (M10 replaces it) |

Both have an LNA + SAW filter inside and a DC-blocked, 50 ohm RF_IN (u-blox integration manuals), so a **passive
antenna** goes straight to the SMA. An **active antenna** (3.0-3.6 V, e.g. the ANN-MB2, ~15 mA) works too: bridge the
solder jumper **JP2** and the module's filtered VCC_RF (~3.2 V after R13) goes up the coax through the 27 nH bias-T.
JP2 open by default (nothing on the coax).

Passive antenna: keep its cable short (the coax loses ~0.5 dB per metre at 1.5 GHz and a passive patch has no LNA to
make up for it). On a 5 m cable use an active antenna + JP2.

## What is on it

- **U3** the GPS module; **J2** edge-mount SMA at the left edge, between the R4's USB-C and its barrel jack (the jack
  of the antenna cable points out the side, like the USB cable).
- **RF line**: 1.4 mm wide grounded coplanar line with a 0.25 mm gap to the ground pour (~50 ohm on 1.6 mm FR-4),
  6 mm long, via fence both sides; ground pour both sides, nothing under the module.
- **U1** AMS1117-3.3 from the R4's 5 V; **U2** 74AHCT125 at 5 V: GPS TX -> D0, TIMEPULSE -> D2 and -> the PPS LED
  (the fix found on the bench: the R4 at a full 5 V does not read 3.3 V highs). R1 / R2 bring the R4's TX down to 3.3 V.
- **Backup**: 3V3 -> 47 ohm -> Schottky -> V_BCKP + 1 uF, and a footprint for an optional 0.22 F supercap (BT1,
  hand-soldered): keeps orbits and time ~2 h, so a restart after a stop is a hot start (~1 s instead of ~30 s).
- **LEDs**: PWR (green) and PPS (blue, blinks once a second once the GPS has a fix).
- **Voltage check** as rev A: A0 = 3V3_GPS, A1 = GPS TX level, A2 = 5 V rail (10 k / 2.2 k).
- **Test pads**: RST (RESET_N), SB (SAFEBOOT_N, for a firmware rescue), GND.

Schematics: `hat_v2_max_schematic.png` / `hat_v2_neo_schematic.png` (from `make_schematic.py`). All parts and nets
live in `parts.py`; the board, the schematic and the BOM are all made from it.

## Order it (JLCPCB PCB + assembly)

Per variant, in `pcb/fab_<variant>/`:

1. Upload `gps_hat_v2_<v>_gerbers.zip`: 2 layers, 1.6 mm, 1 oz, HASL lead-free or ENIG, any colour. (The 50 ohm line
   assumes the standard 1.6 mm 2-layer stack.)
2. Turn on **PCB Assembly**, top side. Upload `gps_hat_v2_<v>_bom.csv` and `gps_hat_v2_<v>_cpl.csv`.
3. Parts with an LCSC number are common basic / extended parts. **Blank LCSC = pick it in their search** (the u-blox
   module, the SMA, the 74AHCT125, the 27 nH inductor): match the maker part in `parts_list_<v>.csv`. If they have no
   stock of the module, their "global sourcing" or a consigned part works; or order the board without U3 and solder
   it yourself (hot air or a hot plate: the pads are castellated edges).
4. **Check the placement preview**: each part on its pads, pin 1 of U1 / U2 / U3 and the LED / diode orientation
   right (KiCad and JLCPCB do not always agree on a footprint's zero rotation; fix it in their viewer if needed).
5. You solder: the Uno stacking headers (or plain male headers) and, if you want it, the supercap BT1 (+ to the
   square pad).

## Before plugging in

1. Hat on the R4 without the antenna, USB on: PWR LED on; the sketch's `$PMDEV` line shows A0 ~3300 mV, A2 = the rail.
2. Antenna on, near a window: `OK`, 10 lines/s+ after the speed search (the sketch finds 9600 / 38400 by itself and
   switches the module to 230400), PPS LED blinks once there is a fix.

## Firmware

`../gps_bridge.ino` 0.1.14 works as is: its speed search covers 9600 (MAX-M10S) and 38400 (NEO-M9N), and both
modules take the UBX-CFG-VALSET setup it sends. Set `RATE_HZ` to 10 for the MAX-M10S with 4 systems (it is the
default); the NEO-M9N can go to 25.

## Regenerate

```
python3 make_schematic.py
cd pcb
python3 build_pcb.py max && python3 route_pcb.py max && python3 make_outputs.py max
python3 build_pcb.py neo && python3 route_pcb.py neo && python3 make_outputs.py neo
```

Needs KiCad 7 (pcbnew Python + kicad-cli), Python with numpy, scipy, shapely; node + playwright for the PNGs.
`route_pcb.py` is our own grid router (SMD pads on the top layer only, the RF line left alone, GND as pours +
stitching vias). DRC (`pcb/drc_<v>.txt`): 0 errors, 0 unconnected pads; the 30 "library" notes only say the footprint
library is not configured on the machine that ran it. The SMA's pads end at the board edge on purpose (a rule in
`gps_hat_v2_<v>.kicad_dru` allows that).
