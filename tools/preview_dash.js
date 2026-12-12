'use strict';
/**
 * preview_dash.js - PNGs of Track Dash's Dash page as where the kit runs the screen (kit record.js, own = page buttons
 * drawn: REC LOG under the map), with the demo car. The kit preview (kit/tools/preview.js) uses the HMI's
 * software path, where page buttons are left out, so it can't show them. No real names, no real coordinates.
 *
 *   node tools/preview_dash.js [outDir]
 *   -> dash.png, dash-rec.png (recording)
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
const { Demo } = require(path.join(APP, 'demo'));
const brand = require(path.join(APP, 'brand')); brand.register(K('fonts'));
const version = JSON.parse(fs.readFileSync(path.join(APP, 'app.json'), 'utf8')).version;

const outDir = path.resolve(process.argv[2] || path.join(root, 'preview', 'dash'));
fs.mkdirSync(outDir, { recursive: true });
const t = (themes.theme || themes.default.theme)('m_tricolour');

// the demo car a while into its drive
const demo = new Demo(), t0 = Date.now();
let d = {};
for (let i = 0; i < 400; i++) d = demo.sample(t0 + i * 100);
const track = demo.track();
const line = track.line, here = line[Math.floor(line.length * 0.3)];
const noop = () => {};

// 3D (1.0.13): the demo track with MADE-UP hills (elev.js demoHills)
const { Elevation } = require(path.join(root, 'apps/mdev_trackdash/elev'));
const el = new Elevation(null);
const elevOf = (tr) => { if (!el.profile(tr)) el.demoHills(tr); return { ref: el.ref(tr), prof: el.profile(tr), sfBin: 0, dotBin: (p) => el.locate(tr, [p])[0],
    splitBins: (tr.sectors || []).map((p) => el.locate(tr, [p])[0]) }; };
// own sector splits (1.0.17 on the Dash): made-up points on the demo track's line
const trackSp = Object.assign({}, track, { id: track.id + '_sp', sectors: [0.28, 0.55, 0.8].map((f) => line[Math.round(f * (line.length - 1))].slice(0, 2)) });
const shot = (name, b) => {
    const r = new rec.Recorder(1600, 520); r.own = true;
    r.clear(t.bg);
    G.frame(r, t, ['Dash', 'Laps', 'Analysis', 'Tracks', 'Stats'], 0,
        [brand.miniBadge(), { text: 'v' + version, color: 'dim' }, { text: 'DEMO' }, b.rec && { text: 'REC 3:12', color: t.crit }].filter(Boolean));
    const m = {
        d: Object.assign({}, d), demo: true, src: {}, settings: { coolWarn: 110, oilWarn: 130, steerRange: 540, driverName: 'Driver 1', rightBox: 'g' },
        tyres: {}, act: {}, pos: here, heading: 90, fixAge: 100, gpsState: 'ok', gpsNoFix: false, track,
        trail: { points: () => [], lengthM: () => 0 }, mapTitle: track.name, gpsHz: 10, gpsSats: 12, brakePct: 0, brakeNote: null,
        raw: null, max: { coolant: d.coolant, oil: d.oil, speed: d.speed, g: 0.9 }, gear: String(d.gear),
        lap: Object.assign({ kind: 'lap', running: true, curMs: 18100, bestMs: 61240, bestEver: false }, b.lap || {}),
        logBtns: { rec: !!b.rec, toggleRec: noop }, act3d: noop, dash3d: !!b.d3, elevOf,
    };
    if (b.splits) m.track = trackSp;
    draw.dash(r, t, m);
    const cv = new Canvas(1600, 520);
    rec.play(r.words(), cv);
    fs.writeFileSync(path.join(outDir, name), cv.png());
};
shot('dash.png', {});
shot('dash-rec.png', { rec: true });
// lap prediction (1.0.4): ahead of the track best, behind a driver's best
shot('dash-predict-ahead.png', { lap: { predictOn: true, refMode: 'track', pred: { deltaMs: -420, predMs: 60820, refMs: 61240, refDriver: 'Driver 2' } } });
shot('dash-predict-behind.png', { lap: { predictOn: true, refMode: 'driver', pred: { deltaMs: 1350, predMs: 62590, refMs: 61240, refDriver: 'Driver 1' } } });
shot('dash-3d.png', { d3: true });
shot('dash-3d-predict.png', { d3: true, lap: { predictOn: true, refMode: 'track', pred: { deltaMs: -420, predMs: 60820, refMs: 61240, refDriver: 'Driver 2' } } });
shot('dash-splits.png', { splits: true });
shot('dash-3d-splits.png', { d3: true, splits: true });
console.log('dash previews in ' + outDir);
