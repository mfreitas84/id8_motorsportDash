'use strict';
/**
 * Tests for the Performance app's timing (apps/mdev_perf/perf.js):   node tests/test_perf.js
 * Synthetic runs with known answers (constant acceleration), sampled at 10 Hz like a GPS.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const APP = path.join(ROOT, 'apps', 'mdev_perf');
const { PerfMeter, History, analyse, splits, dragTimes, RANGES, SUM_COLS, rollStart, maxAccelG } = require(path.join(APP, 'perf'));
const { Demo } = require(path.join(APP, 'demo'));

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('ok   ' + name); };
const quiet = { info() {}, warn() {}, error() {} };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'perf-'));

/**
 * Drives the meter: stands `stand` s, then accelerates at `a` m/s2 from `t0` s (offset inside a 100 ms step: the
 * start falls between samples, as in a car) up to vmax km/h, then brakes. alt rises `slope` % of the distance.
 */
function drive(m, o) {
    const a = o.a, vmax = o.vmax, t0 = o.t0, slope = o.slope || 0, v0 = (o.v0 || 0) / 3.6;
    const ev = [];
    const tEnd = (vmax / 3.6 - v0) / a;
    for (let k = 0; k < 4000; k++) {
        const t = k * 0.1;
        let v, d;
        if (t < t0) { v = v0; d = v0 * t; }
        else if (t < t0 + tEnd) { const s = t - t0; v = v0 + a * s; d = v0 * t0 + v0 * s + a * s * s / 2; }
        else { const s = t - t0 - tEnd; v = Math.max(0, vmax / 3.6 - 9 * s); d = 0; }
        const e = m.feed({ t: 1e12 + t * 1000, kmh: v * 3.6, alt: o.noAlt ? null : 100 + d * slope / 100, src: o.src || 'usb', hz: 10, sats: 12 });
        if (e) ev.push(e);
        if (e && e.type === 'run') break;
    }
    return ev;
}

test('standing 0-100 at a constant 10 m/s2: 2.778 s, to 0.01 s, with its distance', () => {
    const m = new PerfMeter();
    const ev = drive(m, { a: 10, vmax: 130, t0: 2.03 });
    const run = ev.find((e) => e.type === 'run').run;
    const x = run.ranges['0-100'];
    assert.ok(Math.abs(x.ms - 2778) <= 10, '0-100 ' + x.ms);
    assert.ok(Math.abs(x.m - 38.6) < 0.5, 'distance ' + x.m);                 // v^2 / 2a = 38.58 m
    assert.ok(run.standing && run.src === 'usb' && run.hz === 10 && run.sats === 12);
    assert.ok(!run.ranges['100-200']);
});

test('the start between two samples is found (extrapolated to 0 km/h)', () => {
    [2.0, 2.025, 2.05, 2.075].forEach((t0) => {
        const run = drive(new PerfMeter(), { a: 8, vmax: 110, t0 }).find((e) => e.type === 'run').run;
        assert.ok(Math.abs(run.ranges['0-100'].ms - 3472) <= 12, t0 + ': ' + run.ranges['0-100'].ms);
    });
});

test('all ranges of a long run; height and slope', () => {
    const run = drive(new PerfMeter(), { a: 5, vmax: 310, t0: 3, slope: 2 }).find((e) => e.type === 'run').run;
    const want = { '0-100': 5556, '100-200': 5556, '200-250': 2778, '200-300': 5556, '250-300': 2778 };
    Object.keys(want).forEach((k) => assert.ok(Math.abs(run.ranges[k].ms - want[k]) <= 12, k + ' ' + run.ranges[k].ms));
    Object.keys(want).forEach((k) => assert.ok(Math.abs(run.ranges[k].slope - 2) < 0.05, k + ' slope ' + run.ranges[k].slope));
    assert.ok(Math.abs(run.slope - 2) < 0.05 && run.heightM > 0);
    assert.ok(Math.abs(run.heightM - run.distM * 0.02) < 0.3);
    assert.ok(run.peak >= 309 && run.trace.length > 100);
    assert.strictEqual(run.trace[0][0] <= 0, true);                          // the trace starts at the run's start
});

test('a top speed held (limiter): the run ends after 3 s, its time / distance up to the top speed', () => {
    const m = new PerfMeter();
    let run = null;
    for (let k = 0; k < 600 && !run; k++) {
        const t = k * 0.1, v = t < 2 ? 0 : Math.min(150, (t - 2) * 36);    // 10 m/s2 to 150 km/h, then held
        const e = m.feed({ t: 2e12 + k * 100, kmh: v, alt: null, src: 'usb' });
        if (e && e.type === 'run') run = e.run;
    }
    assert.ok(run, 'run ended while still at 150');
    assert.ok(Math.abs(run.runMs - 4167) < 120, 'run ' + run.runMs);       // 150 / 36 s
    assert.ok(Math.abs(run.distM - 86.8) < 3, 'distance ' + run.distM);     // v^2 / 2a
});

test('rolling start: 100-200 timed, no 0-100', () => {
    const run = drive(new PerfMeter(), { a: 6, vmax: 210, t0: 5, v0: 60 }).find((e) => e.type === 'run').run;
    assert.ok(!run.standing && !run.ranges['0-100']);
    assert.ok(Math.abs(run.ranges['100-200'].ms - 4630) <= 12, run.ranges['100-200'].ms);
});

test('rolling start (1.0.2, owner): the run starts 10 km/h under a range low, not at any speed', () => {
    const go = (v0, vmax) => drive(new PerfMeter(), { a: 6, vmax, t0: 5.04, v0 });
    // from 63: the run (and its graph) starts at 90, not at 68; every range above comes with it
    const r1 = go(63, 310).find((e) => e.type === 'run').run;
    assert.ok(Math.abs(r1.trace[0][1] - 90) < 0.05, 'starts at ' + r1.trace[0][1]);
    assert.strictEqual(r1.trace[0][0], 0);
    ['100-200', '200-250', '200-300', '250-300'].forEach((k) => assert.ok(r1.ranges[k], k));
    assert.ok(Math.abs(r1.ranges['100-200'].ms - 4630) <= 12);
    // steady at 95 (already within 10 of 100): from 95
    const r2 = go(95, 210).find((e) => e.type === 'run').run;
    assert.ok(Math.abs(r2.trace[0][1] - 95) < 0.6, 'starts at ' + r2.trace[0][1]);
    // from 150: waits for 190 (200-x), not 155
    const r3 = go(150, 260).find((e) => e.type === 'run').run;
    assert.ok(Math.abs(r3.trace[0][1] - 190) < 0.05, 'starts at ' + r3.trace[0][1]);
    assert.ok(r3.ranges['200-250'] && !r3.ranges['100-200']);
    // 40 -> 85: never within 10 of a range low = no run, no start
    const e4 = go(40, 85);
    assert.ok(!e4.some((e) => e.type === 'start' || e.type === 'run'), JSON.stringify(e4));
    // rollStart itself
    const P = (kmh, t) => ({ t, kmh, alt: null });
    assert.strictEqual(rollStart([P(60, 0), P(70, 500)], 70), null);
    const st = rollStart([P(80, 0), P(85, 100), P(95, 200)], 95);
    assert.deepStrictEqual([st[0].kmh, st[0].t, st.length], [90, 150, 2]);
});

test('max acceleration over a range (1.0.3): constant 6 m/s2 = 0.61 g; only inside the range', () => {
    const run = drive(new PerfMeter(), { a: 6, vmax: 215, t0: 5.04, v0: 63 }).find((e) => e.type === 'run').run;
    assert.ok(Math.abs(maxAccelG(run, 100, 200) - 6 / 9.81) < 0.02, String(maxAccelG(run, 100, 200)));
    const tr = [[0, 90, 0], [100, 95, 0], [200, 100, 0], [300, 102, 0], [400, 104, 0], [500, 106, 0], [600, 108, 0], [700, 110, 0], [800, 140, 0], [900, 141, 0]];
    assert.ok(maxAccelG({ trace: tr }, 100, 110) < 2.5, 'the jump after 110 not counted at full');
    assert.strictEqual(maxAccelG({ trace: [] }, 100, 200), null);
});

test('rollout 1 ft takes the first 0.3048 m off 0-100', () => {
    const plain = drive(new PerfMeter(), { a: 10, vmax: 120, t0: 2 }).find((e) => e.type === 'run').run.ranges['0-100'].ms;
    const ro = drive(new PerfMeter({ rollout: () => true }), { a: 10, vmax: 120, t0: 2 }).find((e) => e.type === 'run').run;
    assert.ok(ro.rollout);
    assert.ok(Math.abs(plain - ro.ranges['0-100'].ms - 247) <= 12, 'rollout saves ' + (plain - ro.ranges['0-100'].ms));   // sqrt(2 x 0.3048 / 10)
});

test('10 km/h splits (0.1.8): only over the ranges timed; constant 10 m/s2 = 0.278 s a block; absolute at 100 = the 0-100', () => {
    const run = drive(new PerfMeter(), { a: 10, vmax: 135, t0: 2.03 }).find((e) => e.type === 'run').run;
    const sp = splits(run, 10);                                          // only 0-100 timed (peak 135): blocks to 100
    assert.strictEqual(sp.from, 0); assert.strictEqual(sp.to, 100);
    assert.deepStrictEqual(sp.rows.map((r) => r.v1), [10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
    sp.rows.forEach((r) => assert.ok(Math.abs(r.ms - 278) <= 12, r.v0 + '-' + r.v1 + ': ' + r.ms));
    assert.ok(Math.abs(sp.rows[9].totalMs - run.ranges['0-100'].ms) <= 2, sp.rows[9].totalMs + ' vs ' + run.ranges['0-100'].ms);
    // rollout: the absolute time at 100 is the 0-100 with rollout
    const ro = drive(new PerfMeter({ rollout: () => true }), { a: 10, vmax: 120, t0: 2 }).find((e) => e.type === 'run').run;
    assert.ok(Math.abs(splits(ro).rows.find((r) => r.v1 === 100).totalMs - ro.ranges['0-100'].ms) <= 2);
    // rolling from 63 to 215: only 100-200 timed -> blocks 100-110 .. 190-200, absolute at 200 = its 100-200
    for (const v0 of [63, 95]) {
        const rl = drive(new PerfMeter(), { a: 6, vmax: 215, t0: 5.04, v0 }).find((e) => e.type === 'run').run;
        const rs = splits(rl);
        assert.ok(!rl.ranges['0-100'] && rl.ranges['100-200']);
        assert.strictEqual(rs.from, 100); assert.strictEqual(rs.to, 200);
        assert.deepStrictEqual(rs.rows.map((r) => r.v0), [100, 110, 120, 130, 140, 150, 160, 170, 180, 190]);
        assert.ok(Math.abs(rs.rows[0].ms - 463) <= 12, rs.rows[0].ms);       // 10 km/h at 6 m/s2
        assert.ok(Math.abs(rs.rows[9].totalMs - rl.ranges['100-200'].ms) <= 2);
    }
    // a long standing run: 0-100 .. 250-300 -> blocks 0 .. 300
    const lg = drive(new PerfMeter(), { a: 7, vmax: 310, t0: 2.05 }).find((e) => e.type === 'run').run;
    const ls = splits(lg);
    assert.strictEqual(ls.rows.length, 30); assert.strictEqual(ls.to, 300);
    assert.ok(Math.abs(ls.rows.find((r) => r.v1 === 200).totalMs - ls.rows.find((r) => r.v1 === 100).totalMs - lg.ranges['100-200'].ms) <= 2);
    assert.deepStrictEqual(splits({ trace: [] }).rows, []);
});

test('range detail (0.1.8): blocks of one range, ABSOLUTE at its end = the range time; drag distances at 7 m/s2', () => {
    const lg = drive(new PerfMeter(), { a: 7, vmax: 310, t0: 2.05 }).find((e) => e.type === 'run').run;
    for (const r of RANGES) {
        const k = r[0] + '-' + r[1], sp = splits(lg, 10, r);
        assert.strictEqual(sp.rows.length, (r[1] - r[0]) / 10, k);
        assert.strictEqual(sp.rows[0].v0, r[0]);
        assert.strictEqual(sp.rows[sp.rows.length - 1].totalMs, lg.ranges[k].ms, k + ': ' + sp.rows[sp.rows.length - 1].totalMs + ' vs ' + lg.ranges[k].ms);
    }
    // drag: t = sqrt(2 d / a), v = a t (constant 7 m/s2); 1/2 mile is past where the run ended
    const dr = dragTimes(lg), by = (n) => dr.find((x) => x.name === n);
    assert.deepStrictEqual(dr.map((x) => x.name), ['60 ft', '330 ft', '1/8 mile', '1000 ft', '1/4 mile']);
    [['60 ft', 18.288], ['1/8 mile', 201.168], ['1/4 mile', 402.336]].forEach(([n, m]) => {
        const tt = Math.sqrt(2 * m / 7);
        assert.ok(Math.abs(by(n).ms - tt * 1000) <= 15, n + ': ' + by(n).ms + ' vs ' + Math.round(tt * 1000));
        assert.ok(Math.abs(by(n).kmh - 7 * tt * 3.6) <= 1.5, n + ' speed ' + by(n).kmh);
    });
    // rolling: no drag distances (no start line)
    assert.deepStrictEqual(dragTimes(drive(new PerfMeter(), { a: 6, vmax: 215, t0: 5.04, v0: 63 }).find((e) => e.type === 'run').run), []);
});

test('slope per range (0.1.8 check): a 0-300 run steep downhill only in 100-200 -> 100-200 invalid, the rest valid', () => {
    // 7 m/s2 to 310 km/h; altitude falls 3 % of the distance only while the speed is 100-200, else rises 0.5 %
    const m = new PerfMeter(), dir = tmp();
    let v = 0, d = 0, alt = 100, run = null;
    for (let k = 0; k < 4000 && !run; k++) {
        const t = k * 0.1, a = t < 2.05 ? 0 : v * 3.6 < 310 ? 7 : -9;
        const v1 = Math.max(0, v + a * 0.1), step = (v + v1) / 2 * 0.1;
        alt += step * (v * 3.6 >= 100 && v * 3.6 < 200 ? -0.03 : 0.005); v = v1; d += step;
        const e = m.feed({ t: 1e12 + t * 1000, kmh: v * 3.6, alt, src: 'usb', hz: 10, sats: 12 });
        if (e && e.type === 'run') run = e.run;
    }
    const { validOf } = require(path.join(APP, 'perf'));
    assert.ok(run.ranges['100-200'].slope < -2.5, '100-200 slope ' + run.ranges['100-200'].slope);
    assert.ok(!validOf(run.ranges['100-200'], -1));
    ['0-100', '200-250', '250-300'].forEach((k) => assert.ok(validOf(run.ranges[k], -1), k + ' slope ' + run.ranges[k].slope));
    // bests: the invalid range is never a best, the valid ones of the same run are
    const h = new History(dir, quiet, { limit: () => -1 });
    h.add(run, 'Driver 1');
    const best = h.best();
    assert.ok(!best['100-200'] && best['0-100'] === h.runs[0] && best['250-300'] === h.runs[0]);
    // the run: PARTIAL (4 of 5 valid); all valid = VALID; none = INVALID; no altitude = not checked
    const { runStatus } = require(path.join(APP, 'perf'));
    assert.deepStrictEqual(runStatus(run, -1), { status: 'partial', valid: 4, total: 5 });
    assert.strictEqual(runStatus(run, -5).status, 'valid');
    assert.strictEqual(runStatus({ ranges: { '0-100': { slope: -2 }, '100-200': { slope: -3 } } }, -1).status, 'invalid');
    assert.strictEqual(runStatus({ ranges: { '0-100': { slope: null } } }, -1).status, 'nochk');
    const csv = fs.readFileSync(path.join(dir, 'runs', 'runs.csv'), 'utf8').trim().split('\n'), hd = csv[0].split(',');
    assert.strictEqual(csv[1].split(',')[hd.indexOf('status')], 'partial');
    assert.strictEqual(csv[1].split(',')[hd.indexOf('valid')], '0');
});

test('no altitude: times still, height / slope null', () => {
    const run = drive(new PerfMeter(), { a: 10, vmax: 120, t0: 2, noAlt: true }).find((e) => e.type === 'run').run;
    assert.ok(run.ranges['0-100'].ms > 0);
    assert.strictEqual(run.ranges['0-100'].slope, null);
    assert.strictEqual(run.heightM, null);
});

test('altitude at 1 Hz only (the car GNSS) is interpolated between its samples', () => {
    const m = new PerfMeter(), ev = [];
    let d = 0;
    for (let k = 0; k < 400; k++) {
        const t = k * 0.1, v = t < 2 ? 0 : Math.min(200 / 3.6, 6 * (t - 2));
        d += v * 0.1;
        const e = m.feed({ t: 5e11 + t * 1000, kmh: t > 13 ? v * 3.6 - (t - 13) * 30 : v * 3.6, alt: k % 10 === 0 ? 50 + d * 0.03 : null, src: 'car' });
        if (e) ev.push(e);
        if (e && e.type === 'run') break;
    }
    const run = ev.find((e) => e.type === 'run').run;
    assert.ok(Math.abs(run.slope - 3) < 0.3, 'slope ' + run.slope);
});

test('dropped: a gap in samples, a source change, a creep that stops', () => {
    const m = new PerfMeter();
    let ev = [];
    for (let k = 0; k < 60; k++) { const t = k * 100; const e = m.feed({ t, kmh: t < 2000 ? 0 : (t - 2000) * 0.03, src: 'usb' }); if (e) ev.push(e); }
    ev.push(m.feed({ t: 9000, kmh: 120, src: 'usb' }));                       // 3 s gap
    assert.ok(ev.some((e) => e && e.type === 'drop' && /gap/.test(e.why)));
    const m2 = new PerfMeter();
    ev = [];
    for (let k = 0; k < 60; k++) { const t = k * 100; const e = m2.feed({ t, kmh: t < 2000 ? 0 : (t - 2000) * 0.03, src: k > 40 ? 'car' : 'usb' }); if (e) ev.push(e); }
    assert.ok(ev.some((e) => e && e.type === 'drop' && /source/.test(e.why)));
    const m3 = new PerfMeter();
    ev = [];
    for (let k = 0; k < 80; k++) { const t = k * 100; const e = m3.feed({ t, kmh: t < 2000 ? 0 : t < 3000 ? 3 : 0, src: 'usb' }); if (e) ev.push(e); }
    assert.ok(ev.some((e) => e.type === 'drop' && /no range/.test(e.why)));
    assert.strictEqual(m3.phase, 'ready');                                   // stopped again: armed again
});

test('history: kept across restarts until cleared, best per range, CSVs with the driver', () => {
    const dir = tmp();
    const h = new History(dir, quiet);
    const r1 = drive(new PerfMeter(), { a: 9, vmax: 210, t0: 2 }).find((e) => e.type === 'run').run;
    const r2 = drive(new PerfMeter(), { a: 10, vmax: 150, t0: 2 }).find((e) => e.type === 'run').run;
    r2.id += 'b';
    h.add(r1, 'Driver 1'); h.add(r2, 'Driver 2');
    const again = new History(dir, quiet);
    assert.strictEqual(again.runs.length, 2);
    const b = again.best();
    assert.strictEqual(b['0-100'].driver, 'Driver 2');                        // a = 10 is quicker
    assert.strictEqual(b['100-200'].driver, 'Driver 1');                      // only r1 reached 200
    const files = fs.readdirSync(path.join(dir, 'runs')).sort();
    assert.ok(files.indexOf('runs.csv') >= 0 && files.filter((n) => /^run_/.test(n)).length === 2);
    const csv = fs.readFileSync(path.join(dir, 'runs', 'runs.csv'), 'utf8').trim().split('\n');
    assert.strictEqual(csv[0], SUM_COLS.join(','));
    assert.strictEqual(csv.length, 3);
    assert.ok(csv[2].indexOf('Driver 2') > 0);
    const trace = fs.readFileSync(path.join(dir, 'runs', 'run_' + r1.id + '.csv'), 'utf8').split('\n');
    assert.strictEqual(trace[0], 't_s,kmh,dist_m,alt_m');
    again.clear();
    assert.strictEqual(new History(dir, quiet).runs.length, 0);
    assert.deepStrictEqual(fs.readdirSync(path.join(dir, 'runs')), []);
});

test('valid run by slope (default -1 %): a steeper downhill is invalid and never a best; no altitude = valid', () => {
    const { validOf } = require(path.join(APP, 'perf'));
    assert.ok(validOf({ slope: -1 }, -1) && validOf({ slope: 0.5 }, -1) && !validOf({ slope: -1.1 }, -1));
    assert.ok(validOf({ slope: null }, -1));                                   // can't be checked: counts
    assert.ok(validOf({ slope: -0.6 }) && !validOf({ slope: -1.5 }));          // default limit -1
    const dir = tmp();
    let lim = -1;
    const h = new History(dir, quiet, { limit: () => lim });
    const fast = drive(new PerfMeter(), { a: 10, vmax: 150, t0: 2 }).find((e) => e.type === 'run').run;
    const slow = drive(new PerfMeter(), { a: 9, vmax: 150, t0: 2 }).find((e) => e.type === 'run').run;
    slow.id += 'b';
    fast.slope = -2; fast.ranges['0-100'].slope = -2;                         // downhill
    slow.slope = 0.3; slow.ranges['0-100'].slope = 0.3;
    h.add(fast, 'Driver 1'); h.add(slow, 'Driver 2');
    assert.strictEqual(h.best()['0-100'].driver, 'Driver 2');                  // the quicker one is invalid
    let csv = fs.readFileSync(path.join(dir, 'runs', 'runs.csv'), 'utf8').trim().split('\n').map((l) => l.split(','));
    const vi = SUM_COLS.indexOf('valid'), ri = SUM_COLS.indexOf('0-100_valid'), li = SUM_COLS.indexOf('slope_limit_pct');
    assert.deepStrictEqual([csv[1][vi], csv[1][ri], csv[2][vi], csv[1][li]], ['0', '0', '1', '-1']);
    lim = -3; h.rewrite();                                                      // a looser limit applies to the whole history
    assert.strictEqual(h.best()['0-100'].driver, 'Driver 1');
    csv = fs.readFileSync(path.join(dir, 'runs', 'runs.csv'), 'utf8').trim().split('\n').map((l) => l.split(','));
    assert.deepStrictEqual([csv[1][vi], csv[1][li]], ['1', '-3']);
});

test('the demo car: every range timed, about 1 % uphill', () => {
    const d = new Demo(), m = new PerfMeter();
    let run = null;
    for (let i = 0; i < 1500 && !run; i++) { const s = d.sample(i * 100); const e = m.feed(Object.assign({ src: 'demo' }, s)); if (e && e.type === 'run') run = e.run; }
    assert.ok(run);
    RANGES.forEach((r) => assert.ok(run.ranges[r[0] + '-' + r[1]], r.join('-')));
    assert.ok(Math.abs(run.slope - 1) < 0.1);
});

test('analyse: nothing timed below 100 km/h from rolling', () => {
    const tr = [0, 1, 2, 3].map((i) => ({ t: i * 100, kmh: 50 + i, alt: null, d: i }));
    assert.strictEqual(analyse(tr, false, false), null);
});

test('shared files are the same as in the other apps (GPS feed, logo)', () => {
    const same = (f, other) => assert.strictEqual(fs.readFileSync(path.join(APP, f), 'utf8'), fs.readFileSync(path.join(ROOT, 'apps', other, f), 'utf8'), f + ' differs from ' + other);
    same('ext_gps.js', 'mdev_trackdash'); same('splash.js', 'mdev_trackdash'); same('names.js', 'mdev_trackdash'); same('menus.js', 'mdev_trackdash');
    ['brand.js', 'logo.js', 'logo_mini.js'].forEach((f) => { same(f, 'mdev_manager'); same(f, 'mdev_trackdash'); same(f, 'mdev_flap'); });
    const spec = JSON.parse(fs.readFileSync(path.join(APP, 'app.json'), 'utf8'));
    assert.ok(spec.settings.some((x) => x.key === 'logging'));
    const sp = spec.settings.find((x) => x.key === 'splashS'), td = JSON.parse(fs.readFileSync(path.join(ROOT, 'apps', 'mdev_trackdash', 'app.json'), 'utf8')).settings.find((x) => x.key === 'splashS');
    assert.deepStrictEqual(sp, td, 'the splash setting as in Track Dash');
    assert.ok(!/TASU|Tasu/.test(JSON.stringify(spec.signals)), 'read-only: no diagnostic link');
});

test('range Compare (1.0.1): other runs with the range, fastest first; compared times beside each block; Reset; no "Standing start"', () => {
    const Module = require('module'), resolve = Module._resolveFilename;   // the app's ./kit/ = kit/runtime
    Module._resolveFilename = function (req, parent, ...rest) {
        if (req.indexOf('./kit/') === 0) req = path.join(ROOT, 'kit', 'runtime', req.slice(6));
        return resolve.call(this, req, parent, ...rest);
    };
    const draw = require(path.join(APP, 'draw'));
    const runOf = (a, id) => Object.assign(drive(new PerfMeter(), { a, vmax: 215, t0: 2.03 }).find((e) => e.type === 'run').run, { id, date: '2026-12-02T10:00:00Z' });
    const me = runOf(7, 'me'), fast = runOf(8, 'fast'), slow = runOf(5, 'slow'), short = drive(new PerfMeter(), { a: 7, vmax: 120, t0: 2.03 }).find((e) => e.type === 'run').run;
    short.id = 'short';
    assert.deepStrictEqual(draw.compareList([me, slow, fast, short], me, '100-200').map((r) => r.id), ['fast', 'slow'], 'not itself, not without the range, fastest first');
    // a canvas that keeps what was written (text, colour) and the targets
    const page = () => {
        const texts = [], targets = [];
        const cv = new Proxy({ w: 1600, h: 520, own: true, span: null, place: null, chrome: null, extra: 0, textScale: 1 }, { get: (o, k) => (k in o ? o[k] : k === 'text' ? (s, x, y, size, c) => texts.push([String(s), c])
            : k === 'textWidth' ? (s) => String(s).length * 10 : k === 'target' ? (x, y, w, h, fn, key) => targets.push({ key, fn }) : () => undefined) });
        return { cv, texts, targets, has: (re) => texts.some((q) => re.test(q[0])) };
    };
    const t = { text: '#fff', dim: '#888', accent: '#1c69d4', crit: '#f00', bg: '#000' };
    const calls = [], act = { back() {}, compare: () => calls.push('compare'), cmp: (id) => calls.push(id) };
    const G = require(path.join(ROOT, 'kit', 'runtime', 'gauges')), orig = G.button, labels = [];
    G.button = function (cv, th, x, y, w, h, label, fn) { labels.push(label); return orig.apply(this, arguments); };
    try {
        let p = page();
        draw.rangeDetail(p.cv, t, { run: me, key: '100-200', runs: [me, fast, slow], best: {} }, act);
        assert.ok(labels.indexOf('Compare') >= 0 && !p.has(/Standing start|Rolling start/), 'Compare next to Back; no start type in the header');
        labels.length = 0; p = page();
        draw.rangeDetail(p.cv, t, { run: me, key: '100-200', runs: [me, fast, slow], best: {}, picking: true }, act);
        assert.ok(labels.indexOf('Reset') >= 0, 'picking: the button reads Reset');
        const pick = p.targets.filter((q) => /^cmp_/.test(q.key));
        assert.deepStrictEqual(pick.map((q) => q.key), ['cmp_fast', 'cmp_slow']);
        pick[1].fn(); assert.strictEqual(calls.pop(), 'slow');
        labels.length = 0; p = page();
        draw.rangeDetail(p.cv, t, { run: me, key: '100-200', runs: [me, fast, slow], best: {}, cmp: slow }, act);
        assert.ok(labels.indexOf('Reset') >= 0, 'compared: Reset');
        const amber = p.texts.filter((q) => q[1] === '#ffb020').map((q) => q[0]);
        const sp = splits(slow, 10, [100, 200]).rows;
        assert.strictEqual(sp.length, 10);
        sp.forEach((q) => { assert.ok(amber.indexOf((q.ms / 1000).toFixed(2)) >= 0, 'block ' + q.v0); assert.ok(amber.indexOf((q.totalMs / 1000).toFixed(2)) >= 0, 'absolute ' + q.v0); });
        assert.strictEqual((sp[9].totalMs / 1000).toFixed(2), (slow.ranges['100-200'].ms / 1000).toFixed(2), 'its last ABSOLUTE = its range time');
        assert.ok(!p.texts.some((q) => q[1] === '#3d9bff'), 'a slower compared run: no blue block');
        // a faster compared run: every block it wins is blue (table and legend), none amber in BLOCK
        p = page();
        draw.rangeDetail(p.cv, t, { run: me, key: '100-200', runs: [me, fast, slow], best: {}, cmp: fast }, act);
        const blue = p.texts.filter((q) => q[1] === '#3d9bff').map((q) => q[0]);
        splits(fast, 10, [100, 200]).rows.forEach((q) => assert.ok(blue.indexOf((q.ms / 1000).toFixed(2)) >= 0, 'faster block ' + q.v0 + ' blue'));
        assert.ok(blue.some((x) => /compared run faster/.test(x)), 'legend says what blue means');
        splits(fast, 10, [100, 200]).rows.forEach((q) => assert.ok(blue.indexOf((q.totalMs / 1000).toFixed(2)) >= 0, 'ahead: ABSOLUTE ' + q.v0 + ' blue'));
        assert.ok(draw.fasterBlock({ ms: 400 }, { ms: 410 }) && !draw.fasterBlock({ ms: 407 }, { ms: 410 }), 'faster by 5 ms or more');
    } finally { G.button = orig; }
});

console.log(passed + ' passed');
