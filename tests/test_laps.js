'use strict';
/**
 * Tests for Track Dash's USB GPS feed (ext_gps.js), lap timing (laps.js) and the mdev-gps root helper:
 *   node tests/test_laps.js
 * Positions are a made-up circle in the open sea (no real place); NMEA lines are generated here.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const APP = path.join(ROOT, 'apps', 'mdev_trackdash');
const { ExtGps, checksumOk, coord, utcMs, parse } = require(path.join(APP, 'ext_gps'));
const { LapTimer, crossing, lapText, deltaText } = require(path.join(APP, 'laps'));
const { nmeaSats, nmeaFix } = require(path.join(APP, 'gnss_probe'));

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('ok   ' + name); };
const quiet = { info() {}, warn() {}, error() {} };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'laps-'));

// a made-up circuit: a 300 m circle around (40 N, 20 W), start / finish across its east side
const C0 = [40, -20], R = 300, MLAT = 111320, MLON = 111320 * Math.cos(C0[0] * Math.PI / 180);
const ll = (x, y) => [C0[0] + y / MLAT, C0[1] + x / MLON];
const TRACK = { id: 'test_ring', name: 'Test ring', type: 'circuit', min_lap_s: 20, start_finish: { a: ll(R - 12, 0), b: ll(R + 12, 0) } };
const LAP_S = 2 * Math.PI * R / 50;          // 50 m/s round the circle: 37.699 s a lap

/** Feeds the timer laps at 10 Hz from time t0 (ms), starting just before the line; returns the events. */
function drive(lt, t0, laps, src, opts) {
    const ev = [];
    const n = Math.round(laps * LAP_S * 10) + 30;
    for (let i = 0; i < n; i++) {
        const ts = t0 + i * 100, a = -0.05 + (i * 0.1 * 50) / R;      // anticlockwise, starts 15 m before the line
        const s = opts && opts.srcAt ? opts.srcAt(i) : src;
        const p = ll(R * Math.cos(a), R * Math.sin(a));
        const e = lt.feed(ts, p[0], p[1], s);
        if (e) ev.push(e);
    }
    return ev;
}

test('crossing(): interpolated, side, ends of the gate', () => {
    const c = crossing([0, -1], [0, 3], [-5, 0], [5, 0], 0);
    assert.ok(Math.abs(c.f - 0.25) < 1e-9);
    assert.strictEqual(crossing([0, 3], [0, -1], [-5, 0], [5, 0], 0).side, -c.side);
    assert.strictEqual(crossing([7, -1], [7, 1], [-5, 0], [5, 0], 0), null);         // past the gate's end
    assert.ok(crossing([7, -1], [7, 1], [-5, 0], [5, 0], 3));                        // ... inside the extension
});

test('lapText / deltaText', () => {
    assert.strictEqual(lapText(83456), '1:23.45');
    assert.strictEqual(lapText(9876), '9.87');
    assert.strictEqual(deltaText(420), '+0.42');
    assert.strictEqual(deltaText(-1500), '-1.50');
});

test('circuit: laps timed to a few ms, session best, track best, CSV with the driver', () => {
    const dir = tmp();
    const lt = new LapTimer(dir, quiet, { driver: () => 'Driver 1' });
    lt.setTrack(TRACK);
    const ev = drive(lt, 1e12, 3.2, 'usb');
    assert.deepStrictEqual(ev.map((e) => e.type), ['start', 'lap', 'lap', 'lap']);
    ev.filter((e) => e.type === 'lap').forEach((e) => assert.ok(Math.abs(e.ms - LAP_S * 1000) < 10, 'lap ' + e.ms));
    assert.strictEqual(ev[1].trackBest, true);
    const v = lt.sessionView();
    assert.strictEqual(v.count, 3); assert.strictEqual(v.runs, 1);
    assert.strictEqual(v.laps.filter((l) => l.best).length, 1);
    assert.ok(lt.bestOf('test_ring').ms > 0);
    const csv = fs.readFileSync(path.join(dir, 'laps', v.csv), 'utf8').trim().split('\n');
    assert.strictEqual(csv.length, 4);
    assert.ok(/^session,date,track,/.test(csv[0]));
    assert.ok(csv[1].indexOf('Driver 1') > 0 && csv[1].indexOf('Test ring') > 0);
    const view = lt.view(1e12 + 3.1 * LAP_S * 1000);
    assert.ok(view.running && view.lastMs > 0 && !view.approx);
    assert.strictEqual(view.bestMs, v.tracks[0].sessionBest);                 // the Dash compares with the session best
    assert.strictEqual(view.bestEver, false);
    lt.clearSession();
    const v2 = lt.view(0);
    assert.strictEqual(v2.bestMs, lt.bestOf('test_ring').ms);                  // no lap this session yet: the best ever
    assert.strictEqual(v2.bestEver, true);
});

test('the session survives a restart; Clear session keeps the track best', () => {
    const dir = tmp();
    const a = new LapTimer(dir, quiet);
    a.setTrack(TRACK); drive(a, 1e12, 2.2, 'usb');
    const best = a.bestOf('test_ring').ms;
    const b = new LapTimer(dir, quiet);
    assert.strictEqual(b.sessionView().count, 2);
    b.clearSession();
    assert.strictEqual(b.sessionView().count, 0);
    assert.strictEqual(new LapTimer(dir, quiet).bestOf('test_ring').ms, best);
    assert.strictEqual(new LapTimer(dir, quiet).sessionView().count, 0);
});

test('a second visit = a new run in the same session', () => {
    const lt = new LapTimer(null, quiet);
    lt.setTrack(TRACK); drive(lt, 1e12, 1.2, 'usb');
    lt.setTrack(null); lt.setTrack(TRACK); drive(lt, 2e12, 1.2, 'usb');
    const v = lt.sessionView();
    assert.strictEqual(v.runs, 2);
    assert.deepStrictEqual(v.laps.map((l) => l.run), [2, 1]);
});

test('car GPS laps: approx in the CSV; track best until a USB GPS lap replaces it', () => {
    const dir = tmp();
    const lt = new LapTimer(dir, quiet);
    lt.setTrack(TRACK);
    const laps = drive(lt, 1e12, 2.2, 'car').filter((e) => e.type === 'lap');
    assert.strictEqual(laps.length, 2);
    assert.ok(laps.every((l) => l.approx));
    assert.ok(laps[0].trackBest);                                           // no best yet: the car's lap is it
    assert.strictEqual(lt.bestOf('test_ring').ms, Math.min(laps[0].ms, laps[1].ms));
    lt.setTrack(null); lt.setTrack(TRACK);
    const usb = drive(lt, 2e12, 1.2, 'usb').filter((e) => e.type === 'lap');
    assert.ok(usb[0].trackBest && !usb[0].approx);                         // the USB GPS lap replaces a car-timed best
    lt.setTrack(null); lt.setTrack(TRACK);
    const car2 = drive(lt, 3e12, 1.2, 'car').filter((e) => e.type === 'lap');
    assert.ok(!car2[0].trackBest);                                          // ... and a car lap never replaces a USB one
    assert.strictEqual(lt.data.best.test_ring.src, 'usb');
});

test('each lap keeps its GPS rate and lowest satellites (CSV gps_hz, gps_sats_min)', () => {
    const dir = tmp();
    const lt = new LapTimer(dir, quiet);
    lt.setTrack(TRACK);
    let i = 0;
    const orig = lt.feed.bind(lt);
    lt.feed = (ts, la, lo, src) => { const e = orig(ts, la, lo, src); lt.note(i % 2 ? 10 : 9, i === 200 ? 6 : 11, i === 150 ? 241.6 : 180); i++; return e; };
    const lap = drive(lt, 1e12, 1.2, 'usb').find((e) => e.type === 'lap');
    assert.ok(Math.abs(lap.gps_hz - 9.5) < 0.11, 'hz ' + lap.gps_hz);
    assert.strictEqual(lap.gps_sats_min, 6);
    assert.strictEqual(lap.vmax, 242);
    const csv = fs.readFileSync(path.join(dir, 'laps', lt.sessionView().csv), 'utf8').trim().split('\n');
    const head = csv[0].split(','), row = csv[1].split(',');
    assert.strictEqual(row[head.indexOf('gps_sats_min')], '6');
    assert.strictEqual(row[head.indexOf('top_speed_kmh')], '242');
    assert.ok(/^9\.[45]$/.test(row[head.indexOf('gps_hz')]));
});

test('a lap whose source changes halfway is not timed', () => {
    const lt = new LapTimer(null, quiet);
    lt.setTrack(TRACK);
    const half = Math.round(LAP_S * 5);
    const ev = drive(lt, 1e12, 2.2, 'usb', { srcAt: (i) => (i > half && i < half + 20 ? 'car' : 'usb') });
    // lap 1 broken by the switch (not timed); timing restarts at the next crossing, so only lap 2 is timed
    const laps = ev.filter((e) => e.type === 'lap');
    assert.strictEqual(laps.length, 1);
    assert.ok(!laps[0].approx && Math.abs(laps[0].ms - LAP_S * 1000) < 10);
    assert.strictEqual(ev.filter((e) => e.type === 'start').length, 2);
});

test('no lap shorter than min_lap_s (wobble on the line)', () => {
    const lt = new LapTimer(null, quiet);
    lt.setTrack(TRACK);
    const g = (x, y) => ll(x, y);
    const pts = [[R, -5], [R, 5], [R, -5], [R, 5]];                            // across, back, across again
    let laps = 0;
    pts.forEach((p, i) => { const q = g(p[0], p[1]); const e = lt.feed(1e12 + i * 1000, q[0], q[1], 'usb'); if (e && e.type === 'lap') laps++; });
    assert.strictEqual(laps, 0);
});

test('stage: start gate, finish gate, one run', () => {
    const st = { id: 'test_stage', name: 'Test stage', type: 'stage', start: { a: ll(-12, 100), b: ll(12, 100) }, finish: { a: ll(-12, 1100), b: ll(12, 1100) } };
    const lt = new LapTimer(null, quiet);
    lt.setTrack(st);
    const ev = [];
    for (let i = 0; i < 250; i++) { const p = ll(0, i * 5); const e = lt.feed(1e12 + i * 100, p[0], p[1], 'usb'); if (e) ev.push(e); }   // 50 m/s north
    assert.deepStrictEqual(ev.map((e) => e.type), ['start', 'finish']);
    assert.ok(Math.abs(ev[1].ms - 20000) < 5, 'stage ' + ev[1].ms);
});

// --- USB GPS feed --------------------------------------------------------------------------------------------------
const cs = (body) => { let c = 0; for (const ch of body) c ^= ch.charCodeAt(0); return '$' + body + '*' + c.toString(16).toUpperCase().padStart(2, '0'); };
const dm = (deg, w) => { const a = Math.abs(deg), d = Math.floor(a), m = (a - d) * 60; return String(d).padStart(w, '0') + m.toFixed(5).padStart(8, '0'); };
const rmc = (time, lat, lon, kn, crs) => cs('GNRMC,' + time + ',A,' + dm(lat, 2) + ',' + (lat < 0 ? 'S' : 'N') + ',' + dm(lon, 3) + ',' + (lon < 0 ? 'W' : 'E') + ',' + kn + ',' + crs + ',021226,,,A');
const gga = (time, lat, lon) => cs('GNGGA,' + time + ',' + dm(lat, 2) + ',' + (lat < 0 ? 'S' : 'N') + ',' + dm(lon, 3) + ',' + (lon < 0 ? 'W' : 'E') + ',1,09,1.10,12.3,M,50.0,M,,');

test('lap path (1.0.1): the session best lap keeps its path with speed and G; kept over a restart, gone with Clear session', () => {
    const dir = tmp();
    const lt = new LapTimer(dir, quiet);
    lt.setTrack(TRACK);
    const n = Math.round(2.2 * LAP_S * 10) + 30;
    for (let i = 0; i < n; i++) {
        const a = -0.05 + (i * 0.1 * 50) / R, p = ll(R * Math.cos(a), R * Math.sin(a));
        lt.feed(1e12 + i * 100, p[0], p[1], 'usb');
        lt.sample(p[0], p[1], 180 + (i % 10), 0.8, -0.7, 0.4);
    }
    const tr = lt.traceOf('test_ring');
    assert.ok(tr, 'path kept');
    assert.strictEqual(tr.ms, lt.sessionView().tracks[0].sessionBest);
    assert.ok(tr.pts.length > 300 && tr.pts.length < 400, 'about one lap at 10 Hz: ' + tr.pts.length);
    assert.strictEqual(tr.pts[0].length, 7);
    assert.deepStrictEqual(tr.pts[0].slice(3), [0.8, -0.7, 0.4, null], 'total, lateral, longitudinal G, no altitude (car GPS)');
    assert.ok(tr.pts.every((q) => q[2] >= 180 && q[2] <= 189 && q[3] === 0.8));
    assert.strictEqual(lt.traceOf('nope'), null);
    const b = new LapTimer(dir, quiet);
    assert.ok(b.traceOf('test_ring'), 'kept in laps.json');
    b.clearSession();
    assert.strictEqual(b.traceOf('test_ring'), null);
});

test('every lap keeps its own path (1.0.5): lapTrace(run, lap) from its file, gone with Clear session', () => {
    const dir = tmp();
    const lt = new LapTimer(dir, quiet);
    lt.setTrack(TRACK);
    const n = Math.round(3.2 * LAP_S * 10) + 30;
    for (let i = 0; i < n; i++) {
        const a = -0.05 + (i * 0.1 * 50) / R, p = ll(R * Math.cos(a), R * Math.sin(a));
        lt.feed(1e12 + i * 100, p[0], p[1], 'usb');
        lt.sample(p[0], p[1], 150 + i % 7, 0.5, 0.1, 0.2);
    }
    const laps = lt.sessionView().laps;
    assert.ok(laps.length >= 2, 'laps: ' + laps.length);
    laps.forEach((l) => {
        assert.strictEqual(l.path, true);
        const T = lt.lapTrace(l.run, l.lap);
        assert.ok(T && T.run === l.run && T.lap === l.lap && T.ms === l.ms && T.pts.length > 300, 'own path of lap ' + l.lap);
    });
    const files = fs.readdirSync(path.join(dir, 'laps', 'traces'));
    assert.strictEqual(files.length, laps.length);
    assert.strictEqual(lt.lapTrace(9, 9), null);
    const b = new LapTimer(dir, quiet);
    assert.ok(b.lapTrace(laps[0].run, laps[0].lap), 'read back after a restart');
    b.clearSession();
    assert.strictEqual(b.lapTrace(laps[0].run, laps[0].lap), null);
    assert.strictEqual(fs.readdirSync(path.join(dir, 'laps', 'traces')).length, 0);
    const m = new LapTimer(null, quiet);                                    // no data dir (demo): kept in memory
    m.setTrack(TRACK);
    for (let i = 0; i < n; i++) { const a = -0.05 + (i * 0.1 * 50) / R, p = ll(R * Math.cos(a), R * Math.sin(a)); m.feed(1e12 + i * 100, p[0], p[1], 'usb'); m.sample(p[0], p[1], 150, 0.5, 0.1, 0.2); }
    const ml = m.sessionView().laps[0];
    assert.ok(m.lapTrace(ml.run, ml.lap));
});

test('track records (1.0.6): top speed and the car\'s outside air kept with the bests, for good; weather queue', () => {
    const dir = tmp();
    let amb = 17;
    const lt = new LapTimer(dir, quiet, { driver: () => 'Driver 1', ambient: () => amb });
    lt.setTrack(TRACK);
    const n = Math.round(3.2 * LAP_S * 10) + 30;
    for (let i = 0; i < n; i++) {
        const a = -0.05 + (i * 0.1 * 50) / R, p = ll(R * Math.cos(a), R * Math.sin(a));
        lt.feed(1e12 + i * 100, p[0], p[1], 'usb');
        lt.note(10, 9, 170 + (i > n / 2 ? 30 : 0) + (i % 5));
    }
    const b = lt.bestOf('test_ring'), tp = lt.topOf('test_ring');
    assert.ok(b && b.ambient === 17 && b.driver === 'Driver 1' && b.wx === null);
    assert.ok(tp && tp.kmh === 204 && tp.driver === 'Driver 1' && tp.ambient === 17, JSON.stringify(tp));
    const miss = lt.wxMissing(Date.now(), 15 * 60000);
    assert.deepStrictEqual(miss.map((x) => x.kind).sort(), ['best', 'top']);
    lt.setWx('best', 'test_ring', b.date, null, 1000);                     // a failed try: waits 15 min
    assert.deepStrictEqual(lt.wxMissing(2000, 15 * 60000).map((x) => x.kind), ['top']);
    lt.setWx('top', 'test_ring', tp.date, { t: 18, code: 2 }, 3000);
    assert.strictEqual(lt.topOf('test_ring').wx.t, 18);
    lt.setWx('top', 'test_ring', '1999-01-01', { t: 1 }, 3000);               // another record's date: ignored
    assert.strictEqual(lt.topOf('test_ring').wx.t, 18);
    for (let k = 0; k < 3; k++) lt.setWx('best', 'test_ring', b.date, null, 1e9 * (k + 2));
    assert.strictEqual(lt.wxMissing(1e13, 0).length, 0, 'given up after 3 tries');
    const re = new LapTimer(dir, quiet);
    re.clearSession();
    assert.ok(re.topOf('test_ring') && re.topOf('test_ring').wx.t === 18, 'kept over a restart and Clear session');
    // before 1.0.6: no top speed kept -> taken from the session's laps on load
    const f = path.join(dir, 'laps.json'), d = JSON.parse(fs.readFileSync(f, 'utf8'));
    delete d.top; d.session.laps = [{ track: 'old', vmax: 211, date: '2026-12-01T10:00:00Z', driver: 'Driver 2' }, { track: 'old', vmax: 199, date: 'x' }];
    fs.writeFileSync(f, JSON.stringify(d));
    assert.strictEqual(new LapTimer(dir, quiet).topOf('old').kmh, 211);
});

test('NMEA: checksum, coordinates, UTC time', () => {
    const l = rmc('101500.20', 40.5, -20.25, '50.0', '90.0');
    assert.ok(checksumOk(l));
    assert.ok(!checksumOk(l.replace('A,40', 'A,41')));
    assert.ok(!checksumOk('GNRMC' + l.slice(1)));                         // damaged start
    assert.ok(Math.abs(coord('4030.00000', 'N') - 40.5) < 1e-9);
    assert.ok(Math.abs(coord('02015.00000', 'W') + 20.25) < 1e-9);
    assert.strictEqual(utcMs('101500.20', '021226'), Date.UTC(2026, 11, 2, 10, 15, 0, 200));
    const p = parse(l);
    assert.strictEqual(p.type, 'rmc'); assert.ok(p.valid);
    assert.strictEqual(parse(cs('PMDEV,0.1.5,OK,115200,10,20,40')).rate, 10);
    // the car's own GNSS NMEA (gnss_probe): satellites from GGA
    assert.strictEqual(nmeaSats(gga('101500.00', 40, -20)), 9);
    assert.strictEqual(nmeaSats(rmc('101500.00', 40, -20, '0', '')), null);
    // 0.1.42: has the car's receiver a fix? (with none, GPSPositionCAN repeats its last position)
    assert.strictEqual(nmeaFix(gga('101500.00', 40, -20)), true);
    const garage = '$GPGSV,1,1,0,*65\r\n$GNGGA,003437.67,,,,,0,,,,,,,,*54\r\n$GNRMC,,V,,,,,,,,,,N*4D\r\n';   // owner's car, no fix
    assert.strictEqual(nmeaFix(garage), false);
    assert.strictEqual(nmeaFix('$GNRMC,101500.00,A,4000.0,N,02000.0,W,0,0,021226,,,A*00'), true);
    assert.strictEqual(nmeaFix('$GNVER,SWV*00'), null);
});

test('ExtGps: helper status, RMC + GGA merged, damaged lines dropped, rate, no coordinates in the report', () => {
    const dir = tmp(), f = path.join(dir, 'nmea.txt');
    const now = Date.now();
    fs.writeFileSync(path.join(dir, 'status'), JSON.stringify({ t: Math.floor(now / 1000), port: '/dev/ttyACM0', reading: true, stty: true, bytes: 0, baud: 115200 }));
    fs.writeFileSync(f, rmc('101459.90', 40, -20, '0.0', '') + '\r\n');          // old line: skipped (starts at the end)
    const g = new ExtGps({ dir });
    assert.deepStrictEqual(g.poll(now), []);
    assert.strictEqual(g.state(now), 'nodata');
    let txt = '';
    for (let i = 0; i < 10; i++) {
        const t = '1015' + (i < 10 ? '00.' + i + '0' : '');
        txt += rmc(t, 40 + i * 1e-5, -20, '97.2', '0.0') + '\r\n' + gga(t, 40 + i * 1e-5, -20) + '\r\n';
    }
    txt += '\u0000NRMC,broken*00\r\n' + cs('PMDEV,0.1.5,OK,115200,10,20,40') + '\r\n';
    fs.appendFileSync(f, txt);
    const fixes = g.poll(now + 100);
    assert.strictEqual(fixes.length, 10);
    assert.strictEqual(g.stats.bad, 1);
    const x = fixes[9];
    assert.strictEqual(x.sats, 9); assert.strictEqual(x.q, 1);
    assert.ok(Math.abs(x.kmh - 180) < 0.1);
    assert.strictEqual(x.course, 0);
    assert.strictEqual(x.utc - fixes[0].utc, 900);
    assert.ok(fixes[0].t < x.t);                                                 // arrival spread by their own times
    assert.strictEqual(g.state(now + 100), 'ok');
    assert.ok(g.bridge && g.bridge.version === '0.1.5');
    assert.ok(!/40\.0|-20/.test(g.report(now + 100).join('\n')));                // no position in the report
    assert.ok(/damaged lines, newest last: .*NRMC,broken/.test(g.report(now + 100).join('\n')), 'damaged lines in the report');
    assert.ok(g.feeding(now + 100) && !g.feeding(now + 4000), 'bytes arriving');
    assert.ok(!g.gpsSilent(now + 100));
    fs.appendFileSync(f, rmc('101460.00', 40, -20, '0.0', '').slice(0, 30) + 'x*00\r\n' + cs('PMDEV,0.1.5,NOGPS,0,10,0,9000') + '\r\n');
    g.poll(now + 150);
    assert.ok(/POS/.test(g.report(now + 150).join('\n')) && !/4000\./.test(g.report(now + 150).join('\n')), 'a damaged line keeps no position');
    assert.ok(g.gpsSilent(now + 150) && !g.gpsSilent(now + 4000), 'the bridge says its GPS is silent');
    fs.appendFileSync(f, cs('PMDEV,0.1.9,SEARCH,9600,10,0,0') + '\r\n');
    g.poll(now + 200);
    assert.ok(g.gpsSilent(now + 200), 'bridge 0.1.9 looking for the GPS speed = no usable GPS');
    fs.writeFileSync(f, '');                                                     // the helper emptied it
    assert.deepStrictEqual(g.poll(now + 200), []);
    fs.appendFileSync(f, rmc('101501.00', 40, -20, '1.0', '45.0') + '\n' + gga('101501.00', 40, -20) + '\n');
    const y = g.poll(now + 300);
    assert.strictEqual(y.length, 1); assert.strictEqual(y[0].course, null);      // under 5 km/h: no course
    assert.strictEqual(new ExtGps({ dir: path.join(dir, 'none') }).state(now), 'nohelper');
});

test('mdev-gps helper: reads the first USB serial port into nmea.txt, status JSON', () => {
    const dir = tmp(), dev = path.join(dir, 'dev'), out = path.join(dir, 'shm');
    fs.mkdirSync(dev);
    const line = rmc('101500.00', 40, -20, '0.0', '') + '\r\n';
    fs.writeFileSync(path.join(dev, 'ttyUSB0'), 'other\n');
    fs.writeFileSync(path.join(dev, 'ttyACM0'), line);                           // ttyACM first
    const env = Object.assign({}, process.env, { MDEV_GPS_DIR: out, MDEV_GPS_DEV: dev, MDEV_GPS_STTY: 'true', MDEV_GPS_ONCE: '1', MDEV_GPS_KEEP: '1' });
    execFileSync('sh', [path.join(ROOT, 'tools', 'mdev-gps', 'gps-helper.sh')], { env });
    assert.strictEqual(fs.readFileSync(path.join(out, 'nmea.txt'), 'utf8'), line);
    const st = JSON.parse(fs.readFileSync(path.join(out, 'status'), 'utf8'));
    assert.strictEqual(st.port, path.join(dev, 'ttyACM0'));
    assert.strictEqual(st.reading, true); assert.strictEqual(st.stty, true);
    fs.rmSync(path.join(dev, 'ttyACM0')); fs.rmSync(path.join(dev, 'ttyUSB0'));
    execFileSync('sh', [path.join(ROOT, 'tools', 'mdev-gps', 'gps-helper.sh')], { env });
    const st2 = JSON.parse(fs.readFileSync(path.join(out, 'status'), 'utf8'));
    assert.strictEqual(st2.port, null); assert.strictEqual(st2.reading, false);
    const comp = JSON.parse(fs.readFileSync(path.join(ROOT, 'mgu-repo.json'), 'utf8')).components;
    assert.ok(comp.some((c) => c.id === 'mdev-gps' && c.path === 'tools/mdev-gps'), 'mgu-repo.json lists the helper');
});

test('prediction (1.0.4): reference lap path, delta and predicted lap, track best or the selected driver', () => {
    const dir = tmp();
    let who = 'Driver 1', mode = 'track';
    const lt = new LapTimer(dir, null, { driver: () => who, ref: () => mode });
    lt.setTrack(TRACK);
    // drives at v m/s per lap (vs: one speed a lap), 10 Hz; returns the views seen, by lap number running
    let a = -0.05, ts = 1e12;
    const run = (vs) => {
        const seen = [];
        let lapIdx = 0;
        while (lapIdx < vs.length) {
            const v = vs[lapIdx];
            ts += 100; a += (0.1 * v) / R;
            const p = ll(R * Math.cos(a), R * Math.sin(a));
            const e = lt.feed(ts, p[0], p[1], 'usb');
            if (e && e.type === 'lap') lapIdx++;
            const w = lt.view(ts);
            seen.push(Object.assign({ lapIdx }, w));
        }
        return seen;
    };
    run([50, 50]);                         // out lap to the line, then a 50 m/s lap (the reference)
    assert.ok(lt.data.refs.test_ring.all && lt.data.refs.test_ring.drivers['Driver 1']);
    const ref = lt.data.refs.test_ring.all;
    assert.ok(Math.abs(ref.ms - LAP_S * 1000) < 30 && ref.pts.length > 300);
    // a slower lap (45 m/s): behind and growing; at half the lap ~ half the loss; predicted ~ the lap it becomes
    const seen = run([45]);
    const lapMs = lt.last.ms, loss = lapMs - ref.ms;
    const half = seen.find((w) => w.pred && w.curMs > lapMs / 2);
    assert.ok(Math.abs(half.pred.deltaMs - loss / 2) < 120, 'half-way delta ' + half.pred.deltaMs + ' vs ' + loss / 2);
    const end = seen.filter((w) => w.pred && w.lapIdx === 0).pop();
    assert.ok(Math.abs(end.pred.predMs - lapMs) < 150, 'predicted ' + end.pred.predMs + ' vs ' + lapMs);
    assert.ok(end.pred.deltaMs > 0 && end.pred.refMs === ref.ms && end.pred.refDriver === 'Driver 1');
    assert.strictEqual(lt.data.refs.test_ring.all.ms, ref.ms);                 // the slower lap did not replace it
    // another driver, prediction against the selected driver's best: none yet = no prediction
    mode = 'driver'; who = 'Driver 3';
    assert.strictEqual(lt._ref(), null);                                      // no lap of theirs yet: no prediction
    who = 'Driver 2';                                                         // (read at the next lap's start)
    const d2 = run([40, 52]);
    assert.ok(d2.some((w) => w.lapIdx === 1 && w.pred && w.pred.refDriver === 'Driver 2'));
    assert.ok(lt.data.refs.test_ring.drivers['Driver 2'].ms < ref.ms);         // 52 m/s: Driver 2's best and ...
    assert.strictEqual(lt.data.refs.test_ring.all.driver, 'Driver 2');        // ... the track's
    // kept for good: a new timer reads them back, Clear session keeps them
    lt.clearSession();
    const lt2 = new LapTimer(dir, null, { driver: () => 'Driver 1' });
    assert.ok(lt2.data.refs.test_ring.drivers['Driver 1'] && lt2.data.refs.test_ring.all.driver === 'Driver 2');
});

test('no upper limit on a slow lap (cool-down, Nordschleife); a lap is dropped only after standing still 2 min, which also ends the run', () => {
    const lt = new LapTimer(null, null, {});
    lt.setTrack(TRACK);
    // a fast lap then a very slow one: 5 m/s = 377 s a lap (> the old 5 min limit)
    let a = -0.05, ts = 1e12;
    const go = (v, until) => { const ev = []; for (;;) { ts += 100; a += (0.1 * v) / R; const p = ll(R * Math.cos(a), R * Math.sin(a)); const e = lt.feed(ts, p[0], p[1], 'usb'); if (e) ev.push(e); if (until(e)) return ev; } };
    go(50, (e) => e && e.type === 'start');
    go(50, (e) => e && e.type === 'lap');
    const slow = go(5, (e) => e && e.type === 'lap');
    assert.ok(Math.abs(slow[slow.length - 1].ms - 2 * Math.PI * R / 5 * 1000) < 300, 'slow lap ' + slow[slow.length - 1].ms);
    // standing still on the track for > 2 min: the running lap is dropped; driving on, the next crossing starts afresh
    const here = ll(R * Math.cos(a), R * Math.sin(a));
    for (let i = 0; i < 1300; i++) { ts += 100; lt.feed(ts, here[0] + (i % 2) * 1e-6, here[1], 'usb'); }
    assert.strictEqual(lt.lapStart, null);
    assert.strictEqual(lt.run, 0);                                            // the run ended there
    const after = go(50, (e) => e !== null);
    assert.strictEqual(after[0].type, 'start');
    const lap = go(50, (e) => e && e.type === 'lap').pop();
    assert.strictEqual(lap.run, 2); assert.strictEqual(lap.lap, 1);          // next outing = run 2, lap 1
    assert.strictEqual(lt.data.session.runs, 2);                              // same session
});

console.log(passed + ' passed');
