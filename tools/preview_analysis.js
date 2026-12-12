'use strict';
/**
 * preview_analysis.js - PNGs of Track Dash's Analysis page (apps/mdev_trackdash/draw.js analysis) with two MADE-UP laps
 * of Estoril (its public outline from trackdb.js; speeds, pedals and engine values invented from the corners' radii).
 * No real names, no real laps.
 *
 *   node tools/preview_analysis.js [outDir]
 */
const path = require('path'), fs = require('fs');
const root = path.join(__dirname, '..');
const Module = require('module'), resolve = Module._resolveFilename;   // the app's ./kit/ = kit/runtime
Module._resolveFilename = function (req, parent, ...rest) {
    if (req.indexOf('./kit/') === 0) req = path.join(root, 'kit', 'runtime', req.slice(6));
    return resolve.call(this, req, parent, ...rest);
};
const K = (m) => require(path.join(root, 'kit/runtime', m));
const { Canvas } = K('canvas'), themes = K('themes'), G = K('gauges'), rec = K('record');
const APP = path.join(root, 'apps/mdev_trackdash');
const draw = require(path.join(APP, 'draw'));
const ana = require(path.join(APP, 'analysis'));
const geo = require(path.join(APP, 'geo'));
const { lapText } = require(path.join(APP, 'laps'));
require(path.join(APP, 'brand')).register(K('fonts'));

const outDir = path.resolve(process.argv[2] || path.join(root, 'preview', 'analysis'));
fs.mkdirSync(outDir, { recursive: true });
const t = (themes.theme || themes.default.theme)('m_tricolour');
const est = require(path.join(APP, 'trackdb')).tracks.find((x) => x.id === 'estoril');

/**
 * A made-up lap: grip (lateral g at the limit), brake (g), accel (g), offset (m to the side of the outline, a different
 * line), lateBrake (shorter braking into the hairpin). Returns { ms, pts } in laps.js sample() format.
 */
function makeLap(o) {
    const pl = geo.plane(est.line[0]), n = est.line.length;
    const xy = est.line.map((q) => pl.xy(q));
    const rad = xy.map((q, i) => {
        const a = xy[(i - 6 + n) % n], c = xy[(i + 6) % n];
        const ab = Math.hypot(q[0] - a[0], q[1] - a[1]), bc = Math.hypot(c[0] - q[0], c[1] - q[1]), ac = Math.hypot(c[0] - a[0], c[1] - a[1]);
        const area2 = Math.abs((q[0] - a[0]) * (c[1] - a[1]) - (q[1] - a[1]) * (c[0] - a[0]));
        return area2 < 1e-6 ? 1e5 : (ab * bc * ac) / (2 * area2);
    });
    const seg = (i) => Math.hypot(xy[(i + 1) % n][0] - xy[i][0], xy[(i + 1) % n][1] - xy[i][1]);
    const v = rad.map((r) => Math.min(255 / 3.6, Math.sqrt(o.grip * 9.81 * r)));
    for (let k = 0; k < 3; k++) {
        for (let i = 0; i < n; i++) { const j = (i + 1) % n; v[j] = Math.min(v[j], Math.sqrt(v[i] * v[i] + 2 * o.accel * 9.81 * seg(i))); }
        for (let i = n - 1; i >= 0; i--) { const j = (i + 1) % n; const b = o.brake * (o.late && o.late(i / n) ? 1.25 : 1); v[i] = Math.min(v[i], Math.sqrt(v[j] * v[j] + 2 * b * 9.81 * seg(i))); }
    }
    let tms = 0;
    const pts = [];
    // pedals from the acceleration smoothed over +-5 points (the raw outline is a little jagged)
    const acc = xy.map((q, i) => { const j = (i + 1) % n; return (v[j] * v[j] - v[i] * v[i]) / (2 * Math.max(0.5, seg(i))) / 9.81; });
    const sm = acc.map((x, i) => { let a = 0; for (let k = -5; k <= 5; k++) a += acc[(i + k + n) % n]; return a / 11; });
    for (let i = 0; i < n; i++) {
        const j = (i + 1) % n, along = (v[j] * v[j] - v[i] * v[i]) / (2 * Math.max(0.5, seg(i))) / 9.81, latG = v[i] * v[i] / rad[i] / 9.81;
        const cr = (xy[(i + 1) % n][0] - xy[i][0]) * (xy[(i + 2) % n][1] - xy[(i + 1) % n][1]) - (xy[(i + 1) % n][1] - xy[i][1]) * (xy[(i + 2) % n][0] - xy[(i + 1) % n][0]);
        const sgn = cr >= 0 ? 1 : -1, kmh = v[i] * 3.6;
        const gear = kmh < 70 ? 2 : kmh < 105 ? 3 : kmh < 140 ? 4 : kmh < 175 ? 5 : kmh < 215 ? 6 : 7;
        const rpm = Math.round(Math.min(7200, 1500 + kmh / [0, 0, 70, 105, 140, 175, 215, 260][gear] * 5600));
        const thr = sm[i] > 0.05 ? Math.min(100, 55 + sm[i] * 90) : sm[i] < -0.1 ? 0 : 25;
        const brk = sm[i] < -0.1 ? Math.min(100, -sm[i] / 1.3 * 100) : 0;
        // a little to the side of the outline (another line through the corners)
        const nx = -(xy[j][1] - xy[i][1]) / Math.max(0.1, seg(i)), ny = (xy[j][0] - xy[i][0]) / Math.max(0.1, seg(i));
        const ll = pl.ll([xy[i][0] + nx * o.offset * sgn, xy[i][1] + ny * o.offset * sgn]);
        const r2 = (x) => Math.round(x * 100) / 100;
        pts.push([Math.round(ll[0] * 1e6) / 1e6, Math.round(ll[1] * 1e6) / 1e6, Math.round(kmh * 10) / 10, r2(Math.hypot(latG, along)), r2(sgn * latG), r2(along), 90 + 20 * Math.sin(i / n * 6.28),
            Math.round(tms), Math.round(thr), Math.round(brk), Math.round(sgn * Math.min(160, 1500 / Math.max(10, rad[i]))), rpm, gear,
            r2(Math.max(-0.6, thr / 100 * 1.7 - 0.6)), 31 + Math.round(i / n * 30) / 10, 112 + Math.round(i / n * 40) / 10, 98 + Math.round(i / n * 10) / 10,
            86 + Math.round(i / n * 60) / 10, Math.round(sgn * v[i] / Math.max(10, rad[i]) * 180 / Math.PI * 10) / 10]);   // gearbox oil, yaw (1.0.16)
        tms += seg(i) / Math.max(1, (v[i] + v[j]) / 2) * 1000;
    }
    return { ms: Math.round(tms), pts };
}

const LA = makeLap({ grip: 1.42, brake: 1.05, accel: 0.62, offset: 0, late: (f) => f > 0.62 && f < 0.75 });
const LB = makeLap({ grip: 1.36, brake: 1.0, accel: 0.6, offset: 1.2 });
const lapA = { track: 'estoril', name: 'Estoril', run: 2, lap: 3, ms: LA.ms, driver: 'Driver 1', path: true, best: true };
const lapB = { track: 'estoril', name: 'Estoril', run: 1, lap: 4, ms: LB.ms, driver: 'Driver 2', path: true };
const label = (l) => 'R' + l.run + ' L' + l.lap + '  ' + lapText(l.ms) + '  ' + l.driver;
const choicesA = [lapA, lapB].concat([1, 2, 3].map((k) => ({ run: 1, lap: k, ms: LB.ms + 900 * k, driver: 'Driver 2' }))).map((l) => ({ key: 'lap:' + l.run + '.' + l.lap, label: label(l), run: l.run, lap: l.lap, best: l.best }));
const refB = { key: 'ref:all', label: 'Best ever  ' + lapText(LA.ms - 420) + '  Driver 1  2026-11-15', ms: LA.ms - 420 };
const choicesB = [{ key: 'none', label: 'None' }, refB].concat(choicesA.slice(1));
const act = {};

const shot = (name, o) => {
    o = o || {};
    const P = o.P !== undefined ? o.P : ana.prepare(LA, o.single ? null : LB, { splits: o.splits });
    const cur = new ana.Cursor(); cur.reset(P ? P.len : 0);
    if (o.cursor) o.cursor(cur, P);
    const B = o.single ? null : { key: 'lap:1.4', label: label(lapB), ms: LB.ms };
    const v = { A: o.noLap ? null : lapA, B, P, cur, graphs: o.graphs || ana.DEFAULT_GRAPHS.slice(), graphScroll: o.scroll ? o.scroll * 98 : 0, pick: o.pick || null, pickPage: 0,
        choicesA, choicesB, aKey: 'lap:2.3', bKey: o.single ? 'none' : 'lap:1.4', several: false, track: est };
    const r = new rec.Recorder(1600, 520); r.own = true;
    r.clear(t.bg);
    G.frame(r, t, ['Dash', 'Laps', 'Analysis', 'Tracks', 'Stats'], 2, [{ text: 'v' + require(path.join(APP, 'app.json')).version, color: 'dim' }]);
    draw.analysis(r, t, v, act);
    const cv = new Canvas(1600, 520);
    rec.play(r.words(), cv);
    fs.writeFileSync(path.join(outDir, name), cv.png());
};

// where lap A brakes later (the hairpin): the line there
const atHairpin = (c, P) => { c.setS(P.len * 0.705); };
shot('analysis-compare.png', { cursor: atHairpin });
shot('analysis-zoom.png', { cursor: (c, P) => { atHairpin(c, P); c.zoomIn(); c.zoomIn(); } });
shot('analysis-engine.png', { graphs: ['rpm', 'gear', 'steer', 'glat'], cursor: (c, P) => c.setS(P.len * 0.3) });
shot('analysis-single.png', { single: true, cursor: (c, P) => c.setS(P.len * 0.45) });
shot('analysis-pick-b.png', { pick: 'B', cursor: atHairpin });
shot('analysis-graphs.png', { pick: 'graphs', cursor: atHairpin });
// a lap from before 1.0.14 (position, speed, G and height only): times from speed, no pedals
shot('analysis-old-lap.png', { P: ana.prepare({ ms: LA.ms, pts: LA.pts.map((p) => p.slice(0, 7)) }, { ms: LB.ms, pts: LB.pts.map((p) => p.slice(0, 7)) }), cursor: atHairpin });
shot('analysis-empty.png', { noLap: true, P: null });
// own sector splits (1.0.15): five points on the lap (made up), the line set from the map
const splitAt = (f) => LA.pts[Math.round(f * (LA.pts.length - 1))].slice(0, 2);
// more than 4 graphs (1.0.16): 4 at a time, scrolled a graph at a time (here: 2 down of 8)
const eight = ['speed', 'delta', 'thr', 'brk', 'g', 'yaw', 'gear', 'gbox'];
shot('analysis-scroll-top.png', { graphs: eight, cursor: atHairpin });
shot('analysis-scroll-down.png', { graphs: eight, scroll: 2, cursor: atHairpin });
shot('analysis-graphs-many.png', { graphs: eight, pick: 'graphs', cursor: atHairpin });
shot('analysis-splits.png', { splits: [0.18, 0.34, 0.52, 0.7, 0.86].map(splitAt), cursor: (c, P) => c.setS(P.len * 0.6) });
console.log('analysis previews in ' + outDir + ' (A ' + lapText(LA.ms) + ', B ' + lapText(LB.ms) + ')');
