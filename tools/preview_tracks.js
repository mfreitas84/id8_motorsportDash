'use strict';
/**
 * preview_tracks.js - PNGs of Track Dash's Tracks page (apps/mdev_trackdash/draw.js tracks) with the track records under
 * the map (1.0.6): best lap + top speed with date, driver and weather. Made-up records, built-in tracks only.
 *
 *   node tools/preview_tracks.js [outDir]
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
const A = (m) => require(path.join(root, 'apps/mdev_trackdash', m));
const draw = A('draw');
A('brand').register(K('fonts'));
const { TrackStore } = A('tracks');

const outDir = path.resolve(process.argv[2] || path.join(root, 'preview', 'tracks'));
fs.mkdirSync(outDir, { recursive: true });
const t = (themes.theme || themes.default.theme)('m_tricolour');
const store = new TrackStore(null, null, { memoryOnly: true, builtin: A('trackdb').tracks });
const wx = { t: 17.4, rh: 62, rain: 0, code: 2, wind: 12.3, cloud: 40, src: 'open-meteo' };
const recs = {
    estoril: { best: { ms: 98510, date: '2026-12-08T10:41:00Z', driver: 'Driver 1', ambient: 16, wx },
        top: { kmh: 246, date: '2026-12-08T11:05:00Z', driver: 'Driver 2', ambient: 18, wx: { t: 18.9, rain: 0.4, code: 61, wind: 20.1 } } },
    jarama: { best: { ms: 95120, date: '2026-11-20T15:02:00Z', driver: 'Driver 1', ambient: null, wx: null }, top: null },
};
const act = new Proxy({}, { get: () => () => {} });
const shot = (name, selId, extra) => {
    const r = new rec.Recorder(1600, 520); r.own = true;
    r.clear(t.bg);
    G.frame(r, t, ['Dash', 'Laps', 'Analysis', 'Tracks', 'Stats'], 3, [{ text: 'v' + require(path.join(root, 'apps/mdev_trackdash/app.json')).version, color: 'dim' }]);
    const m = { store, selId, track: null, pos: null, gpsState: 'ok', fixAge: 400, heading: 90,
        bestOf: (id) => (recs[id] || {}).best || null, topOf: (id) => (recs[id] || {}).top || null };
    Object.assign(m, extra || {});
    draw.tracks(r, t, m, act);
    const cv = new Canvas(1600, 520);
    rec.play(r.words(), cv);
    fs.writeFileSync(path.join(outDir, name), cv.png());
};
shot('tracks-records.png', 'estoril');
shot('tracks-records-no-weather.png', 'jarama');
shot('tracks-no-laps.png', 'portimao');
// own sector splits (1.0.16): made-up points on Estoril's line, violet on the map (2D here, 3D below)
const estS = store.get('estoril'), splitPts = [0.2, 0.45, 0.72].map((f) => estS.line[Math.round(f * (estS.line.length - 1))].slice(0, 2));
const store2 = new TrackStore(null, null, { memoryOnly: true, builtin: A('trackdb').tracks }); store2.setSectors('estoril', splitPts);
const withSplits = () => ({ store: store2 });
shot('tracks-splits-2d.png', 'estoril', withSplits('estoril'));
// 2D / 3D (1.0.12): Estoril (since 1.0.19 with its real heights, track_heights.js); a stage being drawn in 3D with
// made-up heights along part of Jarama's outline (a drive's USB GPS altitude)
{
    const { Elevation } = A('elev'), { Orbit } = A('view3d');
    const el = new Elevation(null);
    const elevOf = (tr) => { if (!el.profile(tr)) el.demoHills(tr); return { ref: el.ref(tr), prof: el.profile(tr), state: 'ok', sfBin: 0 }; };
    shot('tracks-3d.png', 'estoril', { trk3d: true, orbit: new Orbit(), elevOf });
    // real heights (1.0.19): the Nordschleife (RLP 1 m LiDAR) and Jarama (IGN 5 m LiDAR)
    shot('tracks-3d-nordschleife.png', 'nurburgring_nordschleife', { trk3d: true, orbit: new Orbit(), elevOf });
    shot('tracks-3d-jarama.png', 'jarama', { trk3d: true, orbit: new Orbit(), elevOf });
    shot('tracks-3d-portimao.png', 'portimao', { trk3d: true, orbit: new Orbit(), elevOf });
    shot('tracks-splits-3d.png', 'estoril', Object.assign(withSplits('estoril'), { trk3d: true, orbit: new Orbit(),
        elevOf: (tr) => Object.assign(elevOf(tr), { splitBins: (tr.sectors || []).map((p) => el.locate(tr, [p])[0]) }) }));
    const jar = store.get('jarama'), line = jar.line.slice(0, Math.round(jar.line.length * 0.6));
    const make = { kind: 'stage', state: 'rec', line, alt: line.map((_, i) => 600 + 14 * Math.sin(i / line.length * 5) + i * 0.02), name: 'Stage', lengthM: 2400, ms: 95000, start: null, finish: null };
    shot('tracks-stage-drawing-2d.png', 'jarama', { make });
    shot('tracks-stage-drawing-3d.png', 'jarama', { make, trk3d: true, orbit: new Orbit() });
}
console.log('tracks previews in ' + outDir);
