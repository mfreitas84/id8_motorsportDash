#!/usr/bin/env python3
"""Small grid router for the GPS hat (our own code; no external autorouter).

  python3 route_pcb.py   gps_hat_unrouted.kicad_pcb -> gps_hat.kicad_pcb (tracks, vias, GND pours both sides)

Two layers, 0.2 mm grid, 8 directions (45 degree), A* per connection, vias allowed. Clearance is enforced by
dilating every other net's copper by (clearance + half the track width) with a distance transform. Nets are tried in
several orders; the first order that connects everything wins. KiCad's DRC (kicad-cli pcb drc) is the final check."""
import os, sys, heapq, random, itertools
import numpy as np
from scipy import ndimage
import shapely
from shapely.geometry import Point, LineString, box, Polygon
import pcbnew

HERE = os.path.dirname(os.path.abspath(__file__))
MM, TOMM = pcbnew.FromMM, pcbnew.ToMM
PITCH = 0.2
X0, Y0, BW, BH = 100.0, 100.0, 68.58, 53.34
NX, NY = int(round(BW / PITCH)), int(round(BH / PITCH))
CLR = 0.25          # copper to copper (mm), KiCad netclass is 0.25 too: router uses 0.27 for rounding margin
CLR_R = 0.48          # grid margin (clearance + ~1 cell): the raster misjudges edges by up to one 0.2 mm cell
EDGE = 0.5
VIA_D, VIA_DRILL = 0.8, 0.4
WIDTH = {'+5V': 0.6, '3V3_GPS': 0.6, 'GND': 0.6, '5V_F': 0.6, '5V_ANT': 0.6}
W_SIG = 0.35
LAYERS = [pcbnew.F_Cu, pcbnew.B_Cu]

xs = X0 + (np.arange(NX) + 0.5) * PITCH
ys = Y0 + (np.arange(NY) + 0.5) * PITCH
GX, GY = np.meshgrid(xs, ys, indexing='ij')     # [i, j]

def raster(geom):
    return shapely.contains_xy(geom, GX, GY) if geom is not None and not geom.is_empty else np.zeros((NX, NY), bool)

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

def main():
    board = pcbnew.LoadBoard(os.path.join(HERE, 'gps_hat_unrouted.kicad_pcb'))
    segs = [((round(TOMM(s.GetStart().x), 3), round(TOMM(s.GetStart().y), 3)),
             (round(TOMM(s.GetEnd().x), 3), round(TOMM(s.GetEnd().y), 3)))
            for s in board.GetDrawings() if s.GetLayer() == pcbnew.Edge_Cuts]
    chain = [segs.pop(0)]                       # the file does not keep the segments in order: chain them
    while segs:
        end = chain[-1][1]
        k = next(i for i, s in enumerate(segs) if end in s)
        a, b = segs.pop(k); chain.append((a, b) if a == end else (b, a))
    outline = Polygon([s[0] for s in chain])
    assert outline.is_valid, 'board outline'
    # static copper per net (pads, both layers) and holes
    pads_by_net, static = {}, {}
    holes = np.zeros((NX, NY), bool)
    for fp in board.GetFootprints():
        for pad in fp.Pads():
            g = pad_geom(pad)
            if pad.GetAttribute() == pcbnew.PAD_ATTRIB_NPTH:
                holes |= raster(g.buffer(0.01)); continue
            n = pad.GetNetname() or ('__nc_%s_%s' % (fp.GetReference(), pad.GetNumber()))
            static.setdefault(n, []).append(g)
            if pad.GetNetname(): pads_by_net.setdefault(n, []).append((fp.GetReference() + '.' + pad.GetNumber(), g, pad))
    static_r = {n: raster(shapely.union_all(gs)) for n, gs in static.items()}
    nets = sorted(n for n, ps in pads_by_net.items() if len(ps) > 1)
    print('nets to route:', len(nets), nets)

    def attempt(order):
        copper = {n: [static_r.get(n, np.zeros((NX, NY), bool)).copy() for _ in LAYERS] for n in static_r}
        geoms = []           # (net, layer index or 'via', shapely geom, data)
        for net in order:
            w = WIDTH.get(net, W_SIG)
            ok = route_net(net, w, pads_by_net[net], copper, geoms, outline, holes)
            if not ok: return None, net
        return geoms, None

    def route_net(net, w, pads, copper, geoms, outline, holes):
        inside = raster(outline.buffer(-(EDGE + w / 2)))
        inside_via = raster(outline.buffer(-(EDGE + VIA_D / 2)))
        free, free_via = [], None
        for li in range(2):
            other = np.zeros((NX, NY), bool)
            for n, layers in copper.items():
                if n != net: other |= layers[li]
            other |= holes
            dist = ndimage.distance_transform_edt(~other) * PITCH
            free.append((dist > CLR_R + w / 2) & inside)
            fv = (dist > CLR_R + VIA_D / 2) & inside_via
            free_via = fv if free_via is None else (free_via & fv)
        own = copper.setdefault(net, [np.zeros((NX, NY), bool), np.zeros((NX, NY), bool)])
        pads = sorted(pads, key=lambda p: (p[1].centroid.x, p[1].centroid.y))
        tree = [own[0].copy() & raster(pads[0][1]), own[1].copy() & raster(pads[0][1])]
        tree[0] |= raster(pads[0][1]); tree[1] |= raster(pads[0][1])
        remaining = pads[1:]
        while remaining:
            # nearest remaining pad to the tree
            tcells = np.argwhere(tree[0] | tree[1])
            def d(p):
                c = p[1].centroid; ci = ((c.x - X0) / PITCH, (c.y - Y0) / PITCH)
                return np.min(np.hypot(tcells[:, 0] - ci[0], tcells[:, 1] - ci[1]))
            remaining.sort(key=d)
            name, g, pad = remaining.pop(0)
            goal = raster(g)
            path = astar(tree, goal, free, free_via, g.centroid)
            if path is None:
                print('   fail', net, name); return False
            add_path(net, w, path, g, pad, copper, geoms, tree)
            tree[0] |= goal; tree[1] |= goal
        return True

    def astar(tree, goal, free, free_via, gc):
        gi, gj = (gc.x - X0) / PITCH, (gc.y - Y0) / PITCH
        start = np.argwhere(tree[0] | tree[1])
        openh, came, cost = [], {}, {}
        for li in range(2):
            for i, j in np.argwhere(tree[li]):
                s = (int(i), int(j), li)
                cost[s] = 0.0; came[s] = None
                heapq.heappush(openh, (np.hypot(i - gi, j - gj), 0.0, s))
        goal_l = [goal & free[0] | goal, goal & free[1] | goal]
        moves = [(1, 0, 1.0), (-1, 0, 1.0), (0, 1, 1.0), (0, -1, 1.0), (1, 1, 1.414), (1, -1, 1.414), (-1, 1, 1.414), (-1, -1, 1.414)]
        n = 0
        while openh:
            f, c, s = heapq.heappop(openh)
            if c > cost.get(s, 1e18) + 1e-9: continue
            i, j, li = s
            if goal[i, j]:
                out = []
                while s is not None: out.append(s); s = came[s]
                return out[::-1]
            n += 1
            if n > 400000: return None
            nbrs = []
            for di, dj, mc in moves:
                ni, nj = i + di, j + dj
                if 0 <= ni < NX and 0 <= nj < NY and (free[li][ni, nj] or goal[ni, nj]):
                    if di and dj and not ((free[li][i + di, j] or goal[i + di, j]) and (free[li][i, j + dj] or goal[i, j + dj])):
                        continue
                    pen = 0.0 if li == 0 else 0.15   # slight preference for the top layer
                    nbrs.append(((ni, nj, li), mc + pen))
            if free_via[i, j] or (goal[i, j]):
                nbrs.append(((i, j, 1 - li), 12.0))
            for ns, mc in nbrs:
                # discourage bends: extra cost when direction changes
                p = came.get(s)
                if p is not None and p[2] == s[2] and ns[2] == s[2]:
                    if (s[0] - p[0], s[1] - p[1]) != (ns[0] - s[0], ns[1] - s[1]): mc += 0.6
                nc = c + mc
                if nc < cost.get(ns, 1e18):
                    cost[ns] = nc; came[ns] = s
                    heapq.heappush(openh, (nc + np.hypot(ns[0] - gi, ns[1] - gj), nc, ns))
        return None

    def cxy(i, j): return (X0 + (i + 0.5) * PITCH, Y0 + (j + 0.5) * PITCH)

    def add_path(net, w, path, goal_geom, pad, copper, geoms, tree):
        # split into runs per layer, simplify collinear points
        runs, cur = [], [path[0]]
        for s in path[1:]:
            if s[2] != cur[-1][2]:
                runs.append(cur); geoms.append((net, 'via', cxy(s[0], s[1]), None)); cur = [s]
            else: cur.append(s)
        runs.append(cur)
        for k, run in enumerate(runs):
            pts = [cxy(s[0], s[1]) for s in run]
            if k == len(runs) - 1:
                c = goal_geom.centroid; pts.append((c.x, c.y))
            if k == 0 and len(path) > 0:
                pass
            # simplify
            simp = [pts[0]]
            for q in pts[1:]:
                if len(simp) >= 2:
                    a, b = simp[-2], simp[-1]
                    if abs((b[0] - a[0]) * (q[1] - b[1]) - (b[1] - a[1]) * (q[0] - b[0])) < 1e-9: simp[-1] = q; continue
                if q != simp[-1]: simp.append(q)
            li = run[0][2]
            for a, b in zip(simp, simp[1:]):
                geoms.append((net, li, (a, b), w))
            if len(simp) >= 2:
                r = raster(LineString(simp).buffer(w / 2, 16))
                copper[net][li] |= r; tree[li] |= r
            else:
                tree[li][run[0][0], run[0][1]] = True
        for g in geoms:
            if g[1] == 'via' and g[0] == net:
                r = raster(Point(g[2]).buffer(VIA_D / 2, 16))
                copper[net][0] |= r; copper[net][1] |= r; tree[0] |= r; tree[1] |= r

    base = ['+5V', '3V3_GPS', 'GND']
    sig = [n for n in nets if n not in base]
    rnd = random.Random(1)
    orders = [base + sig, sig + base, ['GND', '+5V', '3V3_GPS'] + sig]
    for _ in range(40):
        s2 = sig[:]; rnd.shuffle(s2); b2 = base[:]; rnd.shuffle(b2)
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
            if k >= 6 and best: break
    if not best: sys.exit('no complete routing found')
    geoms = best[1]
    netinfo = {board.GetNetInfo().GetNetItem(n).GetNetname(): board.GetNetInfo().GetNetItem(n) for n in nets}
    for net, kind, data, w in geoms:
        ni = board.FindNet(net)
        if kind == 'via':
            v = pcbnew.PCB_VIA(board); v.SetPosition(pcbnew.VECTOR2I(MM(data[0]), MM(data[1])))
            v.SetWidth(MM(VIA_D)); v.SetDrill(MM(VIA_DRILL)); v.SetNet(ni); board.Add(v)
        else:
            t = pcbnew.PCB_TRACK(board); t.SetStart(pcbnew.VECTOR2I(MM(data[0][0]), MM(data[0][1])))
            t.SetEnd(pcbnew.VECTOR2I(MM(data[1][0]), MM(data[1][1]))); t.SetWidth(MM(w))
            t.SetLayer(LAYERS[kind]); t.SetNet(ni); board.Add(t)
    # GND pours, both layers
    gnd = board.FindNet('GND')
    for layer in LAYERS:
        z = pcbnew.ZONE(board); z.SetLayer(layer); z.SetNet(gnd)
        z.SetLocalClearance(MM(0.35)); z.SetMinThickness(MM(0.3))
        z.SetPadConnection(pcbnew.ZONE_CONNECTION_THERMAL)
        z.SetThermalReliefGap(MM(0.4)); z.SetThermalReliefSpokeWidth(MM(0.5))
        o = z.Outline(); o.NewOutline()
        for x, y in list(outline.buffer(-0.3, join_style=2).exterior.coords)[:-1]:
            o.Append(MM(x), MM(y))
        z.SetIsFilled(False); board.Add(z)
    pcbnew.ZONE_FILLER(board).Fill(board.Zones())
    out = os.path.join(HERE, 'gps_hat.kicad_pcb')
    pcbnew.SaveBoard(out, board)
    print('saved', out)

main()
