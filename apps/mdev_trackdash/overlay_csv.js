'use strict';
/**
 * overlay_csv.js - the overlay CSV for on-board video (1.0.4, owner: "an export option for that format from the laps screen").
 *
 * Video tools that draw gauges over a camera clip (Telemetry Overlay's "Custom CSV", RaceRender's data import) line
 * the data up with the clip by GPS time, then show speed, G, pedals, lap times... from the columns. This file writes
 * one row per position while a timed track (circuit or stage with timing lines) is detected - out laps and in laps
 * too, so the clip can start before the first crossing - to <dataDir>/overlay/overlay_<lap session id>.csv. One file per
 * lap session (laps.js): Clear session starts a new one. The Laps page's "Export overlay" copies the files to
 * <VIN>_logs/Track Dash/overlay/ (files already there with the same size are skipped).
 *
 * Time: with the USB GPS, each of its fixes (10 Hz) at the fix's own UTC time - the same clock a GoPro / phone writes
 * in its video's GPS track, so the tools can sync without a marker. On the car's GPS, every 10 Hz sample at the head
 * unit's clock (its fused position; good to ~1 s for syncing, line it up by hand on a crossing if needed).
 * Headers follow Telemetry Overlay's Custom CSV rules (below at OVERLAY_COLS): "name (unit)", utc (ms) + date, its GPS
 * group (lat / lon / alt) and accelerometer x / y; text columns marked (text) and free of commas. "lap" = the lap number in its run (0 = not on a timed lap: out lap, pits); "lap start" = 1 on the
 * first row of each lap (a sync point: the start / finish crossing); "lap time (s)" = time since that crossing.
 *
 * Rows are batched and written once a second (as ext_gps.js GpsCsv), the rest at stop() / exit. ~120 bytes a row,
 * ~4 MB an hour of track time.
 *
 *   const v = new OverlayCsv(dataDir, log);
 *   v.row(sessionId, { t, lat, lon, kmh, run, lap, lapMs, ... });
 *   v.flush(); v.current();   // the file being written (null: none)
 */
const fs = require('fs');
const path = require('path');

// Telemetry Overlay's "Custom CSV" rules (its manual, checked 2026-12-08): comma separated; first row = headers "name (unit)";
// at least utc (ms) (unix ms) or date (YYYY-MM-DDTHH:mm:ss.sssZ); its own groups get dedicated gauges: lat (deg) / lon (deg) /
// alt (m), accel x / y / z (m/s²); other columns = numbers (Custom gauges) or text (Dynamic Text); text has no commas and
// "(text)" as unit forces text; SI units with official abbreviations convert best.
const G0 = 9.80665;
const OVERLAY_COLS = ['utc (ms)', 'date', 'lat (deg)', 'lon (deg)', 'alt (m)', 'speed (km/h)', 'accel x (m/s²)', 'accel y (m/s²)',
    'run', 'lap', 'lap start', 'lap time (s)', 'g lat (g)', 'g long (g)', 'g total (g)', 'throttle (%)', 'brake (%)', 'brake on',
    'steering (deg)', 'engine (rpm)', 'gear (text)', 'coolant (°C)', 'oil (°C)', 'intake air (°C)', 'boost (bar)',
    'gps (text)', 'driver (text)', 'track (text)'];

const num = (x, d) => (typeof x === 'number' && isFinite(x) ? x.toFixed(d) : '');
// text cells: no commas, quotes or line breaks (the tool does not read CSV quoting): those become spaces
const cell = (s) => (s === null || s === undefined ? '' : String(s).replace(/[",\r\n]+/g, ' ').replace(/ {2,}/g, ' ').trim());

class OverlayCsv {
    /** dir: the app's data dir (null: nothing written, the demo). */
    constructor(dataDir, log) {
        this.dir = dataDir ? path.join(dataDir, 'overlay') : null;
        this.log = log || { info() {}, warn() {} };
        this.fd = null; this.name = null; this.buf = []; this.flushedAt = 0; this.rows = 0;
        this.prevLap = null;       // "run.lap" of the previous row: a new one = the lap's first row
    }

    static fileName(sessionId) { return 'overlay_' + sessionId + '.csv'; }

    _open(sessionId) {
        this.stop();
        if (!this.dir) return;
        try {
            try { fs.mkdirSync(this.dir); } catch (e) { if (e.code !== 'EEXIST') throw e; }
            this.name = OverlayCsv.fileName(sessionId);
            const f = path.join(this.dir, this.name);
            let size = 0;
            try { size = fs.statSync(f).size; } catch (e) { /* new */ }
            this.fd = fs.openSync(f, 'a');
            if (!size) fs.writeSync(this.fd, OVERLAY_COLS.join(',') + '\n');     // a restart in the same session: appended
            this.flushedAt = Date.now();
            if (!this._exitHook) { this._exitHook = true; process.on('exit', () => this.stop()); }
        } catch (e) { this.fd = null; this.name = null; this.log.warn('overlay csv: ' + e.message); }
    }

    /**
     * One position. r: { t (ms, UTC), lat, lon, alt (m, USB GPS only), kmh, run, lap (0: not on a lap), lapMs, gLat, gLong, throttle, brakePct,
     * braking, steer, rpm, gear, coolant, oil, iat, boost, gps ('usb' | 'car'), driver, track }.
     */
    row(sessionId, r) {
        if (!this.dir || typeof r.t !== 'number' || typeof r.lat !== 'number' || typeof r.lon !== 'number') return;
        if (this.fd === null || this.name !== OverlayCsv.fileName(sessionId)) this._open(sessionId);
        if (this.fd === null) return;
        const key = r.lap ? r.run + '.' + r.lap : null;
        const first = key !== null && key !== this.prevLap;
        this.prevLap = key;
        const gT = typeof r.gLat === 'number' && typeof r.gLong === 'number' ? Math.hypot(r.gLat, r.gLong) : null;
        // accel x = longitudinal (+ accelerating), y = lateral (+ as g lat), both from the car's G sensor; no z (vertical)
        const v = [Math.round(r.t), new Date(r.t).toISOString(), num(r.lat, 7), num(r.lon, 7), num(r.alt, 1), num(r.kmh, 1),
            num(typeof r.gLong === 'number' ? r.gLong * G0 : null, 2), num(typeof r.gLat === 'number' ? r.gLat * G0 : null, 2),
            r.run || '', r.lap || 0, first ? 1 : 0, r.lap && typeof r.lapMs === 'number' ? Math.max(0, r.lapMs / 1000).toFixed(3) : '',
            num(r.gLat, 2), num(r.gLong, 2), num(gT, 2), num(r.throttle, 0), num(r.brakePct, 0), r.braking === true ? 1 : r.braking === false ? 0 : '',
            num(r.steer, 1), num(r.rpm, 0), r.gear || '', num(r.coolant, 0), num(r.oil, 0), num(r.iat, 0), num(r.boost, 2),
            r.gps || '', r.driver || '', r.track || ''];
        this.buf.push(v.map(cell).join(',')); this.rows++;
        if (Date.now() - this.flushedAt >= 1000) this.flush();
    }

    flush() {
        this.flushedAt = Date.now();
        if (this.fd === null || !this.buf.length) return;
        // deleted meanwhile (App Manager Delete): start the file again, with its header, rather than write into nothing
        if (!fs.existsSync(path.join(this.dir, this.name))) { const keep = this.buf, id = this.name.slice(8, -4); this.buf = []; this._open(id); this.buf = keep; if (this.fd === null) return; }
        const text = this.buf.join('\n') + '\n';
        this.buf = [];
        try { fs.writeSync(this.fd, text); } catch (e) { this.log.warn('overlay csv: ' + e.message); }
    }

    stop() { if (this.fd !== null) { this.flush(); try { fs.closeSync(this.fd); } catch (e) { /* closed */ } } this.fd = null; this.name = null; this.buf = []; }

    /** The file being written ([] none). */
    current() { return this.fd !== null && this.name ? [this.name] : []; }

    /** The overlay CSVs there are (names). */
    files() {
        if (!this.dir) return [];
        try { return fs.readdirSync(this.dir).filter((n) => /^overlay_.*\.csv$/.test(n)).sort(); } catch (e) { return []; }
    }
}

module.exports = { OverlayCsv, OVERLAY_COLS };
