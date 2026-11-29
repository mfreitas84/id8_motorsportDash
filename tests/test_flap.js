'use strict';
/**
 * Tests for mdev_flap (no head unit):   node tests/test_flap.js
 * The gate's flap exception (uds_guard.js), the three command paths in order, discovery, holding by re-sending,
 * OEM once, link drop, Stop all.
 */
const assert = require('assert');
const path = require('path');
const Module = require('module');

const APP = path.join(__dirname, '..', 'apps', 'mdev_flap');
const resolve = Module._resolveFilename;
Module._resolveFilename = function (req, parent, ...rest) {
    if (req.indexOf('./kit/') === 0) req = path.join(__dirname, '..', 'kit', 'runtime', req.slice(6));
    return resolve.call(this, req, parent, ...rest);
};
const { UdsGuard, isFlapCommand, FLAP_COMMANDS } = require(path.join(APP, 'uds_guard'));
const { Flap } = require(path.join(APP, 'flap'));
const { SimDme } = require(path.join(APP, 'sim'));
const EventEmitter = require('events');
const fs = require('fs');

const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const quiet = { info() {}, warn() {}, error() {} };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const hx = (a) => a.map((b) => (b < 16 ? '0' : '') + b.toString(16).toUpperCase()).join(' ');
const moving = () => { const g = new UdsGuard(); g.speed(120); g.rpm(4000); return g; };

/** A fake DME: replies(sid, data) -> UDS reply or null; every request logged as hex. */
function fake(replies) {
    const l = new EventEmitter();
    l.available = true; l.sent = [];
    l.physical = async (target, sid, data) => { l.sent.push(hx([sid].concat(data))); assert.strictEqual(target, 0x12); return replies(sid, data); };
    return l;
}
const pos = (did, v) => [0x62, did[0], did[1], (v >> 8) & 0xFF, v & 0xFF];
const echo = (sid, data) => [sid + 0x40].concat(data.slice(0, 3));

// ---- the gate ------------------------------------------------------------------------------------
test('gate: the exact flap commands to the DME pass at any speed', () => {
    const g = moving();
    Object.keys(FLAP_COMMANDS).forEach((k) => Object.keys(FLAP_COMMANDS[k]).forEach((c) => {
        const v = g.check(0x2F, FLAP_COMMANDS[k][c], 0x12);
        assert.ok(v.ok && v.cls === 'flap', k + ' ' + c);
    }));
    assert.deepStrictEqual(FLAP_COMMANDS.regulated.open, [0x61, 0x1E, 0x03, 0x03, 0x33]);
    assert.deepStrictEqual(FLAP_COMMANDS.regulated.close, [0x61, 0x1E, 0x03, 0x1C, 0xCD]);
    assert.deepStrictEqual(FLAP_COMMANDS.plain.open, [0x60, 0xFD, 0x03, 0x03, 0xE8]);
    assert.deepStrictEqual(FLAP_COMMANDS.plain.close, [0x60, 0xFD, 0x03, 0x23, 0x28]);
    assert.deepStrictEqual(FLAP_COMMANDS.mhd, { open: [0x02, 0x01], close: [0x02, 0x02], oem: [0x02, 0x00] });
});

test('gate: anything else stays parked-only or blocked', () => {
    const g = moving();
    assert.strictEqual(g.check(0x2F, [0x61, 0x1E, 0x03, 0x10, 0x00], 0x12).ok, false, 'another flap value');
    assert.strictEqual(g.check(0x2F, [0x60, 0xFD, 0x03, 0x03, 0xE8], 0x18).ok, false, 'another unit');
    assert.strictEqual(g.check(0x2F, [0x60, 0xFD, 0x03, 0x03, 0xE8]).ok, false, 'no target named');
    assert.strictEqual(g.check(0x2F, [0x40, 0x00, 0x03, 0x01], 0x12).ok, false, 'another DID');
    assert.strictEqual(g.check(0x2E, [0x61, 0x1E, 0x03, 0x03, 0x33], 0x12).ok, false, 'a write (2E)');
    assert.strictEqual(g.check(0x31, [0x01, 0x02, 0x03], 0x12).ok, false, 'a routine');
    [0x34, 0x35, 0x36, 0x37, 0x38, 0x3D].forEach((sid) => assert.strictEqual(g.check(sid, [0x02, 0x01], 0x12).ok, false));
    assert.strictEqual(g.check(0x22, [0x65, 0x1E], 0x12).ok, true, 'reads always');
    assert.strictEqual(isFlapCommand(0x12, 0x2F, [0x02, 0x03]), false, 'MHD 02 03 is not a flap command');
});

test('gate: the same file in every app', () => {
    const a = fs.readFileSync(path.join(APP, 'uds_guard.js'), 'utf8');
    ['mdev_quickstart', 'mdev_trackdash'].forEach((id) => assert.strictEqual(fs.readFileSync(path.join(__dirname, '..', 'apps', id, 'uds_guard.js'), 'utf8'), a, id));
});

// ---- discovery -----------------------------------------------------------------------------------
test('discovery: 22 651E answers -> regulated, position counts / 81.92', async () => {
    const l = fake((sid, d) => (sid === 0x22 && d[0] === 0x65 ? pos([0x65, 0x1E], 7373) : [0x7F, sid, 0x31]));
    const f = new Flap({ link: l, guard: moving(), log: quiet });
    await f.init();
    assert.strictEqual(f.state.kind, 'regulated');
    assert.ok(Math.abs(f.state.pct - 90) < 0.01, 'pct ' + f.state.pct);
    assert.deepStrictEqual(l.sent, ['22 65 1E']);
});

test('discovery: 651E refused hard -> 22 64FD -> plain, signed % x 100', async () => {
    const l = fake((sid, d) => (sid === 0x22 && d[0] === 0x64 ? pos([0x64, 0xFD], 1000) : [0x7F, sid, 0x31]));
    const f = new Flap({ link: l, guard: moving(), log: quiet });
    await f.init();
    assert.strictEqual(f.state.kind, 'plain');
    assert.strictEqual(f.state.pct, 10);
    assert.deepStrictEqual(l.sent, ['22 65 1E', '22 64 FD']);
});

test('discovery: both refused hard -> no electric flap', async () => {
    const l = fake((sid) => [0x7F, sid, 0x11]);
    const f = new Flap({ link: l, guard: moving(), log: quiet });
    await f.init();
    assert.strictEqual(f.state.kind, 'none');
});

test('discovery: a transient NRC (22) or no reply is not a verdict', async () => {
    let n = 0;
    const l = fake((sid) => (n++ === 0 ? [0x7F, sid, 0x22] : null));
    const f = new Flap({ link: l, guard: moving(), log: quiet });
    await f.init();
    assert.strictEqual(f.state.kind, null);
    assert.deepStrictEqual(l.sent, ['22 65 1E'], 'not on to 64FD after a transient');
    f.stop();
});

// ---- commands ------------------------------------------------------------------------------------
test('open on an untuned S58: MHD refused for good, then 2F 611E 03 0333; re-sent on the timer without MHD', async () => {
    const dme = new SimDme(), sent = [];
    const l = { available: true, on() {}, physical: (t, sid, d) => { sent.push(hx([sid].concat(d))); return dme.physical(t, sid, d); } };
    const f = new Flap({ link: l, guard: moving(), log: quiet, everyMs: () => 150 });
    await f.init();
    await f.set('open');
    assert.deepStrictEqual(sent.slice(1), ['2F 02 01', '2F 61 1E 03 03 33']);
    assert.strictEqual(f.state.mhd, false);
    assert.strictEqual(f.state.holding, 'regulated');
    assert.ok(f.state.nextAt > 0);
    await wait(400);
    const resent = sent.slice(3);
    assert.ok(resent.length >= 2 && resent.every((s) => s === '2F 61 1E 03 03 33'), 'held by re-sending: ' + resent.join(' | '));
    await f.set('oem');
    const n = sent.length;
    assert.strictEqual(sent[n - 1], '2F 61 1E 00', 'OEM once, to the path that held it');
    await wait(400);
    assert.strictEqual(sent.length, n, 'OEM is not re-sent');
    assert.strictEqual(f.state.nextAt, 0);
});

test('close uses the Close interval; the plain job gets 2F 60FD 03 2328', async () => {
    const l = fake((sid, d) => (sid === 0x22 ? (d[0] === 0x64 ? pos([0x64, 0xFD], 9000) : [0x7F, 0x22, 0x31]) : d[0] === 0x02 ? [0x7F, 0x2F, 0x11] : echo(sid, d)));
    const asked = [];
    const f = new Flap({ link: l, guard: moving(), log: quiet, everyMs: (m) => { asked.push(m); return 5000; } });
    await f.init();
    await f.set('close');
    assert.deepStrictEqual(l.sent.slice(-2), ['2F 02 02', '2F 60 FD 03 23 28']);
    assert.deepStrictEqual(asked, ['close']);
    f.stop();
});

test('a tuned DME (MHD accepts 6F 02 01): held by MHD, OEM = 2F 02 00', async () => {
    const l = fake((sid, d) => (sid === 0x22 ? pos([0x65, 0x1E], 7373) : [0x6F].concat(d)));
    const f = new Flap({ link: l, guard: moving(), log: quiet, everyMs: () => 5000 });
    await f.init();
    await f.set('open');
    assert.strictEqual(l.sent[l.sent.length - 1], '2F 02 01');
    assert.strictEqual(f.state.holding, 'mhd');
    await f.set('oem');
    assert.strictEqual(l.sent[l.sent.length - 1], '2F 02 00');
});

test('a transient refusal while holding retries soon; a hard BMW refusal stops holding', async () => {
    let mode = 'busy';
    const l = fake((sid, d) => (sid === 0x22 ? pos([0x65, 0x1E], 7373) : d[0] === 0x02 ? [0x7F, 0x2F, 0x31] : mode === 'busy' ? [0x7F, 0x2F, 0x21] : [0x7F, 0x2F, 0x31]));
    const f = new Flap({ link: l, guard: moving(), log: quiet, everyMs: () => 5000 });
    await f.init();
    await f.set('open');
    assert.ok(f.state.nextAt > 0 && f.state.nextAt - Date.now() <= 1000, 'retry within 1 s');
    assert.ok(/NRC 21/.test(f.state.last));
    mode = 'hard';
    await wait(1100);
    assert.strictEqual(f.state.nextAt, 0, 'no more re-sends after a hard refusal');
    assert.ok(/NRC 31/.test(f.state.last));
});

test('link down: nothing sent, the mode kept; back up: holding resumes', async () => {
    const l = fake((sid, d) => (sid === 0x22 ? pos([0x65, 0x1E], 7373) : d[0] === 0x02 ? [0x7F, 0x2F, 0x31] : echo(sid, d)));
    const f = new Flap({ link: l, guard: moving(), log: quiet, everyMs: () => 5000 });
    await f.init();
    await f.set('open');
    l.emit('available', false);
    assert.strictEqual(f.state.link, 'down');
    assert.strictEqual(f.state.nextAt, 0);
    const n = l.sent.length;
    await f._assert();
    assert.strictEqual(l.sent.length, n, 'nothing while down');
    l.emit('available', true);
    await wait(50);
    assert.strictEqual(l.sent[l.sent.length - 1], '2F 61 1E 03 03 33');
    assert.ok(f.state.nextAt > 0);
    f.stop();
});

test('Stop all: hands back once and stops', async () => {
    const l = fake((sid, d) => (sid === 0x22 ? pos([0x65, 0x1E], 7373) : d[0] === 0x02 ? [0x7F, 0x2F, 0x31] : echo(sid, d)));
    const f = new Flap({ link: l, guard: moving(), log: quiet, everyMs: () => 100 });
    await f.init();
    await f.set('close');
    await f.panic();
    const n = l.sent.length;
    assert.strictEqual(l.sent[n - 1], '2F 61 1E 00');
    assert.strictEqual(f.state.mode, 'oem');
    await wait(300);
    assert.strictEqual(l.sent.length, n);
});

test('only 0x22 and 0x2F ever leave', async () => {
    const dme = new SimDme(), f = new Flap({ link: dme, guard: moving(), log: quiet, everyMs: () => 50 });
    await f.init();
    await f.set('open'); await wait(150); await f.set('close'); await wait(150); await f.set('oem'); await f.readPosition();
    dme.log.forEach((r) => assert.ok(r[0] === 0x22 || r[0] === 0x2F, hx(r)));
    f.stop();
});

test('labels: <= 20 % OPEN, >= 80 % CLOSED', () => {
    assert.strictEqual(Flap.label(10), 'OPEN'); assert.strictEqual(Flap.label(90), 'CLOSED'); assert.strictEqual(Flap.label(50), 'between'); assert.strictEqual(Flap.label(null), null);
});

(async () => {
    let k = 0;
    for (const [name, fn] of tests) { await fn(); k++; console.log('ok   ' + name); }
    console.log('\n' + k + ' tests passed');
    process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
