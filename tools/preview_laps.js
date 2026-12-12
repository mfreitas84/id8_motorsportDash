'use strict';
/**
 * preview_laps.js - PNGs of Track Dash's Laps page and lap popup (apps/mdev_trackdash/draw.js laps / lapPopup) with a
 * made-up session, for the "preview before visual changes" rule. No real names, no real coordinates.
 *
 *   node tools/preview_laps.js [outDir]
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
const draw = require(path.join(root, 'apps/mdev_trackdash/draw'));
require(path.join(root, 'apps/mdev_trackdash/brand')).register(K('fonts'));

const outDir = path.resolve(process.argv[2] || path.join(root, 'preview', 'laps'));
fs.mkdirSync(outDir, { recursive: true });
const t = (themes.theme || themes.default.theme)('m_tricolour');

const mk = (run, lap, ms, extra) => Object.assign({ track: 'estoril', name: 'Estoril', run, lap, ms, vmax: 238 + ((run * 7 + lap * 5) % 9), date: '2026-12-02T10:0' + lap + ':00Z', src: 'usb', approx: false, driver: 'Driver ' + (run > 2 ? 2 : 1) }, extra);
const raw = [mk(1, 1, 104520), mk(1, 2, 102310), mk(1, 3, 101870), mk(2, 1, 103120), mk(2, 2, 101420), mk(3, 1, 102980, { approx: true, src: 'car' }), mk(3, 2, 101990)];
const best = Math.min(...raw.filter((l) => !l.approx).map((l) => l.ms));
const session = {
    id: 's1', started: '2026-12-02T09:55:00Z', runs: 3, count: raw.length, csv: 'laps_s1.csv',
    laps: raw.slice().reverse().map((l) => Object.assign({}, l, { best: l.ms === best, diff: l.ms - best })),
    tracks: [{ id: 'estoril', name: 'Estoril', sessionBest: best, ever: { ms: 100980, date: '2026-11-15T11:20:00Z', driver: 'Driver 1', src: 'usb' } }],
};
const act = { clearSession() {}, analyse() {} };
// as on the car: recorded (kit record.js, own = buttons drawn), then played back into a PC canvas
const shot = (name, v, pop) => {
    // as main.js: the lap tapped (v.pick = { run, lap }), else the newest the filters show
    if (v.session && v.sel === undefined) { const shown = v.session.laps.filter((l) => draw.lapMatches(l, v.filter || {}));
        v.sel = (v.pick && shown.find((l) => l.run === v.pick.run && l.lap === v.pick.lap)) || shown[0] || null; }
    const r = new rec.Recorder(1600, 520); r.own = true;
    r.clear(t.bg);
    G.frame(r, t, ['Dash', 'Laps', 'Analysis', 'Tracks', 'Stats'], 1, [{ text: 'v' + require(path.join(root, 'apps/mdev_trackdash/app.json')).version, color: 'dim' }]);
    draw.laps(r, t, v, act);
    if (pop) draw.lapPopup(r, t, { lap: pop.lap, kind: 'lap' }, pop.s, { x0: 0, x1: 1600, top: 46, bottom: 512 });
    const cv = new Canvas(1600, 520);
    rec.play(r.words(), cv);
    fs.writeFileSync(path.join(outDir, name), cv.png());
};
shot('laps-page.png', { session, gps: 'usb', overlayFiles: 1 });
// a longer session on two tracks (1.0.5: scroll, Track column, filters)
const raw2 = raw.concat([1, 2, 3, 4, 5].map((n) => mk(4, n, 98200 + n * 310, { track: 'jarama', name: 'Jarama', driver: n % 2 ? 'Driver 1' : 'Driver 2', date: '2026-12-03T10:1' + n + ':00Z' })));
const bestOf = {}; raw2.forEach((l) => { if (!bestOf[l.track] || l.ms < bestOf[l.track]) bestOf[l.track] = l.ms; });
const session2 = Object.assign({}, session, { runs: 4, count: raw2.length,
    laps: raw2.slice().reverse().map((l) => Object.assign({}, l, { best: l.ms === bestOf[l.track], diff: l.ms - bestOf[l.track] })),
    tracks: session.tracks.concat([{ id: 'jarama', name: 'Jarama', sessionBest: bestOf.jarama, ever: null }]) });
// Sectors view (1.0.18): MADE-UP sector times (each lap's time shared out with a little per-sector spread); as main.js,
// a lap without a path = null
const sectorsOf = (n, custom) => (l) => {
    if (l.run === 3 && l.lap === 1) return null;
    const w = Array.from({ length: n }, (_, k) => 1 + 0.05 * Math.sin(k * 2.1 + 1)), sum = w.reduce((a, x) => a + x, 0);
    const jit = w.map((x, k) => x / sum * l.ms + 180 * Math.sin(l.run * 3.1 + l.lap * 1.7 + k * 2.3));
    const tot = jit.reduce((a, x) => a + x, 0);
    return { ms: jit.map((x) => Math.round(x * l.ms / tot)), custom };
};
shot('laps-sectors.png', { session, gps: 'usb', overlayFiles: 1, sectorView: true, sectorsOf: sectorsOf(3, false) });
shot('laps-sectors-own.png', { session, gps: 'usb', overlayFiles: 1, sectorView: true, sectorsOf: sectorsOf(6, true), pick: { run: 2, lap: 2 } });
shot('laps-two-tracks.png', { session: session2, gps: 'usb', overlayFiles: 1 });
shot('laps-selected-estoril.png', { session: session2, gps: 'usb', overlayFiles: 1, pick: { run: 3, lap: 2 } });
shot('laps-scrolled.png', { session: session2, gps: 'usb', overlayFiles: 1, listScroll: 46 * 4 });
shot('laps-filter-menu.png', { session: session2, gps: 'usb', overlayFiles: 1, filterOpen: 'run' });
shot('laps-filtered.png', { session: session2, gps: 'usb', overlayFiles: 1, filter: { driver: 'Driver 1', run: null, track: 'jarama' } });
shot('laps-empty.png', { session: { id: 's2', started: '2026-12-02T12:00:00Z', runs: 0, count: 0, laps: [], tracks: [] }, gps: 'car', track: { name: 'Estoril' } });
const tb = Object.assign({}, session, { tracks: [Object.assign({}, session.tracks[0], { sessionBest: 100500 })] });
[['popup-best', mk(2, 2, 101420), session], ['popup-slower', mk(3, 2, 101990), session],
    ['popup-track-best', mk(2, 2, 100500, { trackBest: true }), tb], ['popup-approx', mk(3, 1, 102980, { approx: true }), session]]
    .forEach(([n, lap, s]) => shot(n + '.png', { session, gps: 'usb' }, { lap, s }));
// track layout (1.0.1): a made-up best lap on Estoril (public outline from trackdb.js): speed from each corner's radius
// (1.4 g at the limit, 250 km/h tops, braking / accelerating 1.0 / 0.6 g between), G = lateral + longitudinal
{
    const geo = require(path.join(root, 'apps/mdev_trackdash/geo'));
    const est = require(path.join(root, 'apps/mdev_trackdash/trackdb')).tracks.find((x) => x.id === 'estoril');
    const pl = geo.plane(est.line[0]), xy = est.line.map((q) => pl.xy(q)), n = xy.length;
    const rad = xy.map((q, i) => {
        const a = xy[(i - 6 + n) % n], c = xy[(i + 6) % n];
        const ab = Math.hypot(q[0] - a[0], q[1] - a[1]), bc = Math.hypot(c[0] - q[0], c[1] - q[1]), ac = Math.hypot(c[0] - a[0], c[1] - a[1]);
        const area2 = Math.abs((q[0] - a[0]) * (c[1] - a[1]) - (q[1] - a[1]) * (c[0] - a[0]));
        return area2 < 1e-6 ? 1e5 : (ab * bc * ac) / (2 * area2);
    });
    let v = rad.map((r) => Math.min(250 / 3.6, Math.sqrt(1.4 * 9.81 * r)));
    const seg = (i) => Math.hypot(xy[(i + 1) % n][0] - xy[i][0], xy[(i + 1) % n][1] - xy[i][1]);
    for (let k = 0; k < 3; k++) {
        for (let i = 0; i < n; i++) { const j = (i + 1) % n; v[j] = Math.min(v[j], Math.sqrt(v[i] * v[i] + 2 * 0.6 * 9.81 * seg(i))); }
        for (let i = n - 1; i >= 0; i--) { const j = (i + 1) % n; v[i] = Math.min(v[i], Math.sqrt(v[j] * v[j] + 2 * 1.0 * 9.81 * seg(i))); }
    }
    const pts = est.line.map((q, i) => {
        const j = (i + 1) % n, along = (v[j] * v[j] - v[i] * v[i]) / (2 * Math.max(0.5, seg(i))) / 9.81, lat = v[i] * v[i] / rad[i] / 9.81;
        const cr = (xy[(i + 1) % n][0] - xy[i][0]) * (xy[(i + 2) % n][1] - xy[(i + 1) % n][1]) - (xy[(i + 1) % n][1] - xy[i][1]) * (xy[(i + 2) % n][0] - xy[(i + 1) % n][0]);
        const r2 = (x) => Math.round(x * 100) / 100;
        return [q[0], q[1], Math.round(v[i] * 36) / 10, r2(Math.hypot(lat, along)), r2(cr >= 0 ? lat : -lat), r2(along)];
    });
    const trace = { run: 2, lap: 2, ms: best, driver: 'Driver 1', pts };
    const { MapZoom } = require(path.join(root, 'apps/mdev_trackdash/zoom'));
    const zoom = new MapZoom();
    const lv = (colour, open) => ({ session, pick: { run: 2, lap: 2 }, gps: 'usb', layout: true, layoutTrack: est, trace, colour, colourOpen: !!open, zoom });
    shot('layout-white.png', lv('white'));
    shot('layout-speed.png', lv('speed'));
    shot('layout-g.png', lv('g'));
    shot('layout-glat.png', lv('glat'));
    shot('layout-glong.png', lv('glong'));
    shot('layout-menu-open.png', lv('speed', true));
    // own sector splits (1.0.16): made-up points on the line, violet across it (2D, and 3D below)
    const estSp = Object.assign({}, est, { sectors: [0.2, 0.45, 0.72].map((f) => est.line[Math.round(f * (est.line.length - 1))].slice(0, 2)) });
    shot('layout-splits-2d.png', Object.assign(lv('speed'), { layoutTrack: estSp }));
    // zoom (1.0.2): a double tap on the hairpin (bottom left of the outline) = 2x there, + = 4x, then a drag
    const tap = (x, y, t0) => { zoom.touch(1, x, y, t0, { x: 0, y: 0, w: 1600, h: 520 }); zoom.touch(3, x, y, t0 + 80); };
    tap(1240, 415, 1000); tap(1240, 415, 1200);
    shot('layout-zoom-2x.png', lv('glong'));
    zoom.zoomIn();
    shot('layout-zoom-4x.png', lv('speed'));
    zoom.fit();
    // 3D (1.0.11): Estoril's outline; since 1.0.19 its real heights (track_heights.js win over demoHills), turned by a drag
    const { Elevation } = require(path.join(root, 'apps/mdev_trackdash/elev'));
    const { Orbit } = require(path.join(root, 'apps/mdev_trackdash/view3d'));
    const el = new Elevation(null); el.demoHills(est);
    const orbit = new Orbit();
    const sfMid = [(est.start_finish.a[0] + est.start_finish.b[0]) / 2, (est.start_finish.a[1] + est.start_finish.b[1]) / 2];
    const v3 = (colour, prof) => Object.assign(lv(colour), { view3d: true, orbit,
        elev: { ref: el.ref(est), prof: prof === undefined ? el.profile(est) : prof, state: prof === null ? 'asking' : 'ok', lapBins: el.locate(est, pts), sfBin: el.locate(est, [sfMid])[0] } });
    shot('layout-3d-height.png', v3('white'));
    shot('layout-3d-speed.png', v3('speed'));
    { const o = v3('white'); o.layoutTrack = estSp; o.elev.splitBins = estSp.sectors.map((p) => el.locate(est, [p])[0]); shot('layout-splits-3d.png', o); }
    orbit.touch(1, 1200, 300, 0, { x: 0, y: 0, w: 1600, h: 520 }); orbit.touch(2, 1330, 230, 10); orbit.touch(3, 1330, 230, 20);
    shot('layout-3d-turned.png', v3('glong'));
    orbit.reset();
    shot('layout-3d-no-heights.png', v3('white', null));
}
console.log('laps previews in ' + outDir);
