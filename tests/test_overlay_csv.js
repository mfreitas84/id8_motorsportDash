'use strict';
/**
 * Tests for Track Dash's video overlay CSV (apps/mdev_trackdash/overlay_csv.js, 1.0.4):  node tests/test_overlay_csv.js
 * Positions are made up (open sea), no real names.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const APP = path.join(ROOT, 'apps', 'mdev_trackdash');
const { OverlayCsv, OVERLAY_COLS } = require(path.join(APP, 'overlay_csv'));

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('ok   ' + name); };
const parse = (f) => fs.readFileSync(f, 'utf8').trim().split('\n').map((l) => l.split(','));

test('rows, lap start marker, lap time, units in the headers', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'overlay-'));
    const v = new OverlayCsv(dir, null);
    const t0 = Date.UTC(2026, 11, 8, 10, 0, 0);
    const base = { lat: 10.1, lon: -30.2, kmh: 150, gLat: 0.6, gLong: -0.8, throttle: 0, brakePct: 70, braking: true, steer: -12.5, rpm: 6200,
        gear: '3', coolant: 95, oil: 110, iat: 30, boost: 1.2, gps: 'usb', driver: 'Driver 1', track: 'Test, ring' };
    v.row('s1', Object.assign({}, base, { t: t0, run: 1, lap: 0 }));                     // out lap
    v.row('s1', Object.assign({}, base, { t: t0 + 100, run: 1, lap: 1, lapMs: 30 }));    // first lap starts
    v.row('s1', Object.assign({}, base, { t: t0 + 200, run: 1, lap: 1, lapMs: 130 }));
    v.row('s1', Object.assign({}, base, { t: t0 + 300, run: 1, lap: 2, lapMs: 10 }));    // next lap
    v.row('s1', { t: t0 + 400 });                                                         // no position: no row
    assert.deepStrictEqual(v.current(), ['overlay_s1.csv']);
    v.stop();
    const rows = parse(path.join(dir, 'overlay', 'overlay_s1.csv'));
    assert.strictEqual(rows[0].join(','), OVERLAY_COLS.join(','));
    assert.ok(OVERLAY_COLS.indexOf('speed (km/h)') >= 0 && OVERLAY_COLS.indexOf('utc (ms)') === 0);
    assert.strictEqual(rows.length, 5);
    const c = (r, k) => r[OVERLAY_COLS.indexOf(k)];
    assert.strictEqual(c(rows[1], 'utc (ms)'), String(t0));
    assert.strictEqual(c(rows[1], 'date'), '2026-12-08T10:00:00.000Z');
    assert.strictEqual(c(rows[1], 'lap'), '0'); assert.strictEqual(c(rows[1], 'lap start'), '0'); assert.strictEqual(c(rows[1], 'lap time (s)'), '');
    assert.strictEqual(c(rows[2], 'lap start'), '1'); assert.strictEqual(c(rows[2], 'lap time (s)'), '0.030');
    assert.strictEqual(c(rows[3], 'lap start'), '0');
    assert.strictEqual(c(rows[4], 'lap'), '2'); assert.strictEqual(c(rows[4], 'lap start'), '1');
    assert.strictEqual(c(rows[1], 'g total (g)'), '1.00');
    assert.strictEqual(c(rows[1], 'brake on'), '1');
    assert.strictEqual(c(rows[1], 'track (text)'), 'Test ring');                 // no commas in text (the tool reads no quoting)
    assert.strictEqual(rows[1].length, OVERLAY_COLS.length);
    assert.strictEqual(c(rows[1], 'accel x (m/s²)'), '-7.85'); assert.strictEqual(c(rows[1], 'accel y (m/s²)'), '5.88');
    assert.strictEqual(c(rows[1], 'alt (m)'), '');                               // none given
    // Telemetry Overlay Custom CSV: utc (ms) first, date as YYYY-MM-DDTHH:mm:ss.sssZ, its GPS / accel names, "name (unit)"
    ['utc (ms)', 'date', 'lat (deg)', 'lon (deg)', 'alt (m)', 'accel x (m/s²)', 'accel y (m/s²)'].forEach((h) => assert.ok(OVERLAY_COLS.indexOf(h) >= 0, h));
    assert.ok(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(c(rows[1], 'date')));
    OVERLAY_COLS.forEach((h) => assert.ok(h.indexOf(',') < 0));
});

test('a new lap session = a new file; a restart appends without a second header', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'overlay-'));
    const r = { t: 1, lat: 1, lon: 2, run: 1, lap: 0 };
    let v = new OverlayCsv(dir, null);
    v.row('a', r); v.row('b', r); v.stop();
    v = new OverlayCsv(dir, null); v.row('b', r); v.stop();
    assert.deepStrictEqual(v.files(), ['overlay_a.csv', 'overlay_b.csv']);
    assert.strictEqual(parse(path.join(dir, 'overlay', 'overlay_b.csv')).length, 3);
    assert.deepStrictEqual(new OverlayCsv(null, null).files(), []);   // demo: nothing written
});

test('main.js: rows only on a timed track and not in the demo; Laps page has Export overlay', () => {
    const main = fs.readFileSync(path.join(APP, 'main.js'), 'utf8'), draw = fs.readFileSync(path.join(APP, 'draw.js'), 'utf8');
    assert.ok(/const vb = timer\.track && !dm \?/.test(main));
    assert.ok(/exportOverlay:/.test(main) && /\['Track Dash', 'overlay'\]/.test(main));
    assert.ok(/'Export overlay', act\.exportOverlay/.test(draw));
});

test('deleted while open (App Manager Delete): the next write starts the file again with its header', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'overlay-'));
    const v = new OverlayCsv(dir, null), f = path.join(dir, 'overlay', 'overlay_s9.csv');
    v.row('s9', { t: 1, lat: 1, lon: 2, run: 1, lap: 0 }); v.flush();
    fs.unlinkSync(f);
    v.row('s9', { t: 2, lat: 1, lon: 2, run: 1, lap: 0 }); v.flush(); v.stop();
    const rows = parse(f);
    assert.strictEqual(rows.length, 2); assert.strictEqual(rows[0][0], 'utc (ms)'); assert.strictEqual(rows[1][0], '2');
});

test('App Manager: Track Dash lists its overlay CSVs as kind Overlay, the manager shows the kind', () => {
    const main = fs.readFileSync(path.join(APP, 'main.js'), 'utf8');
    assert.ok(/cat: 'overlay', label: 'Overlay', dir: overlay\.dir/.test(main));
    const ui = fs.readFileSync(path.join(ROOT, 'apps', 'mdev_manager', 'ui.js'), 'utf8');
    assert.ok(/\['overlay', 'Overlay'\]/.test(ui));
});

console.log(passed + ' passed');
