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
const act = { clearSession() {} };
// as on the car: recorded (kit record.js, own = buttons drawn), then played back into a PC canvas
const shot = (name, v, pop) => {
    const r = new rec.Recorder(1600, 520); r.own = true;
    r.clear(t.bg);
    G.frame(r, t, ['Dash', 'Laps', 'Tracks', 'Stats'], 1, [{ text: 'v' + require(path.join(root, 'apps/mdev_trackdash/app.json')).version, color: 'dim' }]);
    draw.laps(r, t, v, act);
    if (pop) draw.lapPopup(r, t, { lap: pop.lap, kind: 'lap' }, pop.s, { x0: 0, x1: 1600, top: 46, bottom: 512 });
    const cv = new Canvas(1600, 520);
    rec.play(r.words(), cv);
    fs.writeFileSync(path.join(outDir, name), cv.png());
};
shot('laps-page.png', { session, gps: 'usb' });
shot('laps-empty.png', { session: { id: 's2', started: '2026-12-02T12:00:00Z', runs: 0, count: 0, laps: [], tracks: [] }, gps: 'car', track: { name: 'Estoril' } });
const tb = Object.assign({}, session, { tracks: [Object.assign({}, session.tracks[0], { sessionBest: 100500 })] });
[['popup-best', mk(2, 2, 101420), session], ['popup-slower', mk(3, 2, 101990), session],
    ['popup-track-best', mk(2, 2, 100500, { trackBest: true }), tb], ['popup-approx', mk(3, 1, 102980, { approx: true }), session]]
    .forEach(([n, lap, s]) => shot(n + '.png', { session, gps: 'usb' }, { lap, s }));
console.log('laps previews in ' + outDir);
