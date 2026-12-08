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
const sel = { apps: new Set(apps.map((a) => a.id)), kinds: new Set(['app', 'debug', 'session', 'laps', 'runs', 'overlay']), row: null, files: new Set() };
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
// the USB page from a sample stick (made-up VINs of the right shape)
const now2 = Date.now(), sf = (n, kb, sub, ago) => ({ n, b: kb * 1024, t: now2 - (ago || 0) * 60000, sub: sub || '' });
const sample = { mount: '/media/STICK', label: 'STICK', cars: [
    { name: 'M2_logs', files: 9, bytes: 1900000, apps: [], loose: [sf('can_log_20261201_181124.csv', 396, '', 900), sf('diag-20261201-174201.txt', 48, '', 940), sf('someip-interfaces.json', 5133, '', 950)] },
    { name: 'WBS00000000000001_logs', files: 14, bytes: 2300000, apps: [
        { name: 'App Manager', files: 1, bytes: 4096, list: [sf('mdev_manager.log', 4, 'app', 3)] },
        { name: 'Exhaust Flap', files: 2, bytes: 6000, list: [sf('mdev_flap.log', 2, 'app', 5), sf('mdev_flap.log.1', 4, 'app', 600)] },
        { name: 'Track Dash', files: 11, bytes: 2290000, list: [sf('20261201-202059.csv', 67, 'session', 10), sf('can_log_20261201_202059.csv', 63, 'session', 10), sf('20261201-201559.csv', 66, 'session', 15), sf('can_log_20261201_201559.csv', 62, 'session', 15), sf('20261201-201556.log', 122, 'debug', 16), sf('mdev_trackdash.log', 28, 'app', 2), sf('diag-20261201-203000.txt', 49, 'diag', 1)] }],
      loose: [] },
    { name: 'WBA00000000000002_logs', files: 3, bytes: 410000, apps: [{ name: 'Track Dash', files: 3, bytes: 410000, list: [] }], loose: [] }] };
const usbSel = { car: 'WBS00000000000001_logs', app: 'Track Dash' };
const mU = Object.assign({}, m, { stick: sample, usbSel, folder: 'WBS00000000000001_logs', stickMsg: '', usb: { present: true, label: 'STICK', freeMb: 14820, why: '' } });
const shotUsb = (name) => {
    const r = new rec.Recorder(1600, 520); r.own = true; r.clear(t.bg);
    G.frame(r, t, ['Apps', 'Logs', 'USB'], 2, [brand.miniBadge(), { text: 'v' + spec.version, color: 'dim' }, { text: ui.summary(apps), color: 'text' }]);
    ui.stick(r, t, mU, act);
    const cv = new Canvas(1600, 520); rec.play(r.words(), cv); fs.writeFileSync(path.join(outDir, name), cv.png());
};
shotUsb('manager-4-usb.png');
console.log('manager previews in ' + outDir + ' (' + apps.length + ' apps)');
