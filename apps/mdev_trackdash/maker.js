'use strict';
/**
 * maker.js - New circuit / New stage on the Tracks page (0.1.33, owner's design 2026-12-01).
 *
 *   start(kind, ll, hdg, now)   "New circuit" / "New stage": the start gate where the car is now, across the way it
 *                               drives (no heading yet, e.g. standing: taken from the first 15 m driven)
 *   feed(ll, hdg, now)          10 Hz: a point every 2 m. A circuit closes by itself back at its start (within 15 m,
 *                               heading within 45 deg, after 600 m), as the old trail lap did
 *   finish(ll, hdg, now)        "Finish here": a stage's finish gate where the car is now; a circuit closes here
 *   rename(name) / build() / clear()
 *   view()                      what draw.js drawMake / tracks() show (m.make), null when nothing is being made
 *
 * Start and finish may be pressed while moving (a passenger does it). Nothing here sends anything to the car.
 * Independent of the Dash's live trail (owner: saving never touches the trail).
 *
 * The draft is kept in <dataDir>/make.json (every 15 s while recording, and at each step), so a car popup, leaving
 * the app or an app restart does not lose it: the Tracks page shows it again where it was.
 *
 * Saved track (tracks.json, as TrackStore keeps them):
 *   circuit  { id: 'trk_<time>', name, detect, start_finish, min_lap_s, line (closed), length_m, recorded }
 *   stage    { id: 'stg_<time>', type: 'stage', name, detect, start, finish, line (open), length_m, recorded }
 */
const fs = require('fs');
const path = require('path');
const geo = require('./geo');

const STEP_M = 2;              // a point every 2 m
const MAX_POINTS = 40000;      // ~80 km: a long stage
const CLOSE_M = 15;            // a circuit closes back this close to its start ...
const CLOSE_HDG = 45;          // ... heading within this of the start heading ...
const MIN_LAP_M = 600;         // ... after at least this far
const HDG_M = 15;              // a gate's heading from this many metres of driving when the car gave none
const GATE_HALF = 12;          // gates 24 m wide (as the circuits' start / finish)
const LINE_STEP_M = 4;         // the saved line: a point every 4 m ...
const SMOOTH = 3;              // ... smoothed over 7 points
const SAVE_EVERY_MS = 15000;
const MIN_M = 50;              // shorter than this: nothing to save

const stamp = (ms) => new Date(ms).toISOString().slice(0, 16).replace(/[-:T]/g, '');
const pretty = (ms) => { const d = new Date(ms); const p = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + 'h' + p(d.getMinutes()); };   // (the keyboard has no ':')
const okHdg = (h) => typeof h === 'number' && isFinite(h);

class Maker {
    /** dir: the app's data folder (null = nothing written: demo / tests). */
    constructor(dir, log) {
        this.file = dir ? path.join(dir, 'make.json') : null;
        this.log = log || { info() {}, warn() {} };
        this.d = null;
        this.savedAt = 0;
        this.load();
    }

    get on() { return !!this.d; }
    get state() { return this.d ? this.d.state : null; }

    load() {
        if (!this.file) return;
        try {
            const d = JSON.parse(fs.readFileSync(this.file, 'utf8'));
            if (d && (d.kind === 'circuit' || d.kind === 'stage') && Array.isArray(d.line) && d.line.length) {
                this.d = d; this._plane();
                this.log.info('maker: draft ' + d.kind + ' back (' + d.state + ', ' + Math.round(d.len) + ' m)');
            }
        } catch (e) { if (e.code !== 'ENOENT') this.log.warn('maker: make.json unreadable (' + e.message + ')'); }
    }

    save(force) {
        if (!this.file) return;
        const now = Date.now();
        if (!force && now - this.savedAt < SAVE_EVERY_MS) return;
        this.savedAt = now;
        try {
            if (!this.d) { try { fs.unlinkSync(this.file); } catch (e) { /* none */ } return; }
            const tmp = this.file + '.tmp';
            fs.writeFileSync(tmp, JSON.stringify(this.d));
            fs.renameSync(tmp, this.file);
        } catch (e) { this.log.warn('maker: ' + e.message); }
    }

    _plane() {
        this.pl = geo.plane(this.d.line[0]);
        this.last = this.pl.xy(this.d.line[this.d.line.length - 1]);
    }

    /** Start recording. False without a position. */
    start(kind, ll, hdg, now) {
        if (!ll) return false;
        this.d = {
            kind: kind === 'stage' ? 'stage' : 'circuit', state: 'rec',
            line: [geo.round6(ll)], alt: [null], len: 0, t0: now, t1: now,
            startHdg: okHdg(hdg) ? hdg : null, finishHdg: null, closed: false,
            name: (kind === 'stage' ? 'Stage ' : 'Circuit ') + pretty(now), target: null,
        };
        this._plane();
        this.save(true);
        this.log.info('maker: ' + this.d.kind + ' started');
        return true;
    }

    /** alt (1.0.12): the USB GPS altitude there, m (else null): the drawing's 3D view and the saved track's heights. */
    feed(ll, hdg, now, alt) {
        const d = this.d;
        if (!d || d.state !== 'rec' || !ll) return;
        const q = this.pl.xy(ll), step = Math.hypot(q[0] - this.last[0], q[1] - this.last[1]);
        d.t1 = now;
        if (step < STEP_M) return;
        if (d.line.length >= MAX_POINTS) return;                                    // (80 km: Finish here ends it)
        d.len += step; this.last = q;
        d.line.push(geo.round6(ll));
        if (!d.alt) d.alt = d.line.slice(0, -1).map(() => null);                     // a draft from before 1.0.12
        d.alt.push(typeof alt === 'number' && isFinite(alt) ? Math.round(alt * 10) / 10 : null);
        // no heading at the start (standing): the way the first 15 m went
        if (d.startHdg === null && d.len >= HDG_M) d.startHdg = geo.heading([0, 0], q);
        if (d.kind === 'circuit' && d.len >= MIN_LAP_M && d.startHdg !== null && Math.hypot(q[0], q[1]) <= CLOSE_M
            && okHdg(hdg) && geo.headingDiff(hdg, d.startHdg) <= CLOSE_HDG) {
            d.closed = true;
            return this._review(now, 'closed at the start');
        }
        this.save(false);
    }

    /** "Finish here". False while too short (nothing to save; Cancel instead). */
    finish(ll, hdg, now) {
        const d = this.d;
        if (!d || d.state !== 'rec') return false;
        if (ll) this.feed(ll, hdg, now);
        if (this.d !== d || d.state !== 'rec') return true;           // the feed closed the circuit
        if (d.len < MIN_M) return false;
        d.finishHdg = okHdg(hdg) ? hdg : this._endHdg();
        if (d.startHdg === null) d.startHdg = d.finishHdg;
        return this._review(now, 'finish pressed');
    }

    _endHdg() {
        const L = this.d.line, end = this.pl.xy(L[L.length - 1]);
        for (let i = L.length - 2; i >= 0; i--) {
            const p = this.pl.xy(L[i]);
            if (Math.hypot(end[0] - p[0], end[1] - p[1]) >= HDG_M) return geo.heading(p, end);
        }
        return this.d.startHdg || 0;
    }

    _review(now, why) {
        this.d.state = 'review'; this.d.t1 = now;
        this.save(true);
        this.log.info('maker: ' + this.d.kind + ' ' + why + ' (' + Math.round(this.d.len) + ' m)');
        return true;
    }

    /** A circuit started on a saved track without a line (imported from the analyser) gets the line on that track. */
    target(tr) { if (this.d && tr) { this.d.target = { id: tr.id, name: tr.name }; this.d.name = tr.name; this.save(true); } }

    rename(name) {
        const n = String(name || '').trim();
        if (this.d && n) { this.d.name = n; this.save(true); }
    }

    /** Throw the draft away (Cancel / Discard / after Save). */
    clear() { this.d = null; this.save(true); }

    _gate(i, hdg) { return geo.crossLine(this.pl, this.pl.xy(this.d.line[i]), hdg, GATE_HALF); }

    /** The track to save (review only), else null. */
    build(nearby) {
        const d = this.d;
        if (!d || d.state !== 'review' || d.len < MIN_M) return null;
        const stage = d.kind === 'stage';
        const xy = d.line.map((p) => this.pl.xy(p));
        const line = geo.smooth(geo.resample(xy, LINE_STEP_M, !stage), SMOOTH, !stage);
        if (stage) { line[0] = xy[0]; line[line.length - 1] = xy[xy.length - 1]; }   // the ends stay where they were pressed
        const b = geo.bbox(line), centre = [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2];
        const radius = Math.max(...line.map((p) => Math.hypot(p[0] - centre[0], p[1] - centre[1]))) + 200;
        const c = geo.round6(this.pl.ll(centre));
        const startHdg = d.startHdg !== null ? d.startHdg : 0;
        const tr = {
            id: (stage ? 'stg_' : 'trk_') + stamp(d.t0),
            name: d.name,
            detect: { lat: c[0], lon: c[1], radius_m: Math.round(radius) },
            line: line.map((p) => geo.round6(this.pl.ll(p))),
            recorded: new Date(d.t0).toISOString(),
            length_m: Math.round(stage ? geo.length(line) : geo.length(line.concat([line[0]]))),
        };
        if (stage) {
            tr.type = 'stage';
            tr.start = this._gate(0, startHdg);
            tr.finish = this._gate(d.line.length - 1, d.finishHdg !== null ? d.finishHdg : startHdg);
        } else {
            tr.start_finish = this._gate(0, startHdg);
            tr.sf_verified = true;
            tr.min_lap_s = Math.max(20, Math.round(((d.t1 - d.t0) / 1000) * 0.6));
        }
        const keep = nearby || (d.target && { id: d.target.id });
        if (!stage && keep && keep.id) {
            // the imported track keeps its id, circle and start / finish; it gets the line
            tr.id = keep.id;
            if (nearby && nearby.detect) tr.detect = nearby.detect;
            if (nearby && nearby.start_finish) tr.start_finish = nearby.start_finish;
            if (nearby && nearby.min_lap_s) tr.min_lap_s = nearby.min_lap_s;
        }
        return tr;
    }

    /** For draw.js (m.make): { kind, state, line, start, finish, lengthM, ms, name } or null. */
    view() {
        const d = this.d;
        if (!d) return null;
        const n = d.line.length;
        const startHdg = d.startHdg !== null ? d.startHdg : null;
        return {
            kind: d.kind, state: d.state, line: d.line, alt: d.alt || null, name: d.name, lengthM: d.len, ms: d.t1 - d.t0,
            start: startHdg !== null ? this._gate(0, startHdg) : null,
            finish: d.state === 'review' && d.kind === 'stage' ? this._gate(n - 1, d.finishHdg !== null ? d.finishHdg : startHdg || 0) : null,
            closed: d.closed,
        };
    }
}

module.exports = { Maker, MIN_M };
