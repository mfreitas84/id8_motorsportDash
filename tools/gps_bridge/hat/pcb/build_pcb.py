#!/usr/bin/env python3
"""Builds the GPS hat PCB (rev A) with KiCad 7's pcbnew API: Uno shield outline, parts placed, nets assigned,
silkscreen. Routing: Freerouting (route.sh) or by hand in KiCad; then zones are filled by finish_pcb.py.

  python3 build_pcb.py            -> gps_hat_unrouted.kicad_pcb + gps_hat.dsn

Coordinates: KiCad mm, y down. The board's top-left corner is (100, 100). The Uno's header positions come from
KiCad's own Module:Arduino_UNO_R3_WithMountingHoles footprint (Arduino frame, y up), flipped to y down here."""
import os, pcbnew

HERE = os.path.dirname(os.path.abspath(__file__))
LIB = '/usr/share/kicad/footprints'
MM = pcbnew.FromMM

board = pcbnew.BOARD()
ds = board.GetDesignSettings()
ds.SetCopperLayerCount(2)
ds.m_TrackMinWidth = MM(0.25)
ds.m_MinClearance = MM(0.2)
ds.m_ViasMinSize = MM(0.6)
ds.m_MinThroughDrill = MM(0.3)
ds.m_CopperEdgeClearance = MM(0.4)
nc = ds.m_NetSettings.m_DefaultNetClass
nc.SetClearance(MM(0.25)); nc.SetTrackWidth(MM(0.35)); nc.SetViaDiameter(MM(0.8)); nc.SetViaDrill(MM(0.4))

def P(x, y): return pcbnew.VECTOR2I(MM(x), MM(y))

# ---- the Uno: footprint frame (fx, fy) -> board ----------------------------------------------------------------------
def uno(fx, fy): return (127.94 + fx, 150.8 - fy)

outline = [(-27.94, -2.54), (38.1, -2.54), (38.1, 0), (40.64, 2.54), (40.64, 35.31), (38.1, 37.85), (38.1, 49.28),
           (36.58, 50.8), (-27.94, 50.8)]
pts = [uno(*p) for p in outline]
for i in range(len(pts)):
    s = pcbnew.PCB_SHAPE(board); s.SetShape(pcbnew.SHAPE_T_SEGMENT)
    s.SetStart(P(*pts[i])); s.SetEnd(P(*pts[(i + 1) % len(pts)])); s.SetLayer(pcbnew.Edge_Cuts); s.SetWidth(MM(0.1))
    board.Add(s)

nets = {}
def net(name):
    if name not in nets:
        n = pcbnew.NETINFO_ITEM(board, name); board.Add(n); nets[name] = n
    return nets[name]

# ---- Arduino headers (stacking) as one footprint with exact pads --------------------------------------------------------
hdr = pcbnew.FOOTPRINT(board); hdr.SetReference('A1'); hdr.SetValue('Uno R4 WiFi headers'); hdr.SetPosition(P(0, 0))
hdr.Reference().SetVisible(False); hdr.Value().SetVisible(False)
board.Add(hdr)
pins = {}
# power row: NC IOREF RESET 3V3 5V GND GND VIN, A0..A5 ; digital: D0..D7 (15..22), D8..D13 GND AREF SDA SCL (23..32)
power = ['NC', 'IOREF', 'RESET', '3V3', '5V', 'GND', 'GND', 'VIN']
for i, nm in enumerate(power): pins[i + 1] = (nm, uno(i * 2.54, 0))
for i in range(6): pins[9 + i] = ('A%d' % i, uno(22.86 + i * 2.54, 0))
for i in range(8): pins[15 + i] = ('D%d' % i, uno(35.56 - i * 2.54, 48.26))
for i, nm in enumerate(['D8', 'D9', 'D10', 'D11', 'D12', 'D13', 'GND', 'AREF', 'SDA', 'SCL']):
    pins[23 + i] = (nm, uno(13.72 - i * 2.54, 48.26))
HNET = {'5V': '+5V', 'GND': 'GND', 'A0': 'A0', 'A1': 'A1', 'A2': 'A2', 'D0': 'D0_RX', 'D1': 'D1_TX', 'D2': 'D2_PPS'}
for num, (nm, (x, y)) in pins.items():
    pad = pcbnew.PAD(hdr); pad.SetNumber(str(num)); pad.SetAttribute(pcbnew.PAD_ATTRIB_PTH)
    pad.SetShape(pcbnew.PAD_SHAPE_RECT if num in (1, 9, 15, 23) else pcbnew.PAD_SHAPE_OVAL)
    pad.SetSize(P(1.7, 1.7)); pad.SetDrillSize(P(1.0, 1.0))
    pad.SetLayerSet(pad.PTHMask()); pad.SetPos0(P(x, y)); pad.SetPosition(P(x, y))
    if nm in HNET: pad.SetNet(net(HNET[nm]))
    hdr.Add(pad)
for fx, fy in [(-13.97, 0), (38.1, 5.08), (-12.7, 48.26), (38.1, 33.02)]:
    pad = pcbnew.PAD(hdr); pad.SetAttribute(pcbnew.PAD_ATTRIB_NPTH); pad.SetShape(pcbnew.PAD_SHAPE_CIRCLE)
    pad.SetSize(P(3.2, 3.2)); pad.SetDrillSize(P(3.2, 3.2)); pad.SetLayerSet(pad.UnplatedHoleMask())
    pad.SetPos0(P(*uno(fx, fy))); pad.SetPosition(P(*uno(fx, fy))); hdr.Add(pad)

# ---- parts ------------------------------------------------------------------------------------------------------------------
def place(ref, lib, name, x, y, rot=0, value='', padnets=None):
    fp = pcbnew.FootprintLoad(os.path.join(LIB, lib + '.pretty'), name)
    fp.SetReference(ref); fp.SetValue(value or name)
    fp.SetPosition(P(x, y)); fp.SetOrientationDegrees(rot)
    board.Add(fp)
    for pad in fp.Pads():
        n = (padnets or {}).get(pad.GetNumber())
        if n: pad.SetNet(net(n))
    fp.Value().SetVisible(False)
    if ref == 'J1': fp.Reference().SetPosition(P(x + 1.5, y - 10.8))
    if ref in REFPOS:
        rx, ry, rr = REFPOS[ref]; fp.Reference().SetPosition(P(rx, ry)); fp.Reference().SetTextAngleDegrees(rr)
    fp.Reference().SetTextSize(P(0.9, 0.9)); fp.Reference().SetTextThickness(MM(0.15))
    return fp

# reference labels moved off neighbouring parts (x, y, angle)
REFPOS = {'C2': (140.4, 141.5, 0), 'D1': (120.6, 146.5, 0), 'U2': (148.6, 114.2, 0), 'U1': (128.5, 128.6, 0),
          'C3': (119.4, 131.0, 0), 'C4': (123.4, 120.5, 0), 'C5': (134.9, 115.5, 90), 'C1': (134.8, 132.0, 0),
          'R1': (153.8, 107.0, 0), 'R2': (135.8, 107.0, 0), 'R3': (121.3, 111.0, 0), 'R4': (153.8, 122.5, 0),
          'R5': (148.8, 137.0, 0), 'R6': (148.8, 141.0, 0), 'R7': (148.8, 145.0, 0), 'R8': (157.0, 141.7, 90),
          'R10': (136.8, 146.0, 0), 'F1': (113.6, 139.4, 90), 'JP1': (123.0, 138.2, 90)}

R = ('Resistor_THT', 'R_Axial_DIN0207_L6.3mm_D2.5mm_P7.62mm_Horizontal')
CD = ('Capacitor_THT', 'C_Disc_D5.0mm_W2.5mm_P5.00mm')

# J1: Molex Micro-Fit 3.0 vertical 2x3 at the left edge, latch side (pins 1-3) facing the edge
place('J1', 'Connector_Molex', 'Molex_Micro-Fit_3.0_43045-0612_2x03_P3.00mm_Vertical', 103.3, 131.0, 90,
      'Micro-Fit 3.0 2x3', {'1': 'GND', '2': '3V3_GPS', '3': 'GPS_TX', '4': 'GPS_RX', '5': 'PPS', '6': '5V_ANT'})
# 5 V option: F1 PTC -> JP1 -> J1-6
place('F1', 'Fuse', 'Fuse_Bourns_MF-RHT050', 116.0, 142.0, 90, '500mA PTC', {'1': '+5V', '2': '5V_F'})
place('JP1', 'Connector_PinHeader_2.54mm', 'PinHeader_1x02_P2.54mm_Vertical', 120.5, 137.0, 0, '5V opt',
      {'1': '5V_F', '2': '5V_ANT'})
# U1 LD1117V33: 1 GND, 2 OUT, 3 IN
place('U1', 'Package_TO_SOT_THT', 'TO-220-3_Vertical', 126.0, 126.0, 0, 'LD1117V33',
      {'1': 'GND', '2': '3V3_GPS', '3': '+5V'})
place('C1', 'Capacitor_THT', 'CP_Radial_D6.3mm_P2.50mm', 133.5, 136.0, 0, '100uF 16V', {'1': '+5V', '2': 'GND'})
place('C2', *CD, 133.0, 141.5, 0, '10uF', {'1': '+5V', '2': 'GND'})
place('C3', *CD, 122.0, 131.0, 0, '10uF', {'1': '3V3_GPS', '2': 'GND'})
place('C4', *CD, 126.0, 120.5, 0, '100nF', {'1': '3V3_GPS', '2': 'GND'})
# U2 74AHCT125 (DIP-14 socket), pin 1 bottom-left
place('U2', 'Package_DIP', 'DIP-14_W7.62mm_Socket', 141.0, 118.0, 90, '74AHCT125N',
      {'1': 'GND', '2': 'GPS_TX', '3': 'D0_RX', '4': 'GND', '5': 'PPS', '6': 'D2_PPS', '7': 'GND',
       '9': 'GND', '10': '+5V', '12': 'GND', '13': '+5V', '14': '+5V'})
place('C5', *CD, 137.5, 118.0, 90, '100nF', {'1': '+5V', '2': 'GND'})
# signal passives
place('R1', *R, 150.0, 107.0, 0, '1k', {'1': 'D1_TX', '2': 'GPS_RX'})
place('R2', *R, 132.0, 107.0, 0, '2k', {'1': 'GPS_RX', '2': 'GND'})
place('R3', *R, 117.5, 111.0, 0, '100k', {'1': '3V3_GPS', '2': 'GPS_TX'})
place('R4', *R, 150.0, 122.5, 0, '100k', {'1': 'PPS', '2': 'GND'})
place('R5', *R, 145.0, 137.0, 0, '1k', {'1': '3V3_GPS', '2': 'A0'})
place('R6', *R, 145.0, 141.0, 0, '1k', {'1': 'GPS_TX', '2': 'A1'})
place('R7', *R, 145.0, 145.0, 90 * 0, '10k', {'1': '+5V', '2': 'A2'})
place('R8', *R, 157.0, 145.5, 90, '2.2k', {'1': 'A2', '2': 'GND'})
place('R10', *R, 133.0, 146.0, 0, '1k', {'1': '3V3_GPS', '2': 'LED_A'})
place('D1', 'LED_THT', 'LED_D3.0mm', 124.0, 146.5, 0, 'green', {'1': 'GND', '2': 'LED_A'})

# ---- silkscreen texts ---------------------------------------------------------------------------------------------------------
def silk(s, x, y, size=1.0, layer=pcbnew.F_SilkS, rot=0, bold=False):
    t = pcbnew.PCB_TEXT(board); t.SetText(s); t.SetPosition(P(x, y)); t.SetLayer(layer)
    t.SetTextSize(P(size, size)); t.SetTextThickness(MM(size * (0.2 if bold else 0.15))); t.SetTextAngleDegrees(rot)
    if layer == pcbnew.B_SilkS: t.SetMirrored(True)
    board.Add(t)

silk('MDEV GPS HAT', 155.6, 127.4, 1.1, bold=True)
silk('rev A  Uno R4 WiFi', 155.6, 129.5, 0.8)
silk('1 GND 2 3V3 3 TX', 107.6, 136.6, 0.8)
silk('4 RX 5 PPS 6 5V', 106.8, 138.0, 0.8)
silk('red 2 black 1', 106.4, 139.4, 0.8)
silk('5V OPT: KEEP OPEN', 121.6, 143.9, 0.8)
silk('D0', 163.5, 104.6, 0.8); silk('D1', 161.0, 104.6, 0.8); silk('D2', 158.4, 104.6, 0.8)
silk('5V', 138.1, 148.2, 0.8); silk('GND', 141.9, 148.2, 0.8)
silk('A0', 150.8, 148.2, 0.8); silk('A1', 153.3, 148.2, 0.8); silk('A2', 155.9, 148.2, 0.8)
silk('GPS hat rev A  2026-12', 140.0, 128.0, 1.0, pcbnew.B_SilkS)
silk('gps_bridge.ino 0.1.14+', 140.0, 130.0, 0.8, pcbnew.B_SilkS)

board.BuildListOfNets()
out = os.path.join(HERE, 'gps_hat_unrouted.kicad_pcb')
pcbnew.SaveBoard(out, board)
print('saved', out)
for fp in board.GetFootprints():
    if fp.GetReference() in ('A1',): continue
    bb = fp.GetBoundingBox(False, False)
    print('%-4s pads %s  box x %.1f-%.1f y %.1f-%.1f' % (fp.GetReference(),
          ' '.join('%s(%.1f,%.1f)' % (p.GetNumber(), pcbnew.ToMM(p.GetPosition().x), pcbnew.ToMM(p.GetPosition().y))
                   for p in fp.Pads() if p.GetNumber()),
          pcbnew.ToMM(bb.GetLeft()), pcbnew.ToMM(bb.GetRight()), pcbnew.ToMM(bb.GetTop()), pcbnew.ToMM(bb.GetBottom())))
