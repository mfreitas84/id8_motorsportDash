#!/usr/bin/env python3
"""Builds the GPS hat V2 board (u-blox module on the hat, SMA for the antenna) with KiCad 7's pcbnew API.

  python3 build_pcb.py max    -> gps_hat_v2_max_unrouted.kicad_pcb + gps_hat_v2_max_rules.json
  python3 build_pcb.py neo    -> the same for the NEO-M9N

Parts and nets come from ../parts.py. This script draws what the router must not touch: the 50 ohm RF line (SMA ->
RF_IN, grounded coplanar: 1.4 mm wide, 0.25 mm gap to the GND pour on 1.6 mm FR-4 ~ 50 ohm, plus a via fence) and
the stub to the bias-T inductor. Board top-left = (100, 100), y down; Uno header positions as rev A (KiCad's
Arduino_UNO_R3 footprint)."""
import os, sys, json
import pcbnew
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
import parts as PARTS

HERE = os.path.dirname(os.path.abspath(__file__))
LIB = '/usr/share/kicad/footprints'
MM, TOMM = pcbnew.FromMM, pcbnew.ToMM
VARIANT = (sys.argv[1] if len(sys.argv) > 1 else 'max').lower()
NAME = 'gps_hat_v2_' + VARIANT
RF_W, RF_GAP, RF_NECK = 1.4, 0.25, 0.6

board = pcbnew.BOARD()
ds = board.GetDesignSettings()
ds.SetCopperLayerCount(2)
ds.m_TrackMinWidth = MM(0.2); ds.m_MinClearance = MM(0.2); ds.m_ViasMinSize = MM(0.6)
ds.m_MinThroughDrill = MM(0.3); ds.m_CopperEdgeClearance = MM(0.3)
nc = ds.m_NetSettings.m_DefaultNetClass
nc.SetClearance(MM(0.2)); nc.SetTrackWidth(MM(0.25)); nc.SetViaDiameter(MM(0.7)); nc.SetViaDrill(MM(0.35))

def P(x, y): return pcbnew.VECTOR2I(MM(x), MM(y))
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

# ---- Arduino headers (stacking, hand-soldered) -----------------------------------------------------------------------
hdr = pcbnew.FOOTPRINT(board); hdr.SetReference('A1'); hdr.SetValue('Uno R4 WiFi headers'); hdr.SetPosition(P(0, 0))
hdr.Reference().SetVisible(False); hdr.Value().SetVisible(False)
hdr.SetAttributes(pcbnew.FP_EXCLUDE_FROM_POS_FILES | pcbnew.FP_EXCLUDE_FROM_BOM)
board.Add(hdr)
pins = {}
power = ['NC', 'IOREF', 'RESET', '3V3', '5V', 'GND', 'GND', 'VIN']
for i, nm in enumerate(power): pins[i + 1] = (nm, uno(i * 2.54, 0))
for i in range(6): pins[9 + i] = ('A%d' % i, uno(22.86 + i * 2.54, 0))
for i in range(8): pins[15 + i] = ('D%d' % i, uno(35.56 - i * 2.54, 48.26))
for i, nm in enumerate(['D8', 'D9', 'D10', 'D11', 'D12', 'D13', 'GND', 'AREF', 'SDA', 'SCL']):
    pins[23 + i] = (nm, uno(13.72 - i * 2.54, 48.26))
for num, (nm, (x, y)) in pins.items():
    pad = pcbnew.PAD(hdr); pad.SetNumber(str(num)); pad.SetAttribute(pcbnew.PAD_ATTRIB_PTH)
    pad.SetShape(pcbnew.PAD_SHAPE_RECT if num in (1, 9, 15, 23) else pcbnew.PAD_SHAPE_OVAL)
    pad.SetSize(P(1.7, 1.7)); pad.SetDrillSize(P(1.0, 1.0))
    pad.SetLayerSet(pad.PTHMask()); pad.SetPos0(P(x, y)); pad.SetPosition(P(x, y))
    if nm in PARTS.HNET: pad.SetNet(net(PARTS.HNET[nm]))
    hdr.Add(pad)
for fx, fy in [(-13.97, 0), (38.1, 5.08), (-12.7, 48.26), (38.1, 33.02)]:
    pad = pcbnew.PAD(hdr); pad.SetAttribute(pcbnew.PAD_ATTRIB_NPTH); pad.SetShape(pcbnew.PAD_SHAPE_CIRCLE)
    pad.SetSize(P(3.2, 3.2)); pad.SetDrillSize(P(3.2, 3.2)); pad.SetLayerSet(pad.UnplatedHoleMask())
    pad.SetPos0(P(*uno(fx, fy))); pad.SetPosition(P(*uno(fx, fy))); hdr.Add(pad)

# ---- parts --------------------------------------------------------------------------------------------------------------
fps = {}
for p in PARTS.parts(VARIANT):
    fp = pcbnew.FootprintLoad(os.path.join(LIB, p['fp'][0] + '.pretty'), p['fp'][1])
    fp.SetReference(p['ref']); fp.SetValue(p['value'])
    fp.SetPosition(P(p['x'], p['y'])); fp.SetOrientationDegrees(p['rot'])
    attrs = pcbnew.FP_SMD if p['fp'][1] != 'CP_Radial_D12.5mm_P5.00mm' else pcbnew.FP_THROUGH_HOLE
    if not p['assemble'] or p['value'] in ('JP', 'TP'): attrs |= pcbnew.FP_EXCLUDE_FROM_POS_FILES
    if p['value'] in ('JP', 'TP'): attrs |= pcbnew.FP_EXCLUDE_FROM_BOM
    if p['value'] == 'TP': fp.Reference().SetVisible(False)
    fp.SetAttributes(attrs)
    board.Add(fp)
    for pad in fp.Pads():
        n = p['nets'].get(pad.GetNumber())
        if n: pad.SetNet(net(n))
        if n == 'GND' and pad.GetAttribute() == pcbnew.PAD_ATTRIB_SMD:
            pad.SetZoneConnection(pcbnew.ZONE_CONNECTION_FULL)     # module / SMA grounds solid into the pour
    fp.Value().SetVisible(False)
    fp.Reference().SetTextSize(P(0.8, 0.8)); fp.Reference().SetTextThickness(MM(0.15))
    fps[p['ref']] = fp

def padpos(ref, net_name):
    for pad in fps[ref].Pads():
        if pad.GetNetname() == net_name: return TOMM(pad.GetPosition().x), TOMM(pad.GetPosition().y)
    raise KeyError(ref + ' ' + net_name)

# ---- fixed copper: the RF line, its via fence, the bias-T stub ---------------------------------------------------------
def track(a, b, w, netname, layer=pcbnew.F_Cu):
    t = pcbnew.PCB_TRACK(board); t.SetStart(P(*a)); t.SetEnd(P(*b)); t.SetWidth(MM(w)); t.SetLayer(layer)
    t.SetNet(net(netname)); board.Add(t)
def via(x, y, netname='GND'):
    v = pcbnew.PCB_VIA(board); v.SetPosition(P(x, y)); v.SetWidth(MM(0.6)); v.SetDrill(MM(0.3)); v.SetNet(net(netname))
    board.Add(v)

sx, sy = padpos('J2', 'RF')
ux, uy = padpos('U3', 'RF')
assert abs(sy - uy) < 0.01, 'RF line must be straight'
neck_x = ux - 1.85                       # 1.4 mm line up to here, then 0.6 mm into the 0.8 mm module pad
track((sx, sy), (neck_x, sy), RF_W, 'RF')
track((neck_x, sy), (ux, uy), RF_NECK, 'RF')
lx, ly = padpos('L1', 'RF')
track((lx, sy), (lx, ly), 0.4, 'RF')     # stub to the bias-T inductor (passes no RF when JP2 is open: 27 nH)
fence = []
for k in range(7):
    x = 101.2 + k * 1.0
    if abs(x - lx) < 0.9: continue
    for side in (-1, 1):
        y = sy + side * 1.45
        if side * (ly - sy) > 0 and abs(x - lx) < 1.2: continue
        via(x, y); fence.append((x, y))

# ---- silkscreen ---------------------------------------------------------------------------------------------------------
def silk(s, x, y, size=0.8, layer=pcbnew.F_SilkS, rot=0, bold=False):
    t = pcbnew.PCB_TEXT(board); t.SetText(s); t.SetPosition(P(x, y)); t.SetLayer(layer)
    t.SetTextSize(P(size, size)); t.SetTextThickness(MM(size * (0.2 if bold else 0.15))); t.SetTextAngleDegrees(rot)
    if layer == pcbnew.B_SilkS: t.SetMirrored(True)
    board.Add(t)

MOD = 'MAX-M10S' if VARIANT == 'max' else 'NEO-M9N'
silk('MDEV GPS HAT V2', 152.0, 124.0, 1.1, bold=True)
silk(MOD + '  Uno R4 WiFi', 152.0, 126.0, 0.8)
silk('ANT', 102.0, 117.4 if VARIANT == 'max' else 132.6, 0.9, bold=True)
jx, jy = TOMM(fps['JP2'].GetPosition().x), TOMM(fps['JP2'].GetPosition().y)
silk('JP2 closed = active ant 3V3', 111.0, 140.6 if VARIANT == 'max' else 106.0)
silk('PWR', 162.6, 131.0); silk('PPS', 162.6, 135.0)
for ref, lab in (('TP1', 'RST'), ('TP2', 'SB'), ('TP3', 'GND')):
    x, y = TOMM(fps[ref].GetPosition().x), TOMM(fps[ref].GetPosition().y)
    silk(lab, x, y + 1.5)
silk('D0', 163.5, 104.6); silk('D1', 161.0, 104.6); silk('D2', 158.4, 104.6)
silk('5V', 138.1, 148.4); silk('GND', 141.9, 148.4)
silk('A0', 150.8, 148.4); silk('A1', 153.3, 148.4); silk('A2', 155.9, 148.4)
bx, by = TOMM(fps['BT1'].GetPosition().x), TOMM(fps['BT1'].GetPosition().y)
silk('opt. supercap', bx + 2.5, by - 7.3)
silk('GPS hat V2 (%s)  2026-12' % MOD, 140.0, 128.0, 1.0, pcbnew.B_SilkS)
silk('gps_bridge.ino 0.1.14+', 140.0, 130.0, 0.8, pcbnew.B_SilkS)

# ---- reference labels: first free spot above / below / left / right of each part (else hidden) ----------------------
from shapely.geometry import box as sbox
blocked = []
for fp in board.GetFootprints():
    for pad in fp.Pads():
        bb = pad.GetBoundingBox(); blocked.append(sbox(TOMM(bb.GetLeft()) - 0.2, TOMM(bb.GetTop()) - 0.2,
                                                      TOMM(bb.GetRight()) + 0.2, TOMM(bb.GetBottom()) + 0.2))
for d in board.GetDrawings():
    if d.GetLayer() == pcbnew.F_SilkS:
        bb = d.GetBoundingBox(); blocked.append(sbox(TOMM(bb.GetLeft()), TOMM(bb.GetTop()), TOMM(bb.GetRight()), TOMM(bb.GetBottom())))
for t in board.GetTracks():
    if t.GetClass() == 'PCB_VIA':
        bb = t.GetBoundingBox(); blocked.append(sbox(TOMM(bb.GetLeft()), TOMM(bb.GetTop()), TOMM(bb.GetRight()), TOMM(bb.GetBottom())))
crt = {}
for fp in board.GetFootprints():
    if fp.GetReference() == 'A1': continue
    c = fp.GetCourtyard(pcbnew.F_CrtYd)
    if c.OutlineCount():
        bb = c.BBox(); crt[fp.GetReference()] = sbox(TOMM(bb.GetLeft()), TOMM(bb.GetTop()), TOMM(bb.GetRight()), TOMM(bb.GetBottom()))
for d in board.GetFootprints():          # silk lines of footprints
    for it in d.GraphicalItems():
        if it.GetLayer() == pcbnew.F_SilkS and it.GetClass() != 'PCB_FP_TEXT' and it.GetClass() != 'FP_TEXT':
            bb = it.GetBoundingBox(); blocked.append(sbox(TOMM(bb.GetLeft()) - 0.1, TOMM(bb.GetTop()) - 0.1, TOMM(bb.GetRight()) + 0.1, TOMM(bb.GetBottom()) + 0.1))
inside = sbox(100.5, 100.5, 168.0, 152.8)
for fp in sorted(board.GetFootprints(), key=lambda f: f.GetReference()):
    ref = fp.GetReference()
    if ref == 'A1' or ref not in crt: continue
    c = crt[ref]; cx, cy = (c.bounds[0] + c.bounds[2]) / 2, (c.bounds[1] + c.bounds[3]) / 2
    w, h = 0.85 * len(ref) * 0.8 + 0.4, 1.3
    for x, y, rot in ((cx, c.bounds[1] - 1.1, 0), (cx, c.bounds[3] + 1.1, 0), (c.bounds[0] - w / 2 - 0.1, cy, 0),
                      (c.bounds[2] + w / 2 + 0.1, cy, 0), (c.bounds[0] - 0.6, cy, 90), (c.bounds[2] + 0.6, cy, 90)):
        r = sbox(x - w / 2, y - h / 2, x + w / 2, y + h / 2) if rot == 0 else sbox(x - h / 2, y - w / 2, x + h / 2, y + w / 2)
        if inside.contains(r) and not any(r.intersects(o) for o in blocked) and \
           not any(r.intersects(o) for k, o in crt.items() if k != ref and k != 'BT1'):
            fp.Reference().SetPosition(P(x, y)); fp.Reference().SetTextAngleDegrees(rot); blocked.append(r); break
    else:
        fp.Reference().SetVisible(False); print('   no room for label', ref)

board.BuildListOfNets()
pcbnew.SaveBoard(os.path.join(HERE, NAME + '_unrouted.kicad_pcb'), board)

# ---- rules for the router -----------------------------------------------------------------------------------------------
def bbox(ref, grow):
    bb = fps[ref].GetCourtyard(pcbnew.F_CrtYd).BBox()
    return [TOMM(bb.GetLeft()) - grow, TOMM(bb.GetTop()) - grow, TOMM(bb.GetRight()) + grow, TOMM(bb.GetBottom()) + grow]
u3 = bbox('U3', 0.0)
cx = TOMM(fps['U3'].GetPosition().x)
inner = min(abs(TOMM(p.GetPosition().x) - cx) for p in fps['U3'].Pads()) - 0.9 - 0.1    # pad inner ends
u3[0], u3[2] = cx - inner, cx + inner
rules = {
    'variant': VARIANT,
    'skip_nets': ['GND', 'RF'],          # GND = pours + stitching vias; RF = drawn above
    'width': {'+5V': 0.5, '3V3_GPS': 0.5, 'V_BCKP': 0.4, 'BCK_A': 0.4},
    # (x0, y0, x1, y1, layers, nets allowed inside): no tracks under the module (solid ground under it, u-blox),
    # nothing but the bias-T near the RF line
    'keepouts': [
        u3[:2] + u3[2:] + [[0, 1], []],
        [100.0, sy - 2.2, ux - 1.0, sy + 2.2, [0, 1], ['BIAS_L']],
    ],
    'fence': fence,
    'nostitch': [bbox('U3', 0.3)],      # no vias under the module (u-blox: keep the area under it plain)
}
json.dump(rules, open(os.path.join(HERE, NAME + '_rules.json'), 'w'), indent=1)
open(os.path.join(HERE, NAME + '.kicad_dru'), 'w').write('''(version 1)
# J2 is an edge-mount SMA: its pads end at the board edge on purpose
(rule "SMA at the board edge"
  (condition "A.intersectsCourtyard('J2')")
  (constraint edge_clearance (min 0mm))
  (severity ignore))
''')
print('saved', NAME, 'nets:', sorted(nets))
