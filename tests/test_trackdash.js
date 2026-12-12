'use strict';
/**
 * Tests for mdev_trackdash's logic (no head unit, no SDK):   node tests/test_trackdash.js
 * Track recording from a simulated lap, the saved format, position smoothing, the CSV log, scalings.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const APP = path.join(__dirname, '..', 'apps', 'mdev_trackdash');
// app files require './kit/...' as they sit in the built package; point that at kit/runtime here
const resolve = Module._resolveFilename;
Module._resolveFilename = function (req, parent, ...rest) {
    if (req.indexOf('./kit/') === 0) req = path.join(__dirname, '..', 'kit', 'runtime', req.slice(6));
    return resolve.call(this, req, parent, ...rest);
};
const geo = require(path.join(APP, 'geo'));
const { Position } = require(path.join(APP, 'position'));
const { TrackStore, TrailRecorder } = require(path.join(APP, 'tracks'));
const { SessionLogger, Recorder, cell } = require(path.join(APP, 'logger'));
const { Demo } = require(path.join(APP, 'demo'));
const { SC } = require(path.join(APP, 'inputs'));

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('ok   ' + name); };
const quiet = { info() {}, warn() {}, error() {} };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'trackdash-'));

/** Drive the demo circuit for `seconds` at 10 Hz; feed position + trail like main.js does. */
function drive(seconds) {
    const demo = new Demo(), pos = new Position(), trail = new TrailRecorder();
    let t = 1e9, lastFix = 0;
    const out = { demo, pos, trail, lapAt: null };
    for (let i = 0; i < seconds * 10; i++) {
        t += 100;
        const d = demo.sample(t);
        if (d.fixT !== lastFix) { lastFix = d.fixT; pos.fix(d.fix[0], d.fix[1], d.fixT); }
        pos.step(d.speed, d.yaw, t);
        trail.feed(pos.latLon(), pos.heading(), t);
        if (out.lapAt === null && trail.lapReady()) out.lapAt = i / 10;
    }
    return out;
}

// ---- geometry --------------------------------------------------------------------------------
test('distance and plane agree (100 m north, 100 m east)', () => {
    const o = [37.89, -7.34], pl = geo.plane(o);
    const n = pl.ll([0, 100]), e = pl.ll([100, 0]);
    assert.ok(Math.abs(geo.distance(o, n) - 100) < 0.1);
    assert.ok(Math.abs(geo.distance(o, e) - 100) < 0.1);
    assert.ok(Math.abs(geo.heading([0, 0], [100, 0]) - 90) < 1e-9);
    assert.strictEqual(geo.headingDiff(350, 10), 20);
});

test('resample makes even spacing; smooth keeps a closed loop closed', () => {
    const sq = [[0, 0], [100, 0], [100, 100], [0, 100]];
    const r = geo.resample(sq, 10, true);
    assert.ok(r.length >= 39 && r.length <= 40, 'about 40 points round a 400 m square: ' + r.length);
    for (let i = 1; i < r.length; i++) assert.ok(Math.abs(Math.hypot(r[i][0] - r[i - 1][0], r[i][1] - r[i - 1][1]) - 10) < 1e-6 || i % 10 === 0);
    const s = geo.smooth(r, 2, true);
    assert.strictEqual(s.length, r.length);
});

// ---- position --------------------------------------------------------------------------------
test('dead reckoning keeps the dot moving between 1 Hz fixes, close to the true path', () => {
    const { demo, pos } = drive(40);
    const truth = demo.c.pts[Math.floor(demo.s / 2) % demo.c.n];          // circuit points are local metres already
    const est = demo.pl.xy(pos.latLon());
    const err = Math.hypot(est[0] - truth[0], est[1] - truth[1]);
    assert.ok(err < 25, 'within 25 m of the true position at speed (' + err.toFixed(1) + ' m)');
});

test('without fixes for 3 s the dot stops (no drifting off forever)', () => {
    const p = new Position();
    p.fix(37.89, -7.34, 0); p.fix(37.8901, -7.34, 1000);
    for (let t = 1100; t <= 6000; t += 100) p.step(100, 0, t);
    const a = p.latLon();
    for (let t = 6100; t <= 9000; t += 100) p.step(100, 0, t);
    assert.deepStrictEqual(p.latLon(), a);
});

// ---- trail -> track ----------------------------------------------------------------------------
const lapRun = drive(90);

test('one lap of the demo circuit closes the trail', () => {
    assert.ok(lapRun.lapAt !== null, 'lap closed');
    assert.ok(lapRun.lapAt > 30 && lapRun.lapAt < 90, 'after a plausible lap time: ' + lapRun.lapAt + ' s');
});

test('buildTrack: closed, smoothed line in the analyser format, close to the real circuit', () => {
    const tr = lapRun.trail.buildTrack('Demo');
    assert.ok(tr.id && tr.name === 'Demo');
    for (const k of ['detect', 'start_finish', 'min_lap_s', 'line']) assert.ok(tr[k] !== undefined, k);
    assert.ok(typeof tr.detect.lat === 'number' && typeof tr.detect.lon === 'number' && tr.detect.radius_m > 200);
    assert.strictEqual(tr.start_finish.a.length, 2);
    const real = lapRun.demo.c.length;
    assert.ok(Math.abs(tr.length_m - real) / real < 0.08, 'length ' + tr.length_m + ' m vs circuit ' + Math.round(real) + ' m');
    // every saved point lies near the true circuit
    const pl = lapRun.demo.pl, ref = lapRun.demo.c.pts;
    let worst = 0;
    for (const p of tr.line.filter((_, i) => i % 10 === 0)) {
        const q = pl.xy(p);
        worst = Math.max(worst, Math.min.apply(null, ref.map((r) => Math.hypot(r[0] - q[0], r[1] - q[1]))));
    }
    assert.ok(worst < 12, 'line within 12 m of the circuit (worst ' + worst.toFixed(1) + ' m)');
});

test('an imported track without a line keeps its id, name, detect and start/finish', () => {
    const imported = { id: 'circuito_do_sol', name: 'Circuito do Sol', detect: { lat: 1, lon: 2, radius_m: 513 },
        start_finish: { a: [1, 2], b: [1, 2.0001] }, min_lap_s: 40 };
    const tr = lapRun.trail.buildTrack(null, imported);
    assert.strictEqual(tr.id, 'circuito_do_sol');
    assert.deepStrictEqual(tr.detect, imported.detect);
    assert.deepStrictEqual(tr.start_finish, imported.start_finish);
    assert.ok(tr.line.length > 100);
});

// ---- store ----------------------------------------------------------------------------------------
test('TrackStore saves, reloads, detects and deletes', () => {
    const dir = tmp(), st = new TrackStore(dir, quiet);
    const tr = lapRun.trail.buildTrack('Demo');
    st.add(tr);
    const again = new TrackStore(dir, quiet);
    assert.strictEqual(again.tracks.length, 1);
    assert.strictEqual(again.detect([tr.detect.lat, tr.detect.lon]).id, tr.id);
    assert.strictEqual(again.detect([tr.detect.lat + 0.1, tr.detect.lon]), null);
    again.remove(tr.id);
    assert.strictEqual(new TrackStore(dir, quiet).tracks.length, 0);
});

test("TrackStore reads CanBusTrackAnalyser's tracks.json as it is", () => {
    const real = path.join(__dirname, '..', '..', 'CanBusTrackAnalyser', 'tracks.json');
    if (!fs.existsSync(real)) { console.log('     (skipped: no CanBusTrackAnalyser checkout next to this repo)'); return; }
    const dir = tmp();
    fs.copyFileSync(real, path.join(dir, 'tracks.json'));
    const st = new TrackStore(dir, quiet);
    assert.ok(st.tracks.length >= 1);
    const t0 = st.tracks[0];
    assert.strictEqual(st.detect([t0.detect.lat, t0.detect.lon]).id, t0.id);
});

test('a demo store never writes', () => {
    const st = new TrackStore(null, quiet, { memoryOnly: true });
    st.add({ id: 'x', detect: { lat: 0, lon: 0 } });
    assert.strictEqual(st.tracks.length, 1);
});

// ---- built-in tracks (trackdb.js) -----------------------------------------------------------------
const TRACKDB = require(path.join(APP, 'trackdb'));

test('trackdb: the five kept tracks, Nürburgring GP and Braga kart left out', () => {
    const ids = TRACKDB.tracks.map((t) => t.id).sort();
    assert.deepStrictEqual(ids, ['estoril', 'jarama', 'jerez', 'nurburgring_nordschleife', 'portimao']);
});

test('trackdb: every track is complete and its line matches its length', () => {
    for (const t of TRACKDB.tracks) {
        assert.ok(t.builtin && t.name && t.detect.radius_m > 200, t.id);
        assert.ok(t.start_finish && t.start_finish.a.length === 2 && t.start_finish.b.length === 2, t.id + ' start/finish');
        assert.strictEqual(t.sf_verified, false, t.id);
        assert.ok(t.min_lap_s >= 20 && t.min_lap_s < t.length_m / 50, t.id + ' min_lap_s ' + t.min_lap_s);
        const pl = geo.plane(t.line[0]), xy = t.line.map((p) => pl.xy(p));
        const len = geo.length(xy.concat([xy[0]]));
        assert.ok(Math.abs(len - t.length_m) / t.length_m < 0.01, t.id + ' line ' + Math.round(len) + ' m vs ' + t.length_m);
        // the whole line sits inside its own detect circle
        const far = Math.max(...t.line.map((p) => geo.distance(p, [t.detect.lat, t.detect.lon])));
        assert.ok(far <= t.detect.radius_m, t.id + ' line reaches ' + Math.round(far) + ' m, radius ' + t.detect.radius_m);
    }
});

test('built-ins: every point of each line detects its own track', () => {
    const st = new TrackStore(null, quiet, { memoryOnly: true, builtin: TRACKDB.tracks });
    for (const t of TRACKDB.tracks) {
        for (let i = 0; i < t.line.length; i += 25) assert.strictEqual((st.detect(t.line[i]) || {}).id, t.id, t.id + ' point ' + i);
    }
    assert.strictEqual(st.detect([38.72, -9.14]), null, 'Lisbon centre is no track');
});

test('detect: overlapping circles pick the track whose line is nearest', () => {
    const ns = TRACKDB.tracks.find((t) => t.id === 'nurburgring_nordschleife');
    // a small track centred on the Nordschleife's start area, whose circle covers part of the big loop
    const p0 = ns.line[0], pl = geo.plane(p0);
    const ring = []; for (let a = 0; a < 360; a += 10) ring.push(pl.ll([400 + 300 * Math.cos(a * Math.PI / 180), 300 * Math.sin(a * Math.PI / 180)]));
    const small = { id: 'small', detect: { lat: ring[0][0], lon: ring[0][1], radius_m: 2000 }, line: ring };
    small.detect.lat = pl.ll([400, 0])[0]; small.detect.lon = pl.ll([400, 0])[1];
    const st = new TrackStore(null, quiet, { memoryOnly: true, builtin: [ns, small] });
    assert.strictEqual(st.detect(p0).id, 'nurburgring_nordschleife', 'on the Nordschleife line, nearer the small centre');
    assert.strictEqual(st.detect(ring[9]).id, 'small');
});

test('built-ins: never written; a user copy replaces one; Delete removes it, built-in too (0.1.33)', () => {
    const dir = tmp();
    const st = new TrackStore(dir, quiet, { builtin: TRACKDB.tracks });
    assert.strictEqual(st.tracks.length, 5);
    assert.ok(st.isBuiltin('estoril'));
    st.add(lapRun.trail.buildTrack('Demo'));
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'tracks.json'), 'utf8')).tracks.length, 1, 'only the user track is saved');
    // start / finish on a built-in: stored as the user's copy, still one Estoril in the list
    const est = st.get('estoril'), here = est.line[100];
    assert.ok(st.setStartFinish('estoril', here, 311));
    assert.ok(!st.isBuiltin('estoril'));
    assert.strictEqual(st.tracks.filter((t) => t.id === 'estoril').length, 1);
    const again = new TrackStore(dir, quiet, { builtin: TRACKDB.tracks });
    const mine = again.get('estoril');
    assert.ok(mine.from_builtin && mine.sf_verified && mine.line.length === est.line.length);
    assert.ok(geo.distance(mine.start_finish.a, here) < 20);
    assert.strictEqual(TRACKDB.tracks.find((t) => t.id === 'estoril').sf_verified, false, 'the built-in itself is untouched');
    again.remove('estoril');
    assert.strictEqual(again.get('estoril'), null, 'deleted: the built-in does not come back');
    assert.strictEqual(again.tracks.length, 5);
    again.remove('jarama');                                     // an untouched built-in
    const third = new TrackStore(dir, quiet, { builtin: TRACKDB.tracks });
    assert.strictEqual(third.get('jarama'), null, 'stays deleted after a restart');
    assert.strictEqual(third.tracks.length, 4);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'tracks.json'), 'utf8')).hidden_builtin, ['estoril', 'jarama']);
});

// ---- 0.1.33: New circuit / New stage (maker.js) ------------------------------------------------------------
const { Maker } = require(path.join(APP, 'maker'));
const driveMk = (mk, line, t0, every) => { let t = t0; line.forEach((p, i) => {
    const a = line[Math.max(0, i - 1)], b = line[Math.min(line.length - 1, i + 1)], pl = geo.plane(a);
    mk.feed(p, geo.heading([0, 0], pl.xy(b)), t); t += every || 200; }); return t; };

test('maker: a stage - start, drive, Finish here, saved open with a start and a finish gate', () => {
    const dir = tmp(), mk = new Maker(dir, quiet);
    const road = TRACKDB.tracks.find((t) => t.id === 'jarama').line.slice(40, 420);
    assert.ok(mk.start('stage', road[0], null, 1000), 'starts without a heading (standing)');
    const tEnd = driveMk(mk, road.slice(1), 1200);
    assert.strictEqual(mk.state, 'rec');
    assert.ok(fs.existsSync(path.join(dir, 'make.json')), 'the draft is on disk');
    const back = new Maker(dir, quiet);                                    // an app restart keeps the draft
    assert.ok(back.on && back.d.kind === 'stage');
    assert.ok(mk.finish(road[road.length - 1], null, tEnd));
    assert.strictEqual(mk.state, 'review');
    const v = mk.view();
    assert.ok(v.start && v.finish && v.lengthM > 1000);
    mk.rename('Serra');
    const tr = mk.build();
    assert.strictEqual(tr.type, 'stage'); assert.strictEqual(tr.name, 'Serra');
    assert.ok(/^stg_/.test(tr.id) && tr.start && tr.finish && !tr.start_finish);
    assert.ok(geo.distance(tr.line[0], tr.line[tr.line.length - 1]) > 200, 'not closed');
    const mid = (g) => [(g.a[0] + g.b[0]) / 2, (g.a[1] + g.b[1]) / 2];
    assert.ok(geo.distance(mid(tr.start), tr.line[0]) < 1 && geo.distance(mid(tr.finish), tr.line[tr.line.length - 1]) < 1, 'gates on the line ends');
    assert.ok(geo.distance(tr.line[0], road[0]) < 1);
    mk.clear();
    assert.ok(!fs.existsSync(path.join(dir, 'make.json')));
});

test('maker: a circuit closes by itself back at its start', () => {
    const mk = new Maker(null, quiet);
    const lap = TRACKDB.tracks.find((t) => t.id === 'estoril').line;
    const pl = geo.plane(lap[0]), h0 = geo.heading([0, 0], pl.xy(lap[2]));
    mk.start('circuit', lap[0], h0, 0);
    driveMk(mk, lap.slice(1).concat(lap.slice(0, 20)), 100);
    assert.strictEqual(mk.state, 'review', 'closed after one lap');
    const tr = mk.build();
    assert.ok(!tr.type && tr.start_finish && /^trk_/.test(tr.id));
    assert.ok(Math.abs(tr.length_m - 4180) < 150, 'length ' + tr.length_m);
});

test('maker: too short to finish; stage detected only near its line', () => {
    const mk = new Maker(null, quiet);
    const road = TRACKDB.tracks.find((t) => t.id === 'jarama').line.slice(40, 420);
    mk.start('stage', road[0], 90, 0);
    assert.strictEqual(mk.finish(road[3], 90, 1000), false);
    driveMk(mk, road.slice(1), 1000);
    mk.finish(null, null, 99000);
    const st = new TrackStore(null, quiet, { memoryOnly: true, builtin: [] });
    st.add(mk.build());
    assert.ok(st.detect(road[200]), 'on the road');
    const pl = geo.plane(road[200]), off = pl.ll([0, 600]);
    assert.strictEqual(st.detect(off), null, '600 m off the road: not on the stage');
});

test('trackdb: names are plain ASCII (the renderer fonts have no accents)', () => {
    for (const t of TRACKDB.tracks) assert.ok(/^[\x20-\x7e]+$/.test(t.name + t.city + t.notes), t.id + ': ' + t.name);
    assert.ok(TRACKDB.tracks.some((t) => t.name === 'Autodromo Internacional do Algarve'));
    assert.ok(TRACKDB.tracks.some((t) => t.name === 'Nurburgring Nordschleife'));
});

// ---- driver names (names.js) --------------------------------------------------------------------------
const names = require(path.join(APP, 'names'));
const fakeSettings = () => {
    const app = JSON.parse(fs.readFileSync(path.join(APP, 'app.json'), 'utf8'));
    const schema = JSON.parse(JSON.stringify(app.settings)), v = {};
    schema.forEach((x) => { v[x.key] = x.default; });
    const S = { v, schema, get: (k) => v[k], set: (k, x) => { v[k] = x; }, item(k) { return this.schema.find((x) => x.key === k); } };
    // (as the kit's Settings.display: a choice's label, a number with its unit)
    S.display = function (k) {
        const it = this.item(k), x = this.get(k);
        if (it && it.type === 'choice') { const o = it.options.find((q) => q[0] === x); return o ? o[1] : String(x); }
        return String(x) + (it && it.unit ? ' ' + it.unit : '');
    };
    return S;
};
const fakeSheet = { TOP: 46, pill() {}, list: () => [] };

test('names: hidden settings for three slots; slot names resolve, Guest / None as they are', () => {
    const S = fakeSettings();
    for (const n of [1, 2, 3]) { const it = S.item('driver' + n + 'Name'); assert.ok(it && it.hidden && it.default === 'Driver ' + n); }
    assert.strictEqual(names.nameOf(S, 'Driver 1'), 'Driver 1');
    S.set('driver1Name', 'Sam R');
    assert.strictEqual(names.nameOf(S, 'Driver 1'), 'Sam R');
    assert.strictEqual(names.nameOf(S, 'Guest'), 'Guest');
    assert.strictEqual(names.nameOf(S, ''), '');
    names.labels(S);
    assert.deepStrictEqual(S.item('driverName').options[0], ['Driver 1', 'Driver 1: Sam R']);
    assert.deepStrictEqual(S.item('driverName').options[1], ['Driver 2', 'Driver 2']);
});

test('names: clean keeps the font-safe characters, at most 16', () => {
    assert.strictEqual(names.clean('  Zoë  O\'Neil-2 '), "Zo O'Neil-2");
    assert.strictEqual(names.clean('ABCDEFGHIJKLMNOPQRS').length, names.MAX);
    assert.strictEqual(names.clean(null), '');
});

test('names: keyboard types, capitalises after a space, deletes, saves; empty goes back to the default', () => {
    const S = fakeSettings(), sh = names.namesSheet({ S, sheet: fakeSheet, moving: () => false });
    sh.edit(2);
    assert.strictEqual(sh.text, '', 'a default name starts empty');
    ['S', 'A', 'M', 'SPACE', 'R', 'X', 'DEL'].forEach((k) => sh.key(k));
    assert.strictEqual(sh.text, 'Sam R');
    sh.key('SAVE');
    assert.strictEqual(S.get('driver2Name'), 'Sam R');
    assert.strictEqual(sh.slot, 0, 'back to the list');
    sh.edit(2); sh.key('CLEAR'); sh.key('SAVE');
    assert.strictEqual(S.get('driver2Name'), 'Driver 2');
    sh.edit(3); 'ABCDEFGHIJKLMNOPQRS'.split('').forEach((k) => sh.key(k));
    assert.strictEqual(sh.text.length, names.MAX);
    sh.key('CANCEL');
    assert.strictEqual(S.get('driver3Name'), 'Driver 3', 'Cancel keeps the old name');
});

test('names: no typing while the car moves (Save / Cancel still work)', () => {
    const S = fakeSettings();
    let moving = false;
    const sh = names.namesSheet({ S, sheet: fakeSheet, moving: () => moving });
    sh.edit(1); sh.key('J'); moving = true; sh.key('O'); sh.key('DEL'); sh.key('CLEAR');
    assert.strictEqual(sh.text, 'J');
    sh.key('SAVE');
    assert.strictEqual(S.get('driver1Name'), 'J');
});

test('names: the keyboard for one slot (Settings > Driver) closes itself on Save / Cancel / Back', () => {
    const S = fakeSettings();
    const sh = names.namesSheet({ S, sheet: fakeSheet, moving: () => false, only: 3 });
    assert.strictEqual(sh.slot, 3, 'opens straight on the keyboard');
    ['J', 'O'].forEach((k) => sh.key(k));
    assert.strictEqual(sh.key('SAVE'), 'close');
    assert.strictEqual(S.get('driver3Name'), 'Jo');
    const again = names.namesSheet({ S, sheet: fakeSheet, moving: () => false, only: 3 });
    assert.strictEqual(again.text, 'Jo');
    assert.strictEqual(again.back(), 'close');
    assert.strictEqual(names.namesSheet({ S, sheet: fakeSheet, only: 1 }).key('CANCEL'), 'close');
});

// ---- Settings menus (menus.js) ------------------------------------------------------------------------
const menus = require(path.join(APP, 'menus'));
const kitSheet = require(path.join(__dirname, '..', 'kit', 'runtime', 'sheet'));

test('menus: Driver and Warnings rows go first; their settings are hidden from the main list', () => {
    const S = fakeSettings(), ctx = { kitFirstRows: () => [{ label: 'Stop all' }] };
    assert.ok(menus.install(ctx, S, () => false, kitSheet));
    assert.deepStrictEqual(ctx.kitFirstRows().map((r) => r.label), ['Stop all', 'Driver', 'Warnings']);
    S.schema.filter((x) => x.key === 'driverName' || /^al[A-Z]/.test(x.key)).forEach((x) => assert.ok(x.hidden, x.key + ' hidden'));
    assert.strictEqual(ctx.kitFirstRows()[2].value(), '5 of 5 on');
    S.set('alOilOn', false);
    assert.strictEqual(ctx.kitFirstRows()[2].value(), '4 of 5 on');
});

test('menus: the Warnings list = repeat + one group per warning; a change is saved to the settings', () => {
    const S = fakeSettings(), ctx = {};
    menus.install(ctx, S, () => false, kitSheet);
    const sh = ctx.kitFirstRows().find((r) => r.label === 'Warnings').open();
    assert.deepStrictEqual(sh.rows().map((r) => r.label), ['Warnings repeat every (after closing)', 'Coolant', 'Oil', 'Tyre temp', 'Tyre pressure', 'Engine cold']);
    sh.focus = 1; sh.choose();                                  // into Coolant
    assert.deepStrictEqual(sh.rows().map((r) => r.label), ['Coolant warning', 'Show for', 'Priority (1 = highest)', 'Background colour']);
    sh.focus = 0; sh.choose();                                  // the On toggle
    assert.strictEqual(S.get('alCoolOn'), false);
});

test('menus: Driver list = who drives + three names; a name opens the keyboard', () => {
    const S = fakeSettings(), ctx = {};
    menus.install(ctx, S, () => false, kitSheet);
    S.set('driver2Name', 'Sam');
    const sh = ctx.kitFirstRows().find((r) => r.label === 'Driver').open();
    const rows = sh.rows();
    assert.deepStrictEqual(rows.map((r) => r.label), ['Who is driving (shown on the Dash)', 'Driver 1 name', 'Driver 2 name', 'Driver 3 name']);
    assert.strictEqual(rows[2].value, 'Sam');
    sh.focus = 2; sh.choose();
    assert.ok(sh.child && sh.child.slot === 2, 'keyboard for Driver 2');
});

test('tyres: pressure raw / 10 = bar, temperature raw - 40 = degC (checked on the car)', () => {
    const src = fs.readFileSync(path.join(APP, 'inputs.js'), 'utf8');
    assert.ok(/CALIBRATED = \{[^}]*tyres: true/.test(src), 'tyres calibrated');
    const { Inputs } = require(path.join(APP, 'inputs'));
    const fake = Object.create(Inputs.prototype);
    fake.v = { tyreP: { fl: 22, fr: 23, rl: 22, rr: null }, tyreT: { fl: 66, fr: 66, rl: 67, rr: 65 }, tyreTarget: { fl: 23, fr: 23, rl: 25, rr: 25 } };
    fake.at = { tyreP: 1000, tyreT: 1000, tyreTarget: 1000 };
    const ty = fake.tyres(2000);
    assert.strictEqual(ty.raw, false);
    assert.strictEqual(ty.p.fl, 2.2); assert.strictEqual(ty.p.rr, null);
    assert.strictEqual(ty.t.fl, 26);
    assert.strictEqual(ty.target.rl, 2.5);
});

// ---- splash (splash.js) -------------------------------------------------------------------------------
test('splash: Settings time, 0 = off', () => {
    const { Splash } = require(path.join(APP, 'splash'));
    let sec = 0;
    const off = new Splash(() => sec * 1000);
    assert.strictEqual(off.active(1000), false);
    assert.strictEqual(off.active(1100), false);                       // stays off (read once)
    sec = 2;
    const two = new Splash(() => sec * 1000);
    assert.strictEqual(two.active(0), true);
    assert.strictEqual(two.active(1999), true);
    assert.strictEqual(two.active(2000), false);
    const spec = JSON.parse(fs.readFileSync(path.join(APP, 'app.json'), 'utf8'));
    const st = spec.settings.find((x) => x.key === 'splashS');
    assert.ok(st && st.default === 4 && st.steps.indexOf(0) === 0);
});

test('splash: 4 s from the first frame of an entry; a tap skips it', () => {
    const { Splash } = require(path.join(APP, 'splash'));
    const sp = new Splash();
    for (let t = 10000; t < 14000; t += 100) assert.ok(sp.active(t), 'on at ' + t);
    assert.ok(!sp.active(14000));
    const s2 = new Splash(); s2.active(0); s2.skip();
    assert.ok(!s2.active(100));
});

const KR = (m) => require(path.join(__dirname, '..', 'kit', 'runtime', m));
const brandT = require(path.join(APP, 'brand'));
brandT.register(KR('fonts'));                   // (in the package brand.js finds ./kit/fonts itself)
const themeT = (KR('themes').theme || KR('themes').default.theme)('m_tricolour');

test('brand: on the GPU path the logos go out as font glyphs with their atlases, never as pixel images', () => {
    // mgu-render/1 (the Store's renderer) drops pixel images: 0.1.24's first build showed no logo on the car
    const rec = KR('record');
    const r = new rec.Recorder(1600, 520);
    const { Splash } = require(path.join(APP, 'splash'));
    new Splash().draw(r, themeT, '9.9.9');
    KR('gauges').header(r, themeT, 0, 0, 1920, 76, 'Track Dash', ['Dash', 'Tracks'], 0, [brandT.miniBadge(), { text: 'v1' }], true, false);
    assert.strictEqual(r.images.size, 0, 'no pixel images');
    const used = rec.atlasList.filter((a) => (a.f.family === 'u2logo' || a.f.family === 'u2mini') && r.atlases.has(a.id));
    assert.deepStrictEqual(used.map((a) => a.f.family + '@' + a.f.size).sort(), ['u2logo@334', 'u2mini@30']);
    used.forEach((a) => {
        assert.strictEqual(a.f.atlasW, 1024, 'atlas as wide as the kit\'s own (' + a.f.atlasW + ')');
        assert.strictEqual(a.f.alpha.length, a.f.atlasW * a.f.atlasH, 'atlas alpha complete');
    });
});

test('brand: the menu-bar logo is a glyph badge at the bar height; the software header draws it (id8 patch)', () => {
    const G = KR('gauges'), { Canvas } = KR('canvas');
    const b = brandT.miniBadge();
    assert.ok(b.image && b.image.font === 'u2mini' && b.image.sizes.some((x) => x.h === 24) && b.image.sizes.some((x) => x.h === 30));
    const cv = new Canvas(1600, 520); cv.clear(themeT.bg);
    G.frame(cv, themeT, ['Dash', 'Tracks'], 0, [b, { text: 'v1' }]);
    let white = 0;
    for (let y = 4; y < 32; y++) for (let x = 1400; x < 1590; x++) { const i = (y * 1600 + x) * 4; if (cv.d[i] > 200 && cv.d[i + 1] > 200 && cv.d[i + 2] > 200) white++; }
    assert.ok(white > 300, 'logo drawn at the right end (' + white + ' white px)');
});

test('splash: the big logo draws (software canvas)', () => {
    const { Canvas } = KR('canvas'), { Splash } = require(path.join(APP, 'splash'));
    const cv = new Canvas(1600, 520);
    new Splash().draw(cv, themeT, '1');
    let white = 0;
    for (let i = 0; i < cv.d.length; i += 4) if (cv.d[i] > 230 && cv.d[i + 1] > 230 && cv.d[i + 2] > 230) white++;
    assert.ok(white > 40000, 'logo pixels: ' + white);
});

test('trackdb overrides (AiM Tracks-DB-PT): Portimao is the car layout, start / finish from AiM', () => {
    const geo = require(path.join(APP, 'geo'));
    const ov = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'tools', 'trackdb_overrides.json'), 'utf8'));
    const por = TRACKDB.tracks.find((t) => t.id === 'portimao'), est = TRACKDB.tracks.find((t) => t.id === 'estoril');
    assert.ok(Math.abs(por.length_m - 4653) < 60, 'Portimao car layout ~4.65 km: ' + por.length_m);
    assert.strictEqual(por.layout, 'GP (car)');
    // every AiM car point of the splice is on the line
    ov.portimao.splice.forEach((p) => assert.ok(Math.min(...por.line.map((q) => geo.distance(p, q))) < 1, 'splice point on the line'));
    for (const [t, o] of [[por, ov.portimao], [est, ov.estoril]]) {
        const mid = [(t.start_finish.a[0] + t.start_finish.b[0]) / 2, (t.start_finish.a[1] + t.start_finish.b[1]) / 2];
        assert.ok(geo.distance(mid, o.sf_point) < 1, t.id + ' S/F at the AiM point');
        assert.ok(Math.abs(geo.distance(t.start_finish.a, t.start_finish.b) - 30) < 1, t.id + ' gate 30 m');
        assert.strictEqual(t.sf_verified, false); assert.ok(/AiM/.test(t.sf_source));
    }
    // smooth: no sharp bend between neighbouring points on Portimao (the first splice spiked at the hairpin)
    const pl = geo.plane(por.line[0]), L = por.line.map((p) => pl.xy(p)), n = L.length;
    let worst = 0;
    for (let i = 0; i < n; i++) {
        const a = L[(i - 1 + n) % n], b = L[i], c = L[(i + 1) % n];
        const d = Math.abs(((Math.atan2(c[1] - b[1], c[0] - b[0]) - Math.atan2(b[1] - a[1], b[0] - a[0])) * 180 / Math.PI + 540) % 360 - 180);
        worst = Math.max(worst, d);
    }
    assert.ok(worst < 40, 'sharpest bend ' + Math.round(worst) + ' deg');
});

test('splash: only at the app start - not again after a gap in the frames (a car popup, leaving the app)', () => {
    const { Splash } = require(path.join(APP, 'splash'));
    const sp = new Splash();
    assert.ok(sp.active(0)); assert.ok(sp.active(3900)); assert.ok(!sp.active(4000));
    assert.ok(!sp.active(4000 + 60000), 'a minute away (popup / other app): no splash');
});

test('header (GPU, compact): a right: true badge puts the badges at the right end of the room (id8 patch)', () => {
    const G = KR('gauges'), rec = KR('record');
    const r = new rec.Recorder(2000, 100);
    const end = G.header(r, themeT, 0, 0, 1800, 76, 'Track Dash', ['Dash', 'Tracks', 'Stats'], 0, [brandT.miniBadge(), { text: 'v0.1.26', color: 'dim' }], true, true);
    assert.strictEqual(end, 1800, 'header as wide as its room');
    const plain = G.header(new rec.Recorder(2000, 100), themeT, 0, 0, 1800, 76, 'Track Dash', ['Dash', 'Tracks', 'Stats'], 0, [{ text: 'v0.1.26', color: 'dim' }], true, true);
    assert.ok(plain < 1200, 'without it the kit keeps the header short (' + Math.round(plain) + ')');
});

test('Tracks list scrolls past what fits (0.1.35): each track reachable, scroll bar declared', () => {
    const rec = KR('record'), draw = require(path.join(APP, 'draw'));
    const st = new TrackStore(null, quiet, { memoryOnly: true, builtin: TRACKDB.tracks });
    const est = st.get('estoril');
    for (let i = 0; i < 7; i++) st.add(Object.assign({}, est, { id: 'x' + i, name: 'Extra ' + i, builtin: false }));
    const labels = (scroll) => {
        const r = new rec.Recorder(1600, 520); r.own = true; const keys = [];
        r.target = (x, y, w, h, fn, key) => keys.push(key);
        const m = { store: st, gpsState: 'ok', fixAge: 0, track: null, selId: null, trail: new TrailRecorder(), heading: 0, listScroll: scroll };
        draw.tracks(r, themeT, m, new Proxy({}, { get: () => () => {} }));
        return { names: st.tracks.filter((x) => keys.some((k) => String(k).indexOf(x.name) === 0)).map((x) => x.name), max: m.listMaxPx, scroll: r.scroll };
    };
    const top = labels(0), end = labels(1e6);
    assert.strictEqual(st.tracks.length, 12);
    assert.ok(top.names.length >= 6 && top.names.length < 12 && top.scroll && top.scroll.bar, 'a window + a scroll bar');
    assert.ok(top.max > 0);
    assert.ok(end.names.indexOf('Circuito del Jarama') >= 0 && top.names.indexOf('Circuito del Jarama') < 0, 'the last one reachable');
    assert.ok(top.names.indexOf('Extra 0') >= 0);
});

test('hold: 2 s on the map fires once; a short tap, a slide or outside does nothing', () => {
    const { Hold } = require(path.join(APP, 'hold'));
    const R = { x: 16, y: 52, w: 650, h: 450 };
    let h = new Hold({ ms: 2000 });
    assert.strictEqual(h.touch(1, 300, 300, 0, R), true, 'down inside: gesture taken');
    assert.strictEqual(h.tick(1999), null);
    assert.ok(h.view(1000).frac > 0.4 && !h.view(1000).done);
    assert.strictEqual(h.tick(2000), 'fired');
    assert.strictEqual(h.tick(3000), null, 'once per hold');
    assert.ok(h.view(2500).done);
    h.touch(3, 300, 300, 3100, R);
    h = new Hold({ ms: 2000 });
    h.touch(1, 300, 300, 0, R); h.touch(3, 300, 300, 800, R);
    assert.strictEqual(h.tick(5000), null, 'lifted early');
    assert.strictEqual(h.view(100), null, 'a quick tap shows nothing');
    h.touch(1, 300, 300, 0, R); h.touch(2, 360, 300, 500, R);
    assert.strictEqual(h.tick(5000), null, 'slid away');
    assert.strictEqual(h.touch(1, 900, 300, 0, R), false, 'outside: the kit keeps the gesture');
    assert.strictEqual(h.touch(1, 300, 300, 0, null), false, 'no area now (overlay, saved track, splash)');
});

test('hold area stops above the REC LOG button, so a tap on the button reaches it (0.1.49)', () => {
    const draw = require(path.join(APP, 'draw'));
    const G = require(path.join(__dirname, '..', 'kit', 'runtime', 'gauges'));
    const { Recorder } = require(path.join(__dirname, '..', 'kit', 'runtime', 'record'));
    const themes = require(path.join(__dirname, '..', 'kit', 'runtime', 'themes'));
    const t = (themes.theme || themes.default.theme)('m_tricolour');
    const orig = G.button; let btn = null;
    G.button = function (cv, th, x, y, w, h, label) { if (/log/i.test(label)) btn = { x, y, w, h }; return orig.apply(this, arguments); };
    try {
        const r = new Recorder(1600, 520); r.own = true;
        const d = { coolant: 90, oil: 100, speed: 120, gear: 3, throttle: 50, steer: 0, gLong: 0, gLat: 0 };
        const m = { d, demo: true, src: {}, settings: { coolWarn: 110, oilWarn: 130, steerRange: 540, rightBox: 'g' }, tyres: {}, act: {},
            pos: null, trail: { points: () => [], lengthM: () => 0 }, mapTitle: 'Test', max: {}, gear: '3', logBtns: { rec: false, toggleRec() {} } };
        draw.dash(r, t, m);
        assert.ok(btn, 'the REC LOG button is drawn');
        const hr = m.holdRect;
        assert.ok(hr.y + hr.h < btn.y, 'hold area ends above the button: ' + (hr.y + hr.h) + ' < ' + btn.y);
        const { Hold } = require(path.join(APP, 'hold'));
        assert.strictEqual(new Hold().touch(1, btn.x + btn.w / 2, btn.y + btn.h / 2, 0, hr), false, 'a tap on the button is not taken');
    } finally { G.button = orig; }
});

// ---- logger -----------------------------------------------------------------------------------------
test('Recorder: the rows counted before stop are right with any log format (0.1.28 "0 rows" fix)', () => {
    const { FrameLogger } = require(path.join(APP, 'canlog'));
    for (const fmt of ['analyser', 'columns', 'both']) {
        const dir = tmp();
        const rec = new Recorder({ columns: new SessionLogger(dir, quiet, ['t_ms', 'speed_kmh']), analyser: new FrameLogger(dir, quiet) }, () => fmt);
        assert.ok(rec.start(), fmt);
        for (let i = 0; i < 25; i++) rec.row({ t_ms: i * 100, speed_kmh: i });
        const before = rec.status().rows;
        rec.stop();
        assert.strictEqual(before, 25, fmt + ': rows before stop');
        if (fmt === 'analyser') assert.strictEqual(rec.status().rows, 0, 'after stop it falls back to the unused columns logger: why main.js reads it before');
    }
});

test('CSV cells: numbers, empties, booleans, quoting', () => {
    assert.strictEqual(cell(1.23456789), '1.234568');
    assert.strictEqual(cell(null), ''); assert.strictEqual(cell(NaN), ''); assert.strictEqual(cell(undefined), '');
    assert.strictEqual(cell(true), '1');
    assert.strictEqual(cell('a,b'), '"a,b"');
});

test('SessionLogger writes a header and every row by stop()', () => {
    const dir = tmp(), lg = new SessionLogger(dir, quiet, ['t_ms', 'lat', 'lon', 'speed_kmh']);
    assert.ok(lg.start());
    for (let i = 0; i < 25; i++) lg.row({ t_ms: i, lat: 37.1 + i * 1e-5, lon: -7.3, speed_kmh: i % 3 ? 100 : null });
    lg.stop();
    const lines = fs.readFileSync(lg.file, 'utf8').trim().split('\n');
    assert.strictEqual(lines[0], 't_ms,lat,lon,speed_kmh');
    assert.strictEqual(lines.length, 26);
    assert.strictEqual(lines[1], '0,37.1,-7.3,');
    assert.ok(/^\d{8}-\d{6}\.csv$/.test(path.basename(lg.file)));
});

// ---- scalings (BMW's, as in the kit) -----------------------------------------------------------------
test('GPSPositionCAN: offset binary milliarcseconds -> degrees, a fix at once (G87)', () => {
    const { gpsDeg } = require('../apps/mdev_trackdash/inputs.js');
    const { GpsDecoder } = require('../apps/mdev_trackdash/gps.js');
    const enc = (d) => Math.round(d * 3600000) + 2147483648;          // a synthetic point (Braga), not a real fix
    assert.ok(Math.abs(gpsDeg(enc(41.5712)) - 41.5712) < 1e-6);
    assert.ok(Math.abs(gpsDeg(enc(-8.4341)) + 8.4341) < 1e-6);
    assert.strictEqual(gpsDeg(2147483647), null);                     // the catalog default: no fix
    assert.strictEqual(gpsDeg(null), null);
    const g = new GpsDecoder({ info() {}, warn() {} });
    const fix = g.feed({ speedGPSCAN: 32768, statusGPSLatitudeCAN: gpsDeg(enc(41.5712)), statusGPSLongitudeCAN: gpsDeg(enc(-8.4341)) }, Date.now(), 0);
    assert.ok(fix && Math.abs(fix[0] - 41.5712) < 1e-6 && Math.abs(fix[1] + 8.4341) < 1e-6, JSON.stringify(fix));
    assert.strictEqual(g.state().phase, 'ok');
});

test('raw -> real: rpm, speed, temps, g, yaw, throttle, steering, invalid values', () => {
    assert.strictEqual(SC.rpm({ actualValueRPMEngineCrankshaft: 28000 }), 7000);
    assert.strictEqual(SC.rpm({ actualValueRPMEngineCrankshaft: 65535 }), null);
    assert.strictEqual(SC.speed({ speedVehicleCentreOfGravity: 6400 }), 100);
    assert.strictEqual(SC.coolant({ temperatureEngineDrive: 138 }), 90);
    assert.strictEqual(SC.oil({ temperatureEngineOilDrive: 255 }), null);
    assert.ok(Math.abs(SC.gLong({ longitudinalAccelerationCentreOfGravity: 32500 })) < 1e-9);     // 0 m/s^2
    assert.ok(Math.abs(SC.yaw({ yawVelocityVehicle: 32768 })) < 1e-9);                            // 0 deg/s
    // G87: 12 bits, nibbles out of order (logs 2026-11-28): 250 = 0x0FA -> 0xFA0 = 4000 = floored
    const thr = (r) => SC.throttle({ actualValueAngleAcceleratorPedal: r });
    assert.strictEqual(thr(250), 100);
    assert.strictEqual(thr(4089), 99.975);                                                        // 0xFF9 -> 0xF9F = 3999
    assert.strictEqual(thr(0), 0);
    assert.deepStrictEqual([1307, 289, 3617, 1567, 1818, 3863].map((r) => Math.round(thr(r))), [11, 13, 14, 13, 11, 10]);   // one smooth blip
    assert.strictEqual(thr(5000), null);                                                          // not 12 bits: no data
    // values from the G87 (lock-to-lock, parked): centre 32744, full left 41591, full right 23989
    assert.ok(Math.abs(SC.steer({ actualValueSteeringAngleDriver: 32744 })) < 1.1, 'centre');
    assert.ok(SC.steer({ actualValueSteeringAngleDriver: 41591 }) > 380, 'full left: + about 388 deg');
    assert.ok(SC.steer({ actualValueSteeringAngleDriver: 23989 }) < -380, 'full right');
    assert.strictEqual(SC.steer({ actualValueSteeringAngleDriver: 65535 }), null);
    // the CRC message: the same numbers, bytes swapped (seen on the car: 59519 = 0xE87F <-> 32744 = 0x7FE8)
    assert.ok(Math.abs(SC.steerCrc({ actualValueSteeringAngleDriver: 59519 }) - SC.steer({ actualValueSteeringAngleDriver: 32744 })) < 1e-9);
    assert.ok(Math.abs(SC.steerCrc({ actualValueSteeringAngleDriver: 46685 }) - SC.steer({ actualValueSteeringAngleDriver: 23990 })) < 1e-9);
    assert.strictEqual(SC.braking({ statusBrakingDriver: 16 }), false, 'G87 released');
    assert.strictEqual(SC.braking({ statusBrakingDriver: 23 }), true, 'G87 pressed');
});

test('statusBrakingDriver: numbers and German / English enum names', () => {
    assert.strictEqual(SC.braking({ statusBrakingDriver: 1 }), true);
    assert.strictEqual(SC.braking({ statusBrakingDriver: 0 }), false);
    assert.strictEqual(SC.braking({ statusBrakingDriver: 'BREMSE_BETAETIGT' }), true);
    assert.strictEqual(SC.braking({ statusBrakingDriver: 'BREMSE_NICHT_BETAETIGT' }), false);
    assert.strictEqual(SC.braking({}), null);
});

// ---- GPS record decoding (gps.js) -------------------------------------------------------------------
const { GpsDecoder, SCALES } = require(path.join(APP, 'gps'));

/** One record a second from a demo drive, lat / lon encoded in `unit`, wrapped like a SOME/IP struct. */
function gpsDrive(unit, seconds, wrap) {
    const demo = new Demo(), dec = new GpsDecoder(quiet), k = SCALES.find((s) => s.name === unit).k;
    let t = 2e9, last = null, truth = null, odo = 0;
    for (let s = 0; s < seconds; s++) {
        for (let i = 0; i < 10; i++) { t += 100; const before = demo.s; demo.sample(t); odo += (demo.s - before + demo.c.length) % demo.c.length; }
        const d = demo.d;
        truth = demo.pl.ll(demo.c.pts[Math.floor(demo.s / 2) % demo.c.n]);
        const enc = (x) => (unit === 'deg' ? x : Math.round(x / k));
        const rec = wrap(enc(truth[0]), enc(truth[1]), d);
        last = dec.feed(rec, t, odo);
    }
    return { dec, last, truth };
}
const plain = (la, lo, d) => ({ latitude: la, longitude: lo, speedGPSCAN: 18000, statusQualityPositionGPSCAN: 3,
    lateralAcceleration: 123, longitudinalSomething: 456 });

for (const unit of ['1e-7 deg', '180/2^31 deg', 'mas']) {
    test('GPS: integer position in ' + unit + ' -> the unit is learned from wheel distance, fix on the true spot', () => {
        const r = gpsDrive(unit, 40, plain);
        assert.strictEqual(r.dec.state().phase, 'ok', JSON.stringify(r.dec.state()));
        assert.strictEqual(r.dec.state().scale, unit);
        assert.ok(geo.distance(r.last, r.truth) < 1, 'fix within 1 m: ' + geo.distance(r.last, r.truth).toFixed(2));
    });
}

test('GPS: fractional degrees are taken at once', () => {
    const dec = new GpsDecoder(quiet);
    const fix = dec.feed({ pos: { lat: 37.8925123, lng: -7.3420456 } }, 1, 0);
    assert.deepStrictEqual(fix, [37.8925123, -7.3420456]);
    assert.strictEqual(dec.state().scale, 'deg');
    assert.strictEqual(dec.state().lat, 'pos.lat');
});

test('GPS: nested names like positionLatitude / positionLongitude are found', () => {
    const r = gpsDrive('180/2^31 deg', 40, (la, lo) => ({ statusPosition: { positionLatitude: la, positionLongitude: lo }, speedGPSCAN: 1 }));
    assert.strictEqual(r.dec.state().lat, 'statusPosition.positionLatitude');
    assert.strictEqual(r.dec.state().phase, 'ok');
});

test('GPS: a record without position fields says so; lateral / longitudinal are never taken', () => {
    const dec = new GpsDecoder(quiet);
    assert.strictEqual(dec.feed({ speedGPSCAN: 18000, statusQualityPositionGPSCAN: 2, lateralAcc: 5, longitudinalAcc: 7 }, 1, 50), null);
    assert.strictEqual(dec.state().phase, 'nofields');
});

test('GPS: no fix yet (zeros) is no data, and nothing reaches the map while calibrating', () => {
    const dec = new GpsDecoder(quiet);
    assert.strictEqual(dec.feed({ latitude: 0, longitude: 0 }, 1, 0), null);
    assert.strictEqual(dec.state().phase, 'nodata');
    // standing still: the units can't be told apart, so no position yet
    for (let i = 0; i < 5; i++) assert.strictEqual(dec.feed({ latitude: 452063000, longitude: -87672000 }, 1000 * (i + 2), 100), null);
    assert.strictEqual(dec.state().phase, 'calibrating');
});


// ---- 0.1.18: stats, gear, log groups, engine unit reads ------------------------------------------
const { Stats, ViewMax, STATS } = require(path.join(APP, 'stats'));
const { gearOf, selectionOf, gearText } = require(path.join(APP, 'inputs'));
const { COLUMNS, LOG_GROUPS, logColumns } = require(path.join(APP, 'columns'));
const { EngineReads } = require(path.join(APP, 'engine_reads'));
const { UdsGuard } = require(path.join(APP, 'uds_guard'));

test('stats: min / max per direction, distance from speed, reset and hold', () => {
    const s = new Stats();
    s.reset(0);
    s.feed({ speed: 36, rpm: 3000, oil: 90, gLong: -1.1, gLat: 0.8, boost: 1.2 }, 0);
    s.feed({ speed: 36, rpm: 6000, oil: 110, gLong: 0.4, gLat: -1.3, boost: -0.5 }, 1000);
    assert.strictEqual(s.get('speed').max, 36);
    assert.strictEqual(s.get('rpm').max, 6000);
    assert.strictEqual(s.get('gBrake').max, 1.1);
    assert.strictEqual(s.get('gAccel').max, 0.4);
    assert.strictEqual(s.get('gLeft').max, 0.8);
    assert.strictEqual(s.get('gRight').max, 1.3);
    assert.deepStrictEqual(s.get('oil'), { min: 90, max: 110 });
    assert.deepStrictEqual(s.get('boost'), { min: -0.5, max: 1.2 });
    assert.ok(Math.abs(s.distanceM - 10) < 1e-9, '36 km/h for 1 s = 10 m: ' + s.distanceM);
    s.feed({ speed: 36 }, 5000);                                    // a 4 s gap: not counted
    assert.ok(Math.abs(s.distanceM - 10) < 1e-9);
    s.hold(6000);
    s.feed({ speed: 300 }, 6100);
    assert.strictEqual(s.get('speed').max, 36, 'held: no more values');
    assert.strictEqual(s.durationMs(99999), 6000);
    s.reset(7000);
    assert.strictEqual(s.get('speed').max, null);
    assert.strictEqual(s.distanceM, 0);
    assert.strictEqual(STATS.length, 11);
    STATS.forEach((x) => assert.ok(/^stat[A-Z]/.test(x.setting)));
});

test('stats: settings in app.json match STATS and LOG_GROUPS', () => {
    const app = JSON.parse(fs.readFileSync(path.join(APP, 'app.json'), 'utf8')), keys = app.settings.map((x) => x.key);
    STATS.forEach((x) => assert.ok(keys.includes(x.setting), x.setting));
    Object.keys(LOG_GROUPS).forEach((k) => assert.ok(keys.includes(k), k));
    assert.ok(keys.includes('engineReads'));
});

test('view max: highest since reset, g = total of both axes', () => {
    const v = new ViewMax();
    v.feed({ coolant: 90, oil: 100, speed: 50, gLat: 0.6, gLong: -0.8 });
    v.feed({ coolant: 85, oil: 104, speed: 40, gLat: 0.1, gLong: 0.1 });
    assert.deepStrictEqual(v.v, { coolant: 90, oil: 104, speed: 50, g: 1 });
    v.reset();
    assert.strictEqual(v.v.speed, null);
});

test('gear: names and wire numbers, selection enum, text', () => {
    assert.strictEqual(gearOf('G4'), 4); assert.strictEqual(gearOf(6), 4); assert.strictEqual(gearOf(1), -1); assert.strictEqual(gearOf('N_OR_P'), 0);
    assert.deepStrictEqual(selectionOf(7), { stage: 'D', gear: 3 });
    assert.deepStrictEqual(selectionOf('_8'), { stage: 'D', gear: 8 });
    assert.deepStrictEqual(selectionOf('P'), { stage: 'P', gear: 0 });
    assert.strictEqual(selectionOf('INITIALISIERUNG'), undefined);
    assert.strictEqual(gearText(4, 'D'), '4');
    assert.strictEqual(gearText(0, 'P'), 'P');
    assert.strictEqual(gearText(-1, undefined), 'R');
    assert.strictEqual(gearText(0, undefined), 'N');
    assert.strictEqual(gearText(null, null), null);
});

test('log groups: off leaves its columns out, the core always stays', () => {
    assert.deepStrictEqual(logColumns(() => true), COLUMNS);
    const c = logColumns((k) => (k === 'logDriver' || k === 'logRaw' ? false : true));
    ['throttle_pct', 'gear', 'steer_raw'].forEach((x) => assert.ok(!c.includes(x), x));
    ['t_iso', 'lat', 'speed_kmh', 'distance_m', 'rpm', 'g_lat'].forEach((x) => assert.ok(c.includes(x), x));
    const all = [].concat(...Object.keys(LOG_GROUPS).map((k) => LOG_GROUPS[k]));
    all.forEach((x) => assert.ok(COLUMNS.includes(x), 'group column in COLUMNS: ' + x));
});

test('0.1.31: the dead brake / crank torque test is gone (no subscription, no columns)', () => {
    assert.ok(!COLUMNS.includes('brake_torque_raw') && !COLUMNS.includes('torque_crank_raw'));
    assert.ok(!LOG_GROUPS.logRaw.includes('brake_torque_raw'));
    assert.ok(!fs.readFileSync(path.join(APP, 'app.json'), 'utf8').includes('Legacy2SoundDesign'));
});

test('SC: boost (0.01 bar) and gearbox oil (raw - 48)', () => {
    assert.strictEqual(SC.boost({ displayBoostPressure: 145 }), 1.45);
    assert.strictEqual(SC.boost({ displayBoostPressure: 255 }), null);
    assert.strictEqual(SC.gearbox({ valueTemperatureTransmissionOil: 138 }), 90);
    assert.strictEqual(SC.gearbox({ valueTemperatureTransmissionOil: 255 }), null);
});

test('Laps page (1.0.5): Track column always, filters by driver / run / track, list scrolls over the filtered laps', () => {
    const draw = require(path.join(APP, 'draw'));
    const G = require(path.join(__dirname, '..', 'kit', 'runtime', 'gauges'));
    const { Recorder } = require(path.join(__dirname, '..', 'kit', 'runtime', 'record'));
    const themes = require(path.join(__dirname, '..', 'kit', 'runtime', 'themes'));
    const t = (themes.theme || themes.default.theme)('m_tricolour');
    const mk = (run, lap, track, driver) => ({ run, lap, track, name: track.toUpperCase(), driver, ms: 90000 + run * 1000 + lap, diff: 0, best: false });
    const laps = [];
    for (let i = 1; i <= 20; i++) laps.push(mk(1 + (i > 10 ? 1 : 0) + (i > 15 ? 1 : 0), i, i > 15 ? 'jarama' : 'estoril', i % 2 ? 'Driver 1' : 'Driver 2'));
    const o = draw.lapFilterOptions(laps);
    assert.deepStrictEqual(o.driver, ['Driver 1', 'Driver 2']); assert.deepStrictEqual(o.run, [3, 2, 1]); assert.deepStrictEqual(o.track, ['estoril', 'jarama']);
    assert.strictEqual(laps.filter((l) => draw.lapMatches(l, { driver: 'Driver 1', run: null, track: 'jarama' })).length, 2);
    assert.strictEqual(laps.filter((l) => draw.lapMatches(l, {})).length, 20);
    const draws = (v) => { const out = [], texts = [], origB = G.button; G.button = function (cv, th, x, y, w, h, label) { out.push(String(label)); return origB.apply(this, arguments); };
        try { const r = new Recorder(1600, 520); r.own = true; const tx = r.text; r.text = function (s) { texts.push(String(s)); return tx.apply(this, arguments); };
            draw.laps(r, t, v, new Proxy({}, { get: () => () => {} })); } finally { G.button = origB; }
        return { buttons: out.join('|'), texts }; };
    const session = { laps, tracks: [], count: 20, runs: 3, started: '2026-12-08T10:00:00Z' };
    const a = draws({ session });
    assert.ok(a.texts.indexOf('TRACK') >= 0 && a.texts.indexOf('ESTORIL') >= 0, 'Track column with one track too');
    assert.ok(/Driver: All/.test(a.buttons) && /Run: All/.test(a.buttons) && /Track: All/.test(a.buttons));
    const v = { session, listScroll: 0 }; draws(v);
    assert.ok(v.listMaxPx > 0, 'the list scrolls');
    const f = { session, filter: { driver: null, run: 3, track: null } }; const b = draws(f);
    assert.strictEqual(f.listMaxPx, 0, '5 laps fit: no scroll');
    assert.ok(b.texts.indexOf('5 of 20 laps') >= 0 && /Run: 3/.test(b.buttons));
    const m = draws({ session, filterOpen: 'track' });
    assert.ok(/\|All\|ESTORIL\|JARAMA/.test(m.buttons), 'track menu: ' + m.buttons);
    const none = draws({ session, filter: { driver: 'Driver 9' } });
    assert.ok(none.texts.indexOf('No laps match the filter') >= 0);
    const main = fs.readFileSync(path.join(APP, 'main.js'), 'utf8');
    assert.ok(/filter: \(k, val\) => \{ lapFilter = .*lapScroll = 0;/.test(main) && /lapFilter = \{ driver: null, run: null, track: null \}; filterOpen = null;/.test(main));
});

test('Laps page (1.0.5): the right box follows the selected lap: lap info for its session on its track, rows are tap targets', () => {
    const draw = require(path.join(APP, 'draw'));
    const { Recorder } = require(path.join(__dirname, '..', 'kit', 'runtime', 'record'));
    const themes = require(path.join(__dirname, '..', 'kit', 'runtime', 'themes'));
    const t = (themes.theme || themes.default.theme)('m_tricolour');
    const mk = (run, lap, track, ms, vmax) => ({ run, lap, track, name: track.toUpperCase(), driver: 'Driver 1', ms, vmax, date: '2026-12-08T10:00:00Z', diff: 0 });
    const laps = [mk(1, 1, 'estoril', 101000, 230), mk(1, 2, 'estoril', 99000, 236), mk(2, 1, 'jarama', 95000, 250), mk(2, 2, 'estoril', 100500, 241)];
    const tracks = [{ id: 'estoril', ever: { ms: 98000, date: '2026-11-01T10:00:00Z', driver: 'Driver 2' } }, { id: 'jarama', ever: null }];
    const S = { laps, tracks, count: 4, runs: 2, started: '2026-12-08T10:00:00Z' };
    const st = draw.lapStats(S, laps[0]);
    assert.deepStrictEqual(st, { best: 99000, count: 3, top: 241, ever: tracks[0].ever }, 'only the selected lap\'s track');
    const run = (v) => { const texts = [], keys = []; const r = new Recorder(1600, 520); r.own = true;
        const tx = r.text; r.text = function (s) { texts.push(String(s)); return tx.apply(this, arguments); };
        const tg = r.target; r.target = function (x, y, w, h, fn, key) { keys.push(key); return tg.apply(this, arguments); };
        draw.laps(r, t, v, new Proxy({}, { get: () => () => {} })); return { texts, keys }; };
    const a = run({ session: S, sel: laps[0] });
    ['THIS LAP', 'SESSION BEST', 'BEST EVER', 'SESSION LAPS', 'LAP TOP SPEED', 'SESSION TOP SPEED', '1:41.00', '1:39.00', '1:38.00', '3', '230 km/h', '241 km/h']
        .forEach((x) => assert.ok(a.texts.indexOf(x) >= 0, 'shows ' + x + ': ' + a.texts.join('|')));
    assert.ok(a.keys.indexOf('lap_1_1') >= 0 && a.keys.indexOf('lap_2_1') >= 0, 'a row = a tap target');
    assert.ok(run({ session: S }).texts.indexOf('No lap selected') >= 0);
    assert.ok(run({ session: S, sel: laps[0], filterOpen: 'run' }).keys.indexOf('lap_1_1') < 0, 'menu open: rows are not targets');
    const main = fs.readFileSync(path.join(APP, 'main.js'), 'utf8');
    assert.ok(/selectLap: \(run, lap\) => \{ lapSel = \{ run, lap \}; \}/.test(main) && /timer\.lapTrace\(lv\.sel\.run, lv\.sel\.lap\)/.test(main));
});

test('Tracks page (1.0.6): records under the map - best lap, top speed, date, driver, weather', () => {
    const draw = require(path.join(APP, 'draw'));
    const { Recorder } = require(path.join(__dirname, '..', 'kit', 'runtime', 'record'));
    const themes = require(path.join(__dirname, '..', 'kit', 'runtime', 'themes'));
    const { TrackStore } = require(path.join(APP, 'tracks'));
    const t = (themes.theme || themes.default.theme)('m_tricolour');
    const store = new TrackStore(null, null, { memoryOnly: true, builtin: require(path.join(APP, 'trackdb')).tracks });
    const texts = (m) => { const out = []; const r = new Recorder(1600, 520); r.own = true;
        const tx = r.text; r.text = function (s) { out.push(String(s)); return tx.apply(this, arguments); };
        draw.tracks(r, t, Object.assign({ store, track: null, pos: null, gpsState: 'ok', fixAge: 0, heading: 0 }, m), new Proxy({}, { get: () => () => {} })); return out; };
    const best = { ms: 98510, date: '2026-12-08T10:41:00Z', driver: 'Driver 1', ambient: 16, wx: { t: 17.4, code: 2, wind: 12.3, rain: 0 } };
    const top = { kmh: 246, date: '2026-12-08T11:05:00Z', driver: 'Driver 2', ambient: null, wx: null };
    const a = texts({ selId: 'estoril', bestOf: () => best, topOf: () => top });
    ['BEST LAP', '1:38.51', '2026-12-08   Driver 1', 'air 17 C   car 16 C', 'Partly cloudy  wind 12 km/h', 'TOP SPEED', '246 km/h', '2026-12-08   Driver 2', 'weather --']
        .forEach((x) => assert.ok(a.indexOf(x) >= 0, 'shows ' + x + ': ' + a.join('|')));
    assert.ok(texts({ selId: 'estoril', bestOf: () => null, topOf: () => null }).indexOf('No timed laps on this track yet.') >= 0);
});

test('Tracks page (1.0.8 / 1.0.9): no REC LOG button and no GPS status on its map (only the Dash has them)', () => {
    const draw = require(path.join(APP, 'draw'));
    const { Recorder } = require(path.join(__dirname, '..', 'kit', 'runtime', 'record'));
    const themes = require(path.join(__dirname, '..', 'kit', 'runtime', 'themes'));
    const { TrackStore } = require(path.join(APP, 'tracks'));
    const t = (themes.theme || themes.default.theme)('m_tricolour');
    const store = new TrackStore(null, null, { memoryOnly: true, builtin: require(path.join(APP, 'trackdb')).tracks });
    const out = []; const r = new Recorder(1600, 520); r.own = true;
    const tx = r.text; r.text = function (s) { out.push(String(s)); return tx.apply(this, arguments); };
    draw.tracks(r, t, { store, selId: 'estoril', track: null, pos: null, gpsState: 'ok', fixAge: 0, heading: 0,
        logBtns: { rec: false, toggleRec: () => {} }, gpsNoFix: true, gpsHz: 10, gpsSats: 12, bestOf: () => null, topOf: () => null }, new Proxy({}, { get: () => () => {} }));
    assert.ok(!out.some((x) => /REC LOG|STOP LOG|no fix| Hz|No GPS/.test(x)), out.join('|'));
});

/** A fake read-only link: answers 22 F40F (IAT 35 C) and 22 6000 (gearbox 80 C); records every request. */
test('Laps page (1.0.1): Layout <-> Lap info on one button, colour drop-down, speed / G ramp', () => {
    const draw = require(path.join(APP, 'draw'));
    const G = require(path.join(__dirname, '..', 'kit', 'runtime', 'gauges'));
    const { Recorder } = require(path.join(__dirname, '..', 'kit', 'runtime', 'record'));
    const themes = require(path.join(__dirname, '..', 'kit', 'runtime', 'themes'));
    const t = (themes.theme || themes.default.theme)('m_tricolour');
    const orig = G.button;
    const labels = (v) => { const out = []; G.button = function (cv, th, x, y, w, h, label) { out.push(String(label)); return orig.apply(this, arguments); };
        try { const r = new Recorder(1600, 520); r.own = true; draw.laps(r, t, v, new Proxy({}, { get: () => () => {} })); } finally { G.button = orig; }
        return out.join('|'); };
    const session = { laps: [], tracks: [], count: 0, runs: 0, started: '2026-12-08T10:00:00Z' };
    assert.ok(/Layout/.test(labels({ session })), 'Best laps view: Layout button');
    const pts = []; for (let i = 0; i < 60; i++) { const a = i / 60 * 2 * Math.PI; pts.push([40 + Math.sin(a) * 0.003, -20 + Math.cos(a) * 0.004, 80 + i * 2, i / 40]); }
    const lv = { session, layout: true, colour: 'speed', colourOpen: false, layoutTrack: null, trace: { run: 1, lap: 2, ms: 90000, pts } };
    const s1 = labels(lv);
    assert.ok(/Lap info/.test(s1) && /Speed/.test(s1) && !/White/.test(s1), 'layout view: Lap info + colour button, menu shut: ' + s1);
    const s2 = labels(Object.assign({}, lv, { colourOpen: true }));
    ['White', 'Speed', 'Total G', 'Lat G', 'Long G'].forEach((c) => assert.ok(s2.split('|').indexOf(c) >= 0, 'menu lists ' + c));
    labels(Object.assign({}, lv, { colour: 'g', trace: null }));                       // no path yet: draws, no throw
    assert.strictEqual(draw.ramp(0).toLowerCase() !== draw.ramp(1).toLowerCase(), true);
    assert.deepStrictEqual(draw.LAYOUT_COLOURS.map((c) => c[0]), ['white', 'speed', 'g', 'glat', 'glong']);
    assert.ok(/^#ff/.test(draw.longRamp(-1)) && draw.longRamp(1) !== draw.longRamp(-1) && draw.longRamp(0) === '#464a52', 'Long G: braking red, 0 grey, accel green');
    ['glat', 'glong'].forEach((c) => labels(Object.assign({}, lv, { colour: c })));           // old 4-value paths: no throw
    const app = JSON.parse(fs.readFileSync(path.join(APP, 'app.json'), 'utf8'));
    const st = app.settings.find((x) => x.key === 'lapColour');
    assert.ok(st && st.hidden && st.default === 'white');
    assert.deepStrictEqual(st.options.map((o) => o[0]), draw.LAYOUT_COLOURS.map((c) => c[0]));
});

test('track layout zoom (1.0.2): double tap 2x / 4x / whole, + - Fit, drag moves, buttons left to the kit, lines cut to the box', () => {
    const { MapZoom, clipPolyline, MAX_Z } = require(path.join(APP, 'zoom'));
    const area = { x: 900, y: 150, w: 600, h: 300 }, R = { x: 880, y: 100, w: 640, h: 400 }, id = (p) => p;
    const z = new MapZoom(); z.wrap(id, area);
    const tap = (x, y, t0) => { z.touch(1, x, y, t0, R); return z.touch(3, x, y, t0 + 80, R); };
    assert.strictEqual(tap(1000, 200, 0), true); assert.strictEqual(z.z, 1, 'one tap: nothing');
    assert.strictEqual(tap(1000, 200, 250), 'double'); assert.strictEqual(z.z, 2);
    const c = z.wrap(id, area)([1000, 200]);
    assert.deepStrictEqual(c, [1200, 300], 'the tapped spot comes to the centre');
    tap(1200, 300, 2000); tap(1200, 300, 2200); assert.strictEqual(z.z, 4);
    tap(1200, 300, 4000); tap(1200, 300, 4200); assert.strictEqual(z.z, 1, 'third double tap: whole map');
    tap(1000, 200, 6000); tap(1400, 400, 6200); assert.strictEqual(z.z, 1, 'two taps far apart are not a double tap');
    z.zoomIn(); z.zoomIn(); z.zoomIn(); z.zoomIn(); assert.strictEqual(z.z, MAX_Z);
    z.zoomOut(); assert.strictEqual(z.z, MAX_Z / 2);
    const before = z.f.slice();
    z.touch(1, 1200, 300, 9000, R); z.touch(2, 1240, 300, 9050, R); z.touch(2, 1280, 300, 9100, R); z.touch(3, 1280, 300, 9150, R);
    assert.ok(Math.abs(z.f[0] - (before[0] - 80 / z.z)) < 1e-9, 'a drag moves the map with the finger');
    z.touch(1, 1200, 300, 9500, R); z.touch(2, -5000, 300, 9550, R); z.touch(3, -5000, 300, 9600, R);
    assert.strictEqual(z.f[0], area.x + area.w, 'never dragged off the box');
    z.fit(); assert.strictEqual(z.zoomed, false); assert.strictEqual(z.wrap(id, area), id);
    assert.strictEqual(z.touch(1, 10, 10, 0, R), false, 'outside the box: the kit keeps it');
    assert.strictEqual(z.touch(1, 1000, 200, 0, R, [{ x: 990, y: 190, w: 30, h: 30 }]), false, 'on a button: the kit keeps it');
    assert.strictEqual(z.touch(1, 1000, 200, 0, null), false, 'no box now (menu open, popup, other page)');
    const runs = clipPolyline([[0, 0], [10, 0], [10, 10], [-10, 10]], { x: 2, y: -1, w: 6, h: 20 });
    assert.deepStrictEqual(runs, [[[2, 0], [8, 0]], [[8, 10], [2, 10]]]);
    // drawn: + / - / Fit only in layout mode with a map, not while the colour menu is open; buttons in zoomSkip
    const draw = require(path.join(APP, 'draw'));
    const G = require(path.join(__dirname, '..', 'kit', 'runtime', 'gauges'));
    const { Recorder } = require(path.join(__dirname, '..', 'kit', 'runtime', 'record'));
    const themes = require(path.join(__dirname, '..', 'kit', 'runtime', 'themes'));
    const t = (themes.theme || themes.default.theme)('m_tricolour');
    const orig = G.button;
    const run = (v) => { const out = []; G.button = function (cv, th, x, y, w, h, label) { out.push(String(label)); return orig.apply(this, arguments); };
        try { const r = new Recorder(1600, 520); r.own = true; draw.laps(r, t, v, new Proxy({}, { get: () => () => {} })); } finally { G.button = orig; }
        return out; };
    const pts = []; for (let i = 0; i < 60; i++) { const a = i / 60 * 2 * Math.PI; pts.push([40 + Math.sin(a) * 0.003, -20 + Math.cos(a) * 0.004, 100, 1, 0.5, -0.5]); }
    const zz = new MapZoom();
    const v = { session: { laps: [], tracks: [], count: 0, runs: 0, started: '2026-12-08' }, layout: true, colour: 'speed', zoom: zz, trace: { run: 1, lap: 1, ms: 60000, pts } };
    const l1 = run(v);
    assert.ok(['+', '-', 'Fit', 'Lap info'].every((x) => l1.indexOf(x) >= 0), l1.join('|'));
    assert.ok(v.zoomRect && v.zoomSkip.length === 4, 'map box and four button areas (+ 2D / 3D)');
    zz.zoomIn(); run(v);                                                        // zoomed: draws, no throw
    const v2 = Object.assign({}, v, { colourOpen: true });
    assert.ok(run(v2).indexOf('+') < 0, 'menu open: no zoom buttons under it');
});

function fakeLink(sent) {
    return {
        error: null, init: async () => {}, cancel() {},
        physical: async (ecu, sid, data) => {
            sent.push([ecu, sid].concat(data));
            if (ecu === 0x12 && sid === 0x22 && data[0] === 0xF4 && data[1] === 0x0F) return [0x62, 0xF4, 0x0F, 75];
            if (ecu === 0x18 && sid === 0x22 && data[0] === 0x60 && data[1] === 0x00) return [0x62, 0x60, 0x00, 120];
            return [0x7F, sid, 0x31];
        },
    };
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const later = [];      // async tests, run after the sync ones

later.push(['engine reads: IAT and gearbox decoded, only reads leave, stop sends nothing more', async () => {
    const sent = [], er = new EngineReads({ log: quiet, signals: {} }, new UdsGuard(), { link: () => fakeLink(sent) });
    er.run(true);
    await wait(700);
    assert.strictEqual(er.v.iat, 35);
    assert.strictEqual(er.v.gearbox, 80);
    assert.strictEqual(er.status('iat', Date.now()), 'ok');
    sent.forEach((r) => assert.ok(r[1] === 0x22 || r[1] === 0x01, 'read service only: ' + r[1]));
    er.run(false);
    const n = sent.length;
    await wait(1300);
    assert.strictEqual(sent.length, n, 'nothing sent after stop');
}]);

later.push(['engine reads: Stop all (panic) stops it and keeps it stopped', async () => {
    const sent = [], er = new EngineReads({ log: quiet, signals: {} }, new UdsGuard(), { link: () => fakeLink(sent) });
    er.panic(true);
    er.run(true);
    await wait(300);
    assert.strictEqual(sent.length, 0);
    assert.strictEqual(er.on, false);
}]);

test('Driver name: grey "(name)" after the Driver title; None draws nothing; setting in app.json', () => {
    const { driverTag } = require(path.join(APP, 'draw'));
    const calls = [];
    const cv = { textWidth: () => 80, text: (...a) => calls.push(a) };
    const t = { dim: '#8a95a6', text: '#ffffff' };
    driverTag(cv, t, { x: 700, y: 340 }, 'Driver 1');
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0][0], '(Driver 1)');
    assert.strictEqual(calls[0][4], t.dim);
    assert.ok(calls[0][1] > 700 + 18 + 80);
    driverTag(cv, t, { x: 700, y: 340 }, '');
    assert.strictEqual(calls.length, 1);
    const spec = JSON.parse(fs.readFileSync(path.join(APP, 'app.json'), 'utf8'));
    const st = spec.settings.find((x) => x.key === 'driverName');
    assert.strictEqual(st.default, 'Driver 1');
    assert.ok(st.options.some((o) => o[0] === ''));
});

test('Dash tile alert: none under the limit, warn from it, crit from +8 (coolant zones)', () => {
    const { alertLevel } = require(path.join(APP, 'draw'));
    const cz = [{ from: 110, to: 999, color: 'warn' }, { from: 118, to: 999, color: 'crit' }];
    assert.strictEqual(alertLevel(109, cz), null);
    assert.strictEqual(alertLevel(110, cz), 'warn');
    assert.strictEqual(alertLevel(117.9, cz), 'warn');
    assert.strictEqual(alertLevel(118, cz), 'crit');
    assert.strictEqual(alertLevel(null, cz), null);
});

test('Tyres: TPMS record -> wheels (65535 = none), colour by pressure vs the cold target', () => {
    const { tyreLevel } = require(path.join(APP, 'draw'));
    const w = SC.wheels({ actualValuePressureTyreFLH: 230, actualValuePressureTyreFRH: 65535, actualValuePressureTyreRLH: 250, actualValuePressureTyreRRH: 0 }, 'actualValuePressureTyre');
    assert.deepStrictEqual(w, { fl: 230, fr: null, rl: 250, rr: 0 });
    assert.deepStrictEqual(SC.wheels(null, 'x'), { fl: null, fr: null, rl: null, rr: null });
    assert.deepStrictEqual(SC.wheels({ targetPressureTyreFLH: 65533, targetPressureTyreFRH: 65533, targetPressureTyreRLH: 23, targetPressureTyreRRH: 65534 }, 'targetPressureTyre'), { fl: null, fr: null, rl: 23, rr: null }, 'G87 target 65533 = not set');
    const set = { tyreBy: 'temp', tyreColdT: 30, tyreHotT: 60, tyreColdP: 2.2, tyreHotP: 2.8 };
    assert.strictEqual(tyreLevel(25, 2.5, set), 'cold');
    assert.strictEqual(tyreLevel(45, 1.5, set), 'normal');     // by temperature: pressure ignored
    assert.strictEqual(tyreLevel(61, 2.5, set), 'hot');
    assert.strictEqual(tyreLevel(null, 2.5, set), null);
    const byP = Object.assign({}, set, { tyreBy: 'pressure' });
    assert.strictEqual(tyreLevel(80, 2.1, byP), 'cold');
    assert.strictEqual(tyreLevel(80, 2.5, byP), 'normal');
    assert.strictEqual(tyreLevel(10, 2.9, byP), 'hot');
    assert.strictEqual(tyreLevel(40, null, byP), null);
    const both = Object.assign({}, set, { tyreBy: 'both' });
    assert.strictEqual(tyreLevel(45, 2.5, both), 'normal');
    assert.strictEqual(tyreLevel(45, 2.9, both), 'hot');      // pressure hot
    assert.strictEqual(tyreLevel(65, 2.5, both), 'hot');      // temperature hot
    assert.strictEqual(tyreLevel(25, 2.5, both), 'cold');
    assert.strictEqual(tyreLevel(25, 2.9, both), 'hot');      // cold + hot: hot wins
    assert.strictEqual(tyreLevel(null, 2.1, both), 'cold');   // one missing: the other decides
    assert.strictEqual(tyreLevel(null, null, both), null);
    const { COLUMNS: C, LOG_GROUPS: LG } = require(path.join(APP, 'columns'));
    ['fl', 'fr', 'rl', 'rr'].forEach((k) => assert.ok(C.includes('tyre_p_' + k + '_raw') && LG.logRaw.includes('tyre_t_' + k + '_raw')));
    const spec = JSON.parse(fs.readFileSync(path.join(APP, 'app.json'), 'utf8'));
    assert.strictEqual(spec.settings.find((x) => x.key === 'rightBox').default, 'g');
    assert.ok(spec.signals['de.bmw.infotainment.vehicle.TPMS'].statusTyrePressure === 'r');
});

later.push(['engine reads: no link (PC) -> state "no link", no throw', async () => {
    const er = new EngineReads({ log: quiet, signals: {} }, new UdsGuard(), { link: () => ({ init: async () => { throw new Error('no TASU'); }, cancel() {} }) });
    er.run(true);
    await wait(50);
    assert.strictEqual(er.state, 'no link');
    assert.strictEqual(er.status('iat', Date.now()), 'none');
}]);

// ---- 0.1.34: GPS test (gnss_probe.js) ----------------------------------------------------------------------
{
    const G2 = require(path.join(APP, 'gnss_probe'));
    test('gnss probe: scales found against the dash fix; NMEA text; nested lat / lon', () => {
        const ref = [38.744453, -9.289774];
        const g = G2.guess({ lat: 2286963677, lon: 2114040463 }, ref);           // GPSData.GPSPositionCAN raw (owner's diag)
        assert.ok(g && g.scale === 'mas offset 2^31' && Math.abs(g.lat - ref[0]) < 1e-5);
        assert.ok(G2.guess({ lat: 387444530, lon: -92897740 }, ref).scale === '1e-7 deg');
        assert.strictEqual(G2.guess({ lat: 1, lon: 2 }, ref), null);
        const n = G2.nmeaLatLon('$GPGGA,230112.00,3844.66718,N,00917.38644,W,1,08,0.9,40.0,M,,M,,*47');
        assert.ok(Math.abs(n[0] - 38.744453) < 1e-5 && Math.abs(n[1] + 9.289774) < 1e-5);
        assert.deepStrictEqual(G2.latLonRaw([{ fullPositionStructure: { basicPosition: { basicPositionStructure: { latitude: 5, longitude: 6 } } } }]), { lat: 5, lon: 6 });
    });
    later.push(['gnss probe: listens with a fake unit, counts new values, rate, CSV only while recording', async () => {
        const handlers = {}, polls = {};
        const fake = { watch: async (iface, inst, h) => { Object.keys(h).forEach((m) => { handlers[iface.split('.').pop() + '/' + inst + '/' + m] = h[m]; });
            return { available: true, proxy: { getValue: (m) => Promise.resolve(polls[m] || {}) } }; } };
        const raws = [];
        const p = new G2.GnssProbe({ log: quiet, signals: fake }, { onRaw: (k) => raws.push(k) });
        await p.init();
        p.ref = [38.744453, -9.289774];
        const send = handlers['SatellitePositioning/1/updatePosition'];
        assert.ok(send && handlers['NMEARawData/2/GNSSRawDataAll'] && handlers['GPSData/DeadReckoning_internal/GPSPositionCAN']);
        const dir = tmp(), file = p.startCsv(dir, '20261201-230112');
        assert.strictEqual(p.current()[0], 'gnss_20261201-230112.csv');
        send({ delayCounter: 1, nmeaString: '$GPGGA,230112.00,3844.66718,N,00917.38644,W,1,08,0.9,40.0,M,,M,,*47' });
        send({ delayCounter: 1, nmeaString: '$GPGGA,230112.00,3844.66718,N,00917.38644,W,1,08,0.9,40.0,M,,M,,*47' });   // the same again
        send({ delayCounter: 2, nmeaString: '$GPGGA,230112.10,3844.66720,N,00917.38640,W,1,08,0.9,40.0,M,,M,,*47' });
        handlers['NMEARawData/1/GNSSRawDataAll']({ gNSSPositionDegreeOfLatitude: 2286963677, gNSSPositionDegreeOfLongitude: 2114040463 });
        p.stopCsv();
        const e = p.src['SatellitePositioning.updatePosition'];
        assert.strictEqual(e.n, 3); assert.strictEqual(e.changed, 2); assert.strictEqual(e.scale, 'NMEA');
        assert.strictEqual(p.src['NMEARawData.GNSSRawDataAll'].scale, 'mas offset 2^31');
        const rows = fs.readFileSync(file, 'utf8').trim().split('\n');
        assert.strictEqual(rows.length, 1 + 3, 'header + the changed values only');
        assert.ok(/SatellitePositioning\.updatePosition,notify,38\.74445/.test(rows[1]));
        assert.ok(p.summary()[0][0] === 'SatellitePositioning.updatePosition');
        assert.ok(p.report().some((l) => /NMEARawData\.GNSSRawDataAll: listening, 1 msgs/.test(l)));
        assert.ok(raws.length === 3);
        p.stop();
    }]);
    test('gnss probe: app.json declares the sources optional, GPSData keeps instance 1', () => {
        const spec = JSON.parse(fs.readFileSync(path.join(APP, 'app.json'), 'utf8'));
        G2.WATCH.forEach(([iface, inst]) => {
            const e = spec.signals[iface];
            assert.ok(e && e._optional, iface);
            const insts = e._instances === undefined ? ['1'] : [].concat(e._instances);
            assert.ok(insts.indexOf(inst) >= 0, iface + ' instance ' + inst);
        });
        assert.ok(spec.settings.some((s) => s.key === 'gnssProbe' && s.default === true));
    });
}

test('USB probe (0.1.37): devices, drivers, serial port from a fake /sys, verdict', () => {
    const os = require('os'), fs = require('fs'), path = require('path');
    const { UsbProbe } = require('../apps/mdev_trackdash/usb_probe');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'usbp-'));
    const mk = (f, v) => { fs.mkdirSync(path.dirname(root + f), { recursive: true }); fs.writeFileSync(root + f, v); };
    const k = '/lib/modules/' + os.release();
    mk(k + '/modules.builtin', 'kernel/drivers/usb/class/cdc-acm.ko\n');
    mk(k + '/modules.dep', 'kernel/drivers/usb/serial/ftdi_sio.ko: kernel/drivers/usb/serial/usbserial.ko\n');
    fs.mkdirSync(root + '/sys/bus/usb/drivers/usb-storage', { recursive: true });
    fs.mkdirSync(root + '/sys/bus/usb/devices', { recursive: true });
    fs.mkdirSync(root + '/dev', { recursive: true });
    // nothing plugged in yet
    let p = new UsbProbe(root);
    let r = p.scan();
    assert.deepStrictEqual(r.drivers.map((d) => d.state), ['built in', 'missing', 'missing', 'module', 'missing']);
    assert.strictEqual(p.verdict(r).v, 'maybe');
    assert.ok(p.rows().some((x) => x[1] === 'none plugged in'));
    // a GPS on cdc_acm (hub + stick around it)
    const dev = '/sys/bus/usb/devices';
    mk(dev + '/usb1/idVendor', '1d6b');
    mk(dev + '/1-1/bDeviceClass', '09'); mk(dev + '/1-1/idVendor', '05e3');
    mk(dev + '/1-1.1/idVendor', '1546'); mk(dev + '/1-1.1/idProduct', '01a9'); mk(dev + '/1-1.1/manufacturer', 'u-blox AG'); mk(dev + '/1-1.1/product', 'u-blox GNSS receiver');
    fs.mkdirSync(root + dev + '/1-1.1:1.0', { recursive: true });
    fs.mkdirSync(root + '/sys/bus/usb/drivers/cdc_acm', { recursive: true });
    fs.symlinkSync('../../../../sys/bus/usb/drivers/cdc_acm', root + dev + '/1-1.1:1.0/driver');
    fs.writeFileSync(root + '/dev/ttyACM0', '');
    fs.chmodSync(root + '/dev/ttyACM0', 0o600);
    p = new UsbProbe(root); r = p.scan();
    assert.strictEqual(r.devices.length, 1, 'hub and root hub not listed');
    assert.deepStrictEqual(r.devices[0].drivers, ['cdc_acm']);
    assert.strictEqual(r.drivers[0].state, 'loaded');
    assert.strictEqual(p.verdict(r).v, 'yes');
    assert.ok(p.report().some((l) => l.includes('/dev/ttyACM0')));
    assert.ok(p.rows().some((x) => x[0] === 'USB 1546:01a9' && x[1].includes('cdc_acm')));
    assert.deepStrictEqual(p.tiles(), [['USB GPS', 'yes'], ['USB serial', 'cdc_acm']]);
    assert.ok(p.line().includes('u-blox GNSS receiver -> cdc_acm'));
    assert.ok(p.report().some((l) => l.startsWith('usbfs /dev/bus/usb: missing')));
    fs.mkdirSync(root + '/dev/bus/usb/001', { recursive: true });
    mk('/sys/module/module/parameters/sig_enforce', 'Y\n'); mk('/proc/sys/kernel/modules_disabled', '0\n');
    mk('/sys/kernel/security/lockdown', 'none [integrity] confidentiality\n');
    mk(k + '/kernel/drivers/usb/serial/ftdi_sio.ko', Buffer.concat([Buffer.from('ELF..vermagic=6.1.0-test SMP preempt mod_unload aarch64'), Buffer.from([0]), Buffer.from('rest')]));
    p = new UsbProbe(root);
    const rep = p.report().join('\n');
    assert.ok(rep.includes('usbfs /dev/bus/usb: present (1 bus)'), rep);
    assert.ok(rep.includes('signed modules enforced yes, loading disabled no, lockdown integrity, /proc/config.gz missing'), rep);
    assert.ok(rep.includes('vermagic: 6.1.0-test SMP preempt mod_unload aarch64'), rep);
    // nothing readable (PC / no /sys): no throw, unknown
    p = new UsbProbe(path.join(root, 'nope')); assert.strictEqual(p.verdict().v, 'unknown');
    fs.rmSync(root, { recursive: true, force: true });
});

(async () => {
    for (const [name, fn] of later) { await fn(); passed++; console.log('ok   ' + name); }
    console.log('\n' + passed + ' tests passed');
    process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
