'use strict';
/**
 * Zoom and pan for a map box (1.0.2, owner: the Laps page's track layout). The car gives an app one finger only (the
 * kit's ctx.onTouch: phase, x, y), so no pinch: a double tap zooms in 2x centred on the spot (2x, 4x, then back to the
 * whole map), + / - buttons step 2x (1x .. 8x), Fit goes back, and a drag moves the map while zoomed.
 *
 *   const z = new MapZoom();
 *   ctx.onTouch((ph, x, y) => z.touch(ph, x, y, Date.now(), rect, skip));   // true = gesture taken (rect = map box,
 *                                                                            //   skip = button rects left to the kit)
 *   const f = z.wrap(map, area);          // map: fitted screen point at 1x -> screen point now
 *   z.zoomIn() / z.zoomOut() / z.fit();   // the buttons
 *
 * The view: z (zoom) and f = the 1x point shown at the area's centre; clamped so the map never leaves the box.
 */

const MAX_Z = 8, TAP_PX = 14, TAP_MS = 350, DOUBLE_MS = 400, DOUBLE_PX = 60;

class MapZoom {
    constructor() { this.fit(); this.lastTap = null; this.down = null; this.area = null; }

    fit() { this.z = 1; this.f = null; }
    get zoomed() { return this.z > 1; }

    zoomIn(at) { this._set(Math.min(MAX_Z, this.z * 2), at); }
    zoomOut() { this._set(Math.max(1, this.z / 2)); }

    /** at = a screen point to centre on (double tap), else the centre stays. */
    _set(z, at) {
        const a = this.area;
        if (!a) { this.z = z; return; }
        const c = this._c(a), f = this.f || c;
        const p = at ? [f[0] + (at[0] - c[0]) / this.z, f[1] + (at[1] - c[1]) / this.z] : f;
        this.z = z; this.f = z === 1 ? null : p; this._clamp();
    }

    _c(a) { return [a.x + a.w / 2, a.y + a.h / 2]; }

    /** f stays inside the box (any corner can be brought to the centre; the map can't be dragged away). */
    _clamp() {
        const a = this.area; if (!a || !this.f) return;
        this.f = [Math.max(a.x, Math.min(a.x + a.w, this.f[0])), Math.max(a.y, Math.min(a.y + a.h, this.f[1]))];
        if (this.z === 1) this.f = null;
    }

    /** The drawing map at the current zoom: map = 1x fitter (local -> screen), area = the box drawn into. */
    wrap(map, area) {
        this.area = area;
        if (this.z === 1 || !this.f) return map;
        const c = this._c(area), z = this.z, f = this.f;
        return (q) => { const s = map(q); return [c[0] + (s[0] - f[0]) * z, c[1] + (s[1] - f[1]) * z]; };
    }

    /**
     * ctx.onTouch: takes a gesture that starts inside rect and not on a skip rect (the buttons). A drag pans (zoomed),
     * a double tap zooms. Returns true while it owns the gesture (the page then neither scrolls nor taps).
     */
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
            if (d.moved && this.zoomed && this.f) { this.f = [this.f[0] - (x - d.lx) / this.z, this.f[1] - (y - d.ly) / this.z]; this._clamp(); }
            d.lx = x; d.ly = y;
            return true;
        }
        if (phase === 3) {
            this.down = null;
            if (d.moved || now - d.t > TAP_MS) { this.lastTap = null; return true; }
            const L = this.lastTap;
            if (L && now - L.t < DOUBLE_MS && Math.hypot(x - L.x, y - L.y) < DOUBLE_PX) {
                this.lastTap = null;
                if (this.z >= 4) this.fit(); else this.zoomIn([x, y]);
                return 'double';
            }
            this.lastTap = { x, y, t: now };
            return true;
        }
        return false;
    }
}

/** Cuts a polyline to a rect (Liang-Barsky per segment): [[pts], ...] runs inside it. */
function clipPolyline(pts, r) {
    const out = []; let run = null;
    const x0 = r.x, y0 = r.y, x1 = r.x + r.w, y1 = r.y + r.h;
    for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i], dx = b[0] - a[0], dy = b[1] - a[1];
        let t0 = 0, t1 = 1, ok = true;
        [[-dx, a[0] - x0], [dx, x1 - a[0]], [-dy, a[1] - y0], [dy, y1 - a[1]]].forEach(([p, q]) => {
            if (!ok) return;
            if (p === 0) { if (q < 0) ok = false; return; }
            const t = q / p;
            if (p < 0) { if (t > t1) ok = false; else if (t > t0) t0 = t; } else { if (t < t0) ok = false; else if (t < t1) t1 = t; }
        });
        if (!ok) { run = null; continue; }
        const A = t0 > 0 ? [a[0] + dx * t0, a[1] + dy * t0] : a, B = t1 < 1 ? [a[0] + dx * t1, a[1] + dy * t1] : b;
        if (!run || t0 > 0) { run = [A]; out.push(run); }
        run.push(B);
        if (t1 < 1) run = null;
    }
    return out.filter((x) => x.length > 1);
}

module.exports = { MapZoom, clipPolyline, MAX_Z };
