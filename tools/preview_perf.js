'use strict';
/**
 * preview_perf.js - PNGs of the Performance app's Run and History pages with a made-up history (synthetic runs, no
 * real data), for the "preview before visual changes" rule.
 *
 *   node tools/preview_perf.js [outDir]
 */
const path = require('path'), fs = require('fs'), os = require('os');
const root = path.join(__dirname, '..');
const Module = require('module'), resolve = Module._resolveFilename;   // the app's ./kit/ = kit/runtime
Module._resolveFilename = function (req, parent, ...rest) {
    if (req.indexOf('./kit/') === 0) req = path.join(root, 'kit', 'runtime', req.slice(6));
    return resolve.call(this, req, parent, ...rest);
};
const K = (m) => require(path.join(root, 'kit/runtime', m));
const { Canvas } = K('canvas'), themes = K('themes'), G = K('gauges'), rec = K('record');
const APP = path.join(root, 'apps/mdev_perf');
const draw = require(path.join(APP, 'draw'));
const brand = require(path.join(APP, 'brand'));
const { PerfMeter, History } = require(path.join(APP, 'perf'));

const outDir = path.resolve(process.argv[2] || path.join(root, 'preview', 'perf'));
fs.mkdirSync(outDir, { recursive: true });
const t = (themes.theme || themes.default.theme)('m_tricolour');

// synthetic runs: traction then power-limited, a little different each time
const hist = new History(fs.mkdtempSync(path.join(os.tmpdir(), 'perfpv-')), { info() {}, warn() {} });
const drivers = ['Driver 1', 'Driver 1', 'Driver 2', 'Driver 1', 'Guest', 'Driver 2', 'Driver 1'];
[[9.1, 300, 0.6], [9.4, 305, -0.4], [8.8, 230, 1.2], [9.3, 160, 0.2], [9.0, 280, 0.9], [9.6, 306, -2.0], [9.2, 210, -1.1]].forEach(([amax, vmax, slope], k) => {
    const m = new PerfMeter();
    let v = 0, d = 0, run = null, braking = false;
    for (let i = 0; i < 2000 && !run; i++) {
        const tt = i * 0.1;
        if (v * 3.6 >= vmax) braking = true;
        const a = braking ? -9 : tt > 2.05 ? Math.min(amax, 245 / Math.max(1, v)) - 2.5e-4 * v * v : 0;
        v = Math.max(0, v + a * 0.1); d += v * 0.1;
        const e = m.feed({ t: Date.UTC(2026, 11, 2, 9 + k, 14 + k) + i * 100, kmh: v * 3.6, alt: 80 + d * slope / 100, src: 'usb', hz: 10, sats: 12 + (k % 4) });
        if (e && e.type === 'run') run = e.run;
    }
    run.id += '_' + k;
    run.date = new Date(Date.UTC(2026, 11, 2, 9 + k, 14 + k)).toISOString();
    hist.add(run, drivers[k]);
});

const shot = (name, page, fn) => {
    const r = new rec.Recorder(1600, 520); r.own = true;
    r.clear(t.bg);
    G.frame(r, t, ['Run', 'History', 'Save USB'], page, [brand.miniBadge(), { text: 'v' + JSON.parse(fs.readFileSync(path.join(APP, 'app.json'), 'utf8')).version, color: 'dim' }]);
    fn(r);
    const cv = new Canvas(1600, 520);
    rec.play(r.words(), cv);
    fs.writeFileSync(path.join(outDir, name), cv.png());
};
const runs = hist.runs.slice().reverse(), best = hist.best();
shot('perf-1-run.png', 0, (cv) => draw.run(cv, t, { kmh: 0, phase: 'ready', live: null, shown: hist.runs[hist.runs.length - 2], best, hz: 10, sats: 14 }));
shot('perf-2-history.png', 1, (cv) => draw.history(cv, t, { runs, best, scroll: 0, pickedId: runs[1].id }, { pick() {}, clear() {} }));
// a run's detail (0.1.8): 10 km/h blocks; a standing run to ~300 and a rolling one
const nop = { back() {}, graph() {}, range() {} };
const long = runs.find((r) => r.peak > 295) || runs[0];
shot('perf-2b-summary.png', 1, (cv) => draw.summary(cv, t, { run: long, best }, nop));
shot('perf-2b2-summary-graph.png', 1, (cv) => draw.summary(cv, t, { run: long, best, graph: true }, nop));
shot('perf-2c-range-0-100.png', 1, (cv) => draw.rangeDetail(cv, t, { run: long, key: '0-100', best }, nop));
shot('perf-2d-range-100-200.png', 1, (cv) => draw.rangeDetail(cv, t, { run: long, key: '100-200', best }, nop));
shot('perf-2e-range-250-300.png', 1, (cv) => draw.rangeDetail(cv, t, { run: long, key: '250-300', best }, nop));
// Compare (1.0.1): the list of other runs with 100-200, then one of them on the graph and beside each time
// (the made-up runs are near alike in 100-200: a less powerful one, 2 days later, to compare with)
const slower = (() => {
    const m = new PerfMeter(); let v = 0, run = null, braking = false;
    for (let i = 0; i < 3000 && !run; i++) {
        const tt = i * 0.1; if (v * 3.6 >= 240) braking = true;
        // ... but quicker than it in two blocks, 130-140 and 170-180 km/h (they show blue: the compared run faster there)
        const kmh = v * 3.6, quick = (kmh >= 130 && kmh < 137) || (kmh >= 170 && kmh < 176);
        const a = braking ? -9 : tt > 2.05 ? (quick ? 9 : Math.min(8.6, 215 / Math.max(1, v)) - 2.5e-4 * v * v) : 0;
        v = Math.max(0, v + a * 0.1);
        const e = m.feed({ t: Date.UTC(2026, 11, 4, 16, 40) + i * 100, kmh: v * 3.6, alt: 80 + i * 0.01, src: 'usb', hz: 10, sats: 13 });
        if (e && e.type === 'run') run = e.run;
    }
    run.id += '_slow'; run.date = new Date(Date.UTC(2026, 11, 4, 16, 40)).toISOString(); run.driver = 'Driver 2';
    return run;
})();
const cmpRuns = hist.runs.concat([slower]);
const cnop = Object.assign({ compare() {}, cmp() {} }, nop), other = slower;
shot('perf-2e2-compare-pick.png', 1, (cv) => draw.rangeDetail(cv, t, { run: long, key: '100-200', best, runs: cmpRuns, picking: true }, cnop));
shot('perf-2e3-compare.png', 1, (cv) => draw.rangeDetail(cv, t, { run: long, key: '100-200', best, runs: cmpRuns, cmp: other }, cnop));
// a rolling run from 63 km/h to 215: only 100-200 timed, so blocks 100-110 .. 190-200
{
    const m = new PerfMeter(); let v = 63 / 3.6, roll = null;
    for (let i = 0; i < 2000 && !roll; i++) {
        const a = i * 0.1 > 5.04 && v * 3.6 < 215 ? 6 : v * 3.6 >= 215 ? -9 : 0;
        v = Math.max(0, v + a * 0.1);
        const e = m.feed({ t: Date.UTC(2026, 11, 2, 18, 5) + i * 100, kmh: v * 3.6, alt: 80, src: 'usb', hz: 10, sats: 12 });
        if (e && e.type === 'run') roll = Object.assign(e.run, { driver: 'Driver 1', date: new Date(Date.UTC(2026, 11, 2, 18, 5)).toISOString() });
    }
    shot('perf-2f-summary-rolling.png', 1, (cv) => draw.summary(cv, t, { run: roll, best }, nop));
}
// a 0-300 run steep downhill only in 100-200 (-3 %), +0.5 % elsewhere: only 100-200 is invalid
{
    const m = new PerfMeter(); let v = 0, alt = 100, mix = null;
    for (let i = 0; i < 4000 && !mix; i++) {
        const tt = i * 0.1, a = tt < 2.05 ? 0 : v * 3.6 < 306 ? Math.min(9.2, 245 / Math.max(1, v)) - 2.5e-4 * v * v : -9;
        const v1 = Math.max(0, v + a * 0.1), step = (v + v1) / 2 * 0.1;
        alt += step * (v * 3.6 >= 100 && v * 3.6 < 200 ? -0.03 : 0.005); v = v1;
        const e = m.feed({ t: Date.UTC(2026, 11, 3, 10, 2) + i * 100, kmh: v * 3.6, alt, src: 'usb', hz: 10, sats: 14 });
        if (e && e.type === 'run') mix = Object.assign(e.run, { driver: 'Driver 1', date: new Date(Date.UTC(2026, 11, 3, 10, 2)).toISOString() });
    }
    shot('perf-2g-summary-mixed-slope.png', 1, (cv) => draw.summary(cv, t, { run: mix, best: {}, limit: -1 }, nop));
    shot('perf-2h-range-valid-in-invalid-run.png', 1, (cv) => draw.rangeDetail(cv, t, { run: mix, key: '200-300', best: {}, limit: -1 }, nop));
}
shot('perf-3-empty.png', 0, (cv) => draw.run(cv, t, { kmh: null, phase: 'wait', live: null, shown: null, best: {}, hz: 10, sats: 9, note: 'USB GPS: waiting for a fix (open sky)' }));
// no USB GPS (0.1.2): the popup, then grayed once closed (as main.js draws them)
const WHY = ['No USB GPS is plugged in.', 'Plug the GPS into a USB socket of the car.'];
const locked = (cv) => draw.run(cv, t, { kmh: null, phase: 'wait', live: null, shown: hist.runs[hist.runs.length - 2], best, hz: null, sats: null, note: 'Needs the USB GPS' });
shot('perf-4-nogps-popup.png', 0, (cv) => { locked(cv); draw.gray(cv, t, null); draw.noGps(cv, t, WHY, () => {}); });
shot('perf-5-nogps-grayed.png', 0, (cv) => { locked(cv); draw.gray(cv, t, WHY); });
console.log('perf previews in ' + outDir);
