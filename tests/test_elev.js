'use strict';
/**
 * Track Dash elev.js + view3d.js (1.0.11): track heights from USB GPS laps (noisy, shifted between laps) and from terrain
 * data (fake get, no network), the 3D drawing and its drag control. A made-up circle track, no real place.
 */
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const os = require('os');
const APP = path.join(__dirname, '..', 'apps', 'mdev_trackdash');
const Module = require('module'), resolve = Module._resolveFilename;      // the app's ./kit/ = kit/runtime
Module._resolveFilename = function (req, parent, ...rest) {
    if (req.indexOf('./kit/') === 0) req = path.join(__dirname, '..', 'kit', 'runtime', req.slice(6));
    return resolve.call(this, req, parent, ...rest);
};
const { Elevation, demUrl } = require(path.join(APP, 'elev'));
const { Orbit, render, exagFor, YAW0, PITCH0 } = require(path.join(APP, 'view3d'));
const geo = require(path.join(APP, 'geo'));

let passed = 0;
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

// a made-up 2 km circle; true height = a 20 m hill: h(a) = 100 + 10 sin(a)
const O = [10, 10], pl = geo.plane(O), RAD = 2000 / (2 * Math.PI);
const ll = (a, r) => pl.ll([Math.cos(a) * (r || RAD), Math.sin(a) * (r || RAD)]);
const track = { id: 'ring', name: 'Ring', line: Array.from({ length: 200 }, (_, i) => ll(i / 200 * 2 * Math.PI)) };
const trueH = (a) => 100 + 10 * Math.sin(a);
// a lap: 10 Hz at ~140 km/h (~3.9 m), 2 m off the line, its altitude shifted by `shift` and noisy (+-2.5 m)
let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const lap = (shift, cover) => {
    const n = Math.round(2000 / 3.9 * (cover || 1)), out = [];
    for (let i = 0; i < n; i++) { const a = i / 513 * 2 * Math.PI, p = ll(a, RAD + 2); out.push([p[0], p[1], 140, 1, 0.5, 0, trueH(a) + shift + (rnd() - 0.5) * 5]); }
    return out;
};
const binAngle = (R, i) => { const q = pl.xy(R.pl.ll(R.bins[i])); return Math.atan2(q[1], q[0]); };   // (bins are local to the line's first point)

test('ref: bins every ~10 m along the closed line; locate puts lap points on them (off the line = null)', () => {
    const e = new Elevation(null);
    const R = e.ref(track);
    assert.ok(R.closed && R.n === Math.round(R.total / 10) && Math.abs(R.total - 2000) < 5, R.n + ' / ' + R.total);
    const idx = e.locate(track, [ll(0.001, RAD + 3), ll(Math.PI, RAD - 5), ll(1, RAD + 80), null]);
    assert.ok(idx[0] === 0 && Math.abs(idx[1] - R.n / 2) <= 1 && idx[2] === null && idx[3] === null, JSON.stringify(idx));
});

test('GPS profile: laps averaged and shifted to each other (height drift between sessions), outliers left out', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elev-'));
    const e = new Elevation(dir);
    assert.strictEqual(e.profile(track), null, 'nothing yet');
    assert.ok(e.addLap(track, lap(0)) && e.addLap(track, lap(+6)) && e.addLap(track, lap(-4)));
    const P = e.profile(track), R = e.ref(track);
    assert.ok(P.src === 'gps' && P.laps === 3 && P.h.length === R.n);
    // shape right within ~1.5 m (relative heights: the first lap sets the level)
    let worst = 0; P.h.forEach((h, i) => { worst = Math.max(worst, Math.abs(h - trueH(binAngle(R, i)))); });
    assert.ok(worst < 1.6, 'worst ' + worst.toFixed(2) + ' m');
    assert.ok(Math.abs(P.hi - P.lo - 20) < 2.5, 'relief ' + (P.hi - P.lo).toFixed(1));
    // kept in data/elev.json; a new instance reads it
    const e2 = new Elevation(dir);
    assert.strictEqual(e2.profile(track).laps, 3);
    // a lap with no altitude (car GPS) or half a lap: not used
    assert.ok(!e.addLap(track, lap(0).map((p) => p.slice(0, 6))) && !e.addLap(track, lap(0, 0.4)));
    // a changed line (other point count) starts the track again
    const t2 = Object.assign({}, track, { line: track.line.slice(0, 150) });
    assert.strictEqual(e.profile(t2), null);
});

test('terrain data: asked once while there is no profile, batched by 100, bins interpolated; GPS laps win', async () => {
    const urls = [];
    const get = async (u) => {
        urls.push(u);
        const la = u.match(/latitude=([^&]+)/)[1].split(',').map(Number), lo = u.match(/longitude=([^&]+)/)[1].split(',').map(Number);
        return { elevation: la.map((x, i) => { const q = pl.xy([x, lo[i]]); return trueH(Math.atan2(q[1], q[0])); }) };
    };
    const e = new Elevation(null, null, { get });
    assert.ok(e.demNeeded(track, 0));
    assert.ok(await e.fetchDem(track));
    assert.strictEqual(urls.length, 1, 'a 2 km track = 67 points, one request');
    assert.ok(urls[0].indexOf('https://api.open-meteo.com/v1/elevation?latitude=') === 0);
    assert.ok(!e.demNeeded(track, 1e12), 'has heights: no more requests');
    const P = e.profile(track), R = e.ref(track);
    assert.strictEqual(P.src, 'dem');
    let worst = 0; P.h.forEach((h, i) => { worst = Math.max(worst, Math.abs(h - trueH(binAngle(R, i)))); });
    assert.ok(worst < 0.8, 'worst ' + worst.toFixed(2));
    e.addLap(track, lap(3));
    assert.strictEqual(e.profile(track).src, 'gps');
    // a long track: batches of 100 points, 400 at most
    const big = { id: 'big', line: Array.from({ length: 400 }, (_, i) => ll(i / 400 * 2 * Math.PI, 3000)) };
    urls.length = 0; await e.fetchDem(big);
    assert.strictEqual(urls.length, 4);
    assert.strictEqual(demUrl([[1.234567, -2.5]]), 'https://api.open-meteo.com/v1/elevation?latitude=1.23457&longitude=-2.50000');
});

test('terrain data failure: offline, tried again after 15 min, 3 tries at most', async () => {
    const e = new Elevation(null, null, { get: async () => { throw new Error('getaddrinfo ENOTFOUND'); } });
    assert.ok(!(await e.fetchDem(track)) && e.state === 'offline' && e.fail === 1);
    const t0 = e.tries.get('ring').at;
    assert.ok(!e.demNeeded(track, t0 + 60000) && e.demNeeded(track, t0 + 15 * 60000));
    await e.fetchDem(track); await e.fetchDem(track);
    assert.ok(!e.demNeeded(track, Date.now() + 3600000), 'gave up after 3');
});

test('view3d: height stretch, the drawing (walls + ribbon), drag turns / tilts, double tap resets', () => {
    const e = new Elevation(null); e.demoHills(track);
    const R = e.ref(track), P = e.profile(track);
    assert.ok(exagFor(R.bins, P.h) >= 1 && exagFor(R.bins, P.h) <= 10 && exagFor(R.bins, null) === 1);
    const ops = { fill: 0, polyline: 0, circle: 0 };
    const cv = { fill() { ops.fill++; }, polyline() { ops.polyline++; }, circle() { ops.circle++; } };
    const r = render(cv, {}, { x: 0, y: 0, w: 800, h: 400 }, { bins: R.bins, h: P.h, closed: true, colours: R.bins.map(() => '#ffffff'), yaw: YAW0, pitch: PITCH0, sf: 0, accent: '#ff0000', text: '#ffffff', bg: '#000000' });
    assert.ok(r.exag >= 1 && ops.fill > 100 && ops.polyline > 100 && ops.circle === 1, JSON.stringify(ops));
    const o = new Orbit(), rect = { x: 0, y: 0, w: 800, h: 400 };
    assert.ok(!o.touch(1, 900, 10, 0, rect, []), 'outside: not taken');
    assert.ok(o.touch(1, 100, 100, 0, rect, []) && o.touch(2, 200, 140, 10, rect, []) && o.touch(3, 200, 140, 20, rect, []));
    assert.ok(o.turned && o.yaw !== YAW0 && o.pitch > PITCH0);
    o.touch(1, 50, 50, 1000, rect, []); o.touch(3, 50, 50, 1050, rect, []);
    o.touch(1, 52, 51, 1200, rect, []); assert.strictEqual(o.touch(3, 52, 51, 1250, rect, []), 'double');
    assert.ok(!o.turned, 'reset');
    o.pitch = 80; o.touch(1, 10, 10, 5000, rect, []); o.touch(2, 10, 300, 5010, rect, []); o.touch(3, 10, 300, 5020, rect, []);
    assert.ok(o.pitch <= 85, 'tilt kept in range');
});

test('Laps page: 2D / 3D button, the 3D view draws, its texts; main.js wires heights, terrain and touch', () => {
    const draw = require(path.join(APP, 'draw'));
    const { Recorder } = require(path.join(__dirname, '..', 'kit', 'runtime', 'record'));
    const themes = require(path.join(__dirname, '..', 'kit', 'runtime', 'themes'));
    const t = (themes.theme || themes.default.theme)('m_tricolour');
    const e = new Elevation(null); e.demoHills(track);
    const pts = lap(0);
    const run = (v) => { const out = []; const r = new Recorder(1600, 520); r.own = true;
        const tx = r.text; r.text = function (s) { out.push(String(s)); return tx.apply(this, arguments); };
        draw.laps(r, t, v, new Proxy({}, { get: () => () => {} })); return out; };
    const base = { session: { laps: [], tracks: [], count: 0, runs: 0, started: '2026-12-08' }, layout: true, layoutTrack: track, trace: { run: 1, lap: 1, ms: 60000, pts } };
    assert.ok(run(Object.assign({ colour: 'white' }, base)).indexOf('3D') >= 0, '2D layout offers 3D');
    const v3 = Object.assign({ colour: 'white', view3d: true, orbit: new Orbit(), elev: { ref: e.ref(track), prof: e.profile(track), state: 'idle', lapBins: e.locate(track, pts), sfBin: 0 } }, base);
    const a = run(v3);
    assert.ok(a.indexOf('2D') >= 0 && a.some((x) => /^Heights: made up \(demo\)   x\d+ height$/.test(x)) && a.indexOf('Drag to turn and tilt') >= 0, a.join('|'));
    assert.ok(!a.includes('+') && !a.includes('Fit'), 'no zoom buttons in 3D');
    assert.ok(v3.zoomRect && v3.zoomSkip.length === 3, "3D: Lap info, colour, 2D (no zoom buttons)");
    const sp = run(Object.assign({}, v3, { colour: 'speed' }));
    assert.ok(sp.indexOf('140 km/h') >= 0, 'speed legend: ' + sp.join('|'));
    const none = run(Object.assign({}, v3, { elev: { ref: e.ref(track), prof: null, state: 'asking', lapBins: null } }));
    assert.ok(none.indexOf('Heights: asking for terrain data...') >= 0);
    const noLine = run(Object.assign({}, v3, { elev: { ref: null } }));
    assert.ok(noLine.indexOf('No 3D view') >= 0);
    const main = fs.readFileSync(path.join(APP, 'main.js'), 'utf8');
    assert.ok(/timer\.sample\(f\.lat, f\.lon, G\.isNum\(f\.kmh\) \? f\.kmh : d\.speed, gTot, d\.gLat, d\.gLong, f\.alt, f\.utc, ch\)/.test(main), 'USB GPS altitude in the lap path');
    assert.ok(/if \(!dm && e\.path\) \{ const T = timer\.lapTrace\(e\.run, e\.lap\), tr = realStore\.get\(e\.track\); if \(T && tr\) elev\.addLap\(tr, T\.pts\); \}/.test(main));
    assert.ok(/S\.get\('weatherNet'\) !== false && E\.demNeeded\(tr3, now\)\) E\.fetchDem\(tr3\)/.test(main), 'terrain only with the internet setting on');
    assert.ok(/const zt = \(\) => \(page === P_TRACKS \? trkOrbit : page === P_ANALYSIS \? anaCur : lap3d \? orbit : zoom\);/.test(main));
});

test('Tracks page (1.0.12): 2D / 3D on the saved track and on a new circuit / stage drawing (its USB GPS heights)', () => {
    const draw = require(path.join(APP, 'draw'));
    const { Recorder } = require(path.join(__dirname, '..', 'kit', 'runtime', 'record'));
    const themes = require(path.join(__dirname, '..', 'kit', 'runtime', 'themes'));
    const { TrackStore } = require(path.join(APP, 'tracks'));
    const t = (themes.theme || themes.default.theme)('m_tricolour');
    const store = new TrackStore(null, null, { memoryOnly: true, builtin: [Object.assign({ detect: { lat: 10, lon: 10, radius_m: 600 } }, track)] });
    const e = new Elevation(null); e.demoHills(track);
    const run = (m) => { const out = []; const r = new Recorder(1600, 520); r.own = true;
        const tx = r.text; r.text = function (s) { out.push(String(s)); return tx.apply(this, arguments); };
        const M = Object.assign({ store, selId: 'ring', track: null, pos: null, gpsState: 'ok', fixAge: 0, heading: 0, bestOf: () => null, topOf: () => null }, m);
        draw.tracks(r, t, M, new Proxy({}, { get: () => () => {} })); Object.assign(m, { orbitRect: M.orbitRect, orbitSkip: M.orbitSkip }); return out; };
    const m2 = {}; assert.ok(run(m2).indexOf('3D') >= 0 && !m2.orbitRect && m2.orbitSkip.length === 1, '2D: offers 3D');
    const m3 = { trk3d: true, orbit: new Orbit(), elevOf: (tr) => ({ ref: e.ref(tr), prof: e.profile(tr), state: 'idle', sfBin: 0 }) };
    const a = run(m3);
    assert.ok(a.indexOf('2D') >= 0 && a.some((x) => /^Heights: made up \(demo\)   x\d+ height$/.test(x)) && m3.orbitRect, a.join('|'));
    // a stage being recorded: its own heights (alt per point), else flat with a note
    const line = Array.from({ length: 120 }, (_, i) => ll(i / 200 * 2 * Math.PI));
    const make = { kind: 'stage', state: 'rec', line, alt: line.map((_, i) => 100 + i * 0.2), name: 'Stage x', start: null, finish: null };
    const d3 = run({ trk3d: true, orbit: new Orbit(), make });
    assert.ok(d3.some((x) => /^Heights: USB GPS, this drive   x\d+ height$/.test(x)), d3.join('|'));
    const flat = run({ trk3d: true, orbit: new Orbit(), make: Object.assign({}, make, { alt: line.map(() => null) }) });
    assert.ok(flat.indexOf('No heights: they come from the USB GPS') >= 0);
    // maker.js keeps the altitude beside each point; a saved drive seeds the track's heights
    const { Maker } = require(path.join(APP, 'maker'));
    const mk = new Maker(null, null);
    mk.start('stage', line[0], 90, 0);
    line.slice(1).forEach((p, i) => mk.feed(p, 90, (i + 1) * 100, 100 + i));
    const v = mk.view();
    assert.ok(v.alt.length === v.line.length && v.alt[0] === null && v.alt[5] === 104, JSON.stringify(v.alt.slice(0, 6)));
    const main = fs.readFileSync(path.join(APP, 'main.js'), 'utf8');
    assert.ok(/mk\(\)\.feed\(ll, pos\.heading\(\), now, useExt && ext\.last \? ext\.last\.alt : null\)/.test(main) && /elev\.addLap\(tr, v\.line\.map/.test(main));
});

test('Dash (1.0.13): 2D / 3D button on a saved track, 3D = fixed view with the car on the ribbon; none on the live trail', () => {
    const draw = require(path.join(APP, 'draw'));
    const { Recorder } = require(path.join(__dirname, '..', 'kit', 'runtime', 'record'));
    const themes = require(path.join(__dirname, '..', 'kit', 'runtime', 'themes'));
    const t = (themes.theme || themes.default.theme)('m_tricolour');
    const e = new Elevation(null); e.demoHills(track);
    const elevOf = (tr) => ({ ref: e.ref(tr), prof: e.profile(tr), sfBin: 0, dotBin: (p) => e.locate(tr, [p])[0] });
    const run = (extra) => { const out = [], ops = { circle: 0, fill: 0 }; const r = new Recorder(1600, 520); r.own = true;
        const tx = r.text; r.text = function (s) { out.push(String(s)); return tx.apply(this, arguments); };
        const ci = r.circle; r.circle = function () { ops.circle++; return ci.apply(this, arguments); };
        const fi = r.fill; r.fill = function () { ops.fill++; return fi.apply(this, arguments); };
        draw.dash(r, t, Object.assign({ d: {}, src: {}, settings: {}, tyres: {}, act: {}, pos: ll(1), heading: 0, fixAge: 0, gpsState: 'ok', track,
            trail: { points: () => [], lengthM: () => 0 }, mapTitle: 'Ring', max: {}, act3d: () => {}, elevOf }, extra)); return { out, ops }; };
    const a = run({});
    assert.ok(a.out.indexOf('3D') >= 0 && a.ops.fill === 0, '2D: button, no walls');
    const b = run({ dash3d: true });
    assert.ok(b.out.indexOf('2D') >= 0 && b.ops.fill > 50 && b.ops.circle >= 4 && b.out.indexOf('Drag to turn and tilt') < 0, 'walls, car dot, no drag hint');
    assert.ok(run({ track: null, dash3d: true }).out.indexOf('2D') < 0, 'live trail: no button');
    const main = fs.readFileSync(path.join(APP, 'main.js'), 'utf8');
    assert.ok(/dash3d: \(\) => \{ dash3d = !dash3d; S\.set\('dash3d', dash3d\); \}/.test(main), 'kept in a hidden setting');
});

test('built-in tracks: measured ground heights (1.0.19) for every line point, sane, and they win', async () => {
    const H = require(path.join(APP, 'track_heights')).heights, T = require(path.join(APP, 'trackdb')).tracks;
    // published facts to check against: the Nordschleife climbs ~300 m; the others 15-35 m
    const relief = { nurburgring_nordschleife: [270, 320], estoril: [15, 35], portimao: [20, 40], jerez: [12, 30], jarama: [20, 40] };
    T.forEach((t) => {
        const B = H[t.id];
        assert.ok(B, t.id + ' has heights');
        assert.strictEqual(B.n, t.line.length); assert.strictEqual(B.h.length, t.line.length);
        assert.ok(B.h.every((x) => typeof x === 'number' && x > -50 && x < 1000), t.id + ' heights in range');
        const r = Math.max(...B.h) - Math.min(...B.h), want = relief[t.id];
        assert.ok(want && r >= want[0] && r <= want[1], t.id + ' relief ' + r.toFixed(1));
        // no spikes: next points (~5 m apart) never more than 3 m apart in height
        B.h.forEach((x, i) => { if (i) assert.ok(Math.abs(x - B.h[i - 1]) < 3, t.id + ' step at ' + i); });
        assert.ok(/LiDAR|Copernicus/.test(B.src));
    });
    const est = T.find((t) => t.id === 'estoril'), e = new Elevation(null);
    const P = e.profile(est);
    assert.strictEqual(P.src, 'survey'); assert.ok(/Copernicus/.test(P.label));
    assert.strictEqual(P.h.length, e.ref(est).n);
    assert.ok(Math.abs(P.lo - Math.min(...H.estoril.h)) < 1 && Math.abs(P.hi - Math.max(...H.estoril.h)) < 1);
    assert.strictEqual(e.demNeeded(est, Date.now()), false, 'no terrain request for a measured track');
    // made-up hills (the demo) do not replace it; neither would GPS laps (profile() takes the survey first)
    e.demoHills(est);
    assert.strictEqual(e.profile(est).src, 'survey');
    // the user's copy of a built-in (same id and line) keeps them; another line (other point count) does not
    assert.strictEqual(e.profile(Object.assign({}, est, { from_builtin: true, sectors: [] })).src, 'survey');
    const other = Object.assign({}, est, { line: est.line.slice(0, -5) });
    const e2 = new Elevation(null); assert.strictEqual(e2.profile(other), null);
    assert.ok(e2.demNeeded(other, Date.now()));
    const src = fs.readFileSync(path.join(APP, 'draw.js'), 'utf8');
    assert.strictEqual((src.match(/prof\.src === 'survey' \? 'Heights: ' \+ prof\.label/g) || []).length, 2, 'labelled in both 3D views');
});

(async () => {
    for (const [name, fn] of tests) { await fn(); passed++; console.log('ok   ' + name); }
    console.log(passed + ' passed');
})().catch((e) => { console.error(e); process.exit(1); });
