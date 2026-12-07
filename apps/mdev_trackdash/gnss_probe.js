'use strict';
/**
 * gnss_probe.js - GPS TEST (0.1.34): which of the head unit's other GPS sources answer, how often, and with what.
 *
 * Why: the GPS Track Dash uses (GPSData.GPSPositionCAN) gives 1 fix a second: enough for the map, not for lap
 * timing. The unit's SOME/IP catalog (owner's Diagnostics report, 2026-12-01) lists other sources; if one of them
 * gives position faster, lap / stage timing can work without an external antenna (owner: "a very NICE feature").
 * Nothing here is used by the dash yet: it only listens, counts and logs. All reads; nothing is sent to the car.
 *
 * Sources (interface, instance, member; "event" = notify only, "field" = getter (polled 10 Hz) + notifier):
 *   NMEARawData  1 / 2            event GNSSRawDataAll   lat / lon UInt32, speed, course, accuracy, satellites
 *   NMEARawData2 1 / 2            event gnssRawDataAll   the same + epoch seconds / ms, error ellipse
 *   SatellitePositioning 1 / RawGnss_Internal   event updatePosition (nmeaString: raw NMEA text), event updatePPS,
 *                                 field basicPearlChain (1-5 x { latitude, longitude Int32, altitude, heading })
 *   navigation.PositioningCAN 1   field statusGpsPosition (UInt32 lat / lon), field gpsRawData (speed, satellites)
 *   GPSData DeadReckoning_internal  field GPSPositionCAN  (the unit's own dead-reckoned position)
 *   GPSData 1                     field GPSPositionCAN polled at 10 Hz: how often the dash's own source changes
 * The unit's build drops any it doesn't have ("_optional" in app.json).
 *
 * Per source: messages, how many CHANGED (a new value = a new fix), changes a second over the last 10 s, the last
 * raw value, and lat / lon when a scale puts it near the dash's own GPS fix (guess()).
 * Output: Settings > Diagnostics (report + rows), the debug log (raw, 1 Hz), and while REC LOG records a CSV
 * gnss_<time>.csv in the session folder: t_ms, source, via, lat, lon, raw (changed values only).
 *
 *   const probe = new GnssProbe(ctx, { onRaw }); await probe.init();
 *   probe.run(on)              // polling on / off (with the dash's other polling); events are always listened to
 *   probe.ref = [lat, lon]     // the dash's GPS fix: guess() checks the scales against it
 *   probe.startCsv(dir, stamp) / probe.stopCsv()
 *   probe.summary() / probe.report()
 */
const fs = require('fs');
const path = require('path');

const NMEA = 'de.bmw.infotainment.NMEARawData';
const NMEA2 = 'de.bmw.infotainment.NMEARawData2';
const SAT = 'de.bmw.infotainment.SatellitePositioning';
const POSCAN = 'de.bmw.infotainment.navigation.PositioningCAN';
const GPS = 'de.bmw.infotainment.GPSData';

/** [iface, instance, { member: 'event' | 'field' }] */
const WATCH = [
    [NMEA, '1', { GNSSRawDataAll: 'event' }], [NMEA, '2', { GNSSRawDataAll: 'event' }],
    [NMEA2, '1', { gnssRawDataAll: 'event' }], [NMEA2, '2', { gnssRawDataAll: 'event' }],
    [SAT, '1', { updatePosition: 'event', updatePPS: 'event', basicPearlChain: 'field' }],
    [SAT, 'RawGnss_Internal', { updatePosition: 'event', updatePPS: 'event', basicPearlChain: 'field' }],
    [POSCAN, '1', { statusGpsPosition: 'field', gpsRawData: 'field' }],
    [GPS, 'DeadReckoning_internal', { GPSPositionCAN: 'field' }],
    [GPS, '1', { GPSPositionCAN: 'field' }],
];
const POLL_MS = 100;
const RATE_MS = 10000;
const RAW_MAX = 600;              // chars of a raw value kept / logged

const short = (iface) => iface.split('.').pop();
const keyOf = (iface, inst, member) => short(iface) + (inst === '1' ? '' : '[' + inst + ']') + '.' + member;
const isNum = (x) => typeof x === 'number' && isFinite(x);
const json = (v) => { try { return JSON.stringify(v); } catch (e) { return String(v); } };

/** Every number in v whose member name says latitude / longitude: { lat: [..], lon: [..] }. */
function latLonRaw(v) {
    const out = { lat: null, lon: null };
    const walk = (o, d) => {
        if (!o || typeof o !== 'object' || d > 6) return;
        for (const k of Object.keys(o)) {
            const x = o[k];
            if (isNum(x)) {
                if (out.lat === null && /latitude/i.test(k)) out.lat = x;
                else if (out.lon === null && /longitud/i.test(k)) out.lon = x;
            } else walk(x, d + 1);
            if (out.lat !== null && out.lon !== null) return;
        }
    };
    walk(v, 0);
    return out.lat !== null && out.lon !== null ? out : null;
}

/** lat / lon from NMEA text ($..GGA / $..RMC), degrees, else null. */
function nmeaLatLon(s) {
    const m = /\$..(?:GGA,[^,]*|RMC,[^,]*,[AV]),(\d+)(\d\d\.\d+),([NS]),(\d+)(\d\d\.\d+),([EW])/.exec(String(s || ''));
    if (!m) return null;
    const lat = (+m[1] + +m[2] / 60) * (m[3] === 'S' ? -1 : 1), lon = (+m[4] + +m[5] / 60) * (m[6] === 'W' ? -1 : 1);
    return [lat, lon];
}

/**
 * Has the car's receiver a fix? From its NMEA: $..GGA quality (field 6) > 0 = yes, 0 = no; else $..RMC status A / V;
 * else null (no such line). 0.1.42: with no fix the car's GPSData.GPSPositionCAN keeps giving its LAST position every
 * second (owner's log, garage: NO_FIX / "reception insufficient", position unchanged, quality field 32 as with a fix).
 */
function nmeaFix(s) {
    const t = String(s || '');
    const g = /\$..GGA,[^,]*,[^,]*,[^,]*,[^,]*,[^,]*,(\d?),/.exec(t);
    if (g && g[1] !== '') return g[1] !== '0';
    if (g) return false;                                        // GGA with an empty quality: no fix
    const r = /\$..RMC,[^,]*,([AV])/.exec(t);
    return r ? r[1] === 'A' : null;
}

/** Satellites used, from the NMEA's $..GGA (field 7), else null. */
function nmeaSats(s) {
    const m = /\$..GGA,[^,]*,[^,]*,[^,]*,[^,]*,[^,]*,(\d),(\d+),/.exec(String(s || ''));
    return m ? +m[2] : null;
}

/** Scales a raw lat / lon may use: the one that lands within 0.05 deg of ref, else null. */
const SCALES = [
    ['mas offset 2^31', (r) => (r - 2147483648) / 3600000],          // = GPSData.GPSPositionCAN (0.1.17)
    ['mas signed', (r) => (r >= 2147483648 ? r - 4294967296 : r) / 3600000],
    ['1e-7 deg', (r) => (r >= 2147483648 ? r - 4294967296 : r) * 1e-7],
    ['360/2^32', (r) => (r >= 2147483648 ? r - 4294967296 : r) * 360 / 4294967296],
    ['180/2^31 offset', (r) => (r - 2147483648) * 180 / 2147483648],
    ['1e-6 deg', (r) => (r >= 2147483648 ? r - 4294967296 : r) * 1e-6],
];
function guess(raw, ref) {
    if (!raw || !ref) return null;
    for (const [name, f] of SCALES) {
        const lat = f(raw.lat), lon = f(raw.lon);
        if (Math.abs(lat - ref[0]) < 0.05 && Math.abs(lon - ref[1]) < 0.05) return { lat, lon, scale: name };
    }
    return null;
}

class GnssProbe {
    constructor(ctx, opts) {
        this.ctx = ctx;
        this.log = ctx.log || { info() {}, warn() {} };
        this.onRaw = (opts && opts.onRaw) || null;
        this.src = {};            // key -> { n, changed, last, lastJson, t0, t, hist: [t of changes], via, fix, scale }
        this.polls = [];          // { key, proxy, member, busy }
        this.subs = [];
        this.timer = null;
        this.ref = null;
        this.csv = null;          // { fd, file }
        this.stats = { reads: 0, errors: 0 };
        this.carSats = null;      // { n, t }: satellites in the car's own GNSS fix (its NMEA's GGA), for the logs
        this.carFixed = null;     // { ok, t }: has the car's own GNSS a fix (its NMEA), for the dash's fix check
        this.carNmea = null;      // { s, t }: the car receiver's newest NMEA text (Settings > GPS diagnostics)
        this.carNmeaTimes = [];   // when its NMEA arrived, last 5 s (epochs a second)
    }

    /** The car receiver's NMEA epochs a second (over 5 s). */
    nmeaRate(now) {
        while (this.carNmeaTimes.length && now - this.carNmeaTimes[0] > 5000) this.carNmeaTimes.shift();
        return this.carNmeaTimes.length / 5;
    }

    /** The car GNSS has a fix: true / false (its NMEA within 3 s), null = not known (Settings "GPS test" off, no NMEA). */
    carFix(now) { return this.carFixed && now - this.carFixed.t < 3000 ? this.carFixed.ok : null; }

    /** The car GNSS's satellites (from its NMEA, within 3 s), else null. */
    sats(now) { return this.carSats && now - this.carSats.t < 3000 ? this.carSats.n : null; }

    async init() {
        const sig = this.ctx.signals;
        if (!sig || typeof sig.watch !== 'function') return;
        for (const [iface, inst, members] of WATCH) {
            const handlers = {};
            Object.keys(members).forEach((m) => { handlers[m] = (v) => this._got(keyOf(iface, inst, m), v, 'notify'); });
            try {
                const s = await sig.watch(iface, inst, handlers, this.log);
                this.subs.push(s);
                const fields = Object.keys(members).filter((m) => members[m] === 'field');
                if (s && s.proxy && !s.error) fields.forEach((m) => this.polls.push({ key: keyOf(iface, inst, m), proxy: s.proxy, member: m, busy: false, sub: s }));
                this.log.info('gnss: ' + short(iface) + '[' + inst + '] ' + (s && s.error ? 'error: ' + s.error : 'listening'));
                Object.keys(members).forEach((m) => { const k = keyOf(iface, inst, m); this._entry(k).state = s && s.error ? 'error' : 'listening'; });
            } catch (e) { this.log.warn('gnss: ' + iface + '[' + inst + ']: ' + e); }
        }
    }

    _entry(key) { return this.src[key] || (this.src[key] = { n: 0, changed: 0, last: null, lastJson: null, t0: 0, t: 0, hist: [], via: {}, fix: null, scale: null, state: 'listening' }); }

    _got(key, v, via) {
        const e = this._entry(key), now = Date.now();
        if (v && typeof v === 'object' && typeof v.nmeaString === 'string') {
            const n = nmeaSats(v.nmeaString); if (n !== null) this.carSats = { n, t: now };
            const f = nmeaFix(v.nmeaString); if (f !== null) this.carFixed = { ok: f, t: now };
            if (!this.carNmea || this.carNmea.s !== v.nmeaString || now - this.carNmea.t > 200) {      // one epoch, two events
                this.carNmeaTimes.push(now);
                while (this.carNmeaTimes.length && now - this.carNmeaTimes[0] > 5000) this.carNmeaTimes.shift();
            }
            this.carNmea = { s: v.nmeaString, t: now };
        }
        const j = json(v);
        e.n++; e.via[via] = (e.via[via] || 0) + 1; e.t = now; if (!e.t0) e.t0 = now;
        if (j === e.lastJson) return;
        e.changed++; e.last = v; e.lastJson = j;
        e.hist.push(now); while (e.hist.length && now - e.hist[0] > RATE_MS) e.hist.shift();
        // position: NMEA text, or numbers named latitude / longitude with a scale near the dash's fix
        let fix = null;
        if (v && typeof v === 'object' && typeof v.nmeaString === 'string') { const p = nmeaLatLon(v.nmeaString); if (p) { fix = p; e.scale = 'NMEA'; } }
        else { const g = guess(latLonRaw(v), this.ref); if (g) { fix = [g.lat, g.lon]; e.scale = g.scale; } }
        if (fix) e.fix = fix;
        if (this.onRaw) this.onRaw('gnss.' + key, v);
        if (this.csv) this._row(now, key, via, fix, j);
    }

    /** Polling the fields at 10 Hz: with the dash's other polling (screen shown or REC LOG). */
    run(on) {
        if (on && !this.timer && this.polls.length) this.timer = setInterval(() => this._tick(), POLL_MS);
        else if (!on && this.timer) { clearInterval(this.timer); this.timer = null; }
    }

    _tick() {
        for (const p of this.polls) {
            if (p.busy || (p.sub && p.sub.available === false)) continue;
            p.busy = true; this.stats.reads++;
            setImmediate(() => {
                p.proxy.getValue(p.member, 300)
                    .then((v) => this._got(p.key, v, 'poll'))
                    .catch(() => { this.stats.errors++; })
                    .then(() => { p.busy = false; });
            });
        }
    }

    // ---- the CSV, while REC LOG records ----------------------------------------------------------------------
    startCsv(dir, stamp) {
        this.stopCsv();
        if (!dir) return null;
        try {
            try { fs.mkdirSync(dir); } catch (e) { if (e.code !== 'EEXIST') throw e; }
            const file = path.join(dir, 'gnss_' + stamp + '.csv');
            const fd = fs.openSync(file, 'w');
            fs.writeSync(fd, 't_ms,t_iso,source,via,lat,lon,scale,raw\n');
            this.csv = { fd, file, rows: 0, buf: [], at: Date.now() };      // rows batched, written once a second (0.1.47)
            if (!this._exitHook) { this._exitHook = true; process.on('exit', () => this.stopCsv()); }
            return file;
        } catch (e) { this.log.warn('gnss: csv ' + e.message); this.csv = null; return null; }
    }
    _row(now, key, via, fix, j) {
        const q = (s) => '"' + String(s).slice(0, RAW_MAX).replace(/"/g, '""').replace(/[\r\n]+/g, ' ') + '"';
        const e = this.src[key];
        this.csv.buf.push([now, new Date(now).toISOString(), key, via, fix ? fix[0].toFixed(7) : '', fix ? fix[1].toFixed(7) : '',
            fix && e ? e.scale : '', q(j)].join(','));
        this.csv.rows++;
        if (Date.now() - this.csv.at >= 1000) this._flushCsv();
    }
    _flushCsv() {
        const c = this.csv;
        if (!c) return;
        c.at = Date.now();
        if (!c.buf.length) return;
        const text = c.buf.join('\n') + '\n';
        c.buf = [];
        try { fs.writeSync(c.fd, text); } catch (err) { this.log.warn('gnss: csv write ' + err.message); this.csv = null; try { fs.closeSync(c.fd); } catch (e) { /* gone */ } }
    }
    stopCsv() {
        if (!this.csv) return;
        this._flushCsv();
        if (!this.csv) return;
        try { fs.closeSync(this.csv.fd); } catch (e) { /* gone */ }
        this.log.info('gnss: ' + path.basename(this.csv.file) + ' ' + this.csv.rows + ' rows');
        this.csv = null;
    }
    current() { return this.csv ? [path.basename(this.csv.file)] : []; }        // (names, as logger.current())

    // ---- what it found --------------------------------------------------------------------------------------
    /** Changes a second over the last 10 s. */
    rate(key, now) {
        const e = this.src[key];
        if (!e) return 0;
        const t = now || Date.now();
        const h = e.hist.filter((x) => t - x <= RATE_MS);
        return h.length / (RATE_MS / 1000);
    }
    /** Short lines for the Diagnostics sheet: the sources that sent anything, fastest first. */
    summary(now) {
        const t = now || Date.now();
        const keys = Object.keys(this.src).filter((k) => this.src[k].n > 0);
        if (!keys.length) return [['GPS test', Object.keys(this.src).length ? 'listening: nothing received yet' : 'not running']];
        const rows = keys.sort((a, b) => this.rate(b, t) - this.rate(a, t)).slice(0, 4)
            .map((k) => [k, this.rate(k, t).toFixed(1) + '/s new' + (this.src[k].fix ? ', position' + (this.src[k].scale ? ' (' + this.src[k].scale + ')' : '') : '')]);
        // (0.1.36) the ones that never sent, so a silent source is not just missing from the list
        const quiet = Object.keys(this.src).filter((k) => this.src[k].n === 0);
        const err = quiet.filter((k) => this.src[k].state === 'error').length;
        if (keys.length > 4 || quiet.length) rows.push(['GPS test, others', (keys.length > 4 ? (keys.length - 4) + ' more sending, ' : '') + (quiet.length - err) + ' silent, ' + err + ' error (report)']);
        return rows;
    }
    /** Lines for the Diagnostics report. */
    report(now) {
        const t = now || Date.now(), L = [];
        L.push('reference fix: ' + (this.ref ? this.ref.map((x) => x.toFixed(6)).join(', ') : 'none') + '   polled ' + this.stats.reads + ' reads, ' + this.stats.errors + ' errors');
        Object.keys(this.src).sort().forEach((k) => {
            const e = this.src[k];
            L.push(k + ': ' + e.state + ', ' + e.n + ' msgs (' + Object.keys(e.via).map((v) => v + ' ' + e.via[v]).join(', ') + '), ' + e.changed + ' new, '
                + this.rate(k, t).toFixed(1) + '/s new now' + (e.t ? ', last ' + ((t - e.t) / 1000).toFixed(1) + ' s ago' : '')
                + (e.fix ? ', position ' + e.fix[0].toFixed(6) + ', ' + e.fix[1].toFixed(6) + ' (' + e.scale + ')' : ''));
            if (e.lastJson) L.push('  last: ' + e.lastJson.slice(0, RAW_MAX));
        });
        if (!Object.keys(this.src).length) L.push('(no sources: none in this unit, or no SOME/IP here)');
        return L;
    }
    stop() { this.run(false); this.stopCsv(); }
}

module.exports = { nmeaSats, nmeaFix, GnssProbe, guess, latLonRaw, nmeaLatLon, WATCH };
