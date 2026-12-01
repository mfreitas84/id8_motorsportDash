'use strict';
/**
 * preview_manager.js - PNGs of the App Manager's pages as the car's GPU renderer draws them (buttons and chips
 * included, which the kit's software preview leaves out), from the status files in the shared folder.
 *
 *   MDEV_APPS_DIR=<folder> node tools/preview_manager.js [outDir]
 *
 * Run Track Dash / Exhaust Flap previews with the same MDEV_APPS_DIR first (their agents write there), or point it
 * at the car's /dev/shm/mdev-apps copy. Writes manager-1-apps.png, manager-2-logs.png, manager-3-read.png.
 */
const path = require('path'), fs = require('fs');
const root = path.join(__dirname, '..');
const Module = require('module');
const resolve = Module._resolveFilename;
Module._resolveFilename = function (req, parent, ...rest) {
    if (req.indexOf('./kit/') === 0) req = path.join(root, 'kit', 'runtime', req.slice(6));
    return resolve.call(this, req, parent, ...rest);
};
const K = (m) => require(path.join(root, 'kit/runtime', m));
const { Canvas } = K('canvas'), themes = K('themes'), G = K('gauges');
const APP = path.join(root, 'apps', 'mdev_manager');
const ui = require(path.join(APP, 'ui'));
const brand = require(path.join(APP, 'brand'));
const { readAll, readView } = require(path.join(APP, 'agent'));
brand.register(K('fonts'));
const outDir = path.resolve(process.argv[2] || path.join(root, 'preview', 'manager'));
fs.mkdirSync(outDir, { recursive: true });
const spec = JSON.parse(fs.readFileSync(path.join(APP, 'app.json'), 'utf8'));
const t = (themes.theme || themes.default.theme)('m_tricolour');

const now = Date.now();
const apps = readAll().map((a, i) => Object.assign({}, a, {
    state: now - a.t > 6000 ? 'gone' : a.stopped ? 'stopped' : 'running',
    cpuHist: Array.from({ length: 30 }, (_, k) => Math.max(0, (a.cpu || 2) * (0.6 + 0.5 * Math.sin(k / 3 + i)))),
}));
if (!apps.length) { console.error('no status files in ' + require(path.join(APP, 'agent')).DIR + ': run the app previews with the same MDEV_APPS_DIR'); process.exit(1); }
const sel = { apps: new Set(apps.map((a) => a.id)), kinds: new Set(['app', 'debug', 'session']), row: null, files: new Set() };
const act = new Proxy({}, { get: () => () => {} });
// as on the car: the page is recorded (kit record.js), buttons and chips included (own: where the kit runs the
// screen), then played back into a PC canvas
const rec = K('record');
const shot = (name, draw) => {
    const r = new rec.Recorder(1600, 520); r.own = true;
    r.clear(t.bg);
    G.frame(r, t, ['Apps', 'Logs'], name.indexOf('apps') >= 0 ? 0 : 1, [brand.miniBadge(), { text: 'v' + spec.version, color: 'dim' }, { text: ui.summary(apps), color: 'text' }]);
    draw(r);
    const cv = new Canvas(1600, 520);
    rec.play(r.words(), cv);
    fs.writeFileSync(path.join(outDir, name), cv.png());
};
const m = { apps, now, sel, usb: { present: true, label: 'STICK' }, results: [], self: 'mdev_manager' };
shot('manager-1-apps.png', (cv) => ui.apps(cv, t, m, act));
const withLogs = apps.find((a) => a.id === 'mdev_trackdash') || apps[0];
const appKind = (withLogs.logs || []).find((k) => k.cat === 'session' && k.files > 2) || (withLogs.logs || []).find((k) => k.files) || (withLogs.logs || [])[0];
if (appKind) sel.row = { id: withLogs.id, cat: appKind.cat };
// tick the two newest non-busy files of that row, as a tap on each would
sel.files = new Set();
if (appKind) (appKind.list || []).filter((f) => !f.busy).slice(0, 2).forEach((f) => sel.files.add(ui.fileKey(withLogs.id, appKind.cat, f.n)));
shot('manager-2-logs.png', (cv) => ui.logs(cv, t, m, act));
const f = appKind && appKind.list[0];
const text = (f && readView(withLogs.id)) || (f && fs.existsSync(process.env.PREVIEW_LOG || '') ? fs.readFileSync(process.env.PREVIEW_LOG, 'utf8') : null);
m.view = { title: withLogs.title, name: f ? f.n : '(none)', text: text || 'no Read yet', cut: 0, bytes: text ? text.length : 0, scroll: null };
shot('manager-3-read.png', (cv) => ui.reader(cv, t, m, act));
console.log('manager previews in ' + outDir + ' (' + apps.length + ' apps)');
