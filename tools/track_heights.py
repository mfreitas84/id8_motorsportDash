#!/usr/bin/env python3
"""
track_heights.py - real ground heights for Track Dash's built-in tracks (1.0.19, owner: "the most real and accurate").

Each point of a built-in track's line (apps/mdev_trackdash/trackdb.js) gets the height of the best open terrain model
for its country, read from the source itself (no keys, no accounts):

  es  Spain        IGN MDT05, 5 m ground model from LiDAR (PNOA). WCS servicios.idee.es, coverage Elevacion4258_5.
  de  Rheinland-   LVermGeo RLP DGM1, 1 m ground model from LiDAR. GeoTIFF tiles from geobasis-rlp.de
      Pfalz        (Datenlizenz Deutschland - Namensnennung - 2.0).
  pt  Portugal     DGT LiDAR 2024 MDT 2 m ground model (CC BY 4.0). Downloads need a DGT account (cdd.dgterritorio
                   .gov.pt, collection MDT-2m): put the GeoTIFF tiles in --dgt DIR (default <cache>/dgt). The tiles a
                   track needs are listed by `--dgt-list` (the tile search is public). No tiles there = Copernicus.
  *   anywhere     Copernicus GLO-30, 30 m SURFACE model (TanDEM-X; includes trees / buildings), COG on AWS
                   (copernicus-dem-30m). Used where no open ground model is reachable.

Heights are metres above sea level of each country's own datum (a few tenths of a metre apart; the 3D view only shows
differences along one track). Bilinear between grid cells, then a light smoothing along the line (+-2 points for the
5 m / 1 m models; the 30 m one is smooth already). Written to apps/mdev_trackdash/track_heights.js (a .js: build.py
packages only .js), keyed by track id with the line's point count (a changed line = not used).

  python3 -m venv /tmp/v && /tmp/v/bin/pip install rasterio
  /tmp/v/bin/python tools/track_heights.py [--cache DIR] [--only id,id] [--dgt DIR] [--dgt-list]

Needs network to those hosts; downloads cached in --cache (default ./.dem_cache, not in git).
"""
import argparse, json, math, os, re, subprocess, sys, urllib.request
import numpy as np
import rasterio
from rasterio.warp import transform

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APP = os.path.join(ROOT, 'apps', 'mdev_trackdash')

# which source per track (country): checked by hand against the track's position
SOURCE = {
    'jerez': 'ign', 'jarama': 'ign',
    'nurburgring_nordschleife': 'rlp',
    'estoril': 'dgt', 'portimao': 'dgt',     # falls back to cop30 without the DGT tiles
}
LABEL = {
    'ign': 'IGN MDT05 (5 m LiDAR ground model)',
    'rlp': 'LVermGeo RLP DGM1 (1 m LiDAR ground model)',
    'cop30': 'Copernicus GLO-30 (30 m surface model)',
    'dgt': 'DGT LiDAR 2024 MDT (2 m ground model)',
}
DGT_SEARCH = 'https://cdd.dgterritorio.gov.pt/dgt-be/v1/search'
CA = '/root/.ccr/ca-bundle.crt'
if os.path.exists(CA):
    os.environ.setdefault('CURL_CA_BUNDLE', CA)
    os.environ.setdefault('SSL_CERT_FILE', CA)


def tracks():
    js = "const t=require(%r).tracks;console.log(JSON.stringify(t.map(x=>({id:x.id,name:x.name,type:x.type,line:x.line}))))" % os.path.join(APP, 'trackdb.js')
    return json.loads(subprocess.check_output(['node', '-e', js]))


def fetch(url, path):
    if os.path.exists(path) and os.path.getsize(path) > 0:
        return path
    req = urllib.request.Request(url, headers={'User-Agent': 'track-heights'})
    with urllib.request.urlopen(req, timeout=120) as r, open(path + '.part', 'wb') as f:
        f.write(r.read())
    os.replace(path + '.part', path)
    return path


def bilinear(ds, band, xs, ys):
    """Heights at map coordinates (the raster's CRS), bilinear; NaN outside / nodata."""
    inv = ~ds.transform
    out = []
    nod = ds.nodata
    for x, y in zip(xs, ys):
        c, r = inv * (x, y)
        c -= 0.5; r -= 0.5
        c0, r0 = int(math.floor(c)), int(math.floor(r))
        if c0 < 0 or r0 < 0 or c0 + 1 >= band.shape[1] or r0 + 1 >= band.shape[0]:
            out.append(float('nan')); continue
        fc, fr = c - c0, r - r0
        q = band[r0:r0 + 2, c0:c0 + 2].astype(float)
        if nod is not None and np.any(q == nod):
            out.append(float('nan')); continue
        out.append(q[0, 0] * (1 - fc) * (1 - fr) + q[0, 1] * fc * (1 - fr) + q[1, 0] * (1 - fc) * fr + q[1, 1] * fc * fr)
    return out


def ign(t, cache):
    la = [p[0] for p in t['line']]; lo = [p[1] for p in t['line']]
    pad = 0.002
    url = ('https://servicios.idee.es/wcs-inspire/mdt?SERVICE=WCS&VERSION=2.0.1&REQUEST=GetCoverage&COVERAGEID=Elevacion4258_5'
           '&SUBSET=Lat(%.5f,%.5f)&SUBSET=Long(%.5f,%.5f)&FORMAT=image/tiff' % (min(la) - pad, max(la) + pad, min(lo) - pad, max(lo) + pad))
    path = fetch(url, os.path.join(cache, 'ign_' + t['id'] + '.tif'))
    with rasterio.open(path) as ds:
        return bilinear(ds, ds.read(1), lo, la)


def rlp(t, cache):
    # 1 km tiles in ETRS89 / UTM 32 (EPSG:25832), named dgm1_32_<E km>_<N km>_1_rp_<year>.tif; the list per district
    # (Landkreis Ahrweiler 07131, Vulkaneifel 07233) comes from the state's meta4 files
    xs, ys = transform('EPSG:4326', 'EPSG:25832', [p[1] for p in t['line']], [p[0] for p in t['line']])
    urls = {}
    for kreis in ('07131', '07233'):
        m = fetch('https://geobasis-rlp.de/data/dgm1/current/meta4/dgm1_tif_%s.meta4' % kreis, os.path.join(cache, 'rlp_%s.meta4' % kreis))
        for u in re.findall(r'<url>([^<]+)</url>', open(m, encoding='utf8').read()):
            k = re.search(r'dgm1_32_(\d+)_(\d+)_1_rp', u)
            if k: urls[(int(k.group(1)), int(k.group(2)))] = u
    need = sorted(set((int(x // 1000), int(y // 1000)) for x, y in zip(xs, ys)))
    miss = [k for k in need if k not in urls]
    if miss: raise SystemExit('rlp: tiles not listed: %s' % miss)
    out = [float('nan')] * len(xs)
    for k in need:
        path = fetch(urls[k], os.path.join(cache, os.path.basename(urls[k])))
        with rasterio.open(path) as ds:
            band = ds.read(1)
            idx = [i for i, (x, y) in enumerate(zip(xs, ys)) if (int(x // 1000), int(y // 1000)) == k]
            for i, h in zip(idx, bilinear(ds, band, [xs[i] for i in idx], [ys[i] for i in idx])):
                out[i] = h
    print('  %d DGM1 tiles' % len(need))
    return out


def cop30(t, cache):
    la = [p[0] for p in t['line']]; lo = [p[1] for p in t['line']]
    def name(lat, lon):
        ns = ('N%02d' % lat) if lat >= 0 else ('S%02d' % -lat)
        ew = ('E%03d' % lon) if lon >= 0 else ('W%03d' % -lon)
        return 'Copernicus_DSM_COG_10_%s_00_%s_00_DEM' % (ns, ew)
    out = [float('nan')] * len(la)
    for key in sorted(set((math.floor(a), math.floor(o)) for a, o in zip(la, lo))):
        n = name(*key)
        with rasterio.open('/vsicurl/https://copernicus-dem-30m.s3.amazonaws.com/%s/%s.tif' % (n, n)) as ds:
            idx = [i for i in range(len(la)) if (math.floor(la[i]), math.floor(lo[i])) == key]
            # only the window round the track (COG: ranged reads)
            from rasterio.windows import from_bounds
            w = from_bounds(min(lo[i] for i in idx) - 0.003, min(la[i] for i in idx) - 0.003,
                            max(lo[i] for i in idx) + 0.003, max(la[i] for i in idx) + 0.003, ds.transform).round_offsets().round_lengths()
            band = ds.read(1, window=w)
            sub = type('W', (), {'transform': ds.window_transform(w), 'nodata': ds.nodata})()
            for i, h in zip(idx, bilinear(sub, band, [lo[i] for i in idx], [la[i] for i in idx])):
                out[i] = h
    return out


def dgt_tiles(d):
    return sorted(os.path.join(d, f) for f in os.listdir(d) if f.lower().endswith(('.tif', '.tiff'))) if os.path.isdir(d) else []


def dgt(t, d):
    """Heights from the DGT MDT tiles in folder d (any CRS the files carry; first tile with a value wins)."""
    lo = [p[1] for p in t['line']]; la = [p[0] for p in t['line']]
    out = [float('nan')] * len(la)
    used = 0
    for path in dgt_tiles(d):
        with rasterio.open(path) as ds:
            xs, ys = transform('EPSG:4326', ds.crs, lo, la)
            b = ds.bounds
            idx = [i for i in range(len(xs)) if math.isnan(out[i]) and b.left <= xs[i] <= b.right and b.bottom <= ys[i] <= b.top]
            if not idx: continue
            used += 1
            band = ds.read(1)
            for i, h in zip(idx, bilinear(ds, band, [xs[i] for i in idx], [ys[i] for i in idx])):
                if not math.isnan(h) and h > -100: out[i] = h
    print('  %d DGT tiles' % used)
    return out


def dgt_list(t):
    """The MDT-2m tiles a track's line touches (public search; the downloads need a login)."""
    lo = [p[1] for p in t['line']]; la = [p[0] for p in t['line']]
    body = json.dumps({'collections': ['MDT-2m'], 'bbox': [min(lo) - .002, min(la) - .002, max(lo) + .002, max(la) + .002], 'limit': 100}).encode()
    req = urllib.request.Request(DGT_SEARCH, data=body, headers={'Content-Type': 'application/json', 'User-Agent': 'track-heights'})
    feats = json.load(urllib.request.urlopen(req, timeout=60))['features']
    def inside(x, y, poly):
        c = False
        for (x1, y1), (x2, y2) in zip(poly, poly[1:]):
            if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1: c = not c
        return c
    return [(f['id'], f['assets']['data']['href']) for f in feats
            if any(inside(x, y, f['geometry']['coordinates'][0]) for x, y in zip(lo, la))]


def smooth(h, half, closed):
    n = len(h); out = []
    for i in range(n):
        s = c = 0
        for j in range(-half, half + 1):
            k = i + j
            if closed: k %= n
            elif k < 0 or k >= n: continue
            if not math.isnan(h[k]): s += h[k]; c += 1
        out.append(s / c if c else float('nan'))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--cache', default=os.path.join(ROOT, '.dem_cache'))
    ap.add_argument('--only', default='')
    ap.add_argument('--dgt', default='', help='folder with the DGT MDT GeoTIFF tiles (default <cache>/dgt)')
    ap.add_argument('--dgt-list', action='store_true', help='list the DGT tiles each Portuguese track needs, then stop')
    a = ap.parse_args()
    os.makedirs(a.cache, exist_ok=True)
    a.dgt = a.dgt or os.path.join(a.cache, 'dgt')
    if a.dgt_list:
        for t in tracks():
            if SOURCE.get(t['id']) != 'dgt': continue
            print(t['id'] + ':')
            for i, h in dgt_list(t): print('  %s  %s' % (i, h))
        return
    out_js = os.path.join(APP, 'track_heights.js')
    prev = {}
    if os.path.exists(out_js):
        prev = json.loads(subprocess.check_output(['node', '-e', 'console.log(JSON.stringify(require(%r).heights))' % out_js]))
    only = set(x for x in a.only.split(',') if x)
    res = dict(prev)
    for t in tracks():
        if only and t['id'] not in only: continue
        src = SOURCE.get(t['id'])
        if not src: print('%s: no source set, skipped' % t['id']); continue
        if src == 'dgt' and not dgt_tiles(a.dgt):
            print('%s: no DGT tiles in %s, Copernicus instead' % (t['id'], a.dgt)); src = 'cop30'
        print('%s (%d points): %s' % (t['id'], len(t['line']), LABEL[src]))
        h = dgt(t, a.dgt) if src == 'dgt' else {'ign': ign, 'rlp': rlp, 'cop30': cop30}[src](t, a.cache)
        bad = sum(1 for x in h if math.isnan(x))
        if bad > len(h) * 0.02: raise SystemExit('%s: %d points without a height' % (t['id'], bad))
        h = smooth(h, 0 if src == 'cop30' else 2, t.get('type') != 'stage')
        ok = [x for x in h if not math.isnan(x)]
        print('  %.1f .. %.1f m (%.1f m of relief), %d gaps' % (min(ok), max(ok), max(ok) - min(ok), bad))
        res[t['id']] = {'n': len(t['line']), 'src': LABEL[src], 'h': [None if math.isnan(x) else round(x, 1) for x in h]}
    with open(out_js, 'w', encoding='utf8') as f:
        f.write("'use strict';\n/**\n * GENERATED by tools/track_heights.py - do not edit. Real ground heights (m above sea level) for each point of the\n"
                " * built-in tracks' lines (trackdb.js), n = the line's point count. Sources: IGN MDT05 (Spain, CC BY 4.0 scne.es),\n"
                " * LVermGeo RLP DGM1 (Datenlizenz Deutschland - Namensnennung - 2.0), DGT LiDAR 2024 MDT (Portugal, CC BY 4.0,\n"
                " * Direcao-Geral do Territorio), Copernicus GLO-30 (Copernicus DEM licence:\n"
                " * produced using Copernicus WorldDEM-30 (c) DLR e.V. 2010-2014 and (c) Airbus Defence and Space GmbH 2014-2018).\n */\n")
        f.write('const heights = {\n')
        for k in sorted(res):
            r = res[k]
            f.write('    %s: { n: %d, src: %s, h: %s },\n' % (json.dumps(k) if not re.match(r'^[a-z_]+$', k) else k, r['n'], json.dumps(r['src']), json.dumps(r['h'], separators=(',', ':'))))
        f.write('};\n\nmodule.exports = { heights };\n')
    print('wrote ' + os.path.relpath(out_js, ROOT))


if __name__ == '__main__':
    main()
