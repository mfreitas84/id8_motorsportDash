#!/usr/bin/env python3
"""Fabrication outputs + previews for the routed board (gps_hat.kicad_pcb):
  fab/gps_hat_gerbers.zip  (Gerbers + Excellon drill, what the board house wants)
  gps_hat_print_1to1.pdf   (top copper + silk + outline at 1:1, to test-fit parts on paper)
  preview_top.png / preview_bottom.png (soldermask look)
  drc.txt                  (KiCad's DRC report)
Run after build_pcb.py and route_pcb.py. Needs KiCad 7 (kicad-cli, pcbnew) and node + playwright for the PNGs."""
import os, subprocess, zipfile, shutil, tempfile, re
import pcbnew

HERE = os.path.dirname(os.path.abspath(__file__))
PCB = os.path.join(HERE, 'gps_hat.kicad_pcb')
FAB = os.path.join(HERE, 'fab')
def run(*a): subprocess.run(a, check=True, stdout=subprocess.DEVNULL)

# DRC
b = pcbnew.LoadBoard(PCB)
pcbnew.WriteDRCReport(b, os.path.join(HERE, 'drc.txt'), pcbnew.EDA_UNITS_MILLIMETRES, True)

# Gerbers + drill
shutil.rmtree(FAB, ignore_errors=True); os.makedirs(FAB)
g = os.path.join(FAB, 'gerber'); os.makedirs(g)
run('kicad-cli', 'pcb', 'export', 'gerbers', '-o', g + '/', '-l',
    'F.Cu,B.Cu,F.Paste,B.Paste,F.Silkscreen,B.Silkscreen,F.Mask,B.Mask,Edge.Cuts', '--subtract-soldermask', PCB)
run('kicad-cli', 'pcb', 'export', 'drill', '-o', g + '/', '--format', 'excellon', '--excellon-separate-th',
    '--generate-map', '--map-format', 'gerberx2', PCB)
with zipfile.ZipFile(os.path.join(FAB, 'gps_hat_gerbers.zip'), 'w', zipfile.ZIP_DEFLATED) as z:
    for f in sorted(os.listdir(g)): z.write(os.path.join(g, f), f)

# 1:1 print
run('kicad-cli', 'pcb', 'export', 'pdf', '-o', os.path.join(HERE, 'gps_hat_print_1to1.pdf'), '-l',
    'F.Cu,F.Silkscreen,Edge.Cuts', '--ibt', PCB)

# previews: each layer black on white, recoloured and stacked
tmp = tempfile.mkdtemp()
def export(name, mirror):
    out = os.path.join(tmp, name.replace('.', '_') + ('_m' if mirror else '') + '.svg')
    args = ['kicad-cli', 'pcb', 'export', 'svg', '--black-and-white', '--exclude-drawing-sheet', '--page-size-mode', '2',
            '-l', name, '-o', out, PCB]
    if mirror: args.insert(4, '-m')
    run(*args)
    return out

def origin(mirror):
    """Where the board's outline starts in KiCad's SVG (it shifts the plot by ~0.25 mm, mirrored ones more)."""
    s = open(export('Edge.Cuts', mirror)).read()
    nums = [(float(a), float(b)) for a, b in re.findall(r'[ML]\s*([0-9.]+)[ ,]+([0-9.]+)', s)]
    return min(x for x, _ in nums), min(y for _, y in nums)

def layer(name, mirror, org):
    out = export(name, mirror)
    s = open(out).read()
    vb = 'viewBox="%.3f %.3f 69.8 54.6"' % (org[0] - 0.6, org[1] - 0.6)
    s = re.sub(r'width="[0-9.]+mm" height="[0-9.]+mm" viewBox="[^"]+"', 'width="1396" height="1092" ' + vb, s)
    open(out, 'w').write(s); return out

def holes(mirror):
    """Drill holes as dark circles (the layer exports do not show them)."""
    c = []
    for fp in b.GetFootprints():
        for p in fp.Pads():
            d = pcbnew.ToMM(p.GetDrillSize().x)
            if d > 0: c.append((pcbnew.ToMM(p.GetPosition().x), pcbnew.ToMM(p.GetPosition().y), d / 2))
    for t in b.GetTracks():
        if t.GetClass() == 'PCB_VIA': c.append((pcbnew.ToMM(t.GetPosition().x), pcbnew.ToMM(t.GetPosition().y), 0.2))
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
    # black -> colour, white -> transparent
    f = lambda col: ('<svg width="0" height="0" style="position:absolute"><filter id="t%s"><feColorMatrix type="matrix" '
                     'values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  -0.33 -0.33 -0.33 0 1"/><feComposite in2="SourceGraphic" '
                     'operator="in"/><feFlood flood-color="%s"/><feComposite in2="SourceAlpha" operator="in"/></filter></svg>') % (col[1:], col)
    img = lambda src, col: '<img src="file://%s" style="position:absolute;left:0;top:0;width:1396px;filter:url(#t%s)">' % (src, col[1:])
    html = ('<html><body style="margin:0;background:#ffffff"><div style="position:relative;width:1396px;height:1092px">'
            + f('#1e6b34') + f('#2f8f48') + f('#d9b45a') + f('#f4f4f4') + f('#0b0b0b')
            + img(edge, '#1e6b34') + img(cu, '#2f8f48') + img(mask, '#d9b45a') + img(silk, '#f4f4f4')
            + holes(m) + '</div></body></html>')
    hp = os.path.join(tmp, side + '.html'); open(hp, 'w').write(html)
    return hp

js = os.path.join(tmp, 'shot.js')
open(js, 'w').write("""const { chromium } = require('playwright');
(async () => { const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1396, height: 1092 }, deviceScaleFactor: 1 });
 await p.goto('file://' + process.argv[2]); await p.waitForTimeout(400); await p.screenshot({ path: process.argv[3] }); await b.close(); })();""")
for side in ('top', 'bottom'):
    subprocess.run(['node', js, page(side), os.path.join(HERE, 'preview_%s.png' % side)], check=True)
print('done:', os.listdir(FAB))
