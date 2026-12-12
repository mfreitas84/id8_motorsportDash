'use strict';
/**
 * elev.js - track heights for the Laps page's 3D view (1.0.11, owner: "a track design in 3D using the GPS elevation").
 *
 * A track's height profile = one height every ~10 m along its saved line (bins), from two sources (owner chose both):
 *  - gps: the USB GPS altitude of the laps driven there. One lap's heights are noisy (the puck wanders 2-5 m and its
 *    height shifts between sessions), so each lap is put on the line (nearest point, <= 30 m off), averaged per bin,
 *    shifted to the profile so far (median difference) and blended in (weight up to W_MAX laps: newer laps still count).
 *    A lap that covers less than 60 % of the line, or a bin 15 m off the profile, is left out.
 *  - dem: terrain heights from Open-Meteo's elevation API (Copernicus 90 m DEM, no key), asked once per track while
 *    there are no GPS laps: up to 400 points along the line, 100 per request. Smooth (90 m grid): no bridges / cuttings.
 *  - survey (1.0.19, owner: "the most real and accurate" for the built-in tracks): ground heights of each line point
 *    from the country's LiDAR terrain model, baked in track_heights.js by tools/track_heights.py (no internet on the car).
 *    Used for a track whose line is the built-in one (same id and point count, the user's copy too), and it wins over
 *    both others: a 1-5 m LiDAR ground model is far more exact than GPS altitude.
 * Else the GPS profile wins as soon as one lap is in. Both kept in data/elev.json; a changed line (other point count) starts
 * its track again.
 *
 *   const e = new Elevation(dataDir, log);
 *   e.addLap(track, pts)            // pts = laps.js trace points [lat, lon, kmh, g, gLat, gLong, alt]
 *   e.profile(track)                // { h: [m per bin], src: 'gps' | 'dem', laps } or null
 *   e.ref(track)                    // { pl, bins: [[x, y] local m], n, total, closed } (the line the bins sit on)
 *   e.locate(track, pts)            // bin index per [lat, lon] (null = off the line)
 *   if (e.demNeeded(track, now)) e.fetchDem(track)     // promise; one track at a time
 */
const fs = require('fs');
const path = require('path');
const https = require('https');
const geo = require('./geo');
let BUILTIN = {};
try { BUILTIN = require('./track_heights').heights || {}; } catch (e) { BUILTIN = {}; }

/** A track's measured heights (1.0.19): one per line point, or null (another line, or not a built-in). */
function surveyOf(track) {
    const B = track && BUILTIN[track.id];
    return B && Array.isArray(B.h) && track.line && B.n === track.line.length && B.h.length === B.n ? B : null;
}

const STEP = 10;              // m between bins
const NEAR_M = 30;            // a lap point further from the line than this is not used
const MIN_COVER = 0.6;        // share of the bins a lap must cover
const OUT_M = 15;             // a lap's bin further than this from the profile (after the shift) is left out
const W_MAX = 10;             // laps a bin's average counts at most (newer laps keep moving it)
const DEM_MAX = 400, DEM_BATCH = 100, DEM_TRIES = 3, DEM_RETRY_MS = 15 * 60000;

class Elevation {
    constructor(dataDir, log, opts) {
        this.log = log || { info() {}, warn() {} };
        this.file = dataDir ? path.join(dataDir, 'elev.json') : null;
        this.get = (opts && opts.get) || getJson;
        this.data = {};
        this.refs = new Map(); this.cache = new Map();
        this.busy = false; this.state = 'idle'; this.ok = 0; this.fail = 0; this.note = '';
        this.tries = new Map();          // track id -> { n, at }
        if (this.file) { try { this.data = JSON.parse(fs.readFileSync(this.file, 'utf8')) || {}; } catch (e) { this.data = {}; } }
    }

    _save() {
        if (!this.file) return;
        try { fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.data)); fs.renameSync(this.file + '.tmp', this.file); }
        catch (e) { this.log.warn('elev: cannot save (' + e.message + ')'); }
    }

    /** The track's line as bins: centre points every ~STEP m (local metres around the line's first point). */
    ref(track) {
        if (!track || !track.line || track.line.length < 3) return null;
        const sig = track.id + '|' + track.line.length;
        let R = this.refs.get(track.id);
        if (R && R.sig === sig) return R;
        const pl = geo.plane(track.line[0]), closed = track.type !== 'stage';
        const xy = track.line.map((p) => pl.xy(p));
        const pts = closed ? xy.concat([xy[0]]) : xy;
        const cum = [0];
        for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
        const total = cum[cum.length - 1], n = Math.max(3, Math.round(total / STEP)), bl = total / n;
        const at = (s) => {                               // local point at distance s along the line
            let i = 1; while (i < cum.length - 1 && cum[i] < s) i++;
            const f = (s - cum[i - 1]) / Math.max(1e-9, cum[i] - cum[i - 1]);
            return [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * f, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * f];
        };
        const bins = []; for (let i = 0; i < n; i++) bins.push(at((i + 0.5) * bl));
        R = { sig, pl, pts, cum, total, n, bl, closed, bins, at };
        this.refs.set(track.id, R);
        return R;
    }

    /** Bin index for each [lat, lon] (nearest point on the line, searched near the last one first); null = > NEAR_M off. */
    locate(track, lls) {
        const R = this.ref(track); if (!R) return lls.map(() => null);
        const segs = R.pts.length - 1;
        const near = (q, i) => {
            const a = R.pts[i], b = R.pts[i + 1], dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy;
            const f = L2 > 0 ? Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / L2)) : 0;
            return { d: Math.hypot(q[0] - a[0] - dx * f, q[1] - a[1] - dy * f), s: R.cum[i] + f * (R.cum[i + 1] - R.cum[i]), i };
        };
        let last = null;
        return lls.map((p) => {
            if (!p || typeof p[0] !== 'number' || typeof p[1] !== 'number') return null;
            const q = R.pl.xy(p);
            let best = null;
            const look = (i) => { const r = near(q, ((i % segs) + segs) % segs); if (!best || r.d < best.d) best = r; };
            if (last !== null) for (let k = -30; k <= 30; k++) { if (R.closed || (last + k >= 0 && last + k < segs)) look(last + k); }
            if (!best || best.d > NEAR_M) { best = null; for (let i = 0; i < segs; i++) look(i); }
            if (!best || best.d > NEAR_M) return null;
            last = best.i;
            return Math.min(R.n - 1, Math.floor(best.s / R.bl));
        });
    }

    _entry(track, R) {
        let E = this.data[track.id];
        if (!E || E.sig !== R.sig) { E = this.data[track.id] = { sig: R.sig, n: R.n }; this.cache.delete(track.id); }
        return E;
    }

    /** One lap's path (trace points with the altitude at [6]) into the track's GPS profile. true = used. */
    addLap(track, pts) {
        const R = this.ref(track); if (!R || !pts || !pts.length) return false;
        const withAlt = pts.filter((p) => p && typeof p[6] === 'number' && isFinite(p[6]));
        if (withAlt.length < 10) return false;
        const idx = this.locate(track, withAlt);
        const sum = new Array(R.n).fill(0), cnt = new Array(R.n).fill(0);
        idx.forEach((b, k) => { if (b !== null) { sum[b] += withAlt[k][6]; cnt[b]++; } });
        const lap = sum.map((s, i) => (cnt[i] ? s / cnt[i] : null));
        const covered = lap.filter((x) => x !== null).length;
        if (covered < R.n * MIN_COVER) { this.log.info('elev: lap covers ' + Math.round(covered / R.n * 100) + ' % of ' + track.id + ': not used'); return false; }
        const E = this._entry(track, R);
        const g = E.gps;
        let shift = 0;
        if (g && g.laps) {
            const d = []; lap.forEach((x, i) => { if (x !== null && g.h[i] !== null) d.push(x - g.h[i]); });
            if (d.length) shift = median(d);
        }
        if (!g) E.gps = { h: lap.slice(), w: lap.map((x) => (x === null ? 0 : 1)), laps: 1 };
        else {
            lap.forEach((x, i) => {
                if (x === null) return;
                const v = x - shift;
                if (g.h[i] === null || !g.w[i]) { g.h[i] = v; g.w[i] = 1; return; }
                if (Math.abs(v - g.h[i]) > OUT_M) return;
                g.h[i] = Math.round(((g.h[i] * g.w[i] + v) / (g.w[i] + 1)) * 100) / 100;
                g.w[i] = Math.min(W_MAX, g.w[i] + 1);
            });
            g.laps++;
        }
        E.gps.h = E.gps.h.map((x) => (x === null ? null : Math.round(x * 100) / 100));
        E.gps.date = new Date().toISOString();
        this.cache.delete(track.id);
        this._save();
        return true;
    }

    /** The heights to draw: { h (one per bin, gaps filled, smoothed), src, laps, lo, hi } or null. */
    profile(track) {
        const R = this.ref(track); if (!R) return null;
        const c = this.cache.get(track.id);
        if (c && c.sig === R.sig) return c;
        const B = surveyOf(track);
        if (B) {
            // heights of the line's points -> bins (linear along the line; a circuit closes back to its first point)
            const hp = R.closed ? B.h.concat([B.h[0]]) : B.h;
            const h = [];
            for (let b = 0; b < R.n; b++) {
                const s = (b + 0.5) * R.bl;
                let i = 1; while (i < R.cum.length - 1 && R.cum[i] < s) i++;
                const f = (s - R.cum[i - 1]) / Math.max(1e-9, R.cum[i] - R.cum[i - 1]), a = hp[i - 1], z = hp[i];
                h.push(a === null ? z : z === null ? a : a + (z - a) * f);
            }
            const hf = fill(h, R.closed);
            if (hf) {
                const P = { sig: R.sig, h: hf, src: 'survey', label: B.src, laps: 0, lo: Math.min.apply(null, hf), hi: Math.max.apply(null, hf) };
                this.cache.set(track.id, P);
                return P;
            }
        }
        const E = this.data[track.id];
        if (!E || E.sig !== R.sig) return null;
        const src = E.gps && E.gps.laps ? 'gps' : E.dem ? 'dem' : null;
        if (!src) return null;
        const raw = src === 'gps' ? E.gps.h : E.dem.h;
        const h = smooth1(fill(raw, R.closed), src === 'gps' ? 3 : 1, R.closed);
        if (!h) return null;
        const P = { sig: R.sig, h, src: src === 'dem' && E.dem.date === 'demo' ? 'demo' : src, laps: src === 'gps' ? E.gps.laps : 0, lo: Math.min.apply(null, h), hi: Math.max.apply(null, h) };
        this.cache.set(track.id, P);
        return P;
    }

    /** The demo (and previews): made-up rolling hills on the track's line, as terrain data. No request. */
    demoHills(track) {
        const R = this.ref(track); if (!R) return false;
        const E = this._entry(track, R), k = 2 * Math.PI / R.n;
        E.dem = { h: R.bins.map((_, i) => Math.round((12 * Math.sin(i * k) + 5 * Math.sin(3 * i * k + 1) + 3 * Math.cos(5 * i * k)) * 10) / 10), date: 'demo', pts: 0 };
        this.cache.delete(track.id);
        return true;
    }

    /** True while terrain data should be asked for this track: no profile at all, not busy, tries left. */
    demNeeded(track, now) {
        const R = this.ref(track); if (!R || this.busy || surveyOf(track)) return false;     // measured: nothing to ask
        const E = this.data[track.id];
        if (E && E.sig === R.sig && ((E.gps && E.gps.laps) || E.dem)) return false;
        const T = this.tries.get(track.id);
        return !T || (T.n < DEM_TRIES && now - T.at >= DEM_RETRY_MS);
    }

    /** Asks Open-Meteo for the line's terrain heights (up to DEM_MAX points, DEM_BATCH per request). */
    async fetchDem(track) {
        const R = this.ref(track); if (!R || this.busy) return false;
        const T = this.tries.get(track.id) || { n: 0, at: 0 };
        T.n++; T.at = Date.now(); this.tries.set(track.id, T);
        this.busy = true; this.state = 'asking';
        try {
            const k = Math.min(DEM_MAX, Math.max(20, Math.ceil(R.total / 30)));
            const ss = []; for (let i = 0; i < k; i++) ss.push(R.closed ? (i / k) * R.total : (i / (k - 1)) * R.total);
            const lls = ss.map((s) => R.pl.ll(R.at(s)));
            const hs = [];
            for (let i = 0; i < lls.length; i += DEM_BATCH) {
                const part = lls.slice(i, i + DEM_BATCH);
                const j = await this.get(demUrl(part));
                const e = j && Array.isArray(j.elevation) ? j.elevation : null;
                if (!e || e.length !== part.length) throw new Error('no elevation in the answer');
                e.forEach((x) => hs.push(typeof x === 'number' && isFinite(x) ? x : null));
            }
            // terrain samples -> bins (linear between samples, wrapping on a circuit)
            const h = [];
            for (let b = 0; b < R.n; b++) {
                const s = (b + 0.5) * R.bl;
                let i = 0; while (i < ss.length - 1 && ss[i + 1] <= s) i++;
                const j = i + 1 < ss.length ? i + 1 : R.closed ? 0 : i, s1 = i + 1 < ss.length ? ss[i + 1] : R.total;
                const a = hs[i], c = hs[j], f = s1 > ss[i] ? (s - ss[i]) / (s1 - ss[i]) : 0;
                h.push(a === null ? c : c === null ? a : Math.round((a + (c - a) * f) * 10) / 10);
            }
            const E = this._entry(track, R);
            E.dem = { h, date: new Date().toISOString(), pts: k };
            this.cache.delete(track.id);
            this._save();
            this.ok++; this.state = 'ok'; this.note = '';
            this.log.info('elev: terrain heights for ' + track.id + ' (' + k + ' points)');
            return true;
        } catch (e) {
            this.fail++; this.state = 'offline'; this.note = String((e && e.message) || e).slice(0, 80);
            this.log.warn('elev: ' + this.note);
            return false;
        } finally { this.busy = false; }
    }
}

function demUrl(lls) {
    return 'https://api.open-meteo.com/v1/elevation?latitude=' + lls.map((p) => p[0].toFixed(5)).join(',') +
        '&longitude=' + lls.map((p) => p[1].toFixed(5)).join(',');
}

function median(a) { const s = a.slice().sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }

/** Gaps (null) filled linearly from their neighbours (wrapping on a circuit); null when nothing is known. */
function fill(raw, closed) {
    const n = raw.length, known = []; raw.forEach((x, i) => { if (typeof x === 'number') known.push(i); });
    if (!known.length) return null;
    return raw.map((x, i) => {
        if (typeof x === 'number') return x;
        let a = null, b = null;
        for (const k of known) { if (k < i) a = k; else if (b === null) b = k; }
        if (closed) { if (a === null) a = known[known.length - 1] - n; if (b === null) b = known[0] + n; }
        if (a === null) return raw[b]; if (b === null) return raw[a];
        const va = raw[((a % n) + n) % n], vb = raw[b % n];
        return va + (vb - va) * (i - a) / (b - a);
    });
}

function smooth1(h, half, closed) {
    if (!h) return null;
    const n = h.length;
    return h.map((_, i) => {
        let s = 0, c = 0;
        for (let j = -half; j <= half; j++) { let k = i + j; if (closed) k = (k + n) % n; else if (k < 0 || k >= n) continue; s += h[k]; c++; }
        return s / c;
    });
}

function getJson(u) {
    return new Promise((resolve, reject) => {
        const req = https.get(u, { timeout: 10000, headers: { 'User-Agent': 'track-dash' } }, (res) => {
            if (res.statusCode !== 200) { res.resume(); reject(new Error('HTTP ' + res.statusCode)); return; }
            let b = '';
            res.setEncoding('utf8');
            res.on('data', (c) => { b += c; if (b.length > 200000) req.destroy(new Error('answer too big')); });
            res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(e); } });
        });
        req.on('timeout', () => req.destroy(new Error('timeout')));
        req.on('error', reject);
    });
}

module.exports = { Elevation, demUrl, STEP, fill, smooth1, surveyOf };
