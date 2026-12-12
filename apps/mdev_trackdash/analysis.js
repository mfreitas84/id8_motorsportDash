'use strict';
/**
 * analysis.js - the Analysis page's numbers (1.0.14, owner: "a lap analysis ... display graphs for each logged channel,
 * compare with another lap"). Pure computation, no drawing (draw.js analysis()).
 *
 * A lap's path (laps.js sample(), one point per position while the lap runs):
 *   [lat, lon, kmh, g, gLat, gLong, alt, t, thr, brk, steer, rpm, gear, boost, iat, oil, cool]
 *   t = ms since the lap's start (1.0.14; older paths: worked out from distance / speed, scaled to the lap time).
 *   Paths before 1.0.14 stop after alt: those laps show speed, G and height only.
 *
 * Distance is the x axis, so two laps line up corner by corner: lap A's own distance from its start, and lap B's
 * positions put on lap A's path (the nearest piece of it, near the last match; > OFF_M away = not on it). Both are
 * resampled every STEP_M metres:
 *   const P = prepare(A, B)      // A, B = { ms, pts } (B may be null)
 *   P.len, P.n, P.A.t[i], P.A.v.speed[i], P.B..., P.delta[i] (ms, A - B: below 0 = A ahead), P.sectors
 *
 * Cursor = where the graphs' line is and which part of the lap shows (zoom). One finger only on the car (no pinch):
 * drag = moves the line (at the graph's edge it pans when zoomed), double tap = 2x there (2, 4, 8, then the whole lap),
 * + / - / Fit buttons.
 */
const geo = require('./geo');

const STEP_M = 2;
const OFF_M = 40;                 // lap B further than this from lap A's path: no value there (pits, another road)
const GAP_M = 60;                 // B's positions further apart than this along A: no value between them
const SECTORS = 3;

// path point index of each value (laps.js sample())
const IDX = { speed: 2, g: 3, glat: 4, glong: 5, alt: 6, t: 7, thr: 8, brk: 9, steer: 10, rpm: 11, gear: 12, boost: 13, iat: 14, oil: 15, cool: 16, gbox: 17, yaw: 18 };

/**
 * The graphs that can be shown (owner: every logged channel). lo / hi = fixed range, sym = around 0, step = whole
 * values held (gear), dec = decimals shown.
 */
const CHANNELS = [
    { key: 'speed', label: 'Speed', unit: 'km/h', lo: 0, dec: 0 },
    { key: 'delta', label: 'Delta', unit: 's', sym: true, dec: 2, needB: true },
    { key: 'thr', label: 'Throttle', unit: '%', lo: 0, hi: 100, dec: 0 },
    { key: 'brk', label: 'Brake', unit: '%', lo: 0, hi: 100, dec: 0 },
    { key: 'steer', label: 'Steering', unit: 'deg', sym: true, dec: 0 },
    { key: 'rpm', label: 'RPM', unit: '', lo: 0, dec: 0 },
    { key: 'gear', label: 'Gear', unit: '', lo: 0, step: true, dec: 0 },
    { key: 'glat', label: 'Lat G', unit: 'g', sym: true, dec: 2 },
    { key: 'glong', label: 'Long G', unit: 'g', sym: true, dec: 2 },
    { key: 'g', label: 'Total G', unit: 'g', lo: 0, dec: 2 },
    { key: 'yaw', label: 'Yaw rate', unit: 'deg/s', sym: true, dec: 0 },
    { key: 'boost', label: 'Boost', unit: 'bar', dec: 2 },
    { key: 'oil', label: 'Oil', unit: 'C', dec: 0 },
    { key: 'cool', label: 'Coolant', unit: 'C', dec: 0 },
    { key: 'iat', label: 'Intake air', unit: 'C', dec: 0 },
    { key: 'gbox', label: 'Gearbox oil', unit: 'C', dec: 0 },
    { key: 'alt', label: 'Height', unit: 'm', dec: 0 },
];
const DEFAULT_GRAPHS = ['speed', 'delta', 'thr', 'brk'];
const VISIBLE = 4;                // graphs on screen at once; more scroll (1.0.16, owner: any number, each readable)
const VALUE_KEYS = CHANNELS.filter((c) => c.key !== 'delta').map((c) => c.key);

const isNum = (x) => typeof x === 'number' && isFinite(x);

/** The graphs to show from a stored list (hidden setting anaGraphs, "speed,delta,..."): known keys, in order. */
function graphList(s) {
    const keys = String(s || '').split(',').map((x) => x.trim()).filter((k, i, a) => k && a.indexOf(k) === i && CHANNELS.some((c) => c.key === k));
    return keys.length ? keys : DEFAULT_GRAPHS.slice();
}

/** Toggles a graph: off if shown, else on (added at the end; no limit since 1.0.16). Never empty. */
function toggleGraph(list, key) {
    const i = list.indexOf(key);
    if (i >= 0) return list.length > 1 ? list.filter((k) => k !== key) : list;
    return list.concat([key]);
}

/** The lap's points with a position; its times (ms since start), measured or worked out from distance / speed. */
function lapPoints(L, pl) {
    const pts = (L && L.pts ? L.pts : []).filter((p) => isNum(p[0]) && isNum(p[1]));
    const xy = pts.map((p) => pl.xy([p[0], p[1]]));
    let t = pts.map((p) => (isNum(p[IDX.t]) ? p[IDX.t] : null));
    let measured = t.length > 1 && t.every(isNum);
    if (!measured) {
        // older paths: time from each piece's length and the mean speed over it, then scaled to the lap's own time
        t = [0];
        for (let i = 1; i < pts.length; i++) {
            const ds = Math.hypot(xy[i][0] - xy[i - 1][0], xy[i][1] - xy[i - 1][1]);
            const v = Math.max(1, ((isNum(pts[i][2]) ? pts[i][2] : 0) + (isNum(pts[i - 1][2]) ? pts[i - 1][2] : 0)) / 2 / 3.6);
            t.push(t[i - 1] + ds / v * 1000);
        }
        const last = t[t.length - 1];
        if (isNum(L.ms) && last > 0) t = t.map((x) => x * L.ms / last);
    }
    return { pts, xy, t, measured };
}

/** Value of channel key at point p (null: not recorded). */
function valueOf(p, key) { const x = p[IDX[key]]; return isNum(x) ? x : null; }

/**
 * Resampled every STEP_M along A. src = [{ s, t, p }] sorted by s. Linear between neighbours (gear: the nearer one),
 * nothing across a gap (> GAP_M) or outside the first / last.
 */
function resample(src, n, keys) {
    const t = new Array(n).fill(null), v = {};
    keys.forEach((k) => { v[k] = new Array(n).fill(null); });
    let j = 0;
    for (let i = 0; i < n; i++) {
        const s = i * STEP_M;
        while (j < src.length - 2 && src[j + 1].s < s) j++;
        const a = src[j], b = src[j + 1];
        if (!a || !b || s < a.s - 0.01 || s > b.s + 0.01 || b.s - a.s > GAP_M) continue;
        const f = b.s > a.s ? Math.max(0, Math.min(1, (s - a.s) / (b.s - a.s))) : 0;
        t[i] = a.t + f * (b.t - a.t);
        keys.forEach((k) => {
            const x = valueOf(a.p, k), y = valueOf(b.p, k);
            if (k === 'gear') v[k][i] = f < 0.5 ? (x !== null ? x : y) : (y !== null ? y : x);
            else v[k][i] = x !== null && y !== null ? x + f * (y - x) : f < 0.5 ? x : y;
        });
    }
    return { t, v };
}

/** Puts lap B's positions on lap A's path: [{ s, t, p }] in order, s never going back. */
function onPath(Axy, Acum, B) {
    const out = [];
    let k = 0, found = false;
    const near = (q, i0, i1) => {
        let best = null;
        for (let i = Math.max(0, i0); i < Math.min(Axy.length - 1, i1); i++) {
            const a = Axy[i], b = Axy[i + 1], dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy;
            const f = L2 ? Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / L2)) : 0;
            const dd = Math.hypot(q[0] - a[0] - f * dx, q[1] - a[1] - f * dy);
            if (!best || dd < best.dd) best = { i, f, dd };
        }
        return best;
    };
    let lastS = -Infinity;
    B.xy.forEach((q, j) => {
        // the start: only A's first stretch (B's first point may lie just before the line = near A's END otherwise);
        // then near the last match, else anywhere (after a gap)
        let m = found ? near(q, k - 5, k + 80) : near(q, 0, Math.min(Axy.length, 60));
        if (found && (!m || m.dd > OFF_M)) m = near(q, 0, Axy.length);
        if (!m || m.dd > OFF_M) return;
        const s = Acum[m.i] + m.f * (Acum[m.i + 1] - Acum[m.i]);
        if (found && (s < lastS - 1 || s > lastS + 400)) return;       // went back, or jumped far ahead (a crossing track)
        found = true; k = m.i; lastS = Math.max(lastS, s);
        out.push({ s: lastS, t: B.t[j], p: B.pts[j] });
    });
    return out;
}

/**
 * A and B (B may be null) resampled along A: { len, n, step, A: { t, v }, B, delta, sectors, measured, xy (A's
 * positions on its plane, every STEP_M), pl }. null: A has no usable path.
 */
function prepare(A, B, opts) {
    const first = A && A.pts ? A.pts.find((p) => isNum(p[0]) && isNum(p[1])) : null;
    if (!first) return null;
    const pl = geo.plane([first[0], first[1]]);
    const a = lapPoints(A, pl);
    if (a.pts.length < 10) return null;
    const cum = [0];
    for (let i = 1; i < a.xy.length; i++) cum.push(cum[i - 1] + Math.hypot(a.xy[i][0] - a.xy[i - 1][0], a.xy[i][1] - a.xy[i - 1][1]));
    const len = cum[cum.length - 1];
    if (len < 50) return null;
    const n = Math.floor(len / STEP_M) + 1;
    const srcA = a.pts.map((p, i) => ({ s: cum[i], t: a.t[i], p }));
    const RA = resample(srcA, n, VALUE_KEYS);
    // A's positions every STEP_M (the mini map's dot)
    const xy = new Array(n);
    let j = 0;
    for (let i = 0; i < n; i++) {
        const s = i * STEP_M;
        while (j < cum.length - 2 && cum[j + 1] < s) j++;
        const f = cum[j + 1] > cum[j] ? Math.max(0, Math.min(1, (s - cum[j]) / (cum[j + 1] - cum[j]))) : 0;
        xy[i] = [a.xy[j][0] + f * (a.xy[j + 1][0] - a.xy[j][0]), a.xy[j][1] + f * (a.xy[j + 1][1] - a.xy[j][1])];
    }
    let RB = null, delta = null, bMeasured = true, bxy = null;
    if (B && B.pts) {
        const b = lapPoints(B, pl);
        bMeasured = b.measured;
        const srcB = onPath(a.xy, cum, b);
        if (srcB.length >= 10) {
            RB = resample(srcB, n, VALUE_KEYS);
            delta = RA.t.map((x, i) => (isNum(x) && isNum(RB.t[i]) ? x - RB.t[i] : null));
            // B's own position at each step (the mini map's second dot): its point nearest in distance
            bxy = new Array(n).fill(null);
            let q = 0;
            for (let i = 0; i < n; i++) {
                const s = i * STEP_M;
                while (q < srcB.length - 1 && srcB[q + 1].s <= s) q++;
                const P = srcB[q], Q = srcB[Math.min(srcB.length - 1, q + 1)];
                const pick = Math.abs(Q.s - s) < Math.abs(P.s - s) ? Q : P;
                if (Math.abs(pick.s - s) <= GAP_M && RB.t[i] !== null) bxy[i] = pl.xy([pick.p[0], pick.p[1]]);
            }
        }
    }
    // sectors: the track's own splits (1.0.15, opts.splits = [[lat, lon]], put on lap A's path), else the lap in thirds
    const sp = splitsOn(xy, pl, opts && opts.splits);
    const bounds = [0];
    if (sp.idx.length) sp.idx.forEach((i) => bounds.push(i));
    else for (let k = 1; k < SECTORS; k++) bounds.push(Math.round(k * (n - 1) / SECTORS));
    bounds.push(n - 1);
    const N = bounds.length - 1;
    const secOf = (R, total) => {
        if (!R) return null;
        return bounds.slice(1).map((b, k) => {
            const i0 = bounds[k];
            // the lap's own start / end times at its ends (0 and its lap time), so the sectors add up to the lap
            const t0 = k === 0 ? 0 : R.t[i0], t1 = k === N - 1 && isNum(total) ? total : R.t[b];
            return isNum(t0) && isNum(t1) ? t1 - t0 : null;
        });
    };
    const sectors = { bounds, custom: sp.idx.length > 0, missed: sp.missed, splitI: sp.idx, splitK: sp.k, A: secOf(RA, A.ms), B: RB ? secOf(RB, B.ms) : null };
    const range = {};
    CHANNELS.forEach((c) => {
        const arrs = c.key === 'delta' ? [delta || []] : [RA.v[c.key]].concat(RB ? [RB.v[c.key]] : []);
        let lo = Infinity, hi = -Infinity;
        arrs.forEach((arr) => arr.forEach((x) => { if (isNum(x)) { if (x < lo) lo = x; if (x > hi) hi = x; } }));
        if (!isFinite(lo)) { range[c.key] = null; return; }
        if (c.key === 'delta') { lo /= 1000; hi /= 1000; }
        if (c.sym) { const m = Math.max(Math.abs(lo), Math.abs(hi), c.key === 'delta' ? 0.1 : 0.2); lo = -m; hi = m; }
        if (isNum(c.lo)) lo = Math.min(lo, c.lo);
        if (isNum(c.hi)) hi = Math.max(hi, c.hi);
        if (hi - lo < 1e-6) { hi += 1; lo -= 1; }
        if (c.step) hi = Math.max(hi, lo + 1);
        range[c.key] = { lo, hi };
    });
    const has = {};
    VALUE_KEYS.forEach((k) => { has[k] = RA.v[k].some(isNum) || !!(RB && RB.v[k].some(isNum)); });
    has.delta = !!delta;
    return { len, n, step: STEP_M, A: RA, B: RB, delta, sectors, range, has, xy, bxy, pl, measured: a.measured && bMeasured };
}

/**
 * The track's splits on lap A's path (xy every STEP_M): { idx: [step, ...] in order along the lap, k: [which split, ...]
 * (same order), missed: splits further than OFF_M from the path }. Splits within 20 m of the lap's ends or of another are
 * left out (no empty sector).
 */
function splitsOn(xy, pl, splits) {
    const out = { idx: [], k: [], missed: 0 };
    if (!Array.isArray(splits) || !xy || xy.length < 20) return out;
    const n = xy.length, edge = Math.round(20 / STEP_M);
    const found = [];
    splits.forEach((ll, k) => {
        if (!Array.isArray(ll) || !isNum(ll[0]) || !isNum(ll[1])) return;
        const q = pl.xy([ll[0], ll[1]]);
        let best = -1, bd = Infinity;
        for (let i = 0; i < n; i++) { const d = Math.hypot(xy[i][0] - q[0], xy[i][1] - q[1]); if (d < bd) { bd = d; best = i; } }
        if (bd > OFF_M) { out.missed++; return; }
        found.push({ i: best, k });
    });
    found.sort((a, b) => a.i - b.i).forEach((f) => {
        if (f.i < edge || f.i > n - 1 - edge) return;
        if (out.idx.length && f.i - out.idx[out.idx.length - 1] < edge) return;
        out.idx.push(f.i); out.k.push(f.k);
    });
    return out;
}

/** Channel value at step i for a lap side ('A' | 'B'); delta in s. */
function at(P, side, key, i) {
    if (!P) return null;
    if (key === 'delta') return P.delta && isNum(P.delta[i]) ? P.delta[i] / 1000 : null;
    const R = P[side];
    return R && R.v[key] ? R.v[key][i] : null;
}

const MAX_Z = 8, TAP_PX = 14, TAP_MS = 350, DOUBLE_MS = 400, DOUBLE_PX = 60, EDGE_PX = 40;

/** Where the line is (i = step) and the part of the lap shown ([s0, s1] in m). */
class Cursor {
    constructor() { this.len = 0; this.i = 0; this.z = 1; this.c = 0; this.down = null; this.lastTap = null; }

    /** A new lap pair: whole lap, line at the start. */
    reset(len) { this.len = len || 0; this.i = 0; this.z = 1; this.c = this.len / 2; }

    get zoomed() { return this.z > 1; }
    get win() { const w = this.len / this.z; const s0 = Math.max(0, Math.min(this.len - w, this.c - w / 2)); return [s0, s0 + w]; }
    get s() { return this.i * STEP_M; }

    _clamp() { const w = this.len / this.z; this.c = Math.max(w / 2, Math.min(this.len - w / 2, this.c)); }
    setS(s) { const n = Math.floor(this.len / STEP_M); this.i = Math.max(0, Math.min(n, Math.round(s / STEP_M))); }

    /** + / - / Fit: around the line. */
    zoomIn() { this.z = Math.min(MAX_Z, this.z * 2); this.c = this.s; this._clamp(); }
    zoomOut() { this.z = Math.max(1, this.z / 2); this.c = this.s; this._clamp(); }
    fit() { this.z = 1; this.c = this.len / 2; }

    /** The line at the map point (map.pick(x, y, near) = step index or null); the shown part follows when zoomed. */
    _toMap(map, x, y, near) {
        const i = map.pick(x, y, near);
        if (i === null || i === undefined) return;
        this.setS(i * STEP_M);
        const [s0, s1] = this.win;
        if (this.zoomed && (this.s < s0 || this.s > s1)) { this.c = this.s; this._clamp(); }
    }

    /** screen x in rect -> metres along the lap. */
    sAt(x, rect) { const [s0, s1] = this.win; return s0 + Math.max(0, Math.min(1, (x - rect.x) / rect.w)) * (s1 - s0); }

    /**
     * ctx.onTouch: a gesture that starts inside rect (the graphs) and not on skip (buttons). Down / drag = the line
     * there; near either edge while zoomed the shown part moves along. A double tap zooms in 2x there (2, 4, 8, then
     * the whole lap). true while it owns the gesture.
     */
    touch(phase, x, y, now, rect, skip, map) {
        const inside = (r) => r && x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;
        // the mini map (1.0.15): down / drag = the line at the nearest point of lap A's path (near where it was)
        if (phase === 1 && map && this.len && inside(map.rect)) {
            this.down = { map };
            this._toMap(map, x, y, null);
            return true;
        }
        if (this.down && this.down.map) {
            const m = this.down.map;
            if (phase === 3) this.down = null;
            else this._toMap(m, x, y, this.i);
            return true;
        }
        if (phase === 1) {
            if (!this.len || !inside(rect) || (skip || []).some(inside)) { this.down = null; return false; }
            this.down = { x, y, t: now, moved: false, rect };
            this.setS(this.sAt(x, rect));
            return true;
        }
        const d = this.down; if (!d) return false;
        const r = d.rect;
        if (phase === 2) {
            if (!d.moved && Math.hypot(x - d.x, y - d.y) > TAP_PX) d.moved = true;
            if (this.zoomed) {
                const w = this.len / this.z;
                if (x < r.x + EDGE_PX) this.c -= w * 0.04 * Math.min(2, (r.x + EDGE_PX - x) / EDGE_PX);
                else if (x > r.x + r.w - EDGE_PX) this.c += w * 0.04 * Math.min(2, (x - (r.x + r.w - EDGE_PX)) / EDGE_PX);
                this._clamp();
            }
            this.setS(this.sAt(x, r));
            return true;
        }
        if (phase === 3) {
            this.down = null;
            if (d.moved || now - d.t > TAP_MS) { this.lastTap = null; return true; }
            const L = this.lastTap;
            if (L && now - L.t < DOUBLE_MS && Math.hypot(x - L.x, y - L.y) < DOUBLE_PX) {
                this.lastTap = null;
                if (this.z >= MAX_Z) this.fit(); else { const s = this.sAt(x, r); this.z *= 2; this.c = s; this._clamp(); }
                return 'double';
            }
            this.lastTap = { x, y, t: now };
            return true;
        }
        return false;
    }
}

/**
 * Nearest step of a path to screen point (x, y): pts = screen points every STEP_M. Near a given step first (+-300 m:
 * a track that passes close to itself keeps the line on the stretch being dragged), else anywhere. null: > maxPx away.
 */
function nearestStep(pts, x, y, near, maxPx) {
    const scan = (i0, i1) => {
        let best = null, bd = Infinity;
        for (let i = Math.max(0, i0); i < Math.min(pts.length, i1); i++) { const d = Math.hypot(pts[i][0] - x, pts[i][1] - y); if (d < bd) { bd = d; best = i; } }
        return { i: best, d: bd };
    };
    const W = Math.round(300 / STEP_M);
    let r = isNum(near) ? scan(near - W, near + W) : null;
    if (!r || r.d > 12) { const g = scan(0, pts.length); if (!r || g.d < r.d) r = g; }
    return r.i !== null && r.d <= (maxPx || 40) ? r.i : null;
}

module.exports = { prepare, at, Cursor, nearestStep, splitsOn, CHANNELS, DEFAULT_GRAPHS, VISIBLE, graphList, toggleGraph, onPath, STEP_M, IDX, SECTORS };
