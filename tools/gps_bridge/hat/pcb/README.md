# GPS hat PCB (rev A)

The `../hat_schematic.svg` circuit as a real 2-layer board in the Arduino Uno shield shape, for the Uno R4 WiFi.
All parts are through-hole; U2 sits in a socket. Parts list and build steps: `../README.md`.

| File | What |
|---|---|
| `fab/gps_hat_gerbers.zip` | **What you upload to the board house** (Gerbers + Excellon drill + job file) |
| `gps_hat.kicad_pcb` / `.kicad_pro` | KiCad 7 project: open, check, change, re-export |
| `gps_hat_print_1to1.pdf` | Top copper + silkscreen + outline at 1:1 on A4, to test-fit parts on paper |
| `preview_top.png`, `preview_bottom.png` | What the board will look like (bottom = seen from below) |
| `drc.txt` | KiCad's DRC report: 0 errors, 0 unconnected pads (the 21 "library" notes only say the footprint library is not configured on the machine that ran it; the footprints are stored in the board file) |

## Order it (JLCPCB / PCBWay / Aisler ...)

1. Upload `fab/gps_hat_gerbers.zip`. The site reads the size (68.6 x 53.3 mm) and 2 layers by itself.
2. Settings: 2 layers, FR-4, 1.6 mm thick, 1 oz copper, HASL lead-free (or ENIG), any mask colour, 5 pieces.
   Everything is well inside the cheapest rules (tracks >= 0.35 mm, gaps >= 0.25 mm, holes >= 0.4 mm).
3. Check the site's own Gerber viewer: both copper sides, the holes, and the outline look like the previews.

## Before ordering (2 minutes)

- Print `gps_hat_print_1to1.pdf` at **100 % / actual size** (not "fit to page"). Measure the outline: 68.6 x 53.3 mm.
  Lay the paper on the R4: the header holes must line up with the R4's header pins. Put the Molex header and a
  TO-220 on their footprints.
- Optional: open `gps_hat.kicad_pcb` in KiCad 7 or newer, Inspect > Design Rules Checker > Run (it was clean here).

## Board notes

- Positions of the Uno headers and mounting holes come from KiCad's own `Arduino_UNO_R3_WithMountingHoles` footprint.
- J1 (Molex Micro-Fit 3.0, 43045-0612 vertical) is on the left edge, between the R4's USB-C and its barrel jack,
  latch towards the edge. Nothing is placed over the barrel jack (the tallest part under a shield) nor over the R4's
  ICSP header (right edge).
- GND is poured on both sides; power tracks 0.6 mm, signals 0.35 mm.
- Silkscreen: J1 pin names, "red 2 black 1" for the Freematics puck, "5V OPT: KEEP OPEN" at JP1, D0 / D1 / D2 and
  5V / GND / A0-A2 at the header pins used.

## Regenerate

Needs KiCad 7 (pcbnew Python + kicad-cli), Python with numpy, scipy, shapely; node + playwright for the PNGs.

```
python3 build_pcb.py     # outline, parts, nets, silkscreen -> gps_hat_unrouted.kicad_pcb
python3 route_pcb.py     # our own grid router (tracks, vias, GND pours) -> gps_hat.kicad_pcb
python3 make_outputs.py  # DRC, Gerbers + drill zip, 1:1 PDF, previews
```

Moving a part = change its `place(...)` line in `build_pcb.py` and run all three again (or move it in KiCad and
re-route there by hand: then only re-export from KiCad).
