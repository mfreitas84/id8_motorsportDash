#!/usr/bin/env python3
"""Fabrication + assembly outputs and previews for a routed V2 board.

  python3 make_outputs.py max     (or neo)  ->  fab_<variant>/
      gps_hat_v2_<v>_gerbers.zip   Gerbers + Excellon drill: the board
      gps_hat_v2_<v>_bom.csv       JLCPCB BOM (Comment, Designator, Footprint, LCSC Part #) for the parts they solder
      gps_hat_v2_<v>_cpl.csv       JLCPCB CPL (Designator, Mid X, Mid Y, Layer, Rotation), origin = board bottom-left
      parts_list_<v>.csv           every part incl. the hand-soldered ones (headers, supercap), with maker part numbers
    gps_hat_v2_<v>_print_1to1.pdf, preview_<v>_top.png / _bottom.png, drc_<v>.txt
Needs KiCad 7 (kicad-cli, pcbnew) and node + playwright for the PNGs."""
import os, sys, subprocess, zipfile, shutil, tempfile, re, csv
import pcbnew
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
import parts as PARTS

HERE = os.path.dirname(os.path.abspath(__file__))
V = (sys.argv[1] if len(sys.argv) > 1 else 'max').lower()
NAME = 'gps_hat_v2_' + V
PCB = os.path.join(HERE, NAME + '.kicad_pcb')
FAB = os.path.join(HERE, 'fab_' + V)
T = pcbnew.ToMM
def run(*a): subprocess.run(a, check=True, stdout=subprocess.DEVNULL)

b = pcbnew.LoadBoard(PCB)
pcbnew.WriteDRCReport(b, os.path.join(HERE, 'drc_%s.txt' % V), pcbnew.EDA_UNITS_MILLIMETRES, True)

shutil.rmtree(FAB, ignore_errors=True); os.makedirs(FAB)
g = os.path.join(FAB, 'gerber'); os.makedirs(g)
run('kicad-cli', 'pcb', 'export', 'gerbers', '-o', g + '/', '-l',
    'F.Cu,B.Cu,F.Paste,B.Paste,F.Silkscreen,B.Silkscreen,F.Mask,B.Mask,Edge.Cuts', '--subtract-soldermask', PCB)
run('kicad-cli', 'pcb', 'export', 'drill', '-o', g + '/', '--format', 'excellon', '--excellon-separate-th',
    '--generate-map', '--map-format', 'gerberx2', PCB)
with zipfile.ZipFile(os.path.join(FAB, NAME + '_gerbers.zip'), 'w', zipfile.ZIP_DEFLATED) as z:
    for f in sorted(os.listdir(g)): z.write(os.path.join(g, f), f)
shutil.rmtree(g)

# ---- BOM / CPL ----------------------------------------------------------------------------------------------------------
plist = {p['ref']: p for p in PARTS.parts(V)}
def info(p):
    key = p['value']
    return PARTS.BOMINFO[key]
groups = {}
for ref, p in plist.items():
    if not p['assemble'] or p['value'] in ('JP', 'TP'): continue
    val, mpn, lcsc, desc = info(p)
    groups.setdefault((val, p['fp'][1], lcsc), []).append(ref)
nat = lambda r: (re.sub(r'\d', '', r), int(re.sub(r'\D', '', r) or 0))
with open(os.path.join(FAB, NAME + '_bom.csv'), 'w', newline='') as f:
    w = csv.writer(f); w.writerow(['Comment', 'Designator', 'Footprint', 'LCSC Part #'])
    for (val, fpn, lcsc), refs in sorted(groups.items(), key=lambda kv: nat(sorted(kv[1], key=nat)[0])):
        w.writerow([val, ','.join(sorted(refs, key=nat)), fpn, lcsc])
X0, YB = 100.0, 100.0 + 53.34
with open(os.path.join(FAB, NAME + '_cpl.csv'), 'w', newline='') as f:
    w = csv.writer(f); w.writerow(['Designator', 'Mid X', 'Mid Y', 'Layer', 'Rotation'])
    for fp in sorted(b.GetFootprints(), key=lambda f: nat(f.GetReference())):
        ref = fp.GetReference()
        if ref not in plist or fp.GetAttributes() & pcbnew.FP_EXCLUDE_FROM_POS_FILES: continue
        w.writerow([ref, '%.3fmm' % (T(fp.GetPosition().x) - X0), '%.3fmm' % (YB - T(fp.GetPosition().y)), 'Top',
                    '%g' % (fp.GetOrientationDegrees() % 360)])
with open(os.path.join(FAB, 'parts_list_%s.csv' % V), 'w', newline='') as f:
    w = csv.writer(f); w.writerow(['Ref', 'Value', 'Maker part', 'LCSC', 'Footprint', 'Who solders', 'Notes'])
    for ref in sorted(plist, key=nat):
        p = plist[ref]; val, mpn, lcsc, desc = info(p)
        if p['value'] in ('JP', 'TP'): who = '-'
        else: who = 'board house' if p['assemble'] else 'you (through-hole)'
        w.writerow([ref, val, mpn, lcsc, p['fp'][1], who, desc])
    w.writerow(['-', '2 x 8-pin + 6-pin + 10-pin stacking headers', 'Arduino Uno R3 stacking header set', '',
                'through-hole', 'you (through-hole)', 'or plain male headers if nothing stacks on top'])

run('kicad-cli', 'pcb', 'export', 'pdf', '-o', os.path.join(HERE, NAME + '_print_1to1.pdf'), '-l',
    'F.Cu,F.Silkscreen,Edge.Cuts', '--ibt', PCB)

# ---- previews (as rev A): each layer black on white, recoloured and stacked ------------------------------------------
tmp = tempfile.mkdtemp()
def export(name, mirror):
    out = os.path.join(tmp, name.replace('.', '_') + ('_m' if mirror else '') + '.svg')
    args = ['kicad-cli', 'pcb', 'export', 'svg', '--black-and-white', '--exclude-drawing-sheet', '--page-size-mode', '2',
            '-l', name, '-o', out, PCB]
    if mirror: args.insert(4, '-m')
    run(*args); return out
def origin(mirror):
    s = open(export('Edge.Cuts', mirror)).read()
    nums = [(float(a), float(c)) for a, c in re.findall(r'[ML]\s*([0-9.]+)[ ,]+([0-9.]+)', s)]
    return min(x for x, _ in nums), min(y for _, y in nums)
def layer(name, mirror, org):
    out = export(name, mirror); s = open(out).read()
    vb = 'viewBox="%.3f %.3f 69.8 54.6"' % (org[0] - 0.6, org[1] - 0.6)
    s = re.sub(r'width="[0-9.]+mm" height="[0-9.]+mm" viewBox="[^"]+"', 'width="1396" height="1092" ' + vb, s)
    open(out, 'w').write(s); return out
def holes(mirror):
    c = []
    for fp in b.GetFootprints():
        for p in fp.Pads():
            d = T(p.GetDrillSize().x)
            if d > 0: c.append((T(p.GetPosition().x), T(p.GetPosition().y), d / 2))
    for t in b.GetTracks():
        if t.GetClass() == 'PCB_VIA': c.append((T(t.GetPosition().x), T(t.GetPosition().y), T(t.GetDrill()) / 2))
    x0 = 99.4
    circ = ''.join('<circle cx="%.3f" cy="%.3f" r="%.3f" fill="#151515"/>' % ((2 * x0 + 69.8 - x) if mirror else x, y, r)
                   for x, y, r in c)
    return ('<svg style="position:absolute;left:0;top:0" width="1396" height="1092" viewBox="99.4 99.4 69.8 54.6">'
            + circ + '</svg>')
def page(side):
    m = side == 'bottom'; pre = 'B.' if m else 'F.'
    org = origin(m)
    cu, mask, silk, edge = (layer(pre + 'Cu', m, org), layer(pre + 'Mask', m, org), layer(pre + 'Silkscreen', m, org),
                            layer('Edge.Cuts', m, org))
    f = lambda col: ('<svg width="0" height="0" style="position:absolute"><filter id="t%s"><feColorMatrix type="matrix" '
                     'values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  -0.33 -0.33 -0.33 0 1"/><feComposite in2="SourceGraphic" '
                     'operator="in"/><feFlood flood-color="%s"/><feComposite in2="SourceAlpha" operator="in"/></filter></svg>') % (col[1:], col)
    img = lambda src, col: '<img src="file://%s" style="position:absolute;left:0;top:0;width:1396px;filter:url(#t%s)">' % (src, col[1:])
    html = ('<html><body style="margin:0;background:#ffffff"><div style="position:relative;width:1396px;height:1092px">'
            + f('#1e6b34') + f('#2f8f48') + f('#d9b45a') + f('#f4f4f4')
            + img(edge, '#1e6b34') + img(cu, '#2f8f48') + img(mask, '#d9b45a') + img(silk, '#f4f4f4')
            + holes(m) + '</div></body></html>')
    hp = os.path.join(tmp, side + '.html'); open(hp, 'w').write(html); return hp
js = os.path.join(tmp, 'shot.js')
open(js, 'w').write("""const { chromium } = require('playwright');
(async () => { const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1396, height: 1092 }, deviceScaleFactor: 1 });
 await p.goto('file://' + process.argv[2]); await p.waitForTimeout(400); await p.screenshot({ path: process.argv[3] }); await b.close(); })();""")
for side in ('top', 'bottom'):
    subprocess.run(['node', js, page(side), os.path.join(HERE, 'preview_%s_%s.png' % (V, side))], check=True)
print('done:', sorted(os.listdir(FAB)))
