'use strict';
/**
 * Tests for Track Dash's video overlay CSV (apps/mdev_trackdash/video.js, 1.0.4):  node tests/test_video.js
 * Positions are made up (open sea), no real names.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const APP = path.join(ROOT, 'apps', 'mdev_trackdash');
const { VideoCsv, VIDEO_COLS } = require(path.join(APP, 'video'));

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('ok   ' + name); };
const parse = (f) => fs.readFileSync(f, 'utf8').trim().split('\n').map((l) => l.split(','));

test('rows, lap start marker, lap time, units in the headers', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'video-'));
    const v = new VideoCsv(dir, null);
    const t0 = Date.UTC(2026, 11, 8, 10, 0, 0);
    const base = { lat: 10.1, lon: -30.2, kmh: 150, gLat: 0.6, gLong: -0.8, throttle: 0, brakePct: 70, braking: true, steer: -12.5, rpm: 6200,
        gear: '3', coolant: 95, oil: 110, iat: 30, boost: 1.2, gps: 'usb', driver: 'Driver 1', track: 'Test, ring' };
    v.row('s1', Object.assign({}, base, { t: t0, run: 1, lap: 0 }));                     // out lap
    v.row('s1', Object.assign({}, base, { t: t0 + 100, run: 1, lap: 1, lapMs: 30 }));    // first lap starts
    v.row('s1', Object.assign({}, base, { t: t0 + 200, run: 1, lap: 1, lapMs: 130 }));
    v.row('s1', Object.assign({}, base, { t: t0 + 300, run: 1, lap: 2, lapMs: 10 }));    // next lap
    v.row('s1', { t: t0 + 400 });                                                         // no position: no row
    assert.deepStrictEqual(v.current(), ['video_s1.csv']);
    v.stop();
    const rows = parse(path.join(dir, 'video', 'video_s1.csv'));
    assert.strictEqual(rows[0].join(','), VIDEO_COLS.join(','));
    assert.ok(VIDEO_COLS.indexOf('speed (km/h)') >= 0 && VIDEO_COLS.indexOf('utc (ms)') === 0);
    assert.strictEqual(rows.length, 5);
    const c = (r, k) => r[VIDEO_COLS.indexOf(k)];
    assert.strictEqual(c(rows[1], 'utc (ms)'), String(t0));
    assert.strictEqual(c(rows[1], 'time (utc)'), '2026-12-08T10:00:00.000Z');
    assert.strictEqual(c(rows[1], 'lap'), '0'); assert.strictEqual(c(rows[1], 'lap start'), '0'); assert.strictEqual(c(rows[1], 'lap time (s)'), '');
    assert.strictEqual(c(rows[2], 'lap start'), '1'); assert.strictEqual(c(rows[2], 'lap time (s)'), '0.030');
    assert.strictEqual(c(rows[3], 'lap start'), '0');
    assert.strictEqual(c(rows[4], 'lap'), '2'); assert.strictEqual(c(rows[4], 'lap start'), '1');
    assert.strictEqual(c(rows[1], 'g total (g)'), '1.00');
    assert.strictEqual(c(rows[1], 'brake'), '1');
    assert.ok(fs.readFileSync(path.join(dir, 'video', 'video_s1.csv'), 'utf8').indexOf('"Test, ring"') > 0);   // quoted
});

test('a new lap session = a new file; a restart appends without a second header', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'video-'));
    const r = { t: 1, lat: 1, lon: 2, run: 1, lap: 0 };
    let v = new VideoCsv(dir, null);
    v.row('a', r); v.row('b', r); v.stop();
    v = new VideoCsv(dir, null); v.row('b', r); v.stop();
    assert.deepStrictEqual(v.files(), ['video_a.csv', 'video_b.csv']);
    assert.strictEqual(parse(path.join(dir, 'video', 'video_b.csv')).length, 3);
    assert.deepStrictEqual(new VideoCsv(null, null).files(), []);   // demo: nothing written
});

test('main.js: rows only on a timed track and not in the demo; Laps page has Export video', () => {
    const main = fs.readFileSync(path.join(APP, 'main.js'), 'utf8'), draw = fs.readFileSync(path.join(APP, 'draw.js'), 'utf8');
    assert.ok(/const vb = timer\.track && !dm \?/.test(main));
    assert.ok(/exportVideo:/.test(main) && /\['Track Dash', 'video'\]/.test(main));
    assert.ok(/'Export video', act\.exportVideo/.test(draw));
});

console.log(passed + ' passed');
