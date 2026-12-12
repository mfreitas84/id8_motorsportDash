'use strict';
/**
 * view3d.js - the Laps page's track in 3D (1.0.11, owner). The renderer draws flat shapes only, so the 3D is ours: the
 * track line (elev.js bins, local metres) with its heights, turned around the vertical (yaw) and tilted (pitch), drawn
 * as a ribbon on a wall down to its own shadow on the ground, back to front so near walls hide far parts. The heights
 * are stretched (x1 .. x10, so the relief is ~12 % of the track's size) or a 40 m hill on a 4 km track would not show.
 *
 *   const o = new Orbit();                      // one finger (the car has no pinch): drag = turn / tilt, double tap = reset
 *   ctx.onTouch((ph, x, y) => o.touch(ph, x, y, now, rect, skip));
 *   render(cv, t, area, { bins, h, closed, colours, yaw, pitch, sf })   // -> { exag }
 */

const YAW0 = -35, PITCH0 = 32, PITCH_MIN = 8, PITCH_MAX = 85;
const TAP_PX = 14, TAP_MS = 350, DOUBLE_MS = 400, DOUBLE_PX = 60;
const SPLIT_POST = 16, SF_POST = 22;  // px from the track line up to a split's / the start-finish's dot (1.0.16 / 1.0.18)
const MAX_SEG = 260;                 // wall pieces drawn at most (long tracks: every few bins)

class Orbit {
    constructor() { this.reset(); this.down = null; this.lastTap = null; }
    reset() { this.yaw = YAW0; this.pitch = PITCH0; }
    get turned() { return this.yaw !== YAW0 || this.pitch !== PITCH0; }

    /** Same contract as zoom.js MapZoom.touch: true while it owns the gesture. */
    touch(phase, x, y, now, rect, skip) {
        const inside = (r) => r && x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;
        if (phase === 1) {
            if (!inside(rect) || (skip || []).some(inside)) { this.down = null; return false; }
            this.down = { x, y, t: now, lx: x, ly: y, moved: false };
            return true;
        }
        const d = this.down; if (!d) return false;
        if (phase === 2) {
            if (!d.moved && Math.hypot(x - d.x, y - d.y) > TAP_PX) d.moved = true;
            if (d.moved) {
                this.yaw = (((this.yaw + (x - d.lx) * 0.4) % 360) + 360) % 360;
                if (this.yaw > 180) this.yaw -= 360;
                this.pitch = Math.max(PITCH_MIN, Math.min(PITCH_MAX, this.pitch + (y - d.ly) * 0.25));
            }
            d.lx = x; d.ly = y;
            return true;
        }
        if (phase === 3) {
            this.down = null;
            if (d.moved || now - d.t > TAP_MS) { this.lastTap = null; return true; }
            const L = this.lastTap;
            if (L && now - L.t < DOUBLE_MS && Math.hypot(x - L.x, y - L.y) < DOUBLE_PX) { this.lastTap = null; this.reset(); return 'double'; }
            this.lastTap = { x, y, t: now };
            return true;
        }
        return false;
    }
}

/** Height stretch so the relief is ~12 % of the track's size: 1 .. 10. */
function exagFor(bins, h) {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    bins.forEach((p) => { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); });
    const size = Math.max(x1 - x0, y1 - y0), relief = h ? Math.max.apply(null, h) - Math.min.apply(null, h) : 0;
    return relief < 0.5 ? 1 : Math.max(1, Math.min(10, Math.round(0.12 * size / relief)));
}

/** Darker version of a #rrggbb colour (k 0..1 towards bg). */
function shade(c, bg, k) {
    const h = (s) => [1, 3, 5].map((i) => parseInt(String(s).slice(i, i + 2), 16) || 0);
    const A = h(c), B = h(bg);
    return '#' + A.map((x, i) => Math.round(x + (B[i] - x) * k).toString(16).padStart(2, '0')).join('');
}

/**
 * o = { bins: [[x, y]] local m, h: [m] (null = flat), closed, colours: ['#rrggbb' per bin], yaw, pitch (deg),
 *       sf: bin index of the start / finish (or null), dot: bin index of the car (or null; the Dash), accent, text, bg,
 *       splits: bin indices of the track's own sector splits (1.0.16, a post from the ribbon up to a dot; null skipped), split: their colour }
 */
function render(cv, t, area, o) {
    const n = o.bins.length; if (n < 2) return { exag: 1 };
    const lo = o.h ? Math.min.apply(null, o.h) : 0;
    const exag = o.h ? exagFor(o.bins, o.h) : 1;
    const z = (i) => (o.h ? (o.h[i] - lo) * exag : 0);
    const cy = Math.cos(o.yaw * Math.PI / 180), sy = Math.sin(o.yaw * Math.PI / 180);
    const sp = Math.sin(o.pitch * Math.PI / 180), cp = Math.cos(o.pitch * Math.PI / 180);
    // view: x across the screen, depth d (far = bigger), up = d * sin(pitch) + z * cos(pitch)
    const P = o.bins.map((p, i) => { const x = p[0] * cy - p[1] * sy, d = p[0] * sy + p[1] * cy; return { x, d, top: d * sp + z(i) * cp, gnd: d * sp }; });
    let x0 = Infinity, x1 = -Infinity, u0 = Infinity, u1 = -Infinity;
    P.forEach((q) => { x0 = Math.min(x0, q.x); x1 = Math.max(x1, q.x); u0 = Math.min(u0, q.gnd, q.top); u1 = Math.max(u1, q.gnd, q.top); });
    const pad = 18, s = Math.min((area.w - 2 * pad) / Math.max(1, x1 - x0), (area.h - 2 * pad) / Math.max(1, u1 - u0));
    const cx = area.x + area.w / 2, cyS = area.y + area.h / 2, mx = (x0 + x1) / 2, mu = (u0 + u1) / 2;
    const T = (q) => [cx + (q.x - mx) * s, cyS - (q.top - mu) * s], Gd = (q) => [cx + (q.x - mx) * s, cyS - (q.gnd - mu) * s];
    // the shadow on the ground
    const shadow = P.map(Gd); if (o.closed) shadow.push(shadow[0]);
    cv.polyline(shadow, 3, shade(o.text, o.bg, 0.86));
    // wall pieces + ribbon, back to front (a piece = a few bins on a long track)
    const every = Math.max(1, Math.ceil(n / MAX_SEG)), segs = [];
    for (let i = 0; i < n; i += every) {
        const j = i + every < n ? i + every : o.closed ? 0 : n - 1;
        if (j === i) continue;
        segs.push({ i, j, d: (P[i].d + P[j].d) / 2 });
        if (j === 0 || j === n - 1) break;
    }
    segs.sort((a, b) => b.d - a.d);
    segs.forEach((g) => {
        const a = P[g.i], b = P[g.j], col = o.colours[g.i] || o.text;
        const ta = T(a), tb = T(b), ga = Gd(a), gb = Gd(b);
        if (Math.abs(ta[1] - ga[1]) + Math.abs(tb[1] - gb[1]) > 1) cv.fill([ta, tb, gb, ga], shade(col, o.bg, 0.72));
        const run = [ta]; for (let k = g.i + 1; k !== g.j && k < n; k++) run.push(T(P[k])); run.push(tb);
        cv.polyline(run, 4, col);
    });
    // the track's own sector splits (1.0.16, owner): like the start / finish, a straight post from the track line (on the
    // ribbon, at its own height: T = the bin raised by its elevation) up to a violet dot
    (o.splits || []).forEach((b) => {
        if (b === null || b === undefined || !P[b]) return;
        const c = T(P[b]), top = [c[0], c[1] - SPLIT_POST];
        cv.polyline([c, top], 3, o.split || '#b48cff');
        cv.circle(top[0], top[1], 6, o.split || '#b48cff');
    });
    // start / finish: a post from the track line (on the ribbon, at its height; 1.0.18, owner: not from the ground) up to
    // its dot, a little taller than the splits'
    if (o.sf !== null && o.sf !== undefined && P[o.sf]) {
        const a = T(P[o.sf]), top = [a[0], a[1] - SF_POST];
        cv.polyline([a, top], 4, o.accent);
        cv.circle(top[0], top[1], 6, o.accent);
    }
    // the car (the Dash, 1.0.13): on the ribbon at its height
    if (o.dot !== null && o.dot !== undefined && P[o.dot]) {
        const p = T(P[o.dot]);
        cv.circle(p[0], p[1], 15, o.accent + '4d');
        cv.circle(p[0], p[1], 10, '#ffffff');
        cv.circle(p[0], p[1], 7, o.accent);
    }
    return { exag };
}

module.exports = { Orbit, render, exagFor, YAW0, PITCH0, SPLIT_POST, SF_POST };
