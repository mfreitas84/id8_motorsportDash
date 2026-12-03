'use strict';
/**
 * Tests for the App Manager link (apps/<every app>/agent.js) and the manager's drawing:   node tests/test_agent.js
 * Agents run for real against a temporary shared folder (MDEV_APPS_DIR) and temporary data folders.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
// app files require './kit/...' as they sit in the built package; point that at kit/runtime here (as test_trackdash)
const Module = require('module');
const resolve = Module._resolveFilename;
Module._resolveFilename = function (req, parent, ...rest) {
    if (req.indexOf('./kit/') === 0) req = path.join(ROOT, 'kit', 'runtime', req.slice(6));
    return resolve.call(this, req, parent, ...rest);
};
const APPS = ['mdev_trackdash', 'mdev_flap', 'mdev_manager', 'mdev_perf'];
let passed = 0;
const pending = [];
const test = (name, fn) => { pending.push([name, fn]); };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'agent-'));
const quiet = { info() {}, warn() {}, error() {} };

const { Agent, Requests, readAll, readView, READ_MAX } = require(path.join(ROOT, 'apps', 'mdev_trackdash', 'agent'));

/** An app's data folder with an app log, a debug log, sessions, settings and tracks. */
function dataDir(id) {
    const d = tmp();
    fs.writeFileSync(path.join(d, id + '.log'), 'line 1\nline 2\n');
    fs.writeFileSync(path.join(d, id + '.log.1'), 'old\n');
    fs.writeFileSync(path.join(d, 'settings.json'), '{}');
    fs.writeFileSync(path.join(d, 'tracks.json'), '{"tracks":[]}');
    fs.mkdirSync(path.join(d, 'debug')); fs.writeFileSync(path.join(d, 'debug', 'dbg-1.log'), 'x'.repeat(5000));
    fs.mkdirSync(path.join(d, 'logs'));
    fs.writeFileSync(path.join(d, 'logs', 'a.csv'), 'a'); fs.writeFileSync(path.join(d, 'logs', 'b.csv'), 'bb');
    return d;
}
const agentFor = (shared, id, opts) => {
    const data = dataDir(id);
    const ag = new Agent({ log: quiet, dataDir: data, spec: { id, title: id.toUpperCase(), version: '1.0' } },
        Object.assign({ dir: shared, logs: [{ cat: 'session', label: 'Sessions', dir: path.join(data, 'logs'), match: /\.csv$/, busy: () => ['b.csv'] }] }, opts || {}));
    ag.data = data;
    return ag;
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function settle(ag) { ag._look(); await ag.queue; }

test('agent.js, usb.js, debug.js and vin.js are the same file in every app', () => {
    for (const f of ['agent.js', 'usb.js', 'debug.js', 'vin.js']) {
        const first = fs.readFileSync(path.join(ROOT, 'apps', APPS[0], f), 'utf8');
        APPS.slice(1).forEach((a) => assert.strictEqual(fs.readFileSync(path.join(ROOT, 'apps', a, f), 'utf8'), first, a + '/' + f + ' differs'));
    }
});

test('every app makes an Agent in main.js and draws its banner', () => {
    APPS.forEach((a) => {
        const src = fs.readFileSync(path.join(ROOT, 'apps', a, 'main.js'), 'utf8');
        assert.ok(/new Agent\(ctx/.test(src) && /agent\.banner\(/.test(src), a);
    });
});

test('status: id, version, memory, CPU, the log kinds only (settings / tracks never listed)', async () => {
    const shared = tmp(), ag = agentFor(shared, 'mdev_a');
    const s = readAll(shared)[0];
    assert.strictEqual(s.id, 'mdev_a'); assert.strictEqual(s.version, '1.0'); assert.strictEqual(s.pid, process.pid);
    assert.ok(s.mem.rssMb > 1 && typeof s.cpu === 'number');
    assert.deepStrictEqual(s.logs.map((k) => k.cat), ['app', 'debug', 'session']);
    assert.deepStrictEqual(s.logs[0].list.map((f) => f.n).sort(), ['mdev_a.log', 'mdev_a.log.1']);
    const names = [].concat(...s.logs.map((k) => k.list.map((f) => f.n)));
    assert.ok(names.indexOf('settings.json') < 0 && names.indexOf('tracks.json') < 0);
    assert.ok(s.logs[2].list.find((f) => f.n === 'b.csv').busy, 'the file being written is marked');
    ag.close();
});

test('requests already there when an app starts are not done again; new ones are, once, for the app named', async () => {
    const shared = tmp(), req = new Requests(shared);
    req.send(['mdev_a'], 'stop');                                 // before the app starts
    const a = agentFor(shared, 'mdev_a'), b = agentFor(shared, 'mdev_b');
    await settle(a); await settle(b);
    assert.strictEqual(a.stopped, false, 'old request not replayed');
    req.send(['mdev_a'], 'stop');
    await settle(a); await settle(b);
    assert.strictEqual(a.stopped, true); assert.strictEqual(b.stopped, false, 'only the app named');
    const st = readAll(shared).find((x) => x.id === 'mdev_a');
    assert.strictEqual(st.stopped, true); assert.strictEqual(st.done[0].op, 'stop'); assert.ok(st.done[0].ok);
    req.send('*', 'resume'); await settle(a); await settle(b);
    assert.strictEqual(a.stopped, false);
    a.close(); b.close();
});

test('stop / resume call the app hooks; Stop never ends the process', async () => {
    const shared = tmp(), req = new Requests(shared), calls = [];
    const a = agentFor(shared, 'mdev_a', { onStop: () => calls.push('stop'), onResume: () => calls.push('resume') });
    await settle(a);
    req.send(['mdev_a'], 'stop'); await settle(a);
    req.send(['mdev_a'], 'stop'); await settle(a);                 // twice: one stop
    req.send(['mdev_a'], 'resume'); await settle(a);
    assert.deepStrictEqual(calls, ['stop', 'resume']);
    assert.ok(!/process\.exit|process\.kill/.test(fs.readFileSync(path.join(ROOT, 'apps', 'mdev_trackdash', 'agent.js'), 'utf8')));
    a.close();
});

test('deleteLogs: only the kinds asked, never the file being written, never settings / tracks', async () => {
    const shared = tmp(), req = new Requests(shared), a = agentFor(shared, 'mdev_a');
    await settle(a);
    req.send(['mdev_a'], 'deleteLogs', ['session', 'debug']); await settle(a);
    const left = (dir) => fs.readdirSync(path.join(a.data, dir)).sort();
    assert.deepStrictEqual(left('logs'), ['b.csv'], 'busy session kept');
    assert.deepStrictEqual(left('debug'), []);
    assert.ok(fs.existsSync(path.join(a.data, 'mdev_a.log')), 'app log not asked: kept');
    assert.ok(fs.existsSync(path.join(a.data, 'settings.json')) && fs.existsSync(path.join(a.data, 'tracks.json')));
    assert.ok(/deleted 2 files.*1 in use kept/.test(a.done[0].msg), a.done[0].msg);
    req.send(['mdev_a'], 'deleteLogs', null); await settle(a);   // all kinds
    assert.ok(fs.existsSync(path.join(a.data, 'settings.json')) && fs.existsSync(path.join(a.data, 'tracks.json')), 'still never');
    assert.ok(!fs.existsSync(path.join(a.data, 'mdev_a.log')));
    a.close();
});

test('readFile: the newest 64 KB, from a line start; only a listed log, by name', async () => {
    const shared = tmp(), req = new Requests(shared), a = agentFor(shared, 'mdev_a');
    await settle(a);
    req.send(['mdev_a'], 'readFile', null, { cat: 'app', name: 'mdev_a.log' }); await settle(a);
    assert.strictEqual(readView('mdev_a', shared), 'line 1\nline 2\n');
    let st = readAll(shared)[0];
    assert.strictEqual(st.view.name, 'mdev_a.log'); assert.strictEqual(st.view.from, 0);
    // a big log: the end only, cut at a line start
    const big = []; for (let i = 0; i < 9000; i++) big.push('row ' + i + ' ' + 'z'.repeat(20));
    fs.writeFileSync(path.join(a.data, 'debug', 'big.log'), big.join('\n') + '\n');
    req.send(['mdev_a'], 'readFile', null, { cat: 'debug', name: 'big.log' }); await settle(a);
    const txt = readView('mdev_a', shared);
    assert.ok(txt.length <= READ_MAX && /^row \d+ z+\n/.test(txt) && /row 8999 z+\n$/.test(txt));
    st = readAll(shared)[0]; assert.ok(st.view.from > 0);
    // not a log / a path: refused
    for (const bad of [{ cat: 'app', name: 'settings.json' }, { cat: 'app', name: '../settings.json' }, { cat: 'nope', name: 'x' }]) {
        req.send(['mdev_a'], 'readFile', null, bad); await settle(a);
        assert.strictEqual(a.done[0].ok, false, JSON.stringify(bad));
    }
    a.close();
});

test('copyLogs: every file of the kinds asked, but the busy one, into <title>/<kind>/ (fake USB)', async () => {
    const shared = tmp(), req = new Requests(shared), got = [];
    const usb = { saveFiles: (list) => { got.push(...list); return Promise.resolve({ copied: list.length, total: list.length, dst: 'STICK/M2_logs' }); } };
    const a = agentFor(shared, 'mdev_a', { usb });
    await settle(a);
    req.send(['mdev_a'], 'copyLogs', ['session', 'app']); await settle(a);
    assert.deepStrictEqual(got.map((f) => f.sub.join('/') + '/' + f.name).sort(), ['MDEV_A/app/mdev_a.log', 'MDEV_A/app/mdev_a.log.1', 'MDEV_A/session/a.csv']);
    assert.ok(/copied 3 of 3 to STICK/.test(a.done[0].msg));
    const b = agentFor(shared, 'mdev_b');                         // no USB in that app
    await settle(b);
    req.send(['mdev_b'], 'copyLogs', null); await settle(b);
    assert.strictEqual(b.done[0].ok, false);
    a.close(); b.close();
});

test('ticked files: copy / delete just those, each app its own; never a busy one or a name not listed', async () => {
    const shared = tmp(), req = new Requests(shared), got = [];
    const usb = { saveFiles: (list) => { got.push(...list); return Promise.resolve({ copied: list.length, total: list.length, dst: 'STICK/M2_logs' }); } };
    const a = agentFor(shared, 'mdev_a', { usb }), b = agentFor(shared, 'mdev_b', { usb });
    await settle(a); await settle(b);
    const files = [{ id: 'mdev_a', cat: 'session', name: 'a.csv' }, { id: 'mdev_a', cat: 'session', name: 'b.csv' },
        { id: 'mdev_a', cat: 'app', name: '../settings.json' }, { id: 'mdev_b', cat: 'debug', name: 'dbg-1.log' }];
    req.send(['mdev_a', 'mdev_b'], 'copyLogs', null, { files }); await settle(a); await settle(b);
    assert.deepStrictEqual(got.map((f) => f.sub.join('/') + '/' + f.name).sort(), ['MDEV_A/session/a.csv', 'MDEV_B/debug/dbg-1.log'],
        'a.csv for A (b.csv being written), dbg-1.log for B; no path from the request');
    req.send(['mdev_a'], 'deleteLogs', null, { files: [{ id: 'mdev_a', cat: 'app', name: 'mdev_a.log.1' }, { id: 'mdev_b', cat: 'debug', name: 'dbg-1.log' }] });
    await settle(a); await settle(b);
    assert.ok(!fs.existsSync(path.join(a.data, 'mdev_a.log.1')) && fs.existsSync(path.join(a.data, 'mdev_a.log')), 'only the file named');
    assert.ok(fs.existsSync(path.join(b.data, 'debug', 'dbg-1.log')), 'B not asked: its file stays');
    a.close(); b.close();
});

test('manager: ticked() keeps files that still exist and are not being written', () => {
    const ui = require(path.join(ROOT, 'apps', 'mdev_manager', 'ui'));
    const apps = [{ id: 'x', logs: [{ cat: 'session', list: [{ n: 'a.csv', b: 10 }, { n: 'b.csv', b: 5, busy: true }] }] }];
    const sel = { files: new Set([ui.fileKey('x', 'session', 'a.csv'), ui.fileKey('x', 'session', 'b.csv'), ui.fileKey('x', 'session', 'gone.csv')]) };
    assert.deepStrictEqual(ui.ticked({ apps, sel }), [{ id: 'x', cat: 'session', name: 'a.csv', b: 10 }]);
});

test('usb.js saveFiles copies into sub-folders and skips files already there (fake helper)', async () => {
    const { UsbBridge } = require(path.join(ROOT, 'apps', 'mdev_trackdash', 'usb'));
    const stick = tmp(), shm = tmp(), from = tmp();
    fs.writeFileSync(path.join(from, 'x.csv'), 'hello');
    const u = new UsbBridge(quiet, { shm, tick: 20 });
    fs.writeFileSync(path.join(shm, 'status'), JSON.stringify({ t: Math.floor(Date.now() / 1000), mount: stick, label: 'STICK', freeMb: 100, rw: true }));
    const list = [{ from: path.join(from, 'x.csv'), sub: ['Track Dash', 'session'], name: 'x.csv', bytes: 5 }];
    let r = await u.saveFiles(list);
    assert.strictEqual(r.copied, 1);
    assert.strictEqual(fs.readFileSync(path.join(stick, 'CAR_logs', 'Track Dash', 'session', 'x.csv'), 'utf8'), 'hello');
    r = await u.saveFiles(list);
    assert.strictEqual(r.copied, 0, 'same size: skipped');
});

// ---- VIN (vin.js) and the stick (usb.js listStick / removeOnStick) -----------------------------------------
const { Vin, decode } = require(path.join(ROOT, 'apps', 'mdev_trackdash', 'vin'));
const FAKE_VIN = 'WBS00000000000001';                      // a made-up VIN of the right shape (never a real one here)

test('vin: decode the answer of readInternalVIN in its likely shapes; refuse what is not a VIN', () => {
    const bytes = Array.from(Buffer.from(FAKE_VIN));
    assert.strictEqual(decode({ length: 17, internalVin: bytes }), FAKE_VIN);
    assert.strictEqual(decode({ length: 17, internalVin: Buffer.from(FAKE_VIN) }), FAKE_VIN);
    const obj = {}; bytes.forEach((b, i) => { obj[i] = b; });
    assert.strictEqual(decode({ internalVin: obj }), FAKE_VIN);
    assert.strictEqual(decode({ internalVin: [0, 0].concat(bytes) }), FAKE_VIN, 'padding dropped');
    assert.strictEqual(decode(' wbs00000000000001 '), FAKE_VIN);
    assert.strictEqual(decode({ internalVin: Array.from(Buffer.from('NOTAVIN')) }), null);
    assert.strictEqual(decode({ internalVin: Array.from(Buffer.from('WBS0000000000000I')) }), null, 'I is never in a VIN');
});

test('usb: the VIN never goes in a log line or a returned dst (cut to its last 6)', () => {
    const { hideVin } = require(path.join(ROOT, 'apps', 'mdev_trackdash', 'usb'));
    assert.strictEqual(hideVin('usb: 2 of 2 files copied to /media/STICK/' + FAKE_VIN + '_logs'), 'usb: 2 of 2 files copied to /media/STICK/...000001_logs');
    assert.strictEqual(hideVin('STICK/CAR_logs'), 'STICK/CAR_logs');
    assert.ok(hideVin('x ' + FAKE_VIN + '_logs/Track Dash').indexOf(FAKE_VIN) < 0);
});

test('vin: the car first, then the fallback, then another app; kept for the next start; folder name', async () => {
    const shared = tmp(), data = tmp(), quietLog = quiet;
    const car = (ok) => ({ hasNative: () => true, proxy: async () => ({}), call: async () => (ok ? { length: 17, internalVin: Array.from(Buffer.from(FAKE_VIN)) } : { length: 0, internalVin: [] }) });
    const v1 = new Vin({ log: quietLog, dataDir: data, signals: car(true) }, { dir: shared });
    assert.strictEqual(v1.folder(), 'CAR_logs', 'none known yet');
    assert.strictEqual(await v1.start(), FAKE_VIN);
    assert.strictEqual(v1.folder(), FAKE_VIN + '_logs');
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(shared, 'vin.json'), 'utf8')).vin, FAKE_VIN, 'shared');
    assert.strictEqual(fs.readFileSync(path.join(data, 'vin.txt'), 'utf8'), FAKE_VIN, 'cached');
    // another app, which cannot ask the car: has it at once from the shared file
    const v2 = new Vin({ log: quietLog, dataDir: tmp(), signals: car(false) }, { dir: shared });
    assert.strictEqual(v2.folder(), FAKE_VIN + '_logs');
    // the fallback (Track Dash: the engine unit) when the head unit gives none
    const v3 = new Vin({ log: quietLog, dataDir: tmp(), signals: car(false) }, { dir: tmp(), fallback: async () => 'VIN ' + FAKE_VIN.toLowerCase() });
    assert.strictEqual(await v3.start(), FAKE_VIN);
    // a later start with nothing to ask: the cached VIN
    const v4 = new Vin({ log: quietLog, dataDir: data, signals: null }, { dir: tmp() });
    assert.strictEqual(v4.folder(), FAKE_VIN + '_logs');
});

test('Track Dash readVin: OBD 09 02 through the gate, else 22 F190', async () => {
    const Module = require('module');
    const { EngineReads } = require(path.join(ROOT, 'apps', 'mdev_trackdash', 'engine_reads'));
    const { UdsGuard } = require(path.join(ROOT, 'apps', 'mdev_trackdash', 'uds_guard'));
    const sent = [];
    const link = (obdOk) => () => ({ init: async () => {}, cancel() {}, physical: async (ecu, sid, data) => {
        sent.push([ecu, sid].concat(data));
        if (sid === 0x09 && obdOk) return [0x49, 0x02, 0x01].concat(Array.from(Buffer.from(FAKE_VIN)));
        if (sid === 0x22) return [0x62, 0xF1, 0x90].concat(Array.from(Buffer.from(FAKE_VIN)));
        return [0x7F, sid, 0x11];
    } });
    let er = new EngineReads({ log: quiet }, new UdsGuard({ freshMs: 2000 }), { link: link(true) });
    assert.strictEqual(decode(await er.readVin()), FAKE_VIN);
    assert.deepStrictEqual(sent[0], [0x12, 0x09, 0x02]);
    sent.length = 0;
    er = new EngineReads({ log: quiet }, new UdsGuard({ freshMs: 2000 }), { link: link(false) });
    assert.strictEqual(decode(await er.readVin()), FAKE_VIN);
    assert.deepStrictEqual(sent.map((x) => x[1]), [0x09, 0x22]);
});

/** A fake stick + a helper status that says it is mounted and writable. */
function fakeStick() {
    const stick = tmp(), shm = tmp();
    fs.writeFileSync(path.join(shm, 'status'), JSON.stringify({ t: Math.floor(Date.now() / 1000), mount: stick, label: 'STICK', freeMb: 100, rw: true }));
    const mk = (p, body) => { fs.mkdirSync(path.dirname(path.join(stick, p)), { recursive: true }); fs.writeFileSync(path.join(stick, p), body || 'x'); };
    mk(FAKE_VIN + '_logs/Track Dash/session/a.csv', 'aaaa'); mk(FAKE_VIN + '_logs/Track Dash/app/mdev_trackdash.log');
    mk(FAKE_VIN + '_logs/Exhaust Flap/app/mdev_flap.log');
    mk('M2_logs/can_log_20261201_173327.csv', 'old'); mk('M2_logs/diag-1.txt');
    mk('Music/song.mp3'); mk('notes.txt');
    return { stick, shm };
}

test('usb listStick: car folders only (*_logs), their apps, files and loose files', () => {
    const { UsbBridge } = require(path.join(ROOT, 'apps', 'mdev_trackdash', 'usb'));
    const { stick, shm } = fakeStick();
    const l = new UsbBridge(quiet, { shm }).listStick();
    assert.deepStrictEqual(l.cars.map((c) => c.name), ['M2_logs', FAKE_VIN + '_logs'], 'no Music, no loose stick files');
    const mine = l.cars[1];
    assert.deepStrictEqual(mine.apps.map((a) => a.name + ':' + a.files), ['Exhaust Flap:1', 'Track Dash:2']);
    assert.ok(mine.apps[1].list.some((f) => f.sub === 'session' && f.n === 'a.csv' && f.b === 4));
    assert.deepStrictEqual(l.cars[0].loose.map((f) => f.n).sort(), ['can_log_20261201_173327.csv', 'diag-1.txt']);
});

test('usb removeOnStick: an app folder, loose files or a car folder; never outside *_logs', async () => {
    const { UsbBridge } = require(path.join(ROOT, 'apps', 'mdev_trackdash', 'usb'));
    const { stick, shm } = fakeStick();
    const u = new UsbBridge(quiet, { shm, tick: 20, folder: () => FAKE_VIN + '_logs' });
    let r = await u.removeOnStick([{ car: FAKE_VIN + '_logs', app: 'Track Dash' }]);
    assert.strictEqual(r.removed, 2);
    assert.ok(!fs.existsSync(path.join(stick, FAKE_VIN + '_logs', 'Track Dash')) && fs.existsSync(path.join(stick, FAKE_VIN + '_logs', 'Exhaust Flap')));
    r = await u.removeOnStick([{ car: 'M2_logs', app: '' }]);
    assert.strictEqual(r.removed, 2); assert.ok(fs.existsSync(path.join(stick, 'M2_logs')), 'loose files only: the folder stays');
    r = await u.removeOnStick([{ car: 'M2_logs', app: null }]);
    assert.ok(!fs.existsSync(path.join(stick, 'M2_logs')), 'whole car folder');
    for (const bad of [{ car: 'Music', app: null }, { car: '..', app: null }, { car: FAKE_VIN + '_logs', app: '..' }, { car: FAKE_VIN + '_logs', app: 'a/b' }]) {
        await assert.rejects(u.removeOnStick([bad]), /nothing to delete/, JSON.stringify(bad));
    }
    assert.ok(fs.existsSync(path.join(stick, 'Music', 'song.mp3')) && fs.existsSync(path.join(stick, 'notes.txt')), 'the rest of the stick untouched');
});

test('usb: copies go to the car folder from vin.js, in sub-folders', async () => {
    const { UsbBridge } = require(path.join(ROOT, 'apps', 'mdev_trackdash', 'usb'));
    const { stick, shm } = fakeStick(), from = tmp();
    fs.writeFileSync(path.join(from, 'x.csv'), 'hello');
    const u = new UsbBridge(quiet, { shm, tick: 20, folder: () => FAKE_VIN + '_logs' });
    await u.save(from, [], ['Track Dash', 'session']);
    assert.ok(fs.existsSync(path.join(stick, FAKE_VIN + '_logs', 'Track Dash', 'session', 'x.csv')));
    const r = await u.saveText('diag-x.txt', 'report', ['Track Dash', 'diag']);
    assert.ok(/Track Dash\/diag\/diag-x.txt$/.test(r.dst) && fs.existsSync(path.join(stick, FAKE_VIN + '_logs', 'Track Dash', 'diag', 'diag-x.txt')));
});

test('banner: drawn only while stopped; a tap resumes (where the kit runs the screen)', () => {
    const shared = tmp(), a = agentFor(shared, 'mdev_a');
    const calls = [], cv = { w: 1600, own: true, roundRect() { calls.push('box'); }, text() {}, target(x, y, w, h, fn) { calls.push(fn); } };
    a.banner(cv, {}, 50); assert.strictEqual(calls.length, 0);
    a.stopped = true; a.banner(cv, {}, 50);
    assert.strictEqual(calls[0], 'box'); calls[1](); assert.strictEqual(a.stopped, false);
    a.close();
});

test('manager: apps that stop answering show as such; summary counts them', () => {
    const ui = require(path.join(ROOT, 'apps', 'mdev_manager', 'ui'));
    const list = [{ state: 'running' }, { state: 'stopped' }, { state: 'gone' }];
    assert.strictEqual(ui.summary(list), '3 APPS  1 RUNNING  1 STOPPED');
    assert.strictEqual(ui.summary([{ state: 'running' }]), '1 APP  1 RUNNING');
});

test('manager: the reader wraps long lines to the width', () => {
    const ui = require(path.join(ROOT, 'apps', 'mdev_manager', 'ui'));
    const cv = { textWidth: (s) => s.length * 10 };
    const v = { text: 'short\n' + 'word '.repeat(50) + '\n\nend' };
    const lines = ui.wrap(cv, v, 20, 200);
    assert.ok(lines.every((l) => l.length * 10 <= 200), 'all fit');
    assert.strictEqual(lines[0], 'short'); assert.strictEqual(lines[lines.length - 1], 'end');
    assert.ok(lines.join('').replace(/ /g, '').length === ('short' + 'word'.repeat(50) + 'end').length, 'nothing lost');
});

test('App Manager lists scroll (0.1.3): a window of rows from the scroll offset, the area and its end reported', () => {
    const ui = require(path.join(ROOT, 'apps', 'mdev_manager', 'ui'));
    const drawn = [], calls = [];
    const cv = { own: true, roundRect: () => calls.push('bar') };
    const t = { text: '#ffffff' };
    const items = Array.from({ length: 30 }, (_, i) => i);
    const m = { scrolls: { files: 40 * 5 + 10 }, areas: [], mainList: 'files' };
    const r = ui.scrollList(cv, t, m, 'files', items, 0, 100, 400, 320, 40, (it) => drawn.push(it));
    assert.strictEqual(r.fitN, 8); assert.strictEqual(r.first, 5);
    assert.deepStrictEqual(drawn, [5, 6, 7, 8, 9, 10, 11, 12]);
    assert.deepStrictEqual(m.areas[0], { key: 'files', x: 0, y: 100, w: 400, h: 320, max: 22 * 40 });
    assert.ok(cv.scroll && cv.scroll.bar, 'the page scrolls (kit), with the bar of the main list');
    drawn.length = 0; m.scrolls.files = 1e6;
    ui.scrollList(cv, t, m, 'files', items, 0, 100, 400, 320, 40, (it) => drawn.push(it));
    assert.strictEqual(drawn[drawn.length - 1], 29, 'the last one reachable');
    const few = { scrolls: {}, areas: [] }, cv2 = { own: true, roundRect() {} };
    ui.scrollList(cv2, t, few, 'cars', [1, 2], 0, 0, 100, 400, 50, () => {});
    assert.ok(!cv2.scroll && few.areas[0].max === 0, 'all fit: no scroll');
});

(async () => {
    for (const [name, fn] of pending) { await fn(); passed++; console.log('ok   ' + name); }
    console.log('\n' + passed + ' tests passed');
    process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
