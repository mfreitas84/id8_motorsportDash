'use strict';
/**
 * laps.js - lap timing on a saved circuit, run timing on a saved stage, and the lap session (0.1.39).
 *
 * Timing lines come from the track (tracks.js / maker.js): a circuit's start_finish { a, b }, a stage's start and
 * finish gates. Each gate is a 24 m line across the road, made a little longer here (GATE_EXT_M each side) so a
 * car on the edge of a wide track still crosses it.
 *
 * Feed it positions, oldest first:  feed(ts, lat, lon, src)
 *   ts   ms. A USB GPS gives its own UTC time per fix (10 Hz): the crossing time comes from those, not from when
 *        the head unit got the line. Without it, the car's fused 10 Hz position (1 Hz GPS + dead reckoning) is
 *        used with this clock: the lap is marked approx.
 *   src  'usb' | 'car'. A lap whose positions changed source halfway is not timed (the two clocks differ).
 * Between two positions that straddle a gate, the crossing time is interpolated along the segment: at 10 Hz the
 * car moves ~4 m per fix at 150 km/h, and the time is good to a few hundredths of a second.
 *
 * A circuit lap needs at least the track's min_lap_s (else 20 s): no double count when the car wobbles on the
 * line. There is no upper limit on a lap's time (slow / cool-down laps are timed); a lap is dropped only when the car
 * stands still for 2 min (pits, parked) or after 60 min. Standing still 2 min also ENDS THE RUN: the next crossing starts
 * a new run (run 2, 3, ... in the session), as leaving the track and coming back does. The direction of the first crossing is the direction of the lap; crossings the other way are ignored.
 *
 * SESSION (owner, 2026-12-02): every timed lap of every run goes into the session until "Clear session" (Laps
 * page). A run = one visit to a track (timing starts at its first crossing). The session is kept in
 * <dataDir>/laps.json across app restarts, and written as a CSV to <dataDir>/laps/laps_<start>.csv after every lap
 * (Save USB and the App Manager copy it to <VIN>_logs/Track Dash/laps/), with the driver of each lap.
 * The best lap of each track is kept for good, also after Clear session. A lap timed on the car's GPS can be the
 * track's best only while no USB GPS lap is (a USB GPS lap replaces a car-timed best: the more exact clock wins).
 * Each lap also keeps the GPS it was timed with: src, its fix rate (gps_hz, mean over the lap) and its lowest
 * satellite count (gps_sats_min), and its top speed (vmax, km/h, the car's road speed), from note(hz, sats, kmh)
 * called every sample.
 *
 *   laps.json { "best": { "<trackId>": { "ms", "date", "driver", "src" } },
 *               "session": { "id", "started", "runs", "laps": [{ "track", "name", "run", "lap", "ms", "date", "src", "approx", "driver" }],
 *                            "traces": { "<trackId>": { "run", "lap", "ms", "driver", "pts": [[lat, lon, kmh, g, gLat, gLong]] } } } }
 *
 *   const lt = new LapTimer(dataDir, log, { driver: () => 'Driver 1' });
 *   lt.setTrack(track);                 // the detected track (null: none); another track = a new run when timed
 *   lt.feed(ts, lat, lon, 'usb');      // every fix
 *   lt.sample(lat, lon, kmh, g, gLat, gLong, alt, ts, ch);   // every sample: the lap's path (the session best's is kept: traceOf(id));
 *                                       // ts = the feed's clock, ch = { thr, brk, steer, rpm, gear, boost, iat, oil, cool } (1.0.14)
 *   lt.view(ts)                         // Dash: { kind, running, curMs, lastMs, bestMs, bestEver, pred, ... } or null
 *
 * PREDICTION (1.0.4, owner): every timed lap keeps its path in time (a point every 4 m: lat, lon, ms since the line).
 * The fastest lap with a path becomes the track's reference (laps.json refs[trackId].all), and each driver's fastest
 * theirs (refs[trackId].drivers[name]); kept for good, like the bests. While a lap runs, each position is matched to
 * the reference's path (the nearest point of it, near the last match): delta = time now - the reference's time there,
 * predicted lap = reference lap + delta. opts.ref: () => 'track' | 'driver' (Settings "Predict against"), read at each
 * lap's start.
 *   lt.sessionView()                    // Laps page
 *   lt.clearSession()
 */
const fs = require('fs');
const path = require('path');
const geo = require('./geo');

const GATE_EXT_M = 6;            // the gate, this much longer at each end
const MAX_SEG_M = 120;           // two positions further apart than this (a gap, a jump): no crossing between them
const MAX_GAP_MS = 2500;         // ... or this far apart in time
const MIN_LAP_S = 20;
// A lap is dropped only when the car stood still (pits, parked: STOP_MS within STOP_M of one spot) or after LAP_MAX_MS.
// No limit on how slow a lap may be (1.0.4, owner: cool-down laps; the 5 min limit before dropped every Nordschleife lap).
const STOP_MS = 2 * 60000;
const STOP_M = 15;
const LAP_MAX_MS = 60 * 60000;
const num = (x) => (typeof x === 'number' && isFinite(x) ? x : null);
const WX_TRIES = 3;               // internet weather: tries a record (1.0.6, owner: a few times only)
const SESSION_MAX = 2000;        // laps kept in one session (the oldest go first)
const TRACE_MAX = 9000;
const PATH_STEP_M = 4;           // the prediction path: a point every this many metres (~1200 a 4.6 km lap)
const PRED_OFF_M = 40;           // further than this from the reference lap's path: no prediction (pits, another road)         // points of one lap path (15 min at 10 Hz): sample() stops there

/** Where segment p0->p1 crosses gate a->b (local [x, y]): { f (0..1 along p0->p1), side (+1 / -1) } or null. */
function crossing(p0, p1, a, b, ext) {
    const dx = p1[0] - p0[0], dy = p1[1] - p0[1], ex = b[0] - a[0], ey = b[1] - a[1];
    const den = dx * ey - dy * ex;
    if (Math.abs(den) < 1e-9) return null;                               // parallel
    const f = ((a[0] - p0[0]) * ey - (a[1] - p0[1]) * ex) / den;
    const u = ((a[0] - p0[0]) * dy - (a[1] - p0[1]) * dx) / den;
    const glen = Math.hypot(ex, ey), e = glen > 0 ? ext / glen : 0;
    if (f <= 0 || f > 1 || u < -e || u > 1 + e) return null;      // f 0 excluded: a fix right on the line counts once
    return { f, side: den > 0 ? 1 : -1 };
}

/** 83456 -> "1:23.45"; 9876 -> "9.87" (cut, not rounded, as lap timers show); digits: 2 (hundredths) or 1. */
function lapText(ms, digits) {
    if (typeof ms !== 'number' || !isFinite(ms)) return '-:--.--';
    const dg = digits === 1 ? 1 : 2, k = Math.pow(10, dg);
    const tot = Math.floor((ms / 1000) * k + 1e-6) / k, m = Math.floor(tot / 60), s = tot - m * 60;
    const ss = s.toFixed(dg);
    return m ? m + ':' + (s < 10 ? '0' : '') + ss : ss;
}

/** +0.42 / -1.07 (seconds, sign always shown). */
function deltaText(ms) {
    if (typeof ms !== 'number' || !isFinite(ms)) return '';
    const s = Math.round(ms / 10) / 100;
    return (s >= 0 ? '+' : '-') + Math.abs(s).toFixed(2);
}

const stamp = (iso) => iso.slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
const csvCell = (v) => { const s = v === null || v === undefined ? '' : String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
const CSV_COLS = ['session', 'date', 'track', 'track_name', 'run', 'lap', 'time_s', 'time', 'diff_s', 'session_best', 'track_best', 'top_speed_kmh', 'source', 'approx', 'gps_hz', 'gps_sats_min', 'driver'];

class LapTimer {
    /** opts.driver: () => the driver's name (Settings > Driver), written with each lap. dir null: nothing written (demo). */
    constructor(dir, log, opts) {
        this.file = dir ? path.join(dir, 'laps.json') : null;
        this.csvDir = dir ? path.join(dir, 'laps') : null;
        this.log = log || { info() {}, warn() {} };
        this.driver = (opts && opts.driver) || (() => '');
        this.refMode = (opts && opts.ref) || (() => 'track');      // prediction against: 'track' (any driver) | 'driver'
        this.ambient = (opts && opts.ambient) || (() => null);     // the car's outside temperature now (deg C) or null
        this.data = { best: {}, top: {}, session: null, refs: {} };
        this.load();
        if (!this.data.session) this._newSession();
        this.track = null;
        this.reset();
    }

    load() {
        if (!this.file) return;
        try {
            const d = JSON.parse(fs.readFileSync(this.file, 'utf8'));
            this.data.best = d && d.best && typeof d.best === 'object' ? d.best : {};
            this.data.refs = d && d.refs && typeof d.refs === 'object' ? d.refs : {};
            this.data.top = d && d.top && typeof d.top === 'object' ? d.top : {};
            const s = d && d.session;
            this.data.session = s && Array.isArray(s.laps) && s.id ? s : null;
            // before 1.0.6 no track top speed was kept: take it from the session's laps once
            if (this.data.session) this.data.session.laps.forEach((l) => this._topSpeed(l));
        } catch (e) {
            if (e.code !== 'ENOENT') this.log.warn('laps: ' + this.file + ' unreadable (' + e.message + ')');
        }
    }

    save() {
        if (!this.file) return;
        try {
            fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.data));
            fs.renameSync(this.file + '.tmp', this.file);
        } catch (e) { this.log.warn('laps: cannot save (' + e.message + ')'); }
    }

    _newSession() {
        const now = new Date().toISOString();
        this.data.session = { id: stamp(now), started: now, runs: 0, laps: [] };
    }

    /** The CSV of the session (the file name; null before its first lap or in the demo). */
    csvName() { return this.data.session.laps.length && this.csvDir ? 'laps_' + this.data.session.id + '.csv' : null; }

    /** The whole session as CSV, rewritten after every lap (a power cut leaves the previous file, never half a file). */
    _writeCsv() {
        const name = this.csvName();
        if (!name) return;
        const S = this.data.session, best = this._sessionBests();
        const rows = [CSV_COLS.join(',')].concat(S.laps.map((l) => {
            const b = best[l.track];
            return [S.id, l.date, l.track, l.name, l.run, l.lap, (l.ms / 1000).toFixed(3), lapText(l.ms),
                b ? ((l.ms - b.ms) / 1000).toFixed(3) : '', b && b === l ? 1 : 0, this.data.best[l.track] && this.data.best[l.track].ms === l.ms ? 1 : 0,
                l.vmax, l.src, l.approx ? 1 : 0, l.gps_hz, l.gps_sats_min, l.driver].map(csvCell).join(',');
        }));
        try {
            try { fs.mkdirSync(this.csvDir); } catch (e) { if (e.code !== 'EEXIST') throw e; }
            const f = path.join(this.csvDir, name);
            fs.writeFileSync(f + '.tmp', rows.join('\n') + '\n');
            fs.renameSync(f + '.tmp', f);
        } catch (e) { this.log.warn('laps: cannot write the CSV (' + e.message + ')'); }
    }

    /** Clear session: a new, empty session (its CSV starts with its first lap). The tracks' best laps stay. */
    clearSession() {
        // the laps' paths go with the session (the CSVs stay, for the USB stick)
        if (this.csvDir) { const d = path.join(this.csvDir, 'traces'); try { fs.readdirSync(d).forEach((n) => { try { fs.unlinkSync(path.join(d, n)); } catch (e) { /* gone */ } }); } catch (e) { /* none */ } }
        this.mem = null; this._tc = null;
        this._newSession();
        this.reset();
        this.save();
        this.log.info('laps: session cleared');
    }

    /** This visit starts afresh (no lap running). */
    reset() {
        this.prev = null;               // { ts, p: [x, y], src }
        this.still = null;              // { p, ts }: where the car last moved (the stood-still check)
        this.dir = 0;                   // +1 / -1: the lap's direction across the start / finish (0 = none yet)
        this.lapStart = null;           // ts of the running lap's start (null: out-lap / not started)
        this.lapSrc = null;
        this.run = 0;                   // this visit's run number in the session (0: not timed yet)
        this.lapN = 0;                  // laps finished in this run
        this.last = null;               // the last finished lap of this visit
        this.done = null;               // stage: the finished run
    }

    setTrack(track) {
        if (this.track === track || (!this.track && !track)) return;
        const same = this.track && track && this.track.id === track.id;
        const timed = track && (track.type === 'stage' ? track.start && track.finish : track.start_finish);
        this.track = timed ? track : null;
        if (!this.track) { this.reset(); return; }
        const g0 = this.track.type === 'stage' ? this.track.start : this.track.start_finish;
        this.pl = geo.plane(g0.a);
        const loc = (g) => ({ a: this.pl.xy(g.a), b: this.pl.xy(g.b) });
        this.gates = this.track.type === 'stage' ? { start: loc(this.track.start), finish: loc(this.track.finish) } : { sf: loc(this.track.start_finish) };
        if (!same) this.reset();
    }

    get kind() { return this.track ? (this.track.type === 'stage' ? 'stage' : 'circuit') : null; }
    get minMs() { return 1000 * Math.max(MIN_LAP_S, (this.track && this.track.min_lap_s) || 0); }

    feed(ts, lat, lon, src) {
        if (!this.track || typeof lat !== 'number' || typeof lon !== 'number' || typeof ts !== 'number') return null;
        const p = this.pl.xy([lat, lon]);
        const prev = this.prev;
        this.prev = { ts, p, src };
        if (!prev || ts <= prev.ts) return null;                       // first, or time went back: next time
        if (prev.src !== src) { this._abort('source changed'); return null; }
        const seg = Math.hypot(p[0] - prev.p[0], p[1] - prev.p[1]);
        if (seg > MAX_SEG_M || ts - prev.ts > MAX_GAP_MS) { this._abort('gap in positions'); return null; }
        let event = null;
        const at = (c) => prev.ts + c.f * (ts - prev.ts);
        if (this.kind === 'circuit') {
            const c = crossing(prev.p, p, this.gates.sf.a, this.gates.sf.b, GATE_EXT_M);
            if (c && (!this.dir || c.side === this.dir)) event = this._line(at(c), src, c.side);
        } else {
            const cf = this.lapStart !== null ? crossing(prev.p, p, this.gates.finish.a, this.gates.finish.b, GATE_EXT_M) : null;
            const cs = crossing(prev.p, p, this.gates.start.a, this.gates.start.b, GATE_EXT_M);
            if (cf) event = this._finish(at(cf), src);                  // the finish gate, either way across
            else if (cs) { this._start(at(cs), src); this.dir = cs.side; this.done = null; event = { type: 'start' }; }
        }
        // standing still: where the car is now vs where it last moved (an anchor moved on every STOP_M)
        if (!this.still || Math.hypot(p[0] - this.still.p[0], p[1] - this.still.p[1]) > STOP_M) this.still = { p, ts };
        // stood still 2 min (pits, paddock): the running lap is dropped and the next outing is a NEW RUN (1.0.4, owner:
        // no manual reset between outings); the next crossing starts it, in whatever direction
        if (ts - this.still.ts > STOP_MS && (this.lapStart !== null || this.run)) {
            this._abort('stood still for 2 min');
            if (this.run) this.log.info('laps: run ' + this.run + ' ended (stood still 2 min)');
            const keep = this.still;
            this.reset();
            this.still = keep;
            this.prev = { ts, p, src };
            return null;
        }
        if (this.lapStart !== null && ts - this.lapStart > LAP_MAX_MS) this._abort('no crossing for 60 min');
        if (this.lapStart !== null && ts >= this.lapStart) this._follow(ts, lat, lon, p);
        return event;
    }

    _start(tc, src) {
        if (!this.run) { this.data.session.runs = (this.data.session.runs || 0) + 1; this.run = this.data.session.runs; }
        this.lapStart = tc; this.lapSrc = src;
        this.q = { hzSum: 0, n: 0, sats: null, vmax: null };
        this.trace = [];
        // prediction (1.0.4): this lap's path in time for a later reference, and the reference it is compared with
        this.path = []; this.pathXY = null; this.pred = null; this.k = 0;
        const ref = this._ref();
        this.refNow = ref ? { ms: ref.ms, driver: ref.driver, xy: ref.pts.map((q) => this.pl.xy([q[0] / 1e6, q[1] / 1e6])), t: ref.pts.map((q) => q[2]) } : null;
    }

    /**
     * The reference lap for predictions (1.0.4, owner): Settings "Predict against" = the track's best lap with a path
     * (any driver), or the best of the driver selected now (none yet: no prediction). { ms, driver, src, date, pts } or null.
     */
    _ref() {
        const r = this.track && this.data.refs[this.track.id];
        if (!r) return null;
        if (this.refMode() === 'driver') { const d = this.driver(); return d && r.drivers ? r.drivers[d] || null : null; }
        return r.all || null;
    }

    /** The running lap: a point of its path every PATH_STEP_M, and the prediction against the reference lap. */
    _follow(ts, lat, lon, p) {
        const t = ts - this.lapStart;
        const lastXY = this.pathXY;
        if (!lastXY || Math.hypot(p[0] - lastXY[0], p[1] - lastXY[1]) >= PATH_STEP_M) {
            if (this.path.length < TRACE_MAX) this.path.push([Math.round(lat * 1e6), Math.round(lon * 1e6), Math.round(t)]);
            this.pathXY = p;
        }
        const R = this.refNow;
        if (!R || R.xy.length < 2) { this.pred = null; return; }
        // where the reference lap was here: the nearest of its segments, looked for just behind / ahead of the last
        // match (a self-crossing track cannot jump), or anywhere when lost (a gap)
        const near = (i0, i1) => {
            let best = null;
            for (let i = Math.max(0, i0); i < Math.min(R.xy.length - 1, i1); i++) {
                const a = R.xy[i], b = R.xy[i + 1], dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy;
                const f = L2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2)) : 0;
                const dd = Math.hypot(p[0] - a[0] - f * dx, p[1] - a[1] - f * dy);
                if (!best || dd < best.dd) best = { i, f, dd };
            }
            return best;
        };
        let m = near(this.k - 3, this.k + 60);
        if (!m || m.dd > PRED_OFF_M) m = near(0, R.xy.length);
        if (!m || m.dd > PRED_OFF_M) { this.pred = null; return; }
        this.k = m.i;
        const tRef = R.t[m.i] + m.f * (R.t[m.i + 1] - R.t[m.i]);
        const delta = t - tRef;
        this.pred = { deltaMs: Math.round(delta), predMs: Math.round(R.ms + delta), refMs: R.ms, refDriver: R.driver || '' };
    }

    /**
     * The running lap's path (1.0.1, owner: the Laps page's track layout coloured by speed or G): a position with the
     * car's speed (km/h), total G, lateral G and longitudinal G (+ = accelerating), every sample while a lap runs. Kept
     * for the session's best lap of each track (session.traces[trackId] = { run, lap, ms, pts: [[lat, lon, kmh, g,
     * gLat, gLong, alt]] }), in laps.json until Clear session. alt (1.0.11, the 3D view) = the USB GPS altitude, m (car: none).
     */
    sample(lat, lon, kmh, g, gLat, gLong, alt, ts, ch) {
        if (this.lapStart === null || !this.trace || typeof lat !== 'number' || typeof lon !== 'number') return;
        if (this.trace.length >= TRACE_MAX) return;
        const r = (x, k) => (typeof x === 'number' && isFinite(x) ? Math.round(x * k) / k : null);
        const p = [r(lat, 1e6), r(lon, 1e6), r(kmh, 10), r(g, 100), r(gLat, 100), r(gLong, 100), r(alt, 10)];
        // 1.0.14 (Analysis page): the time since the lap's start, on the lap's own clock, and the logged channels
        if (typeof ts === 'number' && isFinite(ts)) {
            const c = ch || {};
            p.push(Math.round(ts - this.lapStart), r(c.thr, 1), r(c.brk, 1), r(c.steer, 10), r(c.rpm, 1), r(c.gear, 1),
                r(c.boost, 100), r(c.iat, 10), r(c.oil, 10), r(c.cool, 10),
                // 1.0.16: gearbox oil (C) and yaw rate (deg/s, + = left)
                r(c.gbox, 10), r(c.yaw, 10));
        }
        this.trace.push(p);
    }

    /** The session's best lap path on a track (sample()), or null. */
    traceOf(id) { const T = this.data.session.traces; return (T && T[id]) || null; }

    _traceFile(run, lap) { return this.csvDir ? path.join(this.csvDir, 'traces', this.data.session.id + '_' + run + '_' + lap + '.json') : null; }

    _writeTrace(T) {
        const f = this._traceFile(T.run, T.lap);
        if (!f) { this.mem = this.mem || new Map(); this.mem.set(T.run + '.' + T.lap, T); if (this.mem.size > 50) this.mem.delete(this.mem.keys().next().value); return true; }
        try {
            fs.mkdirSync(path.dirname(f), { recursive: true });
            fs.writeFileSync(f + '.tmp', JSON.stringify(T));
            fs.renameSync(f + '.tmp', f);
            return true;
        } catch (e) { this.log.warn('laps: cannot write the lap path (' + e.message + ')'); return false; }
    }

    /**
     * One lap's path ({ track, run, lap, ms, driver, pts }) for the Laps page's layout, or null: its own file (1.0.5), else
     * the session best's kept path when it is that lap (laps before 1.0.5). The last one read is cached.
     */
    lapTrace(run, lap) {
        const key = this.data.session.id + '.' + run + '.' + lap;
        if (this._tc && this._tc.key === key) return this._tc.T;
        let T = null;
        if (this.mem && this.mem.has(run + '.' + lap)) T = this.mem.get(run + '.' + lap);
        const f = this._traceFile(run, lap);
        if (!T && f) { try { T = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { T = null; } }
        if (!T) {
            const l = this.data.session.laps.find((x) => x.run === run && x.lap === lap), B = l && this.traceOf(l.track);
            T = B && B.run === run && B.lap === lap ? B : null;
        }
        this._tc = { key, T };
        return T;
    }

    /** File names of the references' whole paths in use (laps/refs/). */
    _refFiles() {
        const out = new Set();
        Object.keys(this.data.refs).forEach((id) => {
            const R = this.data.refs[id]; if (!R) return;
            if (R.all && R.all.trace) out.add(R.all.trace);
            Object.keys(R.drivers || {}).forEach((d) => { const r = R.drivers[d]; if (r && r.trace) out.add(r.trace); });
        });
        return out;
    }

    /** A reference's whole path: laps/refs/<track>_<date>_<run>_<lap>.json (memory in the demo). Its name, or null. */
    _writeRef(T) {
        const name = String(T.track).replace(/[^A-Za-z0-9_-]/g, '_') + '_' + stamp(T.date) + '_' + T.run + '_' + T.lap + '.json';
        if (!this.csvDir) { this.refMem = this.refMem || new Map(); this.refMem.set(name, T); return name; }
        try {
            const f = path.join(this.csvDir, 'refs', name);
            fs.mkdirSync(path.dirname(f), { recursive: true });
            fs.writeFileSync(f + '.tmp', JSON.stringify(T));
            fs.renameSync(f + '.tmp', f);
            return name;
        } catch (e) { this.log.warn('laps: cannot write the reference path (' + e.message + ')'); return null; }
    }

    /** The reference paths that were in use before and are no longer: deleted. */
    _dropRefFiles(was) {
        const now = this._refFiles();
        was.forEach((name) => {
            if (now.has(name)) return;
            if (this.refMem) this.refMem.delete(name);
            if (this.csvDir) { try { fs.unlinkSync(path.join(this.csvDir, 'refs', name)); } catch (e) { /* gone */ } }
        });
    }

    /** A reference's whole path ({ track, run, lap, ms, driver, date, src, pts }) by file name, or null. Last one cached. */
    refTrace(name) {
        if (!name) return null;
        if (this._rc && this._rc.name === name) return this._rc.T;
        let T = this.refMem && this.refMem.has(name) ? this.refMem.get(name) : null;
        if (!T && this.csvDir) { try { T = JSON.parse(fs.readFileSync(path.join(this.csvDir, 'refs', name), 'utf8')); } catch (e) { T = null; } }
        this._rc = { name, T };
        return T;
    }

    /**
     * The laps kept for good on a track that have a whole path (1.0.14, Analysis "Compare"): the track's best ever, then
     * each driver's best. [{ key: 'ref:all' | 'ref:<driver>', label, ms, driver, date, trace }] (same lap listed once).
     */
    refsOf(id) {
        const R = this.data.refs[id], out = [];
        if (!R) return out;
        const add = (key, label, r) => { if (r && r.trace && !out.some((o) => o.trace === r.trace)) out.push({ key, label, ms: r.ms, driver: r.driver || '', date: r.date, trace: r.trace }); };
        add('ref:all', 'Best ever', R.all);
        Object.keys(R.drivers || {}).sort().forEach((d) => add('ref:' + d, 'Best of ' + d, R.drivers[d]));
        return out;
    }

    /** The GPS's fix rate (Hz), satellites and the car's speed (km/h) now (null: unknown); every sample while a lap runs. */
    note(hz, sats, kmh) {
        if (this.lapStart === null || !this.q) return;
        if (typeof kmh === 'number' && isFinite(kmh) && (this.q.vmax === null || kmh > this.q.vmax)) this.q.vmax = kmh;
        if (typeof hz === 'number' && isFinite(hz)) { this.q.hzSum += hz; this.q.n++; }
        if (typeof sats === 'number' && isFinite(sats)) this.q.sats = this.q.sats === null ? sats : Math.min(this.q.sats, sats);
    }

    _abort(why) {
        if (this.lapStart !== null) this.log.info('laps: lap not timed (' + why + ')');
        this.lapStart = null;
        this.pred = null;
    }

    /** A crossing of a circuit's start / finish at tc. */
    _line(tc, src, side) {
        if (this.lapStart === null) {
            if (!this.dir) this.dir = side;
            this._start(tc, src);
            return { type: 'start' };
        }
        const ms = tc - this.lapStart;
        if (ms < this.minMs) return null;                                  // a wobble on the line, not a lap
        const lap = this._record(ms, src);
        this._start(tc, src);
        return Object.assign({ type: 'lap' }, lap);
    }

    _finish(tc, src) {
        const lap = this._record(tc - this.lapStart, src);
        this.done = lap;
        this.lapStart = null;
        this.pred = null;
        return Object.assign({ type: 'finish' }, lap);
    }

    _record(ms, src) {
        const approx = src !== 'usb' || this.lapSrc !== src;
        const S = this.data.session, id = this.track.id;
        this.lapN++;
        const sbWas = this._sessionBests()[id];
        const lap = { track: id, name: this.track.name || id, run: this.run, lap: this.lapN, ms: Math.round(ms),
            date: new Date().toISOString(), src, approx, driver: this.driver() || '',
            gps_hz: this.q && this.q.n ? Math.round(this.q.hzSum / this.q.n * 10) / 10 : null, gps_sats_min: this.q ? this.q.sats : null,
            vmax: this.q && this.q.vmax !== null ? Math.round(this.q.vmax) : null, ambient: num(this.ambient()) };
        S.laps.push(lap);
        // the session's new best on this track: keep its path for the Laps page's track layout
        if ((!sbWas || lap.ms < sbWas.ms) && this.trace && this.trace.length >= 10) {
            S.traces = S.traces || {};
            // (position, speed, G and height only: laps.json is rewritten after every lap; the lap's own file has it all)
            S.traces[id] = { run: lap.run, lap: lap.lap, ms: lap.ms, driver: lap.driver, pts: this.trace.map((p) => p.slice(0, 7)) };
        }
        // every lap's own path (1.0.5, owner: the layout shows the lap selected in the list): one small file a lap,
        // laps/traces/<session>_<run>_<lap>.json (~40 KB), written once; gone with Clear session
        if (this.trace && this.trace.length >= 10) {
            const T = { track: id, run: lap.run, lap: lap.lap, ms: lap.ms, driver: lap.driver, pts: this.trace.slice() };
            if (this._writeTrace(T)) lap.path = true;
        }
        if (S.laps.length > SESSION_MAX) S.laps = S.laps.slice(-SESSION_MAX);
        const prevBest = this.data.best[id];
        // a car-timed lap is the best only against another car-timed one; a USB GPS lap also replaces a car-timed best
        const prevCar = prevBest && prevBest.src !== 'usb';
        lap.trackBest = !prevBest || (approx ? prevCar && lap.ms < prevBest.ms : prevCar || lap.ms < prevBest.ms);
        if (lap.trackBest) this.data.best[id] = { ms: lap.ms, date: lap.date, driver: lap.driver, src, ambient: lap.ambient };
        this._topSpeed(lap);
        // prediction references (1.0.4): the track's best lap with a path, and each driver's; kept for good. Same rule
        // as the best: a car-timed lap replaces only a car-timed reference, a USB GPS lap any slower or car-timed one
        if (this.path && this.path.length >= 10 && this.path[this.path.length - 1][2] > lap.ms * 0.8) {
            const beats = (r) => !r || (approx ? r.src !== 'usb' && lap.ms < r.ms : r.src !== 'usb' || lap.ms < r.ms);
            const ref = { ms: lap.ms, date: lap.date, driver: lap.driver, src, pts: this.path.slice() };
            const R = this.data.refs[id] = this.data.refs[id] || { all: null, drivers: {} };
            R.drivers = R.drivers || {};
            const was = this._refFiles();
            let kept = false;
            if (beats(R.all)) { R.all = ref; kept = true; }
            if (lap.driver && beats(R.drivers[lap.driver])) { R.drivers[lap.driver] = ref; kept = true; }
            // the reference's whole path too, kept for good (1.0.14: the Analysis page compares with the best ever)
            if (kept && this.trace && this.trace.length >= 10) {
                const T = { track: id, run: lap.run, lap: lap.lap, ms: lap.ms, driver: lap.driver, date: lap.date, src, pts: this.trace.slice() };
                const name = this._writeRef(T);
                if (name) ref.trace = name;
            }
            this._dropRefFiles(was);
        }
        this.last = lap;
        this.save();
        this._writeCsv();
        this.log.info('laps: ' + id + ' run ' + lap.run + ' ' + (this.kind === 'stage' ? '' : 'lap ' + lap.lap + ' ') + lapText(lap.ms) + (approx ? ' (approx)' : '') + (lap.trackBest ? ' track best' : ''));
        return lap;
    }

    /** The best lap of each track in this session: { trackId: lap }. */
    _sessionBests() {
        const b = {};
        this.data.session.laps.forEach((l) => { if (!b[l.track] || l.ms < b[l.track].ms) b[l.track] = l; });
        return b;
    }

    /** The track's best lap, kept for good (also after Clear session): { ms, date, driver } or null. */
    bestOf(id) { const b = this.data.best[id]; return b ? { ms: b.ms, date: b.date, driver: b.driver, ambient: num(b.ambient), wx: b.wx || null } : null; }

    /** The track's highest top speed of a lap, for good (1.0.6): { kmh, date, driver, ambient, wx } or null. */
    topOf(id) { const b = this.data.top[id]; return b ? { kmh: b.kmh, date: b.date, driver: b.driver, ambient: num(b.ambient), wx: b.wx || null } : null; }

    _topSpeed(l) {
        if (typeof l.vmax !== 'number' || !l.track) return false;
        const T = this.data.top[l.track];
        if (T && T.kmh >= l.vmax) return false;
        this.data.top[l.track] = { kmh: l.vmax, date: l.date, driver: l.driver || '', ambient: num(l.ambient) };
        return true;
    }

    /**
     * Records (best lap / top speed) still without the internet weather of their hour (1.0.6, weather.js):
     * [{ kind: 'best' | 'top', id, date }], those not tried in the last retryMs and tried fewer than WX_TRIES times.
     */
    wxMissing(now, retryMs) {
        const out = [];
        [['best', this.data.best], ['top', this.data.top]].forEach(([kind, M]) => Object.keys(M).forEach((id) => {
            const b = M[id];
            if (!b || !b.date || b.wx || (b.wxTries || 0) >= WX_TRIES || (b.wxAt && now - b.wxAt < retryMs)) return;
            out.push({ kind, id, date: b.date });
        }));
        return out;
    }

    /** The weather of a record's hour (wx = { t, rh, rain, code, wind, cloud }), or null = this try failed. */
    setWx(kind, id, date, wx, now) {
        const b = (kind === 'top' ? this.data.top : this.data.best)[id];
        if (!b || b.date !== date) return;             // replaced meanwhile
        if (wx) b.wx = wx; else { b.wxTries = (b.wxTries || 0) + 1; b.wxAt = now; }
        this.save();
    }

    /** Dash: the running lap and the previous one; null without a timed track. */
    view(ts) {
        if (!this.track) return null;
        const running = this.lapStart !== null;
        return {
            kind: this.kind, running, curMs: running && typeof ts === 'number' ? Math.max(0, ts - this.lapStart) : null,
            lastMs: this.last ? this.last.ms : null, lastApprox: this.last ? this.last.approx : false,
            approx: running && this.lapSrc !== 'usb', done: this.done,
            pred: running ? this.pred : null, hasRef: running ? !!this.refNow : !!this._ref(),
            // the Dash compares with the best (owner, 0.1.39): this session's on this track, else the track's best ever
            ...this._bestFor(),
        };
    }

    _bestFor() {
        const id = this.track.id, sb = this._sessionBests()[id], ever = this.data.best[id];
        if (sb) return { bestMs: sb.ms, bestEver: false };
        return { bestMs: ever ? ever.ms : null, bestEver: !!ever };
    }

    /**
     * Laps page: { id, started, laps: [{ ...lap, diff (ms vs its track's session best), best (that best) }] newest first,
     * tracks: [{ id, name, sessionBest, ever: { ms, date, driver } }], running: view() }
     */
    sessionView() {
        const S = this.data.session, b = this._sessionBests();
        const laps = S.laps.map((l) => Object.assign({}, l, { diff: l.ms - b[l.track].ms, best: b[l.track] === l })).reverse();
        const ids = Object.keys(b);
        if (this.track && ids.indexOf(this.track.id) < 0) ids.unshift(this.track.id);
        const tracks = ids.map((id) => ({ id, name: b[id] ? b[id].name : this.track.name || id, sessionBest: b[id] ? b[id].ms : null, ever: this.bestOf(id) }));
        return { id: S.id, started: S.started, laps, tracks, count: S.laps.length, runs: S.runs || 0, csv: this.csvName() };
    }
}

module.exports = { LapTimer, crossing, lapText, deltaText, CSV_COLS };
