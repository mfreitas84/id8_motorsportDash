'use strict';
/**
 * Tests for the Track Analyser log (canlog.js) and Settings > REC LOG format (logger.js Recorder):
 *   node tests/test_canlog.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const APP = path.join(__dirname, '..', 'apps', 'mdev_trackdash');
const { frames, FrameLogger, ID } = require(path.join(APP, 'canlog.js'));
const { SessionLogger, Recorder } = require(path.join(APP, 'logger.js'));

const log = { info: () => {}, warn: () => {}, error: () => {} };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'canlog-'));
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

const SAMPLE = { t_ms: 1795889038943, rpm: 6543, speed_kmh: 187.25, coolant_c: 96, oil_c: -5, throttle_pct: 99.975, brake_pct: 8,
    brake_on: true, steer_deg: -123.4, yaw_dps: 12.34, heading_deg: 359.5, g_long: -1.234, g_lat: 0.987,
    gps_lat: 38.7223456, gps_lon: -9.1393366, gps_age_ms: 200 };
const byId = (fr) => { const m = {}; fr.forEach(([id, h]) => { m[id] = Buffer.from(h, 'hex'); }); return m; };

test('frames: the car values decode back (big-endian, the scales in canlog.js)', () => {
    const m = byId(frames(SAMPLE, false));
    assert.deepStrictEqual(Object.keys(m).map(Number).sort(), [ID.car, ID.pedals, ID.steer, ID.g].sort());
    assert.strictEqual(m[ID.car].readUInt16BE(0), 6543);
    assert.strictEqual(m[ID.car].readUInt16BE(2) / 100, 187.25);
    assert.strictEqual(m[ID.car].readInt16BE(4) / 10, 96);
    assert.strictEqual(m[ID.car].readInt16BE(6) / 10, -5);
    assert.strictEqual(m[ID.pedals].readUInt16BE(0) / 100, 99.98);
    assert.strictEqual(m[ID.pedals].readUInt16BE(2) / 100, 8);
    assert.strictEqual(m[ID.pedals][4], 1);
    assert.strictEqual(m[ID.steer].readInt16BE(0) / 10, -123.4);
    assert.strictEqual(m[ID.steer].readInt16BE(2) / 100, 12.34);
    assert.strictEqual(m[ID.steer].readUInt16BE(4) / 100, 359.5);
    assert.strictEqual(m[ID.g].readInt16BE(0) / 1000, -1.234);
    assert.strictEqual(m[ID.g].readInt16BE(2) / 1000, 0.987);
    Object.keys(m).forEach((k) => assert.strictEqual(m[k].length, 8));
});

test('frames: GPS in the analyser\'s own layout (0x400 / 0x401 / 0x403), only when asked', () => {
    const m = byId(frames(SAMPLE, true));
    assert.strictEqual(m[ID.gpsPos].readInt32BE(0) / 1e7, 38.7223456);
    assert.strictEqual(m[ID.gpsPos].readInt32BE(4) / 1e7, -9.1393366);
    assert.ok(Math.abs(m[ID.gpsVel].readInt16BE(0) * 0.036 - 187.25) < 0.05);            // analyser: x 0.036 (1 cm/s)
    assert.ok((m[ID.gpsVel][7] & 7) >= 3, 'fix valid');
    assert.strictEqual(m[ID.gpsAcc].readInt16BE(2) / 100, -1.23);
    assert.strictEqual(m[ID.gpsAcc].readInt16BE(4) / 100, 0.99);
    assert.ok(!byId(frames(Object.assign({}, SAMPLE, { gps_lat: null }), true))[ID.gpsPos], 'no fix: no GPS frames');
});

test('frames: missing values are 0, out-of-range values clipped', () => {
    const m = byId(frames({ rpm: null, speed_kmh: 900, steer_deg: -5000 }, false));
    assert.strictEqual(m[ID.car].readUInt16BE(0), 0);
    assert.strictEqual(m[ID.car].readUInt16BE(2), 65535);
    assert.strictEqual(m[ID.steer].readInt16BE(0), -32768);
});

test('FrameLogger: can_log_YYYYMMDD_HHMMSS.csv, ts_utc,can_id,data; GPS frames once per fix', () => {
    const dir = tmp(), lg = new FrameLogger(dir, log);
    assert.ok(lg.start());
    assert.ok(/[\\/]can_log_\d{8}_\d{6}\.csv$/.test(lg.file), lg.file);
    lg.row(SAMPLE);
    lg.row(Object.assign({}, SAMPLE, { t_ms: SAMPLE.t_ms + 100, gps_age_ms: 300 }));   // the same fix again
    lg.row(Object.assign({}, SAMPLE, { t_ms: SAMPLE.t_ms + 200, gps_lat: 38.7223999, gps_age_ms: 0 }));   // a new one
    lg.stop();
    const lines = fs.readFileSync(lg.file, 'utf8').trim().split('\n');
    assert.strictEqual(lines[0], 'ts_utc,can_id,data');
    assert.strictEqual(lines[1], '1795889038.943000,0x700,198f492503c0ffce');
    assert.strictEqual(lines.filter((l) => /,0x400,/.test(l)).length, 2);
    assert.strictEqual(lines.length, 1 + 3 * 4 + 2 * 3);
    lines.slice(1).forEach((l) => assert.ok(/^\d+\.\d{6},0x[0-9A-F]{3},[0-9a-f]{16}$/.test(l), l));
});

test('Recorder: Both / Columns / Track Analyser files; Save USB skips what is still being written', () => {
    for (const [fmt, want] of [['both', 2], ['columns', 1], ['analyser', 1], [undefined, 2]]) {
        const dir = tmp();
        const rec = new Recorder({ columns: new SessionLogger(dir, log, ['t_ms', 'rpm']), analyser: new FrameLogger(dir, log) }, () => fmt);
        assert.ok(rec.start());
        assert.ok(rec.on);
        assert.strictEqual(rec.current().length, want, fmt);
        rec.row(SAMPLE);
        assert.strictEqual(rec.status().rows, 1);
        rec.stop();
        assert.ok(!rec.on);
        const files = fs.readdirSync(path.join(dir, 'logs'));
        assert.strictEqual(files.length, want, fmt + ': ' + files);
        if (fmt === 'analyser') assert.ok(/^can_log_/.test(files[0]));
        if (fmt === 'columns') assert.ok(/^\d{8}-\d{6}\.csv$/.test(files[0]));
    }
});

test('USB GPS (0.1.47): every fix its own 3 frames at its own time, 0x401 = GPS speed; rows add no GPS frames', () => {
    const dir = tmp();
    const rec = new Recorder({ columns: new SessionLogger(dir, log, ['t_ms']), analyser: new FrameLogger(dir, log) }, () => 'both');
    rec.start();
    const usb = Object.assign({}, SAMPLE, { gps_src: 'usb' });
    rec.row(usb);                                                   // g for the next fixes' 0x403
    // two fixes in one 100 ms tick (a late row): both must be logged
    rec.gpsFix({ t: SAMPLE.t_ms + 20, lat: 38.7223456, lon: -9.1393366, kmh: 150.12 });
    rec.gpsFix({ t: SAMPLE.t_ms + 120, lat: 38.7223789, lon: -9.1393001, kmh: 150.48 });
    rec.gpsFix({ t: SAMPLE.t_ms + 130, lat: null, lon: null, kmh: 1 });   // no position: nothing
    rec.row(Object.assign({}, usb, { t_ms: SAMPLE.t_ms + 200, gps_lat: 38.7224, gps_age_ms: 0 }));
    const file = rec.loggers.analyser.file;
    rec.stop();
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
    const pos = lines.filter((l) => /,0x400,/.test(l)), vel = lines.filter((l) => /,0x401,/.test(l)), acc = lines.filter((l) => /,0x403,/.test(l));
    assert.strictEqual(pos.length, 2); assert.strictEqual(vel.length, 2); assert.strictEqual(acc.length, 2);
    assert.strictEqual(pos[0].split(',')[0], ((SAMPLE.t_ms + 20) / 1000).toFixed(6));
    assert.strictEqual(pos[1].split(',')[0], ((SAMPLE.t_ms + 120) / 1000).toFixed(6));
    const p1 = Buffer.from(pos[1].split(',')[2], 'hex');
    assert.strictEqual(p1.readInt32BE(0), 387223789); assert.strictEqual(p1.readInt32BE(4), -91393001);
    const v0 = Buffer.from(vel[0].split(',')[2], 'hex');
    assert.ok(Math.abs(v0.readInt16BE(0) * 0.036 - 150.12) < 0.02, 'GPS speed, not road speed');
    assert.strictEqual(v0[7] & 7, 3);
    const a0 = Buffer.from(acc[0].split(',')[2], 'hex');
    assert.strictEqual(a0.readInt16BE(2), Math.round(SAMPLE.g_long * 100));
    // car GPS rows still carry their own fix (road speed)
    const lg = new FrameLogger(tmp(), log); lg.start();
    lg.gpsFix({ t: 1, lat: 1, lon: 1, kmh: 1 });                     // (nothing stops it, the caller gates on the source)
    lg.row(Object.assign({}, SAMPLE, { gps_src: 'car' }));
    lg.stop();
    assert.strictEqual(fs.readFileSync(lg.file, 'utf8').split('\n').filter((l) => /,0x400,/.test(l)).length, 2);
});

test('gps10 CSV (0.1.47): rows batched, all written by stop()', () => {
    const { GpsCsv } = require(path.join(APP, 'ext_gps.js'));
    const dir = tmp(), g = new GpsCsv(log);
    g.start(dir, 'x');
    for (let i = 0; i < 25; i++) g.row({ t: i, utc: null, lat: 1, lon: 2, kmh: null, course: null, q: 1, sats: 9, hdop: 1, alt: 3 }, 10);
    g.stop();
    const lines = fs.readFileSync(path.join(dir, 'gps10_x.csv'), 'utf8').trim().split('\n');
    assert.strictEqual(lines.length, 26);
    assert.strictEqual(lines[25].split(',')[0], '24');
});

test('pruning keeps each kind\'s own newest files', () => {
    const dir = tmp(), logs = path.join(dir, 'logs');
    fs.mkdirSync(logs);
    for (let i = 0; i < 35; i++) fs.writeFileSync(path.join(logs, 'can_log_20260101_0000' + String(i).padStart(2, '0') + '.csv'), 'x');
    fs.writeFileSync(path.join(logs, '20260101-000000.csv'), 'x');
    const lg = new FrameLogger(dir, log);
    lg.start(); lg.stop();
    const files = fs.readdirSync(logs);
    assert.strictEqual(files.filter((n) => /^can_log_/.test(n)).length, 30);
    assert.ok(files.indexOf('20260101-000000.csv') >= 0, 'the column log is not the frame logger\'s to prune');
});

test('0x704 (0.1.18): boost, intake air, gearbox oil, gear and selector', () => {
    const m = byId(frames(Object.assign({}, SAMPLE, { boost_bar: 1.234, iat_c: 41.5, gearbox_c: 88, gear: '4' }), false));
    assert.ok(m[ID.extra], '0x704 written');
    assert.strictEqual(m[ID.extra].readInt16BE(0) / 1000, 1.234);
    assert.strictEqual(m[ID.extra].readInt16BE(2) / 10, 41.5);
    assert.strictEqual(m[ID.extra].readInt16BE(4) / 10, 88);
    assert.strictEqual(m[ID.extra][6], 4);
    assert.strictEqual(m[ID.extra][7], 4);
    const r = byId(frames(Object.assign({}, SAMPLE, { gear: 'R' }), false));
    assert.strictEqual(r[ID.extra][6], 0); assert.strictEqual(r[ID.extra][7], 2);
});

test('groups off: 0x701 / 0x703 / 0x704 left out when all their values are null; 0x700 / 0x702 stay', () => {
    const v = Object.assign({}, SAMPLE, { throttle_pct: null, brake_pct: null, brake_on: null, g_long: null, g_lat: null });
    const m = byId(frames(v, false));
    assert.ok(m[ID.car] && m[ID.steer]);
    assert.ok(!m[ID.pedals] && !m[ID.g] && !m[ID.extra]);
});

(async () => {
    let k = 0;
    for (const [name, fn] of tests) { await fn(); k++; console.log('ok   ' + name); }
    console.log('\n' + k + ' tests passed');
    process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
