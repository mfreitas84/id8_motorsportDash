'use strict';
/**
 * session_info.js - the REC LOG session's header values (1.0.7, owner: weather is a session value, not a row value) in
 * their own small file beside the session: <dataDir>/logs/info_<YYYYMMDD-HHMMSS>.csv, two columns "key,value", one value
 * a line (opens in any spreadsheet; the session CSV keeps one header line, so every tool still reads it).
 *
 * Written at REC LOG, again every 60 s (a power cut loses at most a minute) and at STOP LOG, each time whole (tmp +
 * rename). Saved to the stick with the session (Save to USB, App Manager "Sessions").
 *
 * Keys: app, version, started, ended, duration_s, rows, log_format, driver(s), track(s), gps sources, demo; with Settings
 * > Log values > Weather: the car's outside air at the start / end / min / max (OBD 01 46) and the internet weather at the
 * start and at the end (Open-Meteo, the hour where the car was; empty offline) + every hour's conditions in one line.
 * Approximate location (owner, 1.0.7: a reference of where the session was): the first and the last GPS fix, rounded to
 * 2 decimals (~1 km; the session CSV itself has the exact track). No VIN.
 *
 *   const si = new SessionInfo(log);
 *   si.start(dir, stamp, { app, version, format, weather: true });
 *   si.note({ driver, track, gps, demo, rows, outside, wx, pos: [lat, lon] });   // every second while recording
 *   si.stop(rows);  si.current() -> [file name] while recording
 */
const fs = require('fs');
const path = require('path');
const { codeText } = require('./weather');

const WRITE_MS = 60000;

class SessionInfo {
    constructor(log) { this.log = log || { info() {}, warn() {} }; this.file = null; this.s = null; }

    start(dir, stamp, o) {
        this.stop();
        if (!dir) return;
        this.file = path.join(dir, 'info_' + stamp + '.csv');
        this.s = { app: o.app || '', version: o.version || '', started: new Date().toISOString(), ended: '', format: o.format || '',
            weather: o.weather !== false, drivers: [], tracks: [], gps: [], demo: false, rows: 0,
            out: { first: null, last: null, min: null, max: null }, wxFirst: null, wxLast: null, hours: [], posFirst: null, posLast: null };
        this.written = 0;
        this._write();
    }

    current() { return this.file && this.s ? [path.basename(this.file)] : []; }

    /** What the session saw this second. */
    note(v) {
        const s = this.s;
        if (!s) return;
        const add = (list, x) => { if (x && list.indexOf(x) < 0) list.push(x); };
        add(s.drivers, v.driver); add(s.tracks, v.track); add(s.gps, v.gps);
        if (v.demo) s.demo = true;
        if (v.pos && typeof v.pos[0] === 'number' && typeof v.pos[1] === 'number' && isFinite(v.pos[0]) && isFinite(v.pos[1])) {
            const p = [Math.round(v.pos[0] * 100) / 100, Math.round(v.pos[1] * 100) / 100];       // ~1 km
            if (!s.posFirst) s.posFirst = p;
            s.posLast = p;
        }
        if (typeof v.rows === 'number') s.rows = v.rows;
        if (typeof v.outside === 'number' && isFinite(v.outside)) {
            const o = s.out;
            if (o.first === null) o.first = v.outside;
            o.last = v.outside;
            o.min = o.min === null ? v.outside : Math.min(o.min, v.outside);
            o.max = o.max === null ? v.outside : Math.max(o.max, v.outside);
        }
        if (v.wx) {
            if (!s.wxFirst) s.wxFirst = v.wx;
            s.wxLast = v.wx;
            const h = (v.wxHour || '').slice(11, 13);
            if (h && !s.hours.some((x) => x.h === h)) s.hours.push({ h, wx: v.wx });
        }
        const now = Date.now();
        if (now - this.written >= WRITE_MS) this._write();
    }

    stop(rows) {
        if (!this.s) return;
        if (typeof rows === 'number') this.s.rows = rows;
        this.s.ended = new Date().toISOString();
        this._write();
        this.s = null; this.file = null;
    }

    /** The key / value lines (also used by the tests). */
    lines() {
        const s = this.s;
        if (!s) return [];
        const end = s.ended || '';
        const dur = Math.round(((end ? Date.parse(end) : Date.now()) - Date.parse(s.started)) / 1000);
        const L = [['key', 'value'], ['app', s.app], ['version', s.version], ['started', s.started], ['ended', end], ['duration_s', dur],
            ['rows', s.rows], ['log_format', s.format], ['driver', s.drivers.join(' / ')], ['track', s.tracks.join(' / ')],
            ['gps', s.gps.join(' / ')], ['demo', s.demo ? 1 : 0],
            // approximate location (2 decimals, ~1 km): where the session started and ended
            ['lat_start_approx', s.posFirst ? s.posFirst[0].toFixed(2) : ''], ['lon_start_approx', s.posFirst ? s.posFirst[1].toFixed(2) : ''],
            ['lat_end_approx', s.posLast ? s.posLast[0].toFixed(2) : ''], ['lon_end_approx', s.posLast ? s.posLast[1].toFixed(2) : '']];
        if (s.weather) {
            const r = (x) => (typeof x === 'number' ? Math.round(x * 10) / 10 : '');
            L.push(['outside_c_start', r(s.out.first)], ['outside_c_end', r(s.out.last)], ['outside_c_min', r(s.out.min)], ['outside_c_max', r(s.out.max)]);
            [['start', s.wxFirst], ['end', s.wxLast]].forEach(([k, w]) => {
                L.push(['wx_' + k + '_text', w ? codeText(w.code) : ''], ['wx_' + k + '_air_c', w ? r(w.t) : ''], ['wx_' + k + '_rh_pct', w ? r(w.rh) : ''],
                    ['wx_' + k + '_rain_mm', w ? r(w.rain) : ''], ['wx_' + k + '_wind_kmh', w ? r(w.wind) : ''], ['wx_' + k + '_cloud_pct', w ? r(w.cloud) : ''],
                    ['wx_' + k + '_code', w && typeof w.code === 'number' ? w.code : '']);
            });
            L.push(['wx_hours_utc', s.hours.map((x) => x.h + 'h ' + [codeText(x.wx.code), typeof x.wx.t === 'number' ? Math.round(x.wx.t) + ' C' : ''].filter(Boolean).join(' ')).join(' | ')]);
            L.push(['wx_source', 'Open-Meteo (internet), outside_c = car OBD 01 46']);
        }
        return L;
    }

    _write() {
        if (!this.file || !this.s) return;
        this.written = Date.now();
        const esc = (v) => { const t = String(v === null || v === undefined ? '' : v); return /[",\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
        try {
            fs.writeFileSync(this.file + '.tmp', this.lines().map((l) => l.map(esc).join(',')).join('\n') + '\n');
            fs.renameSync(this.file + '.tmp', this.file);
        } catch (e) { this.log.warn('session info: cannot write (' + e.message + ')'); }
    }
}

module.exports = { SessionInfo };
