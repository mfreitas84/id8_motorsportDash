#!/usr/bin/env python3
"""Small grid router for the GPS hat V2 (our own code, grown from rev A's; no external autorouter).

  python3 route_pcb.py max   gps_hat_v2_max_unrouted.kicad_pcb + _rules.json -> gps_hat_v2_max.kicad_pcb

Two layers, 0.2 mm grid, 8 directions, A* per connection, vias allowed. SMD pads exist on the top layer only, through
pads on both. Copper already on the board (the RF line and its fence) is an obstacle. Clearance: every other net's
copper is dilated by (margin + half the track width) with a distance transform. GND is not routed: both layers are
poured and stitched with vias wherever there is room. KiCad's DRC (make_outputs.py) is the final check."""
import os, sys, heapq, random, json
import numpy as np
from scipy import ndimage
import shapely
from shapely.geometry import Point, LineString, box, Polygon
import pcbnew

HERE = os.path.dirname(os.path.abspath(__file__))
MM, TOMM = pcbnew.FromMM, pcbnew.ToMM
VARIANT = (sys.argv[1] if len(sys.argv) > 1 else 'max').lower()
NAME = 'gps_hat_v2_' + VARIANT
RULES = json.load(open(os.path.join(HERE, NAME + '_rules.json')))
PITCH = 0.2
X0, Y0, BW, BH = 100.0, 100.0, 68.58, 53.34
NX, NY = int(round(BW / PITCH)), int(round(BH / PITCH))
CLR_R = 0.43         # KiCad clearance 0.2 + the raster's error (up to ~one cell)
EDGE = 0.45
VIA_D, VIA_DRILL = 0.7, 0.35
WIDTH = RULES['width']
W_SIG = 0.25
LAYERS = [pcbnew.F_Cu, pcbnew.B_Cu]

xs = X0 + (np.arange(NX) + 0.5) * PITCH
ys = Y0 + (np.arange(NY) + 0.5) * PITCH
GX, GY = np.meshgrid(xs, ys, indexing='ij')
Z = lambda: np.zeros((NX, NY), bool)

def raster(geom):
    return shapely.contains_xy(geom, GX, GY) if geom is not None and not geom.is_empty else Z()

def pad_geom(pad):
    x, y = TOMM(pad.GetPosition().x), TOMM(pad.GetPosition().y)
    sx, sy = TOMM(pad.GetSize().x), TOMM(pad.GetSize().y)
    rot = pad.GetOrientationDegrees() % 180
    if abs(rot - 90) < 1: sx, sy = sy, sx
    sh = pad.GetShape()
    if sh == pcbnew.PAD_SHAPE_CIRCLE: return Point(x, y).buffer(sx / 2, 32)
    if sh == pcbnew.PAD_SHAPE_OVAL:
        if abs(sx - sy) < 1e-6: return Point(x, y).buffer(sx / 2, 32)
        if sx > sy: return LineString([(x - (sx - sy) / 2, y), (x + (sx - sy) / 2, y)]).buffer(sy / 2, 32)
        return LineString([(x, y - (sy - sx) / 2), (x, y + (sy - sx) / 2)]).buffer(sx / 2, 32)
    return box(x - sx / 2, y - sy / 2, x + sx / 2, y + sy / 2)

def pad_layers(pad):
    return [li for li, L in enumerate(LAYERS) if pad.IsOnLayer(L)]

def main():
    board = pcbnew.LoadBoard(os.path.join(HERE, NAME + '_unrouted.kicad_pcb'))
    segs = [((round(TOMM(s.GetStart().x), 3), round(TOMM(s.GetStart().y), 3)),
             (round(TOMM(s.GetEnd().x), 3), round(TOMM(s.GetEnd().y), 3)))
            for s in board.GetDrawings() if s.GetLayer() == pcbnew.Edge_Cuts]
    chain = [segs.pop(0)]
    while segs:
        end = chain[-1][1]
        k = next(i for i, s in enumerate(segs) if end in s)
        a, b = segs.pop(k); chain.append((a, b) if a == end else (b, a))
    outline = Polygon([s[0] for s in chain])
    assert outline.is_valid
    pads_by_net, static = {}, {}
    holes = Z()
    for fp in board.GetFootprints():
        for pad in fp.Pads():
            g = pad_geom(pad)
            if pad.GetAttribute() == pcbnew.PAD_ATTRIB_NPTH:
                holes |= raster(g.buffer(0.01)); continue
            n = pad.GetNetname() or ('__nc_%s_%s' % (fp.GetReference(), pad.GetNumber()))
            for li in pad_layers(pad): static.setdefault(n, [[], []])[li].append(g)
            if pad.GetNetname():
                pads_by_net.setdefault(n, []).append((fp.GetReference() + '.' + pad.GetNumber(), g, pad_layers(pad)))
    for t in board.GetTracks():            # fixed copper drawn by build_pcb.py
        n = t.GetNetname()
        if t.GetClass() == 'PCB_VIA':
            g = Point(TOMM(t.GetPosition().x), TOMM(t.GetPosition().y)).buffer(TOMM(t.GetWidth()) / 2, 16)
            for li in range(2): static.setdefault(n, [[], []])[li].append(g)
        else:
            g = LineString([(TOMM(t.GetStart().x), TOMM(t.GetStart().y)), (TOMM(t.GetEnd().x), TOMM(t.GetEnd().y))]) \
                .buffer(TOMM(t.GetWidth()) / 2, 16)
            static.setdefault(n, [[], []])[LAYERS.index(t.GetLayer())].append(g)
    static_r = {n: [raster(shapely.union_all(gs)) if gs else Z() for gs in L] for n, L in static.items()}
    keep = []
    for x0, y0, x1, y1, layers, allowed in RULES['keepouts']:
        keep.append((raster(box(x0, y0, x1, y1)), layers, set(allowed)))
    nets = sorted(n for n, ps in pads_by_net.items() if len(ps) > 1 and n not in RULES['skip_nets'])
    print('nets to route:', len(nets), nets)

    def attempt(order):
        copper = {n: [L[0].copy(), L[1].copy()] for n, L in static_r.items()}
        geoms = []
        for net in order:
            ok = route_net(net, WIDTH.get(net, W_SIG), pads_by_net[net], copper, geoms)
            if not ok: return None, net
        return geoms, None

    def route_net(net, w, pads, copper, geoms):
        inside = raster(outline.buffer(-(EDGE + w / 2)))
        inside_via = raster(outline.buffer(-(EDGE + VIA_D / 2)))
        free, free_via = [], None
        for li in range(2):
            other = holes.copy()
            for n, layers in copper.items():
                if n != net: other |= layers[li]
            dist = ndimage.distance_transform_edt(~other) * PITCH
            f = (dist > CLR_R + w / 2) & inside
            fv = (dist > CLR_R + VIA_D / 2) & inside_via
            for m, layers, allowed in keep:
                if li in layers and net not in allowed: f &= ~m; fv &= ~m
                if net not in allowed: fv &= ~m
            free.append(f)
            free_via = fv if free_via is None else (free_via & fv)
        own = copper.setdefault(net, [Z(), Z()])
        pads = sorted(pads, key=lambda p: (p[1].centroid.x, p[1].centroid.y))
        tree = [Z(), Z()]
        for li in pads[0][2]: tree[li] |= raster(pads[0][1])
        remaining = pads[1:]
        while remaining:
            tcells = np.argwhere(tree[0] | tree[1])
            def d(p):
                c = p[1].centroid; ci = ((c.x - X0) / PITCH, (c.y - Y0) / PITCH)
                return np.min(np.hypot(tcells[:, 0] - ci[0], tcells[:, 1] - ci[1]))
            remaining.sort(key=d)
            name, g, players = remaining.pop(0)
            gr = raster(g)
            goal = [gr if li in players else Z() for li in range(2)]
            path = astar(tree, goal, free, free_via, g.centroid)
            if path is None:
                print('   fail', net, name); return False
            add_path(net, w, path, g, copper, geoms, tree)
            for li in players: tree[li] |= gr
        return True

    def astar(tree, goal, free, free_via, gc):
        gi, gj = (gc.x - X0) / PITCH, (gc.y - Y0) / PITCH
        openh, came, cost = [], {}, {}
        for li in range(2):
            for i, j in np.argwhere(tree[li]):
                s = (int(i), int(j), li)
                cost[s] = 0.0; came[s] = None
                heapq.heappush(openh, (np.hypot(i - gi, j - gj), 0.0, s))
        ok = [free[0] | goal[0] | tree[0], free[1] | goal[1] | tree[1]]
        moves = [(1, 0, 1.0), (-1, 0, 1.0), (0, 1, 1.0), (0, -1, 1.0), (1, 1, 1.414), (1, -1, 1.414), (-1, 1, 1.414), (-1, -1, 1.414)]
        n = 0
        while openh:
            f, c, s = heapq.heappop(openh)
            if c > cost.get(s, 1e18) + 1e-9: continue
            i, j, li = s
            if goal[li][i, j]:
                out = []
                while s is not None: out.append(s); s = came[s]
                return out[::-1]
            n += 1
            if n > 600000: return None
            nbrs = []
            for di, dj, mc in moves:
                ni, nj = i + di, j + dj
                if 0 <= ni < NX and 0 <= nj < NY and ok[li][ni, nj]:
                    if di and dj and not (ok[li][i + di, j] and ok[li][i, j + dj]): continue
                    nbrs.append(((ni, nj, li), mc + (0.0 if li == 0 else 0.15)))
            if free_via[i, j]:
                nbrs.append(((i, j, 1 - li), 12.0))
            for ns, mc in nbrs:
                p = came.get(s)
                if p is not None and p[2] == s[2] and ns[2] == s[2]:
                    if (s[0] - p[0], s[1] - p[1]) != (ns[0] - s[0], ns[1] - s[1]): mc += 0.6
                nc = c + mc
                if nc < cost.get(ns, 1e18):
                    cost[ns] = nc; came[ns] = s
                    heapq.heappush(openh, (nc + np.hypot(ns[0] - gi, ns[1] - gj), nc, ns))
        return None

    def cxy(i, j): return (X0 + (i + 0.5) * PITCH, Y0 + (j + 0.5) * PITCH)

    def add_path(net, w, path, goal_geom, copper, geoms, tree):
        runs, cur = [], [path[0]]
        for s in path[1:]:
            if s[2] != cur[-1][2]:
                runs.append(cur); geoms.append((net, 'via', cxy(s[0], s[1]), None))
                r = raster(Point(cxy(s[0], s[1])).buffer(VIA_D / 2, 16))
                for li in range(2): copper[net][li] |= r; tree[li] |= r
                cur = [s]
            else: cur.append(s)
        runs.append(cur)
        for k, run in enumerate(runs):
            pts = [cxy(s[0], s[1]) for s in run]
            if k == len(runs) - 1:
                c = goal_geom.centroid; pts.append((c.x, c.y))
            simp = [pts[0]]
            for q in pts[1:]:
                if len(simp) >= 2:
                    a, b = simp[-2], simp[-1]
                    if abs((b[0] - a[0]) * (q[1] - b[1]) - (b[1] - a[1]) * (q[0] - b[0])) < 1e-9: simp[-1] = q; continue
                if q != simp[-1]: simp.append(q)
            li = run[0][2]
            for a, b in zip(simp, simp[1:]): geoms.append((net, li, (a, b), w))
            if len(simp) >= 2:
                r = raster(LineString(simp).buffer(w / 2, 16))
                copper[net][li] |= r; tree[li] |= r
            else:
                tree[li][run[0][0], run[0][1]] = True

    power = ['+5V', '3V3_GPS']
    sig = [n for n in nets if n not in power]
    rnd = random.Random(1)
    orders = [power + sig, sig + power]
    for _ in range(60):
        s2 = sig[:]; rnd.shuffle(s2); b2 = power[:]; rnd.shuffle(b2)
        orders.append(s2 + b2 if rnd.random() < 0.5 else b2 + s2)
    best = None
    for k, order in enumerate(orders):
        geoms, failed = attempt(order)
        print('order %d: %s' % (k, 'OK' if geoms else 'failed at ' + failed))
        if geoms:
            vias = sum(1 for g in geoms if g[1] == 'via')
            length = sum(np.hypot(g[2][1][0] - g[2][0][0], g[2][1][1] - g[2][0][1]) for g in geoms if g[1] != 'via')
            score = length + vias * 8
            print('   vias %d, length %.0f mm' % (vias, length))
            if best is None or score < best[0]: best = (score, geoms)
            if k >= 8 and best: break
    if not best: sys.exit('no complete routing found')
    geoms = best[1]
    allcu = [Z(), Z()]
    for net, kind, data, w in geoms:
        ni = board.FindNet(net)
        if kind == 'via':
            v = pcbnew.PCB_VIA(board); v.SetPosition(pcbnew.VECTOR2I(MM(data[0]), MM(data[1])))
            v.SetWidth(MM(VIA_D)); v.SetDrill(MM(VIA_DRILL)); v.SetNet(ni); board.Add(v)
            r = raster(Point(data).buffer(VIA_D / 2, 16)); allcu[0] |= r; allcu[1] |= r
        else:
            t = pcbnew.PCB_TRACK(board); t.SetStart(pcbnew.VECTOR2I(MM(data[0][0]), MM(data[0][1])))
            t.SetEnd(pcbnew.VECTOR2I(MM(data[1][0]), MM(data[1][1]))); t.SetWidth(MM(w))
            t.SetLayer(LAYERS[kind]); t.SetNet(ni); board.Add(t)
            allcu[kind] |= raster(LineString(data).buffer(w / 2, 16))
    # GND stitching vias on a 2.5 mm grid wherever both layers are clear of other nets (and not too close to holes)
    for n, L in static_r.items():
        if n != 'GND': allcu[0] |= L[0]; allcu[1] |= L[1]
    for n, L in static_r.items():
        if n == 'GND': pass
    block = allcu[0] | allcu[1] | holes
    for m, layers, allowed in keep:
        if 'GND' not in allowed and not (len(layers) == 2 and m.sum() and allowed == set()): pass
    for fp in board.GetFootprints():          # keep stitching away from every drilled hole (pads, fence vias)
        for pad in fp.Pads():
            d = TOMM(pad.GetDrillSize().x)
            if d > 0: block |= raster(Point(TOMM(pad.GetPosition().x), TOMM(pad.GetPosition().y)).buffer(d / 2 + 0.75))
    for t in board.GetTracks():
        if t.GetClass() == 'PCB_VIA':
            block |= raster(Point(TOMM(t.GetPosition().x), TOMM(t.GetPosition().y)).buffer(0.3 + 0.9))
    for x0, y0, x1, y1 in RULES.get('nostitch', []): block |= raster(box(x0, y0, x1, y1))
    dist = ndimage.distance_transform_edt(~block) * PITCH
    room = (dist > 0.2 + 0.25 + VIA_D / 2 + 0.1) & raster(outline.buffer(-(1.0)))
    gnd_pads = static_r.get('GND', [Z(), Z()])
    # keep stitching out from under the module's signal pads but allow it under the module body (solid ground)
    # greedy: every free spot (0.4 mm grid) at least 2.4 mm from the vias chosen so far, so corners get one too
    nst, chosen = 0, []
    cand = [(x, y) for y in np.arange(101.2, 153.0, 0.4) for x in np.arange(101.2, 168.4, 0.4)]
    for x, y in cand:
        i, j = int((x - X0) / PITCH), int((y - Y0) / PITCH)
        if not room[i, j] or gnd_pads[0][i, j]: continue
        if chosen and min((x - a) ** 2 + (y - b) ** 2 for a, b in chosen[-400:]) < 2.4 ** 2: continue
        chosen.append((x, y))
        v = pcbnew.PCB_VIA(board); v.SetPosition(pcbnew.VECTOR2I(MM(float(x)), MM(float(y))))
        v.SetWidth(MM(0.6)); v.SetDrill(MM(0.3)); v.SetNet(board.FindNet('GND')); board.Add(v); nst += 1
    print('stitching vias', nst)
    gnd = board.FindNet('GND')
    for layer in LAYERS:
        z = pcbnew.ZONE(board); z.SetLayer(layer); z.SetNet(gnd)
        z.SetLocalClearance(MM(0.25)); z.SetMinThickness(MM(0.25))
        z.SetPadConnection(pcbnew.ZONE_CONNECTION_THERMAL)
        z.SetThermalReliefGap(MM(0.3)); z.SetThermalReliefSpokeWidth(MM(0.4))
        z.SetIslandRemovalMode(pcbnew.ISLAND_REMOVAL_MODE_ALWAYS)
        o = z.Outline(); o.NewOutline()
        for x, y in list(outline.buffer(-0.3, join_style=2).exterior.coords)[:-1]: o.Append(MM(x), MM(y))
        z.SetIsFilled(False); board.Add(z)
    pcbnew.ZONE_FILLER(board).Fill(board.Zones())
    # a stitching via that lands in no pour on one side does nothing: remove it and fill again
    zones = {z.GetLayer(): z for z in board.Zones()}
    gone = 0
    for t in list(board.GetTracks()):
        if t.GetClass() == 'PCB_VIA' and t.GetNetname() == 'GND' and abs(TOMM(t.GetDrill()) - 0.3) < 1e-6:
            p = t.GetPosition()
            if not all(z.GetFilledPolysList(L).Contains(p) for L, z in zones.items()):
                board.Remove(t); gone += 1
    if gone:
        print('removed %d stitching vias outside a pour' % gone)
        pcbnew.ZONE_FILLER(board).Fill(board.Zones())
    pcbnew.SaveBoard(os.path.join(HERE, NAME + '.kicad_pcb'), board)
    print('saved', NAME + '.kicad_pcb')

main()
