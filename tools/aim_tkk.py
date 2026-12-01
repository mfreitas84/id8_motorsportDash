"""aim_tkk.py - read AiM track files (.tkk, or a .ztracks zip of them) and write Track Dash's built-in track
corrections, tools/trackdb_overrides.json, which tools/trackdb_import.js applies.

    python tools/aim_tkk.py <Tracks-DB.ztracks | folder of .tkk>            list the tracks
    python tools/aim_tkk.py <Tracks-DB.ztracks> --overrides                 write tools/trackdb_overrides.json

.tkk format (as read from the owner's Portugal DB, 2026-12-01): tagged chunks "<h" + tag(4) + u32 length + u8 + ">",
data, then "<" + tag + 2 bytes + ">". Chunks used:
  Ptkk  track name (from byte 4, NUL-terminated, UTF-8)      Vnfo  layout name (first 32 bytes)
  pts   the outline: 12 bytes a point, int32 lat * 1e7, int32 lon * 1e7, int32 altitude mm; closed, in driving
        order, starting on the main straight (most likely AiM's start / finish: not surveyed by us)
  ipl   gates: 16 bytes, u32 id, int32 lat, lon (1e7), 0; pairs (1-2, 3-4, 5-6). On Estoril / Portimao they lie
        15-26 m off the racing line, along "ppi" (a path ~20 points): pit-lane gates, not sectors.
  plus  XML (city, address, url)
Corrections (owner's decision 2026-12-01): Portimao takes AiM's "AIA Car" section where it leaves the built-in
(which was the bike layout); Estoril and Portimao take their start / finish from AiM's first point.
"""
import json, math, os, struct, sys, zipfile, io

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, 'trackdb_overrides.json')


def chunks(b):
    out, i = {}, 0
    while i < len(b):
        if b[i:i + 2] != b'<h':
            i += 1
            continue
        tag = b[i + 2:i + 6].decode('latin1').strip('\0 ')
        ln = struct.unpack_from('<I', b, i + 6)[0]
        d0 = i + 12
        out.setdefault(tag, b[d0:d0 + ln])
        i = d0 if b[d0:d0 + 2] == b'<h' else d0 + ln          # (nested chunks: look inside)
        if b[i:i + 1] == b'<' and b[i + 1:i + 5].decode('latin1').strip('\0 ') == tag:
            i += 8
    return out


def read(b, name=''):
    c = chunks(b)
    p = c.get('pts', b'')
    pts = [[struct.unpack_from('<i', p, i)[0] / 1e7, struct.unpack_from('<i', p, i + 4)[0] / 1e7] for i in range(0, len(p), 12)]
    return {'file': name, 'name': c.get('Ptkk', b'')[4:].split(b'\0')[0].decode('utf8', 'replace'),
            'layout': c.get('Vnfo', b'')[:32].split(b'\0')[0].decode('utf8', 'replace'), 'pts': pts}


def load(src):
    if os.path.isdir(src):
        return [read(open(os.path.join(src, f), 'rb').read(), f) for f in sorted(os.listdir(src)) if f.endswith('.tkk')]
    z = zipfile.ZipFile(src)
    return [read(z.read(n), n) for n in z.namelist() if n.endswith('.tkk')]


def dist(a, b):
    R = 6371008.8
    p1, p2, dl = math.radians(a[0]), math.radians(b[0]), math.radians(b[1] - a[1])
    return 2 * R * math.asin(min(1, math.sqrt(math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2)))


def off_line(line, p):
    """Distance in m from p to the closed polyline."""
    o = line[0]; k = math.cos(math.radians(o[0]))
    xy = lambda q: ((q[1] - o[1]) * 111320 * k, (q[0] - o[0]) * 110540)
    P = [xy(q) for q in line]; x, y = xy(p); best = 1e18
    for i in range(len(P)):
        a, b = P[i], P[(i + 1) % len(P)]; dx, dy = b[0] - a[0], b[1] - a[1]; L2 = dx * dx + dy * dy or 1e-9
        t = max(0, min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / L2))
        best = min(best, math.hypot(x - a[0] - t * dx, y - a[1] - t * dy))
    return best


def overrides(tracks, builtin):
    by = {t['layout']: t for t in tracks}
    out = {}
    # Portimao: the AiM car layout's points where it leaves the built-in line (> 10 m), one shared point each side
    car, line = by['AIA Car'], builtin['portimao']['line']
    off = [off_line(line, p) for p in car['pts']]
    idx = [i for i, d in enumerate(off) if d > 10]
    if not idx:      # trackdb.js already has the car section (made from the overrides): keep what is written
        raise SystemExit('the built-in Portimao already follows the car layout: keeping ' + os.path.relpath(OUT))
    i0, i1 = min(idx) - 1, max(idx) + 1
    out['portimao'] = {
        'layout': 'GP (car)',
        'splice': [[round(a, 7), round(b, 7)] for a, b in car['pts'][i0:i1 + 1]],
        'splice_source': 'AiM Tracks-DB-PT "AIA Car", points %d-%d (the built-in was the bike layout there)' % (i0, i1),
        'sf_point': [round(x, 7) for x in car['pts'][0]],
        'sf_source': 'AiM Tracks-DB-PT "AIA Car" first point (not surveyed)',
        'notes': 'Car layout (AiM AIA Car section spliced in). Start / finish from AiM; set it at the track to be sure.',
    }
    est = by['Estoril']
    out['estoril'] = {
        'sf_point': [round(x, 7) for x in est['pts'][0]],
        'sf_source': 'AiM Tracks-DB-PT "Estoril" first point (not surveyed)',
        'notes': 'Start / finish from AiM (on the main straight); set it at the track to be sure.',
    }
    return out


if __name__ == '__main__':
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    tracks = load(sys.argv[1])
    if '--overrides' not in sys.argv:
        for t in tracks:
            print('%-40s %-14s %4d points' % (t['name'][:40], t['layout'], len(t['pts'])))
        raise SystemExit(0)
    import subprocess
    js = subprocess.check_output(['node', '-e', "process.stdout.write(JSON.stringify(require(process.argv[1]).tracks))",
                                  os.path.join(HERE, '..', 'apps', 'mdev_trackdash', 'trackdb.js')])
    builtin = {t['id']: t for t in json.loads(js)}
    json.dump(overrides(tracks, builtin), open(OUT, 'w', encoding='utf-8', newline='\n'), indent=1)
    print('wrote', os.path.relpath(OUT))
