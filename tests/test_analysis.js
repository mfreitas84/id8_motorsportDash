'use strict';
/**
 * Tests for Track Dash's Analysis page (1.0.14): analysis.js (laps lined up by distance, delta, sectors, the cursor),
 * the lap paths with time + channels and the kept reference paths (laps.js), the page drawing and its wiring.
 *   node tests/test_analysis.js
 * Positions are a made-up circle in the open sea (no real place).
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const APP = path.join(ROOT, 'apps', 'mdev_trackdash');
const Module = require('module'), resolve = Module._resolveFilename;   // the app's ./kit/ = kit/runtime
Module._resolveFilename = function (req, parent, ...rest) {
    if (req.indexOf('./kit/') === 0) req = path.join(ROOT, 'kit', 'runtime', req.slice(6));
    return resolve.call(this, req, parent, ...rest);
};
const ana = require(path.join(APP, 'analysis'));
const { LapTimer } = require(path.join(APP, 'laps'));

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('ok   ' + name); };
const quiet = { info() {}, warn() {}, error() {} };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ana-'));

// a made-up circle: 300 m radius around (40 N, 20 W)
const C0 = [40, -20], R = 300, MLAT = 111320, MLON = 111320 * Math.cos(C0[0] * Math.PI / 180);
const ll = (x, y) => [C0[0] + y / MLAT, C0[1] + x / MLON];
const LEN = 2 * Math.PI * R;

/** A lap round the circle (radius r), 10 Hz, at kmh(f) (f = 0..1 of the lap); full 1.0.14 points unless old. */
function lap(kmhOf, r, old) {
    const pts = [];
    let s = 0, t = 0;
    while (s < LEN) {
        const f = s / LEN, kmh = kmhOf(f), a = s / R, p = ll((r || R) * Math.cos(a), (r || R) * Math.sin(a));
        const q = [p[0], p[1], kmh, 1, 0.8, 0.1, 50 + 10 * f];
        if (!old) q.push(Math.round(t), Math.round(100 * f), f > 0.5 ? 40 : 0, -30, 6000 + kmh, 4, 0.8, 30, 110, 95);
        pts.push(q);
        s += kmh / 3.6 * 0.1; t += 100;
    }
    return { ms: Math.round(t), pts };
}

test('graphList / toggleGraph: known keys, no limit (1.0.16), never empty', () => {
    assert.deepStrictEqual(ana.graphList(''), ['speed', 'delta', 'thr', 'brk']);
    assert.deepStrictEqual(ana.graphList('rpm,bogus,rpm,gear'), ['rpm', 'gear']);
    assert.deepStrictEqual(ana.toggleGraph(['speed', 'delta', 'thr', 'brk'], 'rpm'), ['speed', 'delta', 'thr', 'brk', 'rpm']);   // added at the end
    const every = ana.CHANNELS.map((c) => c.key);
    assert.deepStrictEqual(ana.graphList(every.join(',')), every);
    ['g', 'yaw', 'gbox'].forEach((k) => assert.ok(every.indexOf(k) >= 0 && ana.IDX[k] >= 3, k));
    assert.deepStrictEqual(ana.toggleGraph(['speed', 'rpm'], 'speed'), ['rpm']);
    assert.deepStrictEqual(ana.toggleGraph(['rpm'], 'rpm'), ['rpm']);
});

test('prepare: distance axis, values resampled, delta grows where B is slower, sectors add up', () => {
    const A = lap(() => 120), B = lap((f) => (f < 0.5 ? 120 : 100));
    const P = ana.prepare(A, B);
    assert.ok(Math.abs(P.len - LEN) < 15, 'length ' + P.len);
    assert.strictEqual(P.n, Math.floor(P.len / ana.STEP_M) + 1);
    assert.ok(P.measured);
    const mid = Math.round(P.n * 0.4), late = P.n - 20;
    assert.ok(Math.abs(ana.at(P, 'A', 'speed', mid) - 120) < 0.01);
    assert.ok(Math.abs(ana.at(P, 'B', 'speed', late) - 100) < 0.01);
    assert.ok(Math.abs(ana.at(P, 'A', 'delta', mid)) < 0.15, 'equal first half: ' + ana.at(P, 'A', 'delta', mid));
    const dEnd = ana.at(P, 'A', 'delta', late);
    assert.ok(dEnd < -5, 'A ahead by the end: ' + dEnd);
    assert.ok(Math.abs(dEnd * 1000 - (A.ms - B.ms)) < 1200, dEnd + ' vs ' + (A.ms - B.ms));
    // sectors: three of each lap, adding up to the lap times
    const sum = (a) => a.reduce((x, y) => x + y, 0);
    assert.ok(Math.abs(sum(P.sectors.A) - A.ms) < 1);
    assert.ok(Math.abs(sum(P.sectors.B) - B.ms) < 1);
    assert.ok(Math.abs(P.sectors.A[0] - P.sectors.B[0]) < 200, 'S1 equal');
    assert.ok(P.sectors.B[2] > P.sectors.A[2] + 1000, 'S3 slower for B');
    assert.ok(P.has.thr && P.has.gear && P.has.delta);
    assert.deepStrictEqual([P.range.thr.lo, P.range.thr.hi], [0, 100]);
    assert.ok(P.range.delta.lo < 0 && P.range.delta.hi === -P.range.delta.lo, 'delta range around 0');
    // gear held, not blended
    assert.strictEqual(ana.at(P, 'A', 'gear', mid), 4);
    // no B: no delta
    const S = ana.prepare(A, null);
    assert.strictEqual(S.B, null); assert.strictEqual(S.delta, null); assert.ok(!S.has.delta);
    assert.strictEqual(ana.prepare({ ms: 1, pts: [] }, null), null);
});

test('onPath: B on another line (5 m wider) lines up by distance; B starting before the line is not put at the end', () => {
    const A = lap(() => 120), B = lap(() => 120, R + 5);
    // B's first point a few metres BEFORE A's start (the line): it must map to A's start, not its end
    const pre = ll((R + 5) * Math.cos(-0.01), (R + 5) * Math.sin(-0.01));
    B.pts.unshift([pre[0], pre[1], 120, 1, 0.8, 0.1, 50, -100, 0, 0, 0, 6000, 4, 0.8, 30, 110, 95]);
    const P = ana.prepare(A, B);
    assert.ok(P.B.t[5] !== null && P.B.t[5] < 2000, 'B at the start: ' + P.B.t[5]);
    const covered = P.B.t.filter((x) => x !== null).length / P.n;
    assert.ok(covered > 0.97, 'covered ' + covered);
    // far off (200 m): nothing
    const far = lap(() => 120, R + 200);
    assert.strictEqual(ana.prepare(A, far).B, null);
});

test('older paths (before 1.0.14): times from distance / speed, scaled to the lap time; no pedals', () => {
    const A = lap((f) => 80 + 80 * f, R, true), B = lap(() => 110, R, true);
    const P = ana.prepare(A, B);
    assert.strictEqual(P.measured, false);
    assert.ok(!P.has.thr && !P.has.rpm && P.has.speed && P.has.glat && P.has.alt && P.has.delta);
    const sum = P.sectors.A.reduce((x, y) => x + y, 0);
    assert.ok(Math.abs(sum - A.ms) < 1);
    assert.ok(Math.abs(P.A.t[P.n - 1] - A.ms) < 300, P.A.t[P.n - 1] + ' vs ' + A.ms);
});

test('Cursor: drag moves the line, double tap zooms 2x there (8x then back), + / - / Fit, edge pans', () => {
    const c = new ana.Cursor(), rect = { x: 100, y: 50, w: 1000, h: 400 };
    c.reset(2000);
    assert.deepStrictEqual(c.win, [0, 2000]);
    assert.strictEqual(c.touch(1, 50, 100, 0, rect), false, 'outside');
    assert.strictEqual(c.touch(1, 600, 100, 0, rect, [{ x: 550, y: 60, w: 100, h: 60 }]), false, 'on a button');
    assert.strictEqual(c.touch(1, 600, 200, 0, rect), true);
    assert.strictEqual(c.s, 1000);
    c.touch(2, 850, 200, 20); c.touch(3, 850, 200, 40);
    assert.strictEqual(c.s, 1500);
    // double tap at 1500 m
    c.touch(1, 850, 200, 1000, rect); c.touch(3, 850, 200, 1050);
    c.touch(1, 850, 200, 1200, rect); assert.strictEqual(c.touch(3, 850, 200, 1250), 'double');
    assert.strictEqual(c.z, 2); assert.deepStrictEqual(c.win, [1000, 2000]);   // centred on 1500, clamped to the lap's end
    c.zoomIn(); c.zoomIn(); assert.strictEqual(c.z, 8);
    const w = c.win; assert.ok(w[0] <= c.s && w[1] >= c.s && Math.abs(w[1] - w[0] - 250) < 1e-6);
    c.touch(1, 600, 200, 3000, rect); c.touch(3, 600, 200, 3050); c.touch(1, 600, 200, 3200, rect);
    assert.strictEqual(c.touch(3, 600, 200, 3250), 'double'); assert.strictEqual(c.z, 1, '8x: a double tap = whole lap');
    c.setS(1000); c.zoomIn(); const before = c.win[0];
    c.touch(1, 1090, 200, 5000, rect); c.touch(2, 1095, 200, 5010); c.touch(2, 1098, 200, 5020); c.touch(3, 1098, 200, 5030);
    assert.ok(c.win[0] > before, 'dragged to the right edge: the shown part moves on');
    c.zoomOut(); c.fit(); assert.strictEqual(c.z, 1);
});

test('LapTimer: lap paths keep time + channels; laps.json keeps 7 values; best ever path kept for good', () => {
    const dir = tmp();
    const TRACK = { id: 'test_ring', name: 'Test ring', type: 'circuit', min_lap_s: 20, start_finish: { a: ll(R - 12, 0), b: ll(R + 12, 0) } };
    let drv = 'Driver 1';
    const lt = new LapTimer(dir, quiet, { driver: () => drv });
    lt.setTrack(TRACK);
    let ts = 1e12;
    const go = (laps, v) => {
        const n = Math.round(laps * LEN / v * 10) + 30;
        for (let i = 0; i < n; i++) {
            const a = -0.05 + (i * 0.1 * v) / R, p = ll(R * Math.cos(a), R * Math.sin(a));
            lt.feed(ts, p[0], p[1], 'usb');
            lt.sample(p[0], p[1], v * 3.6, 1, 0.9, 0, 55, ts, { thr: 80, brk: 0, steer: -20, rpm: 6100, gear: 4, boost: 0.9, iat: 31, oil: 105, cool: 92, gbox: 88, yaw: -12.5 });
            ts += 100;
        }
    };
    go(2.2, 50);                                  // a timed lap (run 1 lap 1)
    const L1 = lt.data.session.laps[0];
    const T = lt.lapTrace(L1.run, L1.lap);
    assert.strictEqual(T.pts[0].length, 19);
    assert.deepStrictEqual(T.pts[5].slice(8), [80, 0, -20, 6100, 4, 0.9, 31, 105, 92, 88, -12.5]);   // 1.0.16: gearbox oil, yaw
    assert.ok(T.pts[0][7] >= 0 && T.pts[0][7] < 150 && T.pts[10][7] - T.pts[0][7] === 1000, 'ms since the lap start');
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'laps.json'), 'utf8'));
    assert.strictEqual(saved.session.traces.test_ring.pts[0].length, 7, 'laps.json: position, speed, G, height only');
    // best ever: its whole path in laps/refs/, listed by refsOf
    const refs = lt.refsOf('test_ring');
    assert.strictEqual(refs.length, 1);
    assert.strictEqual(refs[0].key, 'ref:all');
    const file = path.join(dir, 'laps', 'refs', refs[0].trace);
    assert.ok(fs.existsSync(file));
    assert.strictEqual(lt.refTrace(refs[0].trace).pts[0].length, 19);
    // a faster lap by another driver: the track best moves, Driver 1's best stays (two paths), none deleted in use
    drv = 'Driver 2';
    go(1.2, 55);
    const r2 = lt.refsOf('test_ring');
    assert.deepStrictEqual(r2.map((r) => r.key), ['ref:all', 'ref:Driver 1']);
    assert.ok(fs.existsSync(file), "Driver 1's best still in use");
    // Driver 1 faster still: the track best AND Driver 1's best = that lap; the two old paths go
    drv = 'Driver 1';
    go(1.2, 60);
    const r3 = lt.refsOf('test_ring');
    assert.strictEqual(r3.length, 2, r3.map((r) => r.key).join());     // ref:all + Driver 2's (Driver 1 = the same lap as all)
    assert.ok(!fs.existsSync(file), 'the old path deleted');
    assert.strictEqual(fs.readdirSync(path.join(dir, 'laps', 'refs')).length, 2);
    // Clear session: lap paths go, reference paths stay
    lt.clearSession();
    assert.strictEqual(fs.readdirSync(path.join(dir, 'laps', 'traces')).length, 0);
    assert.strictEqual(fs.readdirSync(path.join(dir, 'laps', 'refs')).length, 2);
    assert.strictEqual(new LapTimer(dir, quiet).refsOf('test_ring').length, 2);
    // demo (no dir): in memory
    const m = new LapTimer(null, quiet); m.setTrack(TRACK);
    for (let i = 0; i < 520; i++) { const a = -0.05 + (i * 0.1 * 50) / R, p = ll(R * Math.cos(a), R * Math.sin(a)); m.feed(2e12 + i * 100, p[0], p[1], 'usb'); m.sample(p[0], p[1], 180, 1, 0.9, 0, null, 2e12 + i * 100, {}); }
    const mr = m.refsOf('test_ring');
    assert.strictEqual(mr.length, 1); assert.ok(m.refTrace(mr[0].trace).pts.length > 300);
});

test('draw.analysis: compare, no B, no lap, pickers; the drag area', () => {
    const K = (m) => require(path.join(ROOT, 'kit/runtime', m));
    const rec = K('record'), themes = K('themes');
    const t = (themes.theme || themes.default.theme)('m_tricolour');
    const draw = require(path.join(APP, 'draw'));
    const run = (v) => { const r = new rec.Recorder(1600, 520); r.own = true; const out = []; const tx = r.text.bind(r); r.text = (s, ...a) => { out.push(String(s)); return tx(s, ...a); };
        draw.analysis(r, t, v, new Proxy({}, { get: () => () => {} })); return out; };
    const A = lap(() => 120), B = lap((f) => (f < 0.5 ? 120 : 100));
    const P = ana.prepare(A, B), cur = new ana.Cursor(); cur.reset(P.len); cur.setS(P.len * 0.8);
    const lapA = { run: 2, lap: 3, ms: A.ms, driver: 'Driver 1' };
    const base = { A: lapA, B: { key: 'lap:1.1', label: 'R1 L1  1:20.00', ms: B.ms }, P, cur, graphs: ['speed', 'delta', 'thr', 'brk'], pick: null,
        choicesA: [{ key: 'lap:2.3', label: 'R2 L3', run: 2, lap: 3 }], choicesB: [{ key: 'none', label: 'None' }, { key: 'lap:1.1', label: 'R1 L1  1:20.00', run: 1, lap: 1 }], aKey: 'lap:2.3', bKey: 'lap:1.1' };
    const v = Object.assign({}, base), out = run(v);
    ['Speed  km/h', 'Delta  s', 'THIRDS', 'S1', 'S3', '120 km/h', '100 km/h'].forEach((s) => assert.ok(out.indexOf(s) >= 0, s + ' in ' + out.join('|')));
    assert.ok(out.some((s) => /^at [\d.]+ km$/.test(s)), 'distance at the line');
    assert.ok(out.some((s) => /^-\d+\.\d\d s$/.test(s)), 'delta at the line, A ahead');
    assert.ok(v.graphRect && v.graphRect.w > 800, 'drag area');
    const single = run(Object.assign({}, base, { B: null, P: ana.prepare(A, null), bKey: 'none' }));
    assert.ok(single.indexOf('Pick lap B to compare') >= 0);
    const old = run(Object.assign({}, base, { P: ana.prepare({ ms: A.ms, pts: A.pts.map((p) => p.slice(0, 7)) }, null), B: null }));
    assert.ok(old.indexOf('Not recorded in this lap') >= 0 && old.indexOf('Times from speed (lap before 1.0.14)') >= 0);
    const vn = Object.assign({}, base, { A: null, P: null });
    assert.ok(run(vn).indexOf('No lap to analyse yet') >= 0); assert.strictEqual(vn.graphRect, null);
    assert.ok(run(Object.assign({}, base, { P: null })).indexOf('No path recorded for this lap') >= 0);
    assert.ok(run(Object.assign({}, base, { pick: 'B' })).indexOf('Lap B: compare with (laps on the same track)') >= 0);
    assert.ok(run(Object.assign({}, base, { pick: 'graphs' })).some((s) => /^Graphs shown/.test(s)));
});

test('own sector splits (1.0.15): on lap A, ordered, ends / close ones left out, far ones missed; sectors add up', () => {
    const A = lap(() => 120), B = lap((f) => (f < 0.5 ? 120 : 100));
    const at = (f) => ll(R * Math.cos(f * 2 * Math.PI), R * Math.sin(f * 2 * Math.PI));
    // given out of order, one 5 m from another (dropped), one at the very start (dropped), one 300 m off (missed)
    const splits = [at(0.75), at(0.25), at(0.252), at(0.001), ll(R + 300, 0), at(0.5)];
    const P = ana.prepare(A, B, { splits });
    assert.ok(P.sectors.custom);
    assert.strictEqual(P.sectors.missed, 1);
    assert.strictEqual(P.sectors.A.length, 4);
    assert.deepStrictEqual(P.sectors.splitK, [1, 5, 0], 'ordered along the lap: which split each is');
    P.sectors.splitI.forEach((i, j) => assert.ok(Math.abs(i * ana.STEP_M / P.len - [0.25, 0.5, 0.75][j]) < 0.01));
    const sum = (a) => a.reduce((x, y) => x + y, 0);
    assert.ok(Math.abs(sum(P.sectors.A) - A.ms) < 1 && Math.abs(sum(P.sectors.B) - B.ms) < 1);
    assert.ok(Math.abs(P.sectors.A[1] - P.sectors.B[1]) < 200 && P.sectors.B[3] > P.sectors.A[3] + 1000);
    // none on the path: thirds
    const T = ana.prepare(A, B, { splits: [ll(R + 300, 0)] });
    assert.ok(!T.sectors.custom && T.sectors.A.length === 3);
});

test('mini map: nearestStep near the last point first, else anywhere; the line follows a map drag', () => {
    // a hairpin: out along y = 0, back along y = 10 px (two stretches 10 px apart)
    const pts = [];
    for (let i = 0; i < 400; i++) pts.push([i, 0]);
    for (let i = 399; i >= 0; i--) pts.push([i, 10]);
    assert.strictEqual(ana.nearestStep(pts, 100, 4, null), 100, 'anywhere: the nearest');
    assert.strictEqual(ana.nearestStep(pts, 100, 6, 690, 40), 699, 'near the last point: stays on the way back');
    assert.strictEqual(ana.nearestStep(pts, 100, 300, null, 40), null, 'too far');
    const c = new ana.Cursor(); c.reset(1598);
    const map = { rect: { x: 0, y: -5, w: 400, h: 20 }, pick: (x, y, near) => ana.nearestStep(pts, x, y, near, 40) };
    const graphs = { x: 500, y: 0, w: 1000, h: 400 };
    assert.strictEqual(c.touch(1, 50, 1, 0, graphs, [], map), true);
    assert.strictEqual(c.i, 50);
    c.touch(2, 120, 1, 10, graphs, [], map);
    assert.strictEqual(c.i, 120);
    c.touch(3, 120, 1, 20, graphs, [], map);
    // zoomed: a map pick outside the shown part brings it there
    c.zoomIn(); c.zoomIn(); c.zoomIn();
    c.touch(1, 300, 9, 100, graphs, [], map); c.touch(3, 300, 9, 110, graphs, [], map);
    const [s0, s1] = c.win;
    assert.ok(c.s >= s0 && c.s <= s1, c.s + ' in ' + s0 + '..' + s1);
});

test('TrackStore.setSectors: own track in place, a built-in gets the user copy', () => {
    const { TrackStore } = require(path.join(APP, 'tracks'));
    const dir = tmp();
    const bi = { id: 'bi', name: 'Built', detect: { lat: 40, lon: -20, radius_m: 900 }, line: [ll(R, 0), ll(0, R), ll(-R, 0)] };
    const st = new TrackStore(dir, quiet, { builtin: [bi] });
    assert.ok(st.setSectors('bi', [[40.0012345678, -20.1], ['x', 1]]));
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'tracks.json'), 'utf8'));
    const own = saved.tracks.find((t) => t.id === 'bi');
    assert.deepStrictEqual(own.sectors, [[40.001235, -20.1]]);
    assert.strictEqual(new TrackStore(dir, quiet, { builtin: [bi] }).get('bi').sectors.length, 1);
    assert.ok(st.setSectors('bi', []));
    assert.deepStrictEqual(st.get('bi').sectors, []);
    assert.strictEqual(st.setSectors('nope', []), false);
});

test('draw.analysis with own splits: SECTOR rows for each, map touch target', () => {
    const K = (m) => require(path.join(ROOT, 'kit/runtime', m));
    const rec = K('record'), themes = K('themes');
    const t = (themes.theme || themes.default.theme)('m_tricolour');
    const draw = require(path.join(APP, 'draw'));
    const A = lap(() => 120), B = lap((f) => (f < 0.5 ? 120 : 100));
    const at = (f) => ll(R * Math.cos(f * 2 * Math.PI), R * Math.sin(f * 2 * Math.PI));
    const P = ana.prepare(A, B, { splits: [0.2, 0.4, 0.6, 0.8].map(at) }), cur = new ana.Cursor(); cur.reset(P.len);
    const r = new rec.Recorder(1600, 520); r.own = true; const out = []; const tx = r.text.bind(r); r.text = (s, ...a) => { out.push(String(s)); return tx(s, ...a); };
    const v = { A: { run: 1, lap: 2, ms: A.ms }, B: { key: 'lap:1.1', label: 'R1 L1', ms: B.ms }, P, cur, graphs: ['speed', 'thr', 'brk', 'rpm'], pick: null,
        choicesA: [], choicesB: [], aKey: 'lap:1.2', bKey: 'lap:1.1', track: { id: 'x' } };
    draw.analysis(r, t, v, new Proxy({}, { get: () => () => {} }));
    ['SECTOR', 'S1', 'S5', 'SPLIT HERE', 'REMOVE SPLIT'].forEach((s) => assert.ok(out.indexOf(s) >= 0, s + ': ' + out.join('|')));
    assert.ok(v.mapTouch && v.mapTouch.rect.w > 300 && typeof v.mapTouch.pick === 'function');
    assert.ok(out.indexOf('RPM') < 0 || out.lastIndexOf('RPM') > out.indexOf('S5'), 'with 5 sectors fewer value rows fit');
});

test('graphs past 4 scroll (1.0.16): 4 shown, scrolled by the page scroll, the line and zoom area unchanged', () => {
    const K = (m) => require(path.join(ROOT, 'kit/runtime', m));
    const rec = K('record'), themes = K('themes');
    const t = (themes.theme || themes.default.theme)('m_tricolour');
    const draw = require(path.join(APP, 'draw'));
    const A = lap(() => 120), B = lap((f) => (f < 0.5 ? 120 : 100));
    const P = ana.prepare(A, B), cur = new ana.Cursor(); cur.reset(P.len);
    const graphs = ['speed', 'delta', 'thr', 'brk', 'rpm', 'gear', 'oil'];
    const run = (extra) => {
        const r = new rec.Recorder(1600, 520); r.own = true; const out = []; const tx = r.text.bind(r); r.text = (s, ...a) => { out.push(String(s)); return tx(s, ...a); };
        const v = Object.assign({ A: { run: 1, lap: 2, ms: A.ms }, B: { key: 'lap:1.1', label: 'B', ms: B.ms }, P, cur, graphs, pick: null, choicesA: [], choicesB: [] }, extra);
        draw.analysis(r, t, v, new Proxy({}, { get: () => () => {} }));
        return { v, out, scroll: r.scroll };
    };
    const a = run({});
    assert.strictEqual(a.v.graphFirst, 0);
    assert.ok(a.out.indexOf('1-4 of 7') >= 0, a.out.join('|'));
    assert.ok(a.out.indexOf('Speed  km/h') >= 0 && a.out.indexOf('Oil  C') < 0, 'only the first 4');
    assert.ok(a.v.graphMaxPx > 0 && a.scroll && a.scroll.bar, 'kit page scroll + bar');
    const row = a.v.graphMaxPx / 3;
    const b = run({ graphScroll: row * 1.2 });
    assert.strictEqual(b.v.graphFirst, 1);
    assert.ok(b.out.indexOf('2-5 of 7') >= 0 && b.out.indexOf('Brake  %') >= 0 && b.out.indexOf('Speed  km/h') < 0);
    const c = run({ graphScroll: 1e9 });
    assert.strictEqual(c.v.graphFirst, 3);
    assert.ok(c.out.indexOf('Oil  C') >= 0);
    // the drag area (line, double tap zoom) is the same height whatever is scrolled
    assert.deepStrictEqual(a.v.graphRect, c.v.graphRect);
    assert.ok(a.v.graphRect.w > 800);
    // 4 or fewer: no scroll
    const d = run({ graphs: ['speed', 'delta'] });
    assert.ok(!d.scroll && d.v.graphMaxPx === 0);
    // a picker open: no page scroll under it
    assert.ok(!run({ pick: 'graphs' }).scroll);
    // the Cursor still drags and zooms over the area
    const R0 = a.v.graphRect, C = new ana.Cursor(); C.reset(P.len);
    C.touch(1, R0.x + 10, R0.y + 20, 0, R0, []); C.touch(2, R0.x + R0.w / 2, R0.y + 300, 50, R0, []); C.touch(3, R0.x + R0.w / 2, R0.y + 300, 100, R0, []);
    assert.ok(Math.abs(C.s - P.len / 2) < P.len * 0.02, 'line follows the drag at any height');
});

test('sector splits on the maps (1.0.16): Tracks 2D, Laps layout 2D, both 3D views', () => {
    const K = (m) => require(path.join(ROOT, 'kit/runtime', m));
    const rec = K('record'), themes = K('themes');
    const t = (themes.theme || themes.default.theme)('m_tricolour');
    const src = fs.readFileSync(path.join(APP, 'draw.js'), 'utf8'), v3 = fs.readFileSync(path.join(APP, 'view3d.js'), 'utf8'), mj = fs.readFileSync(path.join(APP, 'main.js'), 'utf8');
    assert.ok(/const splits = Array\.isArray\(m\.track\.sectors\)/.test(src), 'drawMap (Tracks page + Dash, 1.0.17)');
    assert.ok(/dot: dot \? E\.dotBin\(dot\) : null, splits: E\.splitBins/.test(src), 'Dash 3D');
    assert.ok(/splitSegs\(tr, xy, pl, map/.test(src), 'Laps layout 2D');
    assert.ok(/splits: o\.splits/.test(src) && /splits: E\.splitBins, split: SPLIT_COL/.test(src), '3D: Tracks box3d + Laps layout3d');
    assert.ok(/o\.splits \|\| \[\]/.test(v3), 'view3d draws them');
    assert.ok(/splitBins: splitBins\(E, tr\)/.test(mj) && /splitBins: tr3 \? splitBins\(E, tr3\)/.test(mj));
    // view3d: a line per split bin
    const view3d = require(path.join(APP, 'view3d'));
    const bins = []; for (let i = 0; i < 60; i++) { const a = i / 60 * 2 * Math.PI; bins.push([300 * Math.cos(a), 300 * Math.sin(a)]); }
    let dots = [];
    const count = (splits, h) => { const r = new rec.Recorder(1600, 520); let n = 0; dots = []; const pl = r.polyline.bind(r), ci = r.circle.bind(r);
        r.polyline = (pts, w, c) => { if (c === '#b48cff') { n += 100; assert.ok(Math.abs(pts[0][0] - pts[1][0]) < 1e-9 && Math.abs(pts[0][1] - pts[1][1] - view3d.SPLIT_POST) < 1e-9, 'straight up from the line'); } return pl(pts, w, c); };
        r.circle = (x, y, rr, c) => { if (c === '#b48cff') { n++; dots.push([x, y]); } return ci(x, y, rr, c); };
        view3d.render(r, t, { x: 0, y: 0, w: 600, h: 400 }, { bins, h: null, closed: true, colours: bins.map(() => '#ffffff'), yaw: -35, pitch: 32, sf: 0, splits, split: '#b48cff', accent: t.accent, text: '#e8ecf2', bg: '#000000' }); return n; };
    assert.strictEqual(count([]), 0);
    assert.strictEqual(count([15, null, 40]), 202, 'a post + a dot for each located split');
    // on the ribbon at its height: a hill at the split's bin lifts the dot (screen y smaller) against a flat track
    const hills = bins.map((_, i) => (i === 15 ? 60 : 0));
    const count2 = (splits) => { const r = new rec.Recorder(1600, 520); dots = []; const ci = r.circle.bind(r);
        r.circle = (x, y, rr, c) => { if (c === '#b48cff') dots.push([x, y]); return ci(x, y, rr, c); };
        view3d.render(r, t, { x: 0, y: 0, w: 600, h: 400 }, { bins, h: hills, closed: true, colours: bins.map(() => '#ffffff'), yaw: -35, pitch: 32, sf: 0, splits, split: '#b48cff', accent: t.accent, text: '#e8ecf2', bg: '#000000' }); };
    count2([15]); const hillY = dots[0][1];
    count2([16]); const nextY = dots[0][1];
    assert.ok(hillY < nextY - 5, 'the dot sits on the raised ribbon: ' + hillY + ' vs ' + nextY);
    // Tracks page 2D: drawMap with the track's splits draws violet lines (in its cached layer)
    const draw = require(path.join(APP, 'draw'));
    const geoM = require(path.join(APP, 'geo'));
    const line = []; for (let i = 0; i < 80; i++) { const a = i / 80 * 2 * Math.PI; line.push(ll(R * Math.cos(a), R * Math.sin(a))); }
    const at = (f) => ll(R * Math.cos(f * 2 * Math.PI), R * Math.sin(f * 2 * Math.PI));
    const tr = { id: 'mk_split_test', name: 'Test ring', line, sectors: [at(0.25), at(0.6), ll(R + 500, 0)] };
    const pl = geoM.plane(line[0]), xy = line.map((p) => pl.xy(p));
    const segs = draw.splitSegs(tr, xy, pl, (p) => [p[0], -p[1]], 12);
    assert.strictEqual(segs.length, 2, 'the one 500 m off is not drawn');
    segs.forEach((g) => assert.ok(Math.abs(Math.hypot(g[1][0] - g[0][0], g[1][1] - g[0][1]) - 24) < 0.01));
    // across the line: at 0.25 of the ring (top) the line runs east-west, so the split is north-south
    assert.ok(Math.abs(segs[0][0][0] - segs[0][1][0]) < 3);
});

test('Laps page Sectors view (1.0.18): fastest per sector per track (purple), differences, best sectors together', () => {
    const draw = require(path.join(APP, 'draw'));
    const L = (run, lap, ms, track) => ({ run, lap, ms, track: track || 'est', name: 'Est', best: false, diff: 0 });
    const laps = [L(1, 1, 90000), L(1, 2, 89000), L(1, 3, 91000), L(2, 1, 60000, 'jar'), L(2, 2, 61000, 'jar')];
    const secs = new Map([[laps[0], { ms: [30000, 29000, 31000], custom: false }], [laps[1], { ms: [29500, 29800, 29700], custom: false }],
        [laps[2], null], [laps[3], { ms: [20000, 20000, 10000, 10000], custom: true }], [laps[4], undefined]]);
    const T = draw.sectorTable(laps, (l) => secs.get(l));
    assert.strictEqual(T.n, 4);
    assert.deepStrictEqual(T.best['est|3t'], [29500, 29000, 29700]);
    assert.deepStrictEqual(T.best['jar|4c'], [20000, 20000, 10000, 10000]);
    assert.strictEqual(T.ideal('est').ms, 88200);
    assert.ok(T.ideal('est').ms < 89000, 'better than the best lap');
    assert.strictEqual(T.ideal('jar').custom, true);
    assert.strictEqual(T.rows.get(laps[2]), null); assert.strictEqual(T.rows.get(laps[4]), undefined);
    // drawn: purple FASTEST, differences, the toggle button, the foot line
    const K = (m) => require(path.join(ROOT, 'kit/runtime', m));
    const rec = K('record'), themes = K('themes'), t = (themes.theme || themes.default.theme)('m_tricolour');
    const r = new rec.Recorder(1600, 520); r.own = true; const out = []; const tx = r.text.bind(r);
    r.text = (s2, x, y, size, c, o) => { out.push([String(s2), c]); return tx(s2, x, y, size, c, o); };
    const session = { id: 's', started: '2026-12-12T10:00:00Z', runs: 2, count: 5, laps, tracks: [] };
    const v = { session, sectorView: true, sectorsOf: (l) => secs.get(l), sel: laps[0] };
    draw.laps(r, t, v, new Proxy({}, { get: () => () => {} }));
    const has = (s2, c) => out.some((o) => o[0] === s2 && (!c || o[1] === c));
    assert.ok(has('S4') && has('FASTEST', '#c45cff') && has('29.00', '#c45cff') && has('+0.50') && has('No path recorded for this lap') && has('...'), out.map((o) => o[0]).join('|'));
    assert.ok(has('Best sectors together: 1:28.20  (Est)  thirds', '#c45cff'));
    const r2 = new rec.Recorder(1600, 520); r2.own = true; const out2 = []; const tx2 = r2.text.bind(r2); r2.text = (s2, ...a) => { out2.push(String(s2)); return tx2(s2, ...a); };
    draw.laps(r2, t, { session, sel: laps[0] }, new Proxy({}, { get: () => () => {} }));
    assert.ok(out2.indexOf('TOP KM/H') >= 0 && out2.indexOf('S1') < 0, 'the normal table without it');
    const mj = fs.readFileSync(path.join(APP, 'main.js'), 'utf8');
    assert.ok(/lapSectors: \(\) => \{ lapSecView = !lapSecView/.test(mj) && /sectorsOf: \(l\) => lapSectors\(timer, l, budget, dm\)/.test(mj));
    assert.ok(/ana\.prepare\(\{ ms: l\.ms, pts: T\.pts \}, null, \{ splits \}\)/.test(mj), 'same sectors as the Analysis page');
});

test('3D start / finish (1.0.18): a post from the track line, not the ground', () => {
    const K = (m) => require(path.join(ROOT, 'kit/runtime', m));
    const rec = K('record'), themes = K('themes'), t = (themes.theme || themes.default.theme)('m_tricolour');
    const view3d = require(path.join(APP, 'view3d'));
    const bins = []; for (let i = 0; i < 60; i++) { const a = i / 60 * 2 * Math.PI; bins.push([300 * Math.cos(a), 300 * Math.sin(a)]); }
    const r = new rec.Recorder(1600, 520); const posts = []; const pl = r.polyline.bind(r);
    r.polyline = (pts, w, c) => { if (c === '#00ff00') posts.push(pts); return pl(pts, w, c); };
    view3d.render(r, t, { x: 0, y: 0, w: 600, h: 400 }, { bins, h: bins.map((_, i) => (i < 5 ? 40 : 0)), closed: true, colours: bins.map(() => '#ffffff'), yaw: -35, pitch: 32, sf: 0, accent: '#00ff00', text: '#e8ecf2', bg: '#000000' });
    assert.strictEqual(posts.length, 1);
    const [a, b] = posts[0];
    assert.ok(a[0] === b[0] && Math.abs(a[1] - b[1] - view3d.SF_POST) < 1e-9, 'straight up ' + view3d.SF_POST + ' px from the line');
});

test('main.js / draw.js / app.json wiring', () => {
    const main = fs.readFileSync(path.join(APP, 'main.js'), 'utf8'), draw = fs.readFileSync(path.join(APP, 'draw.js'), 'utf8');
    assert.ok(/const PAGES = \['Dash', 'Laps', 'Analysis', 'Tracks', 'Stats'\];/.test(main));
    assert.ok(/P_ANALYSIS = 2, P_TRACKS = 3, P_STATS = 4/.test(main));
    assert.ok(/else if \(page === P_ANALYSIS\) drawAnalysis\(cv, t, timer, dm\);/.test(main));
    assert.ok(/timer\.sample\(ll\[0\], ll\[1\], d\.speed, gTot, d\.gLat, d\.gLong, null, now, ch\)/.test(main), 'car GPS: time on this clock');
    assert.ok(/if \(page !== P_ANALYSIS \|\| anaPick \|\| lapPop \|\| al \|\| agent\.stopped\) \{ anaRect = null; anaMap = null; \}/.test(main));
    assert.ok(/z\.touch\(1, x, y, now, rectOf\(z\), skipOf\(z\), z === anaCur \? anaMap : null\)/.test(main), 'map touches routed');
    assert.ok(/ana\.prepare\(\{ ms: A\.ms, pts: TA\.pts \}, TB \? \{ ms: TB\.ms, pts: TB\.pts \} : null, \{ splits \}\)/.test(main), "the track's splits used");
    assert.ok(/'Analyse', \(\) => act\.analyse\(v\.sel\.run, v\.sel\.lap\)/.test(draw), 'Laps page: Analyse button');
    const spec = JSON.parse(fs.readFileSync(path.join(APP, 'app.json'), 'utf8'));
    const s = spec.settings.find((x) => x.key === 'anaGraphs');
    assert.ok(s && s.hidden && s.default === 'speed,delta,thr,brk');
});

console.log(passed + ' passed');
