'use strict';
/**
 * ext_gps.js - a USB GPS (10-25 fixes a second) for Track Dash, through the mdev-gps root helper (0.1.39).
 *
 *   GPS -> Arduino (tools/gps_bridge) -> USB -> /dev/ttyACM0 -> mdev-gps helper (root: apps cannot open serial
 *   ports) -> /dev/shm/mdev-gps/nmea.txt -> here
 *
 * The helper appends everything the port sends to nmea.txt and empties it once it is over 1 MB (helper 0.1.1; 256 KB before); it writes
 * /dev/shm/mdev-gps/status ({ t, port, reading, stty, bytes, baud }) every second. This module reads only the
 * new bytes each time poll() runs (10 Hz), checks every NMEA checksum (a damaged line is dropped and counted,
 * never used), and turns $..RMC + $..GGA of the same time into one fix:
 *
 *   { t (ms, this clock, when read), utc (ms, the GPS's own time: the lap timer uses this), lat, lon,
 *     kmh, course (deg, null when slow), q (GGA quality, 1 = fix), sats, hdop, alt }
 *
 * The bridge's own status line ($PMDEV,<version>,<OK|SEARCH|NOGPS>,<baud>,<rate>,<lines/s>,<ms>[,<uptime s>,<searches>,
 * <setups>,<extras dropped>] - the last four from gps_bridge 0.1.10) is kept as `bridge`.
 *
 *   const g = new ExtGps({ dir });            // dir: default /dev/shm/mdev-gps
 *   const fixes = g.poll(Date.now());         // the fixes that arrived since the last call (oldest first)
 *   g.state(now)  'nohelper' | 'noport' | 'nodata' | 'nofix' | 'ok'
 *   g.last        the newest fix (or null);   g.rate(now)  fixes a second, over the last 2 s
 *   g.stats       { lines, bad, fixes, nofix, bytes }
 *   g.feeding(now)    a port and bytes in the last 3 s;   g.gpsSilent(now)  the bridge says NOGPS / SEARCH
 *   g.recent      the good lines of the last 2.5 s, { t, l } (Settings > GPS diagnostics reads GSA / GSV / GST from them)
 */
const fs = require('fs');
const path = require('path');

const DIR = process.env.MDEV_GPS_DIR || '/dev/shm/mdev-gps';
const READ_MAX = 65536;          // at most this much per poll (the file is emptied at 1 MB anyway)
const STATUS_MS = 1000;          // status file read at most once a second
const HELPER_STALE_S = 10;       // helper status older than this: helper not running
const FIX_STALE_MS = 1500;       // no fix for this long: state is no longer 'ok'
const KN = 1.852;
const BAD_KEEP = 5;              // damaged lines kept for the report
const RECENT_MS = 2500;          // good lines kept this long for the GPS diagnostics page (GSV comes once a second)

/** NMEA checksum: XOR of the characters between '$' and '*'. */
function checksumOk(line) {
    const m = /^\$([^*$]+)\*([0-9A-Fa-f]{2})$/.exec(line);
    if (!m) return false;
    let cs = 0;
    for (let i = 0; i < m[1].length; i++) cs ^= m[1].charCodeAt(i);
    return cs === parseInt(m[2], 16);
}

/** ddmm.mmmm + N/S (or dddmm.mmmm + E/W) -> signed degrees, or null. */
function coord(v, hemi) {
    if (!v || !/^\d+(\.\d+)?$/.test(v)) return null;
    const dot = v.indexOf('.') < 0 ? v.length : v.indexOf('.');
    const deg = parseInt(v.slice(0, dot - 2), 10), min = parseFloat(v.slice(dot - 2));
    if (!isFinite(deg) || !isFinite(min)) return null;
    const d = deg + min / 60;
    return hemi === 'S' || hemi === 'W' ? -d : d;
}

/** hhmmss.ss (+ ddmmyy) -> ms since 1970 (UTC); without a date: ms since midnight (dayMs: true). */
function utcMs(time, date) {
    const m = /^(\d{2})(\d{2})(\d{2}(?:\.\d+)?)$/.exec(time || '');
    if (!m) return null;
    const dayMs = Math.round(((+m[1] * 60 + +m[2]) * 60 + parseFloat(m[3])) * 1000);
    const d = /^(\d{2})(\d{2})(\d{2})$/.exec(date || '');
    if (!d) return null;
    return Date.UTC(2000 + +d[3], +d[2] - 1, +d[1]) + dayMs;
}

const num = (s) => (s === '' || s === undefined ? null : isFinite(+s) ? +s : null);

/** One checked NMEA line -> { type: 'rmc' | 'gga' | 'pmdev', ... } or null (another sentence). */
function parse(line) {
    const body = line.slice(1, line.lastIndexOf('*'));
    const f = body.split(',');
    const id = f[0];
    if (/^[A-Z]{2}RMC$/.test(id)) {
        return { type: 'rmc', time: f[1], valid: f[2] === 'A', lat: coord(f[3], f[4]), lon: coord(f[5], f[6]),
            kn: num(f[7]), course: num(f[8]), date: f[9] };
    }
    if (/^[A-Z]{2}GGA$/.test(id)) {
        return { type: 'gga', time: f[1], lat: coord(f[2], f[3]), lon: coord(f[4], f[5]), q: num(f[6]) || 0,
            sats: num(f[7]), hdop: num(f[8]), alt: num(f[9]) };
    }
    if (id === 'PMDEV') {
        return { type: 'pmdev', version: f[1], state: f[2], baud: num(f[3]), rate: num(f[4]), lps: num(f[5]), ageMs: num(f[6]),
            uptimeS: num(f[7]), searches: num(f[8]), setups: num(f[9]), dropped: num(f[10]) };      // (null before bridge 0.1.10)
    }
    return null;
}

class ExtGps {
    constructor(opts) {
        this.dir = (opts && opts.dir) || DIR;
        this.file = path.join(this.dir, 'nmea.txt');
        this.fd = null; this.ino = null; this.pos = 0; this.partial = '';
        this.status = null; this.statusAt = 0;
        this.pending = null;            // the RMC of the epoch being put together, until its GGA arrives
        this.lastDate = null;           // the last RMC date (for a GGA alone)
        this.last = null;               // the newest fix
        this.lastNoFix = 0;             // when a no-fix epoch last arrived
        this.lastLine = 0;              // when a good line last arrived
        this.bridge = null;
        this.times = [];                // arrival times of the fixes of the last 2 s
        this.stats = { lines: 0, bad: 0, fixes: 0, nofix: 0, bytes: 0 };
        this.lastBytes = 0;              // when new bytes last arrived (any, damaged too)
        this.badSample = [];             // the newest damaged lines (escaped, cut), for the Diagnostics report
        this.recent = [];                // { t, l }: the good NMEA lines of the last 2 s (GPS diagnostics page: GSA / GSV ...)
    }

    _readStatus(now) {
        if (now - this.statusAt < STATUS_MS && this.statusAt) return;
        this.statusAt = now;
        try { this.status = JSON.parse(fs.readFileSync(path.join(this.dir, 'status'), 'utf8')); } catch (e) { this.status = null; }
    }

    /** The new bytes of nmea.txt as text ('' if none / no file). Starts at the file's end the first time. */
    _readNew() {
        let st;
        try { st = fs.statSync(this.file); } catch (e) { this._close(); return ''; }
        if (this.fd === null || st.ino !== this.ino) {
            this._close();
            try { this.fd = fs.openSync(this.file, 'r'); } catch (e) { return ''; }
            this.ino = st.ino; this.pos = st.size; this.partial = '';       // old lines are old: start at the end
            return '';
        }
        if (st.size < this.pos) { this.pos = 0; this.partial = ''; }           // the helper emptied it
        if (st.size === this.pos) return '';
        const n = Math.min(READ_MAX, st.size - this.pos), buf = Buffer.alloc(n);
        let got = 0;
        try { got = fs.readSync(this.fd, buf, 0, n, this.pos); } catch (e) { this._close(); return ''; }
        this.pos += got; this.stats.bytes += got;
        if (st.size - this.pos > READ_MAX) { this.pos = st.size; this.partial = ''; }   // fell far behind: skip ahead
        return buf.toString('latin1', 0, got);
    }

    _close() { if (this.fd !== null) { try { fs.closeSync(this.fd); } catch (e) { /* gone */ } } this.fd = null; this.ino = null; }

    /** Read what arrived; returns the new fixes, oldest first. */
    poll(now) {
        this._readStatus(now);
        const fresh = this._readNew();
        if (fresh) this.lastBytes = now;
        const text = this.partial + fresh;
        const parts = text.split('\n');
        this.partial = parts.pop();
        if (this.partial.length > 512) this.partial = '';                     // no newline for that long: junk
        const out = [];
        for (let raw of parts) {
            raw = raw.replace(/\r$/, '');
            if (!raw) continue;
            // a damaged start ("␀GNRMC", "$FNRMC...") fails here; only a line that is whole from its '$' counts
            if (!checksumOk(raw)) {
                this.stats.bad++;
                // positions (ddmm.mmm / dddmm.mmm) masked: the report never holds where the car is
                const shown = raw.replace(/\b\d{4,5}\.\d+/g, 'POS');
                this.badSample.push(JSON.stringify(shown.length > 100 ? shown.slice(0, 100) + '...' : shown));
                if (this.badSample.length > BAD_KEEP) this.badSample.shift();
                continue;
            }
            this.stats.lines++; this.lastLine = now;
            this.recent.push({ t: now, l: raw });
            while (this.recent.length > 400 || (this.recent.length && now - this.recent[0].t > RECENT_MS)) this.recent.shift();
            const p = parse(raw);
            if (!p) continue;
            if (p.type === 'pmdev') { this.bridge = Object.assign({ at: now }, p); continue; }
            if (p.type === 'rmc') {
                this._flush(now, out);
                if (p.date) this.lastDate = p.date;
                this.pending = p;
                continue;
            }
            // GGA: with the RMC of the same time it makes the fix; alone it still makes one (no speed / course)
            const r = this.pending && this.pending.time === p.time ? this.pending : null;
            this.pending = null;
            if (!r) this._flush(now, out);
            this._emit(now, r, p, out);
        }
        // several fixes read at once (a poll is every 100 ms, the GPS may send in bursts): spread their arrival times by
        // their own GPS times, so the dot and the trail see them in step
        const newest = out.length > 1 ? out[out.length - 1].utc : null;
        if (newest !== null) out.forEach((f) => { if (f.utc !== null && newest - f.utc < 2000) f.t = now - (newest - f.utc); });
        return out;
    }

    _flush(now, out) { if (this.pending) { const r = this.pending; this.pending = null; this._emit(now, r, null, out); } }

    _emit(now, r, g, out) {
        const valid = (r ? r.valid : true) && (g ? g.q > 0 : true) && (r || g);
        const lat = r && r.lat !== null ? r.lat : g && g.lat, lon = r && r.lon !== null ? r.lon : g && g.lon;
        if (!valid || typeof lat !== 'number' || typeof lon !== 'number') { this.stats.nofix++; this.lastNoFix = now; return; }
        const kmh = r && r.kn !== null ? r.kn * KN : null;
        const fix = {
            t: now, utc: utcMs((r || g).time, r ? r.date : this.lastDate), lat, lon, kmh,
            course: r && r.course !== null && kmh !== null && kmh >= 5 ? r.course : null,
            q: g ? g.q : null, sats: g ? g.sats : null, hdop: g ? g.hdop : null, alt: g ? g.alt : null,
        };
        this.last = fix; this.stats.fixes++;
        this.times.push(now);
        out.push(fix);
    }

    /** Fixes a second over the last 2 s. */
    rate(now) {
        while (this.times.length && now - this.times[0] > 2000) this.times.shift();
        return this.times.length / 2;
    }

    /** 'nohelper' (no mdev-gps helper) | 'noport' (nothing plugged) | 'nodata' | 'nofix' | 'ok'. */
    state(now) {
        if (this.last && now - this.last.t < FIX_STALE_MS) return 'ok';
        const s = this.status;
        if (!s || typeof s.t !== 'number' || Math.abs(now / 1000 - s.t) > HELPER_STALE_S) return 'nohelper';
        if (!s.port) return 'noport';
        if (this.lastLine && now - this.lastLine < 3000) return 'nofix';
        return 'nodata';
    }

    /** A port is there and bytes arrive (whole lines or not): something is talking. */
    feeding(now) { return !!(this.status && this.status.port && this.lastBytes && now - this.lastBytes < 3000); }

    /** The gps_bridge Arduino says (in its newest status line, under 3 s old) that it gets no usable lines from its
     *  GPS module: NOGPS (nothing) or SEARCH (bytes at the wrong speed; bridge 0.1.9 looks for the right one). */
    gpsSilent(now) { const b = this.bridge; return !!(b && b.state !== 'OK' && now - b.at < 3000); }

    /** Short text for a Diagnostics tile / the map title. */
    short(now) {
        const st = this.state(now);
        if (st === 'ok') return this.rate(now).toFixed(1) + '/s' + (this.last.sats !== null ? ' ' + this.last.sats + ' sat' : '');
        return { nohelper: 'no helper', noport: 'none', nodata: 'no data', nofix: 'no fix' }[st];
    }

    /** Lines for the Diagnostics report. */
    report(now) {
        const s = this.status, b = this.bridge, L = [];
        L.push('state: ' + this.state(now) + (this.last ? ', last fix ' + ((now - this.last.t) / 1000).toFixed(1) + ' s ago' : ''));
        L.push('helper (mdev-gps): ' + (s ? 'port ' + (s.port || 'none') + ', reading ' + s.reading + ', stty ' + s.stty + ', baud ' + s.baud + ', file ' + s.bytes + ' B, status ' + Math.round(now / 1000 - s.t) + ' s old'
            : 'no status in ' + this.dir + ' (install "mdev USB GPS helper" from the Store)'));
        L.push('bridge: ' + (b ? 'gps_bridge ' + b.version + ' ' + b.state + ', GPS ' + b.baud + ' baud, ' + b.rate + ' Hz set, ' + b.lps + ' lines/s, ' + Math.round((now - b.at) / 1000) + ' s ago'
            + (b.uptimeS !== null ? ', up ' + b.uptimeS + ' s, speed searches ' + b.searches + ', setups ' + b.setups + ', extras dropped ' + b.dropped : '')
            : 'no $PMDEV line (another GPS, or none)'));
        L.push('lines ' + this.stats.lines + ' good, ' + this.stats.bad + ' damaged (checksum), fixes ' + this.stats.fixes + ', no-fix epochs ' + this.stats.nofix + ', rate ' + this.rate(now).toFixed(1) + '/s');
        if (this.badSample.length) L.push('damaged lines, newest last: ' + this.badSample.join('  '));
        if (this.last) L.push('last fix: q ' + this.last.q + ', ' + this.last.sats + ' satellites, hdop ' + this.last.hdop + ', ' + (this.last.kmh === null ? '-' : this.last.kmh.toFixed(1)) + ' km/h');
        return L;
    }
}

/**
 * GpsCsv: every USB GPS fix (10 Hz) to <logs>/gps10_<time>.csv beside a REC LOG session (Save USB and the App
 * Manager copy it with the session), for checking lap times later on a PC.
 */
const GPS_COLS = ['t_ms', 'utc_iso', 'lat', 'lon', 'kmh', 'course', 'q', 'sats', 'hdop', 'alt', 'hz'];
class GpsCsv {
    // Rows are batched and written once a second (one write instead of 10; 0.1.47), the rest at stop() / exit.
    constructor(log) { this.log = log; this.fd = null; this.name = null; this.rows = 0; this.buf = []; this.flushedAt = 0; }
    start(dir, stamp) {
        this.stop();
        try {
            try { fs.mkdirSync(dir); } catch (e) { if (e.code !== 'EEXIST') throw e; }
            this.name = 'gps10_' + stamp + '.csv';
            this.fd = fs.openSync(path.join(dir, this.name), 'a');
            fs.writeSync(this.fd, GPS_COLS.join(',') + '\n');
            this.rows = 0; this.buf = []; this.flushedAt = Date.now();
            if (!this._exitHook) { this._exitHook = true; process.on('exit', () => this.stop()); }
        } catch (e) { this.fd = null; this.name = null; if (this.log) this.log.warn('gps10 csv: ' + e.message); }
    }
    /** hz: the feed's fix rate now (ExtGps.rate). */
    row(f, hz) {
        if (this.fd === null) return;
        const v = [f.t, f.utc !== null ? new Date(f.utc).toISOString() : '', f.lat.toFixed(7), f.lon.toFixed(7), f.kmh === null ? '' : f.kmh.toFixed(2),
            f.course === null ? '' : f.course.toFixed(1), f.q === null ? '' : f.q, f.sats === null ? '' : f.sats, f.hdop === null ? '' : f.hdop, f.alt === null ? '' : f.alt,
            typeof hz === 'number' ? hz.toFixed(1) : ''];
        this.buf.push(v.join(',')); this.rows++;
        if (Date.now() - this.flushedAt >= 1000) this.flush();
    }
    flush() {
        this.flushedAt = Date.now();
        if (this.fd === null || !this.buf.length) return;
        const text = this.buf.join('\n') + '\n';
        this.buf = [];
        try { fs.writeSync(this.fd, text); } catch (e) { /* stick to the session: no retry */ }
    }
    stop() { if (this.fd !== null) { this.flush(); try { fs.closeSync(this.fd); } catch (e) { /* closed */ } } this.fd = null; this.buf = []; }
    current() { return this.fd !== null && this.name ? [this.name] : []; }
}

module.exports = { ExtGps, GpsCsv, checksumOk, coord, utcMs, parse, GPS_COLS };
