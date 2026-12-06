'use strict';
// Track Dash Settings > GPS diagnostics (gps_diag.js): NMEA details, car / USB side by side, no crash without data.
const assert = require('assert');
const path = require('path');
const gd = require(path.join(__dirname, '..', 'apps/mdev_trackdash/gps_diag'));
const cs = (b) => { let c = 0; for (const ch of b) c ^= ch.charCodeAt(0); return '$' + b + '*' + c.toString(16).toUpperCase().padStart(2, '0'); };
let n = 0; const ok = (name, fn) => { fn(); n++; console.log('ok - ' + name); };

ok('summarize: GGA / RMC / GSA / GSV / GST / VTG', () => {
  const s = gd.summarize([
    'GNGGA,120000.00,3845.0000,N,00923.0000,W,1,10,0.90,100.0,M,51.0,M,,',
    'GNRMC,120000.00,A,3845.0000,N,00923.0000,W,10.00,90.0,061226,,,D,V',
    'GNGSA,A,3,02,05,12,,,,,,,,,,1.50,0.90,1.20,1', 'GNGSA,A,3,67,68,,,,,,,,,,,1.50,0.90,1.20,2',
    'GPGSV,1,1,04,02,45,120,44,05,62,300,40,12,30,050,,15,20,210,30,1',
    'GPGSV,1,1,02,02,45,120,47,05,62,300,,6',              // L5 group: same satellites, counted once, best signal kept
    'GLGSV,1,1,02,67,50,040,35,68,35,110,33,1',
    'GNGST,120000.00,1.2,,,,0.8,0.6,1.9', 'GNVTG,90.0,T,,M,10.00,N,18.52,K,D',
    'GNGGA,bad*00',
  ].map((l) => (l.endsWith('*00') ? '$' + l : cs(l))));
  assert.strictEqual(s.fixType, 3); assert.strictEqual(s.q, 1); assert.strictEqual(s.mode, 'D');
  assert.strictEqual(s.used, 10); assert.deepStrictEqual(s.usedBy, { GPS: 3, GLO: 2 });
  assert.strictEqual(s.view, 6); assert.deepStrictEqual(s.viewBy, { GPS: 4, GLO: 2 });
  assert.strictEqual(s.snrBest, 47); assert.strictEqual(s.tracked, 5);
  assert.strictEqual(s.pdop, 1.5); assert.strictEqual(s.vdop, 1.2); assert.strictEqual(s.sigAlt, 1.9);
  assert.strictEqual(s.vtgKmh, 18.52); assert(Math.abs(s.kmh - 18.52) < 0.01); assert.strictEqual(s.geoid, 51);
  assert(Math.abs(s.lat - 38.75) < 1e-9 && Math.abs(s.lon + 9.383333) < 1e-5);
  assert.strictEqual(s.lines, 9); assert(/GPGSV x2/.test(s.sentences));
});

ok('summarize: no fix hides the last position', () => {
  const s = gd.summarize(['GNGGA,120000.00,3845.0000,N,00923.0000,W,0,00,99.99,,,,,,', 'GNRMC,120000.00,V,3845.0000,N,00923.0000,W,,,061226,,,N,V'].map(cs));
  assert.strictEqual(s.valid, false); assert.strictEqual(s.lat, null);
});

ok('model: nothing at all draws dashes, no throw', () => {
  const m = gd.model({}, 1e12);
  assert.strictEqual(m.car.status, 'NO DATA'); assert.strictEqual(m.usb.status, 'NO HELPER'); assert.strictEqual(m.cmp.apartM, null);
});

ok('model: car NMEA + USB fix side by side, compared', () => {
  const now = 1e12;
  const car = ['GNGGA,120000.00,3845.0000,N,00923.0000,W,1,10,0.90,100.0,M,51.0,M,,', 'GNRMC,120000.00,A,3845.0000,N,00923.0000,W,10.00,90.0,061226,,,A,V'].map(cs).join('\r\n');
  const ext = { state: () => 'ok', rate: () => 10, stats: { lines: 5, bad: 1 }, status: { port: '/dev/ttyACM0' }, recent: [],
    last: { t: now - 50, utc: Date.UTC(2026, 11, 6, 12, 0, 0, 400), lat: 38.75001, lon: -9.383333, kmh: 19, course: 90, q: 1, sats: 9, hdop: 1, alt: 101 },
    bridge: { version: '0.1.9', state: 'OK', baud: 115200, rate: 10, lps: 20, at: now - 100 } };
  const m = gd.model({ carNmea: { s: car, t: now - 500 }, carNmeaHz: 1, carHz: 1, ext, roadKmh: 18 }, now);
  assert.strictEqual(m.car.status, 'FIX'); assert.strictEqual(m.usb.status, 'FIX');
  assert(Math.abs(m.cmp.apartM - 1.11) < 0.05, m.cmp.apartM);
  assert(Math.abs(m.cmp.speedDiff - 0.48) < 0.01);
  assert(Math.abs(m.cmp.carLateS - (-0.05)) < 0.001, m.cmp.carLateS);
  assert(/0\.1\.9 OK/.test(m.usb.note));
});

ok('model: GPS test off falls back to the dash fix', () => {
  const now = 1e12;
  const m = gd.model({ carNmea: null, carFix: { lat: 38.7, lon: -9.3, t: now - 300 }, carNoFix: false }, now);
  assert.strictEqual(m.car.status, 'FIX'); assert.strictEqual(m.car.lat, 38.7); assert(/GPS test/.test(m.car.note));
});

ok('ExtGps keeps the good lines of the last 2.5 s', () => {
  const fs = require('fs'), os = require('os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-'));
  const { ExtGps } = require(path.join(__dirname, '..', 'apps/mdev_trackdash/ext_gps'));
  fs.writeFileSync(path.join(dir, 'nmea.txt'), '');
  const g = new ExtGps({ dir }); g.poll(1000);
  fs.appendFileSync(path.join(dir, 'nmea.txt'), cs('GNGSA,A,3,02,,,,,,,,,,,,1.5,0.9,1.2,1') + '\r\n$GNGGA,junk*11\r\n');
  g.poll(1100); assert.strictEqual(g.recent.length, 1);
  fs.appendFileSync(path.join(dir, 'nmea.txt'), cs('GNGSA,A,3,05,,,,,,,,,,,,1.5,0.9,1.2,1') + '\r\n');
  g.poll(3700); assert.strictEqual(g.recent.length, 1); assert(/,05,/.test(g.recent[0].l));
});

ok('bridge 0.1.10 status: counters parsed, older status still parsed', () => {
  const { parse } = require(path.join(__dirname, '..', 'apps/mdev_trackdash/ext_gps'));
  const a = parse(cs('PMDEV,0.1.10,OK,230400,10,37,12,754,1,2,0'));
  assert.deepStrictEqual([a.baud, a.lps, a.uptimeS, a.searches, a.setups, a.dropped], [230400, 37, 754, 1, 2, 0]);
  const b = parse(cs('PMDEV,0.1.9,OK,115200,10,20,12'));
  assert.strictEqual(b.lps, 20); assert.strictEqual(b.uptimeS, null);
});

ok('USB: the newest GSA / GSV burst only (no satellites counted twice over two seconds)', () => {
  const now = 1e12, gsa = cs('GNGSA,A,3,02,05,12,,,,,,,,,,1.5,0.9,1.2'), gsv = cs('GPGSV,1,1,03,02,45,120,44,05,62,300,40,12,30,050,38');
  const gsvOld = cs('GPGSV,1,1,02,07,45,120,44,09,62,300,40');
  const ext = { state: () => 'ok', rate: () => 10, stats: { lines: 1, bad: 0 }, status: { port: '/dev/ttyACM0' },
    recent: [{ t: now - 1100, l: gsvOld }, { t: now - 600, l: gsa }, { t: now - 100, l: gsa }, { t: now - 100, l: gsv }], last: null,
    bridge: { version: '0.1.10', state: 'OK', baud: 230400, rate: 10, lps: 37, at: now - 100, uptimeS: 70, searches: 0, setups: 1, dropped: 3 } };
  const m = gd.model({ ext }, now);
  assert.strictEqual(m.usb.view, 3); assert.strictEqual(m.usb.used, 3); assert.strictEqual(m.usb.dropped, 3);
  assert(/up 1m, searches 0, setups 1/.test(m.usb.note), m.usb.note);
});

ok('a short GSA line: its DOPs are never taken as satellites', () => {
  const s = gd.summarize([cs('GNGSA,A,3,67,68,,,,,,,,1.48,0.84,1.22')]);
  assert.deepStrictEqual(s.usedBy, { GLO: 2 });
});

ok('bridge 0.1.10 on the puck, no fix yet (owner, 2026-12-06): no accuracy shown from the GST placeholders', () => {
  const s = gd.summarize(['$GNRMC,,V,,,,,,,,,,N*4D', '$GNGGA,,,,,,0,00,99.99,,,,,,*56', '$GNGSA,A,1,,,,,,,,,,,,,99.99,99.99,99.99*2E',
    '$GNGSA,A,1,,,,,,,,,,,,,99.99,99.99,99.99*2E', '$GPGSV,1,1,00*79', '$GLGSV,1,1,01,,,,25*63', '$GNGST,,0.0000,,,,3750346,3750346,3750346*67']);
  assert.strictEqual(s.valid, false); assert.strictEqual(s.fixType, 1); assert.strictEqual(s.sigLat, null);
  assert.strictEqual(s.lines, 7); assert.strictEqual(s.utc, null);
});

console.log(n + ' tests passed');
