'use strict';
/**
 * gps_diag.js - Settings > GPS diagnostics (owner, 2026-12-06): the car's own GPS and the USB GPS side by side, live,
 * with every detail their NMEA gives (fix type, satellites used / in view per constellation, signal strength, DOPs,
 * accuracy, fix and sentence rates, speed, heading, altitude, position, GPS time). Read only: it shows what the dash
 * already receives.
 *
 *   summarize(lines)   checked NMEA lines of about one second -> the details (null where a sentence is missing)
 *   model(src, now)    -> { car, usb, cmp }   (pure: tests and the preview feed it made-up sources)
 *     src.carNmea      the car receiver's newest NMEA text { s, t } (SatellitePositioning.updatePosition; needs
 *                      Settings "GPS test" on), or null;  src.carNmeaHz  its epochs a second
 *     src.carFix       the dash's 1 Hz fix from GPSData.GPSPositionCAN { lat, lon, t } or null; src.carNoFix true / false
 *     src.carHz        new car fixes a second (the dash's own count)
 *     src.ext          the ExtGps (state, last, rate, recent, bridge, stats, status)
 *     src.roadKmh      the car's road speed (wheels), for comparing
 *   sheet(get, kit?)   a kit sheet (sheet.js contract: draw / move / press / back) drawing get() = model(...) each frame
 *
 * What each GPS sends: the car's receiver (Qualcomm) gives GGA / RMC / GSA / GSV once a second; the USB GPS behind the
 * gps_bridge sends only GGA + RMC (its 10 Hz setup), so satellites in view, signal and PDOP / VDOP stay "--" there
 * unless the GPS sends GSA / GSV / GST too.
 */
const { parse, checksumOk, utcMs } = require('./ext_gps');

const KN = 1.852;
const STALE_MS = 3000;
// constellation of a talker id / an NMEA 4.10 GSA system id
const TALKER = { GP: 'GPS', GL: 'GLO', GA: 'GAL', GB: 'BDS', BD: 'BDS', GQ: 'QZS', QZ: 'QZS', GI: 'NavIC', GN: 'GNSS' };
const SYSID = { 1: 'GPS', 2: 'GLO', 3: 'GAL', 4: 'BDS', 5: 'QZS', 6: 'NavIC' };
const ORDER = ['GPS', 'GLO', 'GAL', 'BDS', 'QZS', 'NavIC', 'GNSS'];
// GSA without a system id (NMEA before 4.10): the satellite number tells the constellation (u-blox / NMEA ranges)
const sysOfSv = (n) => (n >= 1 && n <= 32 ? 'GPS' : n >= 65 && n <= 96 ? 'GLO' : n >= 193 && n <= 202 ? 'QZS' : n >= 201 && n <= 263 ? 'BDS' : n >= 301 && n <= 336 ? 'GAL' : 'GNSS');

const num = (s) => (s === '' || s === undefined ? null : isFinite(+s) ? +s : null);

function blank() {
    return {
        valid: null, q: null, fixType: null, mode: null, used: null, usedBy: null, view: null, viewBy: null, tracked: null,
        snrBest: null, snrMean: null, pdop: null, hdop: null, vdop: null, sigLat: null, sigLon: null, sigAlt: null,
        lat: null, lon: null, kmh: null, vtgKmh: null, course: null, alt: null, geoid: null, utc: null, sentences: null, lines: 0,
    };
}

/** Checked NMEA lines (about one epoch: one second) -> the details. */
function summarize(lines) {
    const o = blank();
    let rmc = null, gga = null, gst = null, vtg = null;
    const used = {}, usedSet = new Set(), view = {}, snr = {}, count = {};
    let dopSet = false;
    (lines || []).forEach((l) => {
        l = String(l).trim();
        if (!l || l[0] !== '$' || !checksumOk(l)) return;
        o.lines++;
        const f = l.slice(1, l.lastIndexOf('*')).split(','), id = f[0], typ = id.slice(2), talk = id.slice(0, 2);
        if (id === 'PMDEV') return;
        count[id] = (count[id] || 0) + 1;
        const p = parse(l);
        if (p && p.type === 'rmc') { rmc = p; o.mode = f[12] || null; return; }
        if (p && p.type === 'gga') { gga = p; o.geoid = num(f[11]); return; }
        if (typ === 'GSA') {
            const ft = num(f[2]);
            if (ft !== null && (o.fixType === null || ft > o.fixType)) o.fixType = ft;
            const sys = SYSID[num(f[18])] || (talk !== 'GN' ? TALKER[talk] : null);
            for (let i = 3; i <= 14; i++) {
                const sv = num(f[i]); if (sv === null || !Number.isInteger(sv) || sv <= 0) continue;     // a short GSA: not a DOP
                const s = sys || sysOfSv(sv);
                if (usedSet.has(s + sv)) continue;
                usedSet.add(s + sv); used[s] = (used[s] || 0) + 1;
            }
            if (!dopSet) { o.pdop = num(f[15]); o.hdop = num(f[16]); o.vdop = num(f[17]); dopSet = true; }
            return;
        }
        if (typ === 'GSV') {
            const s = TALKER[talk] || talk;
            // NMEA 4.10 sends one GSV group per signal (L1, L5 ...): count each satellite once, keep its best signal
            for (let i = 4; i + 3 < f.length; i += 4) {
                const sv = num(f[i]); if (sv === null) continue;
                const k = s + ':' + sv, c = num(f[i + 3]);
                if (!(k in snr)) { view[s] = (view[s] || 0) + 1; snr[k] = null; }
                if (c !== null && (snr[k] === null || c > snr[k])) snr[k] = c;
            }
            return;
        }
        if (typ === 'GST') { gst = f; return; }
        if (typ === 'VTG') { vtg = f; }
    });
    if (gga) {
        o.q = gga.q; o.used = gga.sats; o.alt = gga.alt; o.lat = gga.lat; o.lon = gga.lon;
        if (o.hdop === null) o.hdop = gga.hdop;
    }
    if (rmc) {
        o.valid = rmc.valid;
        if (o.lat === null) { o.lat = rmc.lat; o.lon = rmc.lon; }
        o.kmh = rmc.kn !== null ? rmc.kn * KN : null;
        o.course = rmc.course;
        o.utc = utcMs(rmc.time, rmc.date);
    }
    if (o.valid === null && gga) o.valid = gga.q > 0;
    if (o.valid === null && o.fixType !== null) o.valid = o.fixType > 1;
    if (!o.valid) { o.lat = null; o.lon = null; }          // no fix: a receiver's last position is not a position
    if (usedSet.size) { o.usedBy = used; if (o.used === null) o.used = usedSet.size; }
    const svs = Object.keys(snr);
    if (svs.length) {
        o.view = svs.length; o.viewBy = view;
        const v = svs.map((k) => snr[k]).filter((c) => c !== null && c > 0);
        o.tracked = v.length;
        if (v.length) { o.snrBest = Math.max.apply(null, v); o.snrMean = v.reduce((a, b) => a + b, 0) / v.length; }
    }
    // GST without a fix carries placeholders (u-blox: 3 750 346 m): only a fix's own error estimate is shown
    if (gst && o.valid) { o.sigLat = num(gst[6]); o.sigLon = num(gst[7]); o.sigAlt = num(gst[8]); }
    if (vtg) o.vtgKmh = num(vtg[7]);
    const ids = Object.keys(count);
    if (ids.length) o.sentences = ids.map((k) => k + (count[k] > 1 ? ' x' + count[k] : '')).join('  ');
    return o;
}

/** Metres between two lat / lon points (equirectangular: fine for the few metres compared here). */
function metres(a, b) {
    const R = 6371000, k = Math.PI / 180;
    const x = (b.lon - a.lon) * k * Math.cos(((a.lat + b.lat) / 2) * k), y = (b.lat - a.lat) * k;
    return Math.sqrt(x * x + y * y) * R;
}

/** The newest lines of each kind from the USB GPS's recent lines: every sentence of the last 1.1 s, and of GSA / GSV /
 *  GST (sent once or twice a second, several lines at once) only the newest burst (lines within 60 ms of its last). */
function newest(recent, now) {
    const kindOf = (l) => l.slice(3, 6), last = {};
    recent.forEach((x) => { if (now - x.t <= 2500) last[kindOf(x.l)] = x.t; });
    return recent.filter((x) => {
        const k = kindOf(x.l);
        if (k === 'GSA' || k === 'GSV' || k === 'GST') return now - x.t <= 2500 && last[k] - x.t <= 60;
        return now - x.t <= 1100;
    }).map((x) => x.l);
}

const EXT_STATUS = { ok: 'FIX', nofix: 'NO FIX', nodata: 'NO DATA', noport: 'NOT PLUGGED IN', nohelper: 'NO HELPER' };

function model(src, now) {
    // ---- car ----
    const fresh = !!(src.carNmea && now - src.carNmea.t < STALE_MS);
    const car = fresh ? summarize(String(src.carNmea.s).split(/\r?\n/)) : blank();
    car.hz = typeof src.carHz === 'number' ? src.carHz : null;
    car.nmeaHz = fresh && typeof src.carNmeaHz === 'number' ? src.carNmeaHz : null;
    car.linesHz = car.nmeaHz !== null ? car.nmeaHz * car.lines : null;
    car.ageS = fresh ? (now - src.carNmea.t) / 1000 : null;
    let gpsData = false;
    if (!fresh && src.carFix && !src.carNoFix && now - src.carFix.t < STALE_MS) {      // GPS test off: the dash's own fix
        car.lat = src.carFix.lat; car.lon = src.carFix.lon; car.ageS = (now - src.carFix.t) / 1000; gpsData = true;
    }
    car.status = fresh ? (car.valid ? 'FIX' : 'NO FIX') : gpsData ? 'FIX' : src.carNoFix ? 'NO FIX' : 'NO DATA';
    car.note = fresh ? 'built-in receiver, its NMEA' : gpsData ? 'GPSData only: turn Settings "GPS test" on' : 'turn Settings "GPS test" on';
    // ---- USB ----
    const e = src.ext, st = e ? e.state(now) : 'nohelper';
    // gps_bridge 0.1.10 sends GSA / GST ~2 a second and GSV once a second: take the newest burst of each kind
    const usb = summarize(e && e.recent ? newest(e.recent, now) : []);
    const L = e && e.last && now - e.last.t < STALE_MS ? e.last : null;
    if (L) {          // the merged fix is the reference (summarize saw only the last second's lines)
        usb.valid = true; usb.lat = L.lat; usb.lon = L.lon; usb.q = L.q; usb.used = L.sats; usb.alt = L.alt; usb.utc = L.utc;
        if (L.kmh !== null) usb.kmh = L.kmh;
        if (usb.hdop === null) usb.hdop = L.hdop;
        if (usb.course === null) usb.course = L.course;
    } else { usb.lat = null; usb.lon = null; }
    usb.hz = e ? e.rate(now) : null;
    const all = e && e.recent ? e.recent.filter((x) => now - x.t <= 2000) : [];
    usb.linesHz = e ? all.length / 2 : null;
    const ggaN = all.filter((x) => /^\$..GGA/.test(x.l)).length;
    usb.nmeaHz = e ? ggaN / 2 : null;
    usb.ageS = e && e.last ? (now - e.last.t) / 1000 : null;
    const b = e && e.bridge && now - e.bridge.at < STALE_MS ? e.bridge : null;
    usb.status = EXT_STATUS[st] || String(st).toUpperCase();
    if (b && b.state !== 'OK' && st !== 'noport' && st !== 'nohelper') usb.status = b.state === 'SEARCH' ? 'FINDING SPEED' : 'GPS SILENT';
    usb.note = b ? 'bridge ' + b.version + ' ' + b.state + ', ' + b.baud + ' bd, ' + b.rate + ' Hz'
        + (b.uptimeS !== null && b.uptimeS !== undefined ? ', up ' + upText(b.uptimeS) + ', searches ' + b.searches + ', setups ' + b.setups : '')
        : e && e.status && e.status.port ? e.status.port + ', no bridge status' : 'mdev USB GPS helper + a USB GPS';
    usb.dropped = b && typeof b.dropped === 'number' ? b.dropped : null;
    usb.bad = e ? e.stats.bad : 0; usb.good = e ? e.stats.lines : 0;
    // ---- side by side ----
    const cmp = {
        apartM: car.lat !== null && usb.lat !== null ? metres(car, usb) : null,
        speedDiff: car.kmh !== null && usb.kmh !== null ? usb.kmh - car.kmh : null,
        roadKmh: typeof src.roadKmh === 'number' ? src.roadKmh : null,
        // the GPS time now by each (its newest time + how long ago it came): how much later the car's NMEA reaches the app
        carLateS: car.utc !== null && usb.utc !== null && car.ageS !== null && usb.ageS !== null
            ? ((usb.utc + usb.ageS * 1000) - (car.utc + car.ageS * 1000)) / 1000 : null,
    };
    return { car, usb, cmp };
}

// ---- drawing ------------------------------------------------------------------------------------------------
const GREEN = '#2ecc71', AMBER = '#ffb020', RED = '#ff4d4d';
const statusColor = (s, t) => (s === 'FIX' ? GREEN : s === 'NO FIX' || s === 'FINDING SPEED' ? AMBER : RED);
const f = (v, d, unit) => (v === null || v === undefined || !isFinite(v) ? '--' : v.toFixed(d) + (unit || ''));
const by = (m) => (m ? ORDER.concat(Object.keys(m).filter((k) => ORDER.indexOf(k) < 0)).filter((k) => m[k]).map((k) => k + ' ' + m[k]).join('  ') : '');
const Q = { 0: 'none', 1: 'GPS', 2: 'DGPS', 4: 'RTK fixed', 5: 'RTK float', 6: 'dead reckoning' };
const MODE = { A: 'autonomous', D: 'differential', E: 'estimated', N: 'no fix', R: 'RTK', F: 'RTK float', M: 'manual', S: 'simulated' };
const upText = (s) => (s >= 3600 ? Math.floor(s / 3600) + 'h' + String(Math.floor(s / 60) % 60).padStart(2, '0') : s >= 60 ? Math.floor(s / 60) + 'm' : s + 's');
const cut = (s, n) => (s.length > n ? s.slice(0, n - 3) + '...' : s);

const ROWS = [
    ['Status', (c) => c.status],
    ['Fix', (c) => [c.fixType === 3 ? '3D' : c.fixType === 2 ? '2D' : c.fixType === 1 ? 'none' : null,
        c.q !== null ? 'quality ' + c.q + ' (' + (Q[c.q] || '?') + ')' : null, c.mode ? MODE[c.mode] || c.mode : null].filter(Boolean).join(', ') || '--'],
    ['Satellites used', (c) => (c.used === null ? '--' : c.used + (c.usedBy ? '   ' + by(c.usedBy) : ''))],
    ['Satellites in view', (c) => (c.view === null ? '--' : c.view + '   ' + by(c.viewBy))],
    ['Signal (C/N0)', (c) => (c.snrBest === null ? '--' : 'best ' + c.snrBest + ', mean ' + c.snrMean.toFixed(0) + ' dB-Hz, ' + c.tracked + ' heard')],
    ['DOP', (c) => (c.pdop === null && c.hdop === null ? '--' : 'P ' + f(c.pdop, 2) + '   H ' + f(c.hdop, 2) + '   V ' + f(c.vdop, 2))],
    ['Accuracy (1 sigma)', (c) => (c.sigLat === null ? '--' : 'lat ' + f(c.sigLat, 1) + ' m   lon ' + f(c.sigLon, 1) + ' m   alt ' + f(c.sigAlt, 1) + ' m')],
    ['Fix rate', (c) => f(c.hz, 1, ' Hz') + (c.nmeaHz !== null ? '   (' + c.nmeaHz.toFixed(1) + ' epochs/s)' : '')],
    ['NMEA lines', (c) => (c.linesHz === null ? '--' : c.linesHz.toFixed(1) + ' /s' + (c.bad !== undefined ? '   damaged ' + c.bad + ' of ' + (c.bad + c.good) : '') + (typeof c.dropped === 'number' ? '   extras dropped ' + c.dropped : ''))],
    ['Speed', (c) => f(c.kmh, 1, ' km/h') + (c.vtgKmh !== null ? '   (VTG ' + c.vtgKmh.toFixed(1) + ')' : '')],
    ['Heading', (c) => f(c.course, 1, ' deg')],
    ['Altitude', (c) => f(c.alt, 1, ' m') + (c.geoid !== null && c.alt !== null ? '   (geoid ' + (c.geoid >= 0 ? '+' : '') + c.geoid.toFixed(1) + ' m)' : '')],
    ['Latitude', (c) => f(c.lat, 7)],
    ['Longitude', (c) => f(c.lon, 7)],
    ['GPS time', (c) => (c.utc === null ? '--' : new Date(c.utc).toISOString().replace('T', '  ').slice(0, 23) + ' UTC')],
    ['Last fix', (c) => (c.ageS === null ? '--' : c.ageS.toFixed(1) + ' s ago')],
    ['Sentences', (c) => (c.sentences ? c.sentences : '--')],
];

function sheet(get, kitSheet, kitCanvas) {
    const { pill } = kitSheet || require('./kit/sheet');      // (the preview passes the repo's kit/runtime/sheet / canvas)
    const { withAlpha } = kitCanvas || require('./kit/canvas');
    const BLUE = '#1c69d4';
    return {
        title: 'GPS diagnostics',
        draw(r, t) {
            const m = get();
            r.clear(t.bg);
            const x = 24, y = 50, w = 1552, h = 460;
            r.roundRect(x, y, w, h, 18, withAlpha('#ffffff', 0.05));
            r.roundRect(x, y, 8, h, 4, BLUE);
            r.text('GPS DIAGNOSTICS', x + 30, y + 36, 26, t.text, { font: 'bold', spacing: 2 });
            r.text('live, read only', x + 320, y + 36, 18, t.dim);
            const cw = 150, cx = x + w - cw - 18, cy = y + 8;
            pill(r, t, cx, cy, cw, 40, 'Close', false);
            const targets = [{ x: cx - 10, y: cy - 6, w: cw + 20, h: 52, act: () => 'close' }];
            // columns: labels | car | USB
            const lx = x + 30, c1 = x + 240, c2 = x + 900, colW = 640, top = y + 70, rh = 20;
            [[c1, 'CAR GPS', m.car.note], [c2, 'USB GPS', m.usb.note]].forEach(([cx0, head, note]) => {
                r.roundRect(cx0 - 14, top - 22, colW, ROWS.length * rh + 30, 10, withAlpha('#ffffff', 0.05));
                r.text(head, cx0, top - 2, 18, '#5aa0ff', { font: 'bold', spacing: 1.5 });
                r.text(cut(note, 66), cx0 + 110, top - 2, 16, t.dim);
            });
            ROWS.forEach(([label, fn], i) => {
                const yy = top + 22 + i * rh;
                r.text(label, lx, yy, 17, t.dim);
                [[c1, m.car], [c2, m.usb]].forEach(([cx0, c]) => {
                    const v = cut(String(fn(c)), 66);
                    r.text(v, cx0, yy, 17, i === 0 ? statusColor(v, t) : t.text, { font: i === 0 ? 'bold' : undefined });
                });
            });
            // the two compared
            const yb = y + h - 14, cm = m.cmp;
            const parts = [
                'USB vs car:   apart ' + f(cm.apartM, 1, ' m'),
                'speed ' + (cm.speedDiff === null ? '--' : (cm.speedDiff >= 0 ? '+' : '') + cm.speedDiff.toFixed(1) + ' km/h'),
                'car NMEA later by ' + (cm.carLateS === null ? '--' : cm.carLateS.toFixed(2) + ' s'),
                'road speed (wheels) ' + f(cm.roadKmh, 1, ' km/h'),
            ];
            r.text(parts.join('       '), lx, yb, 18, t.text);
            return targets;
        },
        move() {},
        press() { return 'close'; },
        back() { return 'close'; },
        top() { return true; },
    };
}

module.exports = { model, sheet, summarize, metres };
