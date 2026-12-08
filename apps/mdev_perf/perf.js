'use strict';
/**
 * perf.js - acceleration timing (owner, 2026-12-02): 0-100, 100-200, 200-250, 200-300, 250-300 km/h, the run's
 * speed trace, distance, time, height and slope; the run history (kept until Clear history).
 *
 * Own code (the idea of a GPS performance meter, nothing taken from any other app).
 *
 * Feed it samples, oldest first:   feed({ t, kmh, alt, src, hz, sats })
 *   t     ms. USB GPS: the GPS's own UTC time of the fix (10 Hz): every time below comes from those. Car: this clock.
 *   kmh   speed. USB GPS: its Doppler ground speed (RMC). Car: the road speed (Vehicle2, polled 10 Hz).
 *   alt   metres above sea level, or null (alt arrives at 1 Hz from the car's GPS: only on the samples that have one).
 *   src   'usb' | 'car' | 'demo'. A run whose source changes halfway is dropped (the clocks differ).
 *
 * A RUN = one acceleration. It starts:
 *   - standing: the car stood still (< 1 km/h) for at least 1 s, then moves. Its start (t0) is put where the speed
 *     line meets 0: a straight line through the samples between 2 and 25 km/h, extrapolated (the car left somewhere
 *     between two samples, and the first metres creep below any GPS's noise);
 *     with Rollout on, 0-xxx times start once the car has moved 1 ft (0.3048 m), as drag strips do.
 *   - rolling: the speed rose 5 km/h within the last 2 s, AND it is at most 10 km/h under a range's low value (owner,
 *     1.0.2: 90 for 100-x, 190 for 200-x, 240 for 250-300) with that value still ahead: it starts where the speed rose
 *     through that point (interpolated; from the 2 s window's lowest sample when it was already above it). Faster
 *     ranges come with the same run (a run from 90 times 100-200, 200-250, ... too). An acceleration from 60 starts at
 *     90, not at 65; one that ends under 90 is no run.
 * It ends when the speed falls 5 km/h below its peak (lift / brake), after 3 s with no new peak (a top speed held),
 * on a gap in samples (> 1.5 s), or after 120 s. The run's time and distance go to where it first came within
 * 1 km/h of its top speed.
 * Every range the run passed through is timed between its two crossings, each interpolated between samples
 * (at 10 Hz and 250 km/h a sample is 7 m apart; interpolated the times are good to about 0.01 s).
 *   0-xxx only from a standing start. a-b: the first upward crossing of a, then the first of b after it.
 * Distance: the speed integrated (trapezoid). Height: the GPS altitude at the end minus at the start (interpolated
 * between altitude samples). Slope: height / distance x 100 (%; + = uphill).
 */
const fs = require('fs');
const path = require('path');

const RANGES = [[0, 100], [100, 200], [200, 250], [200, 300], [250, 300]];
const rangeKey = (r) => r[0] + '-' + r[1];
const STILL_KMH = 1;             // below this the car stands
const STILL_MS = 1000;           // ... for this long: a standing start is armed
const ROLL_KMH = 5;              // a rolling run: +5 km/h within ROLL_MS
const ROLL_MS = 2000;
const ROLL_LEAD_KMH = 10;        // a rolling run starts this far under a range's low value (owner, 1.0.2)
const ROLL_LOWS = Array.from(new Set(RANGES.map((r) => r[0]).filter((v) => v > 0))).sort((a, b) => a - b);   // 100, 200, 250
const END_DROP_KMH = 5;          // the run ends this far under its peak
const GAP_MS = 1500;
const MAX_RUN_MS = 120000;
const FLAT_MS = 3000;            // no new peak (+1 km/h) for this long: the run ends (top speed held, limiter)
const ROLLOUT_M = 0.3048;
const TRACE_MAX = 1500;          // points kept per run (10 Hz: 150 s)
const HISTORY_MAX = 500;

/** Interpolated time / distance / altitude where the speed first rises through v, from index i0 on; null if never. */
function crossUp(tr, v, i0) {
    for (let i = Math.max(1, i0 || 1); i < tr.length; i++) {
        const a = tr[i - 1], b = tr[i];
        if (a.kmh < v && b.kmh >= v) {
            const f = (v - a.kmh) / (b.kmh - a.kmh);
            return { i, t: a.t + f * (b.t - a.t), d: a.d + f * (b.d - a.d) };
        }
    }
    return null;
}

/** Time where the distance first reaches d. */
function atDist(tr, d) {
    for (let i = 1; i < tr.length; i++) {
        const a = tr[i - 1], b = tr[i];
        if (b.d >= d && b.d > a.d) { const f = (d - a.d) / (b.d - a.d); return a.t + f * (b.t - a.t); }
    }
    return null;
}

/** Altitude at time t: interpolated between the samples that have one (null if none within 1.5 s each side). */
function altAt(tr, t) {
    let a = null, b = null;
    for (const p of tr) {
        if (p.alt === null || p.alt === undefined) continue;
        if (p.t <= t) a = p;
        if (p.t >= t) { b = p; break; }
    }
    if (a && b) return b.t === a.t ? a.alt : a.alt + (t - a.t) / (b.t - a.t) * (b.alt - a.alt);
    const n = a || b;
    return n && Math.abs(n.t - t) <= 1500 ? n.alt : null;
}

const r1 = (x) => (x === null || x === undefined ? null : Math.round(x * 10) / 10);
const r2 = (x) => (x === null || x === undefined ? null : Math.round(x * 100) / 100);

/** From start time / distance ta, da to tb, db: { ms, m, h, slope }. */
function segment(tr, ta, da, tb, db) {
    const ha = altAt(tr, ta), hb = altAt(tr, tb), m = db - da;
    const h = ha !== null && hb !== null ? hb - ha : null;
    return { ms: Math.round(tb - ta), m: r1(m), h: r1(h), slope: h !== null && m > 5 ? r2(h / m * 100) : null };
}

/**
 * A finished run's results. tr: [{ t, kmh, alt, d }] (d: metres from the first sample).
 * Returns { ranges: { '0-100': seg, ... }, startT, peakKmh, peakT, total: seg } or null (nothing timed).
 */
function analyse(tr, standing, rollout) {
    if (tr.length < 3) return null;
    // the run's end: where it first came within 1 km/h of its top speed (a top speed held a while is not the run)
    const top = Math.max.apply(null, tr.map((p) => p.kmh));
    const peak = tr.findIndex((p) => p.kmh >= top - 1);
    const upTo = tr.slice(0, peak + 1);
    let t0 = null, d0 = 0;
    if (standing) {
        // the launch: a straight line through the samples between 2 and 25 km/h (least squares), back to 0 km/h. The
        // last stopped sample can't be used: the car left somewhere between it and the next one.
        const pts = upTo.filter((q) => q.kmh >= 2 && q.kmh <= 25);
        let a = null, tz = null;
        if (pts.length >= 2) {
            const n = pts.length, mt = pts.reduce((x, q) => x + q.t, 0) / n, mv = pts.reduce((x, q) => x + q.kmh, 0) / n;
            const sxy = pts.reduce((x, q) => x + (q.t - mt) * (q.kmh - mv), 0), sxx = pts.reduce((x, q) => x + (q.t - mt) * (q.t - mt), 0);
            if (sxx > 0 && sxy > 0) { a = sxy / sxx; tz = mt - mv / a; }
        }
        if (a === null) {                                          // a launch too hard for 2 samples there: 1 -> 10 km/h
            const c1 = crossUp(upTo, STILL_KMH), c10 = c1 && crossUp(upTo, 10, c1.i);
            if (c1 && c10 && c10.t > c1.t) { a = (10 - STILL_KMH) / (c10.t - c1.t); tz = c1.t - STILL_KMH / a; }
        }
        if (a !== null) {
            t0 = tz;
            // the distance at t0: the trace's distance at the first moving sample, less what the line covers up to it
            const f = upTo.find((q) => q.kmh >= 2) || upTo[1];
            const vf = Math.max(0, a * (f.t - t0));                 // km/h at f on the line
            d0 = f.d - (vf / 3.6) * ((f.t - t0) / 1000) / 2;
        }
    }
    const out = {};
    let any = false;
    for (const r of RANGES) {
        let start;
        if (r[0] === 0) {
            if (t0 === null) continue;
            start = { t: t0, d: d0 };
            if (rollout) { const tr0 = atDist(upTo, d0 + ROLLOUT_M); if (tr0 === null) continue; start = { t: tr0, d: d0 + ROLLOUT_M }; }
        } else {
            const c = crossUp(upTo, r[0]);
            if (!c) continue;
            start = c;
        }
        const end = crossUp(upTo, r[1], start.i || 1);
        if (!end || end.t <= start.t) continue;
        out[rangeKey(r)] = Object.assign(segment(tr, start.t, start.d, end.t, end.d), { v0: r[0], v1: r[1] });
        any = true;
    }
    if (!any) return null;
    const s = t0 !== null ? { t: t0, d: d0 } : { t: tr[0].t, d: tr[0].d };
    return { ranges: out, startT: s.t, peakKmh: r1(top), peakT: tr[peak].t, total: segment(tr, s.t, s.d, tr[peak].t, tr[peak].d) };
}

/**
 * A rolling run's first points (owner, 1.0.2): pts = the window from its lowest sample to now. The lowest range low L
 * still ahead (L > the window's low) with the speed now at least L - 10: the run starts where the speed rose through
 * L - 10 (a point interpolated there), or at the window's low when that was already above L - 10. null: no range
 * close enough yet (the run waits; it may start on a later sample).
 */
function rollStart(pts, kmh) {
    const lowK = pts[0].kmh;
    const L = ROLL_LOWS.find((v) => v > lowK && kmh >= v - ROLL_LEAD_KMH);
    if (L === undefined) return null;
    const A = L - ROLL_LEAD_KMH;
    if (lowK >= A) return pts;
    for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i];
        if (a.kmh < A && b.kmh >= A) {
            const f = (A - a.kmh) / (b.kmh - a.kmh);
            const alt = a.alt !== null && b.alt !== null ? a.alt + f * (b.alt - a.alt) : f < 0.5 ? a.alt : b.alt;
            const at = { t: a.t + f * (b.t - a.t), kmh: A, alt };
            return b.kmh === A ? pts.slice(i) : [at].concat(pts.slice(i));
        }
    }
    return null;
}

/**
 * The highest longitudinal acceleration (g) over a range of a stored run (owner, 1.0.3: shown on the range detail):
 * from the GPS speed, each point's slope over +-2 samples (~0.4 s at 10 Hz: one sample's speed noise would swing it),
 * using only the points between where the speed first reaches v0 and where it first reaches v1. null: too few points.
 */
const ACCEL_HALF = 2;
function maxAccelG(run, v0, v1) {
    const tr = (run && run.trace) || [];
    const i0 = tr.findIndex((q) => q[1] >= v0);
    if (i0 < 0) return null;
    let i1 = tr.findIndex((q, i) => i >= i0 && q[1] >= v1);
    if (i1 < 0) i1 = tr.length - 1;
    let best = null;
    for (let i = i0; i <= i1; i++) {
        const a = tr[Math.max(i0, i - ACCEL_HALF)], b = tr[Math.min(i1, i + ACCEL_HALF)];      // inside the range only
        const dt = (b[0] - a[0]) / 1000;
        if (dt <= 0) continue;
        const g = ((b[1] - a[1]) / 3.6) / dt / 9.81;
        if (best === null || g > best) best = g;
    }
    return best === null ? null : Math.round(best * 100) / 100;
}

class PerfMeter {
    /** opts.rollout: () => true / false (Settings "Rollout 1 ft"). */
    constructor(opts) {
        this.rollout = (opts && opts.rollout) || (() => false);
        this.prev = null;
        this.stillSince = null;
        this.win = [];                 // the last ROLL_MS of samples (rolling starts)
        this.run = null;               // { standing, src, tr, peak, hzSum, n, sats }
        this.lastRun = null;
    }

    get phase() { return this.run ? 'run' : this.ready ? 'ready' : 'wait'; }
    get ready() { return this.stillSince !== null && this.prev && this.prev.t - this.stillSince >= STILL_MS; }

    /** One sample; returns { type: 'start' } / { type: 'run', run } / { type: 'drop', why } or null. */
    feed(s) {
        if (!s || typeof s.t !== 'number' || typeof s.kmh !== 'number' || !isFinite(s.kmh)) return null;
        const kmh = Math.max(0, s.kmh), p = { t: s.t, kmh, alt: typeof s.alt === 'number' ? s.alt : null };
        const prev = this.prev;
        if (prev && p.t <= prev.t) return null;                               // time went back
        const gap = prev && p.t - prev.t > GAP_MS;
        const wasReady = this.ready;
        this.prev = Object.assign({ src: s.src }, p);
        let ev = null;
        if (this.run && (gap || s.src !== this.run.src)) { ev = { type: 'drop', why: gap ? 'gap in samples' : 'speed source changed' }; this.run = null; }
        if (gap) { this.win = []; this.stillSince = null; }
        // standing still
        if (kmh < STILL_KMH) { if (this.stillSince === null) this.stillSince = p.t; } else if (!this.run) this.stillSince = wasReady ? this.stillSince : null;
        this.win.push(p); while (this.win.length && p.t - this.win[0].t > ROLL_MS) this.win.shift();

        if (!this.run) {
            if (kmh >= STILL_KMH && wasReady && prev && !gap) {
                this._begin(true, [prev, p], s);
                this.stillSince = null;
                return { type: 'start', standing: true };
            }
            const low = this.win.reduce((m, q) => (q.kmh < m.kmh ? q : m), this.win[0]);
            if (kmh >= STILL_KMH && low && kmh - low.kmh >= ROLL_KMH && !this.ready) {
                const pts = rollStart(this.win.slice(this.win.indexOf(low)), kmh);
                if (pts) { this._begin(false, pts, s); return ev || { type: 'start', standing: false }; }
            }
            return ev;
        }
        const R = this.run;
        const last = R.tr[R.tr.length - 1];
        p.d = last.d + ((last.kmh + kmh) / 2 / 3.6) * ((p.t - last.t) / 1000);
        R.tr.push(p);
        if (typeof s.hz === 'number') { R.hzSum += s.hz; R.n++; }
        if (typeof s.sats === 'number') R.sats = R.sats === null ? s.sats : Math.min(R.sats, s.sats);
        if (kmh > R.peak) R.peak = kmh;
        if (kmh >= R.peakUp + 1) { R.peakUp = kmh; R.peakAt = p.t; }
        // the end: under the peak (lift / brake), top speed held FLAT_MS, stopped again (a creep), or too long
        if (kmh <= R.peak - END_DROP_KMH || p.t - R.peakAt > FLAT_MS || (kmh < STILL_KMH && p.t - R.tr[0].t > 300) || p.t - R.tr[0].t > MAX_RUN_MS) {
            const e = this._end();
            if (kmh < STILL_KMH) this.stillSince = p.t;
            return e;
        }
        return null;
    }

    _begin(standing, pts, s) {
        let d = 0;
        const tr = pts.map((q, i) => { if (i) d += ((pts[i - 1].kmh + q.kmh) / 2 / 3.6) * ((q.t - pts[i - 1].t) / 1000); return { t: q.t, kmh: q.kmh, alt: q.alt, d }; });
        const peak = Math.max.apply(null, tr.map((q) => q.kmh));
        this.run = { standing, src: s.src, tr, peak, peakUp: peak, peakAt: tr[tr.length - 1].t, hzSum: 0, n: 0, sats: null, rollout: !!this.rollout() };
    }

    _end() {
        const R = this.run;
        this.run = null;
        this.win = [];
        const a = analyse(R.tr, R.standing, R.rollout);
        if (!a) return { type: 'drop', why: 'no range reached' };
        // the trace for the graph: from the run's start to its peak (+1 s), times from the start, at most TRACE_MAX points
        let pts = R.tr.filter((q) => q.t <= a.peakT + 1000);
        if (pts.length > TRACE_MAX) { const k = pts.length / TRACE_MAX; pts = Array.from({ length: TRACE_MAX }, (_, i) => pts[Math.floor(i * k)]); }
        const run = {
            id: stamp(new Date()), date: new Date().toISOString(), src: R.src, standing: R.standing, rollout: R.rollout,
            hz: R.n ? r1(R.hzSum / R.n) : null, sats: R.sats, peak: a.peakKmh, ranges: a.ranges,
            runMs: a.total.ms, distM: a.total.m, heightM: a.total.h, slope: a.total.slope,
            trace: pts.map((q) => [Math.round(q.t - a.startT), r1(q.kmh), r1(q.d), q.alt === null ? null : r1(q.alt)]),
        };
        this.lastRun = run;
        return { type: 'run', run };
    }

    /** The running run for the live graph: { standing, trace: [[ms, kmh]], peak } or null. */
    live() {
        const R = this.run;
        if (!R) return null;
        const t0 = R.tr[0].t;
        return { standing: R.standing, peak: R.peak, trace: R.tr.map((q) => [q.t - t0, q.kmh, q.d]) };
    }
}

const stamp = (d) => d.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
const csvCell = (v) => { const s = v === null || v === undefined ? '' : String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
const sec = (ms) => (typeof ms === 'number' ? (ms / 1000).toFixed(2) : '');

/**
 * History: every run, kept in <dataDir>/perf.json until Clear history. CSVs in <dataDir>/runs/ (Save USB and the
 * App Manager copy them to <VIN>_logs/Performance/runs/): runs.csv (one row a run, with the driver) and
 * run_<id>.csv (its trace: time, speed, distance, altitude).
 */
const SUM_COLS = ['date', 'driver', 'source', 'gps_hz', 'gps_sats_min', 'standing', 'rollout'].concat(
    ...RANGES.map((r) => [rangeKey(r) + '_s', rangeKey(r) + '_m', rangeKey(r) + '_slope_pct', rangeKey(r) + '_valid']),
    ['peak_kmh', 'run_s', 'run_m', 'height_m', 'slope_pct', 'valid', 'status', 'slope_limit_pct', 'trace_file']);

/**
 * Valid = not steeper downhill than the limit (owner, 0.1.1: Settings "Valid run: slope at least", default -1 %).
 * x = a range ({ slope }) or a run ({ slope }); a slope of null (no altitude) can't be checked and counts as valid.
 * Checked when shown, so a new limit applies to the whole history.
 */
const DEFAULT_SLOPE_LIMIT = -1;
function validOf(x, limit) {
    const l = typeof limit === 'number' && isFinite(limit) ? limit : DEFAULT_SLOPE_LIMIT;
    return !!x && (typeof x.slope !== 'number' || x.slope >= l - 1e-9);
}

/**
 * The run's status (owner, 0.1.8) from its RANGES, each checked by its own slope (validOf):
 *   'valid'    every range valid            (green)
 *   'partial'  some valid, some invalid     (yellow)
 *   'invalid'  every range invalid          (red)
 *   'nochk'    no range has a slope (no altitude): can't be checked, counts as valid for bests
 * Returns { status, valid, total } (valid / total = ranges).
 */
function runStatus(run, limit) {
    const xs = RANGES.map((g) => run && run.ranges && run.ranges[rangeKey(g)]).filter(Boolean);
    const valid = xs.filter((x) => validOf(x, limit)).length, total = xs.length;
    const status = !total || xs.every((x) => typeof x.slope !== 'number') ? 'nochk' : valid === total ? 'valid' : valid ? 'partial' : 'invalid';
    return { status, valid, total };
}

class History {
    /** opts.limit: () => the slope limit (%) for "valid" (bests, runs.csv). */
    constructor(dir, log, opts) {
        this.limit = (opts && opts.limit) || (() => DEFAULT_SLOPE_LIMIT);
        this.file = dir ? path.join(dir, 'perf.json') : null;
        this.csvDir = dir ? path.join(dir, 'runs') : null;
        this.log = log || { info() {}, warn() {} };
        this.runs = [];
        if (this.file) {
            try { const d = JSON.parse(fs.readFileSync(this.file, 'utf8')); if (d && Array.isArray(d.runs)) this.runs = d.runs; } catch (e) {
                if (e.code !== 'ENOENT') this.log.warn('perf: ' + this.file + ' unreadable (' + e.message + ')');
            }
        }
    }

    add(run, driver) {
        run.driver = driver || '';
        this.runs.push(run);
        if (this.runs.length > HISTORY_MAX) this.runs = this.runs.slice(-HISTORY_MAX);
        this._save();
        this._writeTrace(run);
        this._writeSummary();
    }

    clear() {
        this.runs = [];
        this._save();
        if (this.csvDir) { try { fs.readdirSync(this.csvDir).filter((n) => /\.csv$/.test(n)).forEach((n) => fs.unlinkSync(path.join(this.csvDir, n))); } catch (e) { /* none */ } }
        this.log.info('perf: history cleared');
    }

    /** The best (lowest) VALID time of each range: { '0-100': run, ... } (invalid ranges never count). */
    best(limit) {
        const b = {}, l = limit === undefined ? this.limit() : limit;
        this.runs.forEach((r) => RANGES.forEach((g) => { const k = rangeKey(g), x = r.ranges[k]; if (x && validOf(x, l) && (!b[k] || x.ms < b[k].ranges[k].ms)) b[k] = r; }));
        return b;
    }

    _save() {
        if (!this.file) return;
        try { fs.writeFileSync(this.file + '.tmp', JSON.stringify({ runs: this.runs })); fs.renameSync(this.file + '.tmp', this.file); } catch (e) { this.log.warn('perf: cannot save (' + e.message + ')'); }
    }

    _mk() { try { fs.mkdirSync(this.csvDir); } catch (e) { if (e.code !== 'EEXIST') throw e; } }

    _writeTrace(run) {
        if (!this.csvDir) return;
        try {
            this._mk();
            const rows = ['t_s,kmh,dist_m,alt_m'].concat(run.trace.map((q) => [(q[0] / 1000).toFixed(3), q[1], q[2], q[3] === null ? '' : q[3]].join(',')));
            fs.writeFileSync(path.join(this.csvDir, 'run_' + run.id + '.csv'), rows.join('\n') + '\n');
        } catch (e) { this.log.warn('perf: trace CSV (' + e.message + ')'); }
    }

    /** runs.csv again (after a run, a clear, or a new slope limit: its valid columns follow the limit). */
    rewrite() { this._writeSummary(); }

    _writeSummary() {
        if (!this.csvDir) return;
        const l = this.limit();
        const rows = [SUM_COLS.join(',')].concat(this.runs.map((r) => [r.date, r.driver, r.src, r.hz, r.sats, r.standing ? 1 : 0, r.rollout ? 1 : 0].concat(
            ...RANGES.map((g) => { const x = r.ranges[rangeKey(g)]; return x ? [sec(x.ms), x.m, x.slope, validOf(x, l) ? 1 : 0] : ['', '', '', '']; }),
            [r.peak, sec(r.runMs), r.distM, r.heightM, r.slope].concat((() => { const st = runStatus(r, l).status; return [st === 'valid' || st === 'nochk' ? 1 : 0, st]; })(), [l, 'run_' + r.id + '.csv'])).map(csvCell).join(',')));
        try {
            this._mk();
            const f = path.join(this.csvDir, 'runs.csv');
            fs.writeFileSync(f + '.tmp', rows.join('\n') + '\n');
            fs.renameSync(f + '.tmp', f);
        } catch (e) { this.log.warn('perf: runs.csv (' + e.message + ')'); }
    }
}

/** A stored run's trace as objects: [{ t (ms from the run's start), kmh, d (m) }]. */
const traceOf = (run) => (run && run.trace || []).map((q) => ({ t: q[0], kmh: q[1], d: q[2] }));

/**
 * Where a standing run starts in its trace: { t, d, i } at ms 0 (the timing's start), or after the 1 ft rollout when
 * the run used it (anchored to its stored 0-100: the trace keeps distance to 0.1 m only). null: none.
 */
function standingStart(run, tr) {
    const i0 = tr.findIndex((q) => q.t >= 0);
    if (i0 < 0) return null;
    let t0 = 0, d0 = tr[i0].d;
    if (i0 > 0) { const a = tr[i0 - 1], b = tr[i0], f = (0 - a.t) / (b.t - a.t); d0 = a.d + f * (b.d - a.d); }
    if (run.rollout) {
        const r = run.ranges && run.ranges['0-100'], c100 = r && crossUp(tr, 100, Math.max(1, i0));
        const tr0 = c100 ? c100.t - r.ms : atDist(tr, d0 + ROLLOUT_M);
        if (tr0 !== null) { t0 = tr0; d0 = c100 ? distAt(tr, tr0) : d0 + ROLLOUT_M; }
    }
    return { t: t0, d: d0, i: Math.max(1, i0) };
}
/** Distance at time t (interpolated). */
function distAt(tr, t) {
    for (let i = 1; i < tr.length; i++) {
        const a = tr[i - 1], b = tr[i];
        if (b.t >= t) { const f = b.t > a.t ? (t - a.t) / (b.t - a.t) : 0; return a.d + f * (b.d - a.d); }
    }
    return tr[tr.length - 1].d;
}

/**
 * A run's speed in blocks of `step` km/h (0.1.8, owner: History > run > a range). range: [v0, v1] (one of RANGES the run
 * timed); without it, the span of all its timed ranges. Never outside a timed range (owner). From the stored trace, so
 * old runs too. Each block ends where the speed first rises through its upper speed (interpolated, as the ranges);
 * totalMs ("ABSOLUTE") from the range's start, timed as the range is: from 0 = the run's start (standingStart), else
 * where the speed first rises through v0. Returns { from, to, rows: [{ v0, v1, ms, totalMs, t (ms in the trace) }],
 * startT } (rows empty: nothing timed).
 */
function splits(run, step, range) {
    step = step || 10;
    const none = { from: null, to: null, rows: [], startT: null };
    const tr = traceOf(run);
    const timed = RANGES.filter((r) => run && run.ranges && run.ranges[rangeKey(r)]);
    if (tr.length < 2 || !timed.length) return none;
    const from = range ? range[0] : Math.min.apply(null, timed.map((r) => r[0]));
    const to = range ? range[1] : Math.max.apply(null, timed.map((r) => r[1]));
    let start;
    if (from === 0) {
        start = run.standing ? standingStart(run, tr) : null;
        if (!start) return none;
        start.v = 0;
    } else {
        const c = crossUp(tr, from);
        if (!c) return none;
        start = { v: from, t: c.t, i: c.i };
    }
    const rows = [];
    let prev = start;
    for (let v = from + step; v <= to; v += step) {
        const c = crossUp(tr, v, prev.i);
        if (!c || c.t < prev.t) break;
        rows.push({ v0: v - step, v1: v, ms: Math.round(c.t - prev.t), totalMs: Math.round(c.t - start.t), t: c.t });
        prev = { v, t: c.t, i: c.i };
    }
    // one range: its end anchored to its stored time (the trace keeps speed to 0.1 km/h: a crossing can move a few ms),
    // so ABSOLUTE at its end is exactly the range's time
    const x = range && run.ranges[rangeKey(range)], last = rows[rows.length - 1];
    if (x && last && last.v1 === to && Math.abs(x.ms - last.totalMs) < 100) {
        last.ms += x.ms - last.totalMs; last.t += x.ms - last.totalMs; last.totalMs = x.ms;
    }
    return { from, to, rows, startT: start.t };
}

/** The drag-strip distances (owner, 0.1.8): name, metres. */
const DRAG = [['60 ft', 18.288], ['330 ft', 100.584], ['1/8 mile', 201.168], ['1000 ft', 304.8], ['1/4 mile', 402.336],
    ['1/2 mile', 804.672], ['1 km', 1000], ['1 mile', 1609.344]];

/**
 * A standing run's time and speed at each drag distance it covered: [{ name, m, ms, kmh }] (from the run's start, or
 * from the end of the 1 ft rollout when it used it, as drag strips time it). A rolling run: [] (no start line).
 */
function dragTimes(run) {
    const tr = traceOf(run);
    if (!run || !run.standing || tr.length < 2) return [];
    const s = standingStart(run, tr);
    if (!s) return [];
    const out = [];
    for (const [name, m] of DRAG) {
        const want = s.d + m;
        let hit = null;
        for (let i = 1; i < tr.length && !hit; i++) {
            const a = tr[i - 1], b = tr[i];
            if (b.t > s.t && b.d >= want && b.d > a.d) { const f = (want - a.d) / (b.d - a.d); hit = { t: a.t + f * (b.t - a.t), kmh: a.kmh + f * (b.kmh - a.kmh) }; }
        }
        if (!hit) break;
        out.push({ name, m, ms: Math.round(hit.t - s.t), kmh: Math.round(hit.kmh * 10) / 10 });
    }
    return out;
}

module.exports = { PerfMeter, History, analyse, rollStart, maxAccelG, crossUp, altAt, splits, runStatus, dragTimes, traceOf, DRAG, RANGES, rangeKey, SUM_COLS, validOf, DEFAULT_SLOPE_LIMIT };
