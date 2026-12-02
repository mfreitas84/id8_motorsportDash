'use strict';
/**
 * mdev_perf - Performance: acceleration times (owner, 2026-12-02).
 *
 *   Run      the speed now and READY when a standing start is armed | 0-100, 100-200, 200-250, 200-300, 250-300 of
 *            the run shown (green = best in the history) | speed over time with the run's time, distance, height,
 *            slope and peak. The run shown: the one running (live), else the newest, else the one tapped in History.
 *   History  every run, kept until Clear history (pressed twice); best of each range in green; tap a run = its graph.
 *   Save USB the history CSVs to <VIN>_logs/Performance/runs/ (also the App Manager's kind "Runs").
 *
 * Speed (perf.js has the timing rules):
 *   - USB GPS (the mdev-gps Store helper + gps_bridge / a u-blox, 10 Hz) while it has a fix (Settings "Speed source"
 *     Auto): its Doppler speed and altitude, timed on the GPS's own fix times;
 *   - else the car's road speed (Vehicle2 statusCarSpeed2, polled 10 Hz) on this clock, and the altitude of the car's
 *     own GNSS (its NMEA, 1 Hz: SatellitePositioning.updatePosition).
 * Read only: SOME/IP getters, the NMEA broadcast, the helper's file. Nothing is sent to the car.
 * Polling runs while the screen shows or a run is under way. The demo (a pretend car, demo.js) when no speed arrives
 * for 5 s; its runs are kept in memory only, never in the history.
 */
const path = require('path');
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const draw = require('./draw');
const brand = require('./brand');
const { PerfMeter, History, carKmh, gga, validOf, DEFAULT_SLOPE_LIMIT } = require('./perf');
const { Poller } = require('./poller');
const { ExtGps } = require('./ext_gps');
const { Demo } = require('./demo');
const { Debug } = require('./debug');
const { Agent } = require('./agent');
const { UsbBridge } = require('./usb');
const { Vin } = require('./vin');

const SCREEN = 'MAIN';
const PAGES = ['Run', 'History'];
const TAB_USB = 2;
const SAMPLE_MS = 100;
const DEMO_AFTER_MS = 5000;
const V2 = 'de.bmw.infotainment.vehicle.Vehicle2';
const SATPOS = 'de.bmw.infotainment.SatellitePositioning';

mgu.run({
    async start(ctx) {
        const log = ctx.log, S = ctx.settings;
        const dbg = new Debug(ctx);
        const vin = new Vin(ctx); vin.start();
        const usb = new UsbBridge(log, { folder: () => vin.folder() });
        const runsDir = ctx.dataDir ? path.join(ctx.dataDir, 'runs') : null;
        // Settings "Valid run: slope at least" (%, owner: default -1): steeper downhill = invalid, never a best
        const limit = () => { const v = Number(S.get('slopeMin')); return isFinite(v) ? v : DEFAULT_SLOPE_LIMIT; };
        const history = new History(ctx.dataDir || null, log, { limit });
        const meter = new PerfMeter({ rollout: () => S.get('rollout') === true });
        const demo = new Demo(), demoMeter = new PerfMeter({ rollout: () => S.get('rollout') === true }), demoHist = new History(null, log, { limit });
        const ext = new ExtGps();

        let page = 0, scroll = 0, maxScroll = 0, pickedId = null, toastMsg = '', toastT = 0;
        const toast = (s) => { toastMsg = s; toastT = Date.now(); log.info('toast: ' + s); };
        const agent = new Agent(ctx, {
            usb, logs: [{ cat: 'runs', label: 'Runs', dir: runsDir, match: /\.csv$/ }],
            onStop: () => { poller.stop(); toast('Stopped by App Manager'); },
            onResume: () => toast('Resumed'),
        });

        // the car's road speed (10 Hz, only while wanted) and its GNSS's altitude (NMEA broadcast, 1 Hz)
        const car = { kmh: null, at: 0, n: 0, times: [], alt: null, altAt: 0, sats: null, satsAt: 0 };
        const poller = new Poller(ctx.signals, log, SAMPLE_MS);
        poller.add(V2, 'statusCarSpeed2', (v) => {
            const k = carKmh(v), now = Date.now();
            if (k === null) return;
            car.kmh = k; car.at = now; car.n++; car.times.push(now);
            dbg.raw('speed', v);
        });
        await poller.init().catch((e) => log.warn('perf: poller ' + e));
        if (ctx.signals && typeof ctx.signals.watch === 'function') {
            ctx.signals.watch(SATPOS, '1', { updatePosition: (v) => {
                const g = gga(v && v.nmeaString);
                if (!g) return;
                const now = Date.now();
                if (g.alt !== null) { car.alt = g.alt; car.altAt = now; }
                if (g.sats !== null) { car.sats = g.sats; car.satsAt = now; }
            } }, log).catch((e) => log.warn('perf: NMEA ' + e));
        }
        const driver = () => S.get('driver') || '';

        const act = {
            page: (i) => { page = i; scroll = 0; },
            pick: (id) => { pickedId = id; page = 0; },
            clear: () => { (demoWas ? demoHist : history).clear(); pickedId = null; scroll = 0; toast('History cleared'); },
            saveUsb: () => {
                const u = usb.status();
                if (!u.present) return toast('Save USB: ' + (u.why || 'no USB stick'));
                if (!runsDir) return toast('Save USB: no data folder');
                toast('Save USB: copying to ' + (u.label || 'the stick') + '...');
                return usb.save(runsDir, [], ['Performance', 'runs'])
                    .then((r) => toast(r.copied ? 'Saved ' + r.copied + ' file' + (r.copied > 1 ? 's' : '') + ' to ' + r.dst : 'USB: all ' + r.total + ' files already on ' + r.dst))
                    .catch((e) => toast('Save USB: ' + (/no log yet/.test(e.message) ? 'no runs yet' : e.message)));
            },
        };
        if (ctx.onTab) ctx.onTab((i) => (i === TAB_USB ? act.saveUsb() : act.page(i)));
        if (ctx.onScroll) ctx.onScroll((dy) => {
            if (page !== 1) return false;
            const was = scroll; scroll = Math.max(0, Math.min(maxScroll, scroll + dy)); return scroll !== was;
        });
        ctx.ui.onClick('BTN_PAGE', () => act.page((page + 1) % PAGES.length));
        ctx.ui.onClick('BTN_USB', () => act.saveUsb());
        if (ctx.hideButton) ['BTN_PAGE', 'BTN_USB'].forEach((b) => ctx.hideButton(b));
        ctx.ui.onVisible((name, on) => dbg.event('screen ' + name + (on ? ' shown' : ' hidden')));

        // ---- 10 Hz: the speed -> the meter ------------------------------------------------------------------------
        const started = Date.now();
        let demoWas = false, lastCarAt = 0, lastAltAt = 0, src = null, hzNow = null, satsNow = null, kmhNow = null;
        const onEvent = (e, m, h) => {
            if (!e) return;
            if (e.type === 'run') {
                h.add(e.run, driver());
                pickedId = null;
                const r = e.run.ranges, best = r['0-100'] ? '0-100 ' : r['100-200'] ? '100-200 ' : Object.keys(r)[0] + ' ';
                const bad = !validOf(e.run, limit());
                toast('Run saved: ' + best + (r[best.trim()].ms / 1000).toFixed(2) + ' s' + (bad ? '  (INVALID: slope ' + e.run.slope.toFixed(1) + ' %)' : ''));
                dbg.event('run', { ranges: Object.keys(r), peak: e.run.peak, src: e.run.src });
            } else if (e.type === 'drop') dbg.event('run dropped', e.why);
        };
        let limWas = limit();
        setInterval(() => {
            if (agent.stopped) return;
            if (limit() !== limWas) { limWas = limit(); history.rewrite(); log.info('perf: slope limit ' + limWas + ' %'); }
            const now = Date.now();
            const visible = ctx.ui.isVisible(SCREEN);
            if (visible || meter.run) poller.start(); else poller.stop();
            while (car.times.length && now - car.times[0] > 2000) car.times.shift();
            const fixes = ext.poll(now);
            const useExt = S.get('speedSource') !== 'car' && ext.state(now) === 'ok';
            const carLive = now - car.at < 1000;
            const dm = !useExt && !carLive && (now - Math.max(car.at, started) > DEMO_AFTER_MS);
            if (dm !== demoWas) { demoWas = dm; log.info(dm ? 'perf: demo on (no speed)' : 'perf: live speed'); pickedId = null; }
            if (useExt) {
                src = 'usb'; hzNow = ext.rate(now); satsNow = ext.last ? ext.last.sats : null;
                fixes.forEach((f) => {
                    if (f.utc === null || f.kmh === null) return;
                    kmhNow = f.kmh;
                    onEvent(meter.feed({ t: f.utc, kmh: f.kmh, alt: f.alt, src: 'usb', hz: hzNow, sats: f.sats }), meter, history);
                });
            } else if (carLive) {
                src = 'car'; hzNow = car.times.length / 2; satsNow = now - car.satsAt < 3000 ? car.sats : null; kmhNow = car.kmh;
                if (car.at !== lastCarAt) {
                    lastCarAt = car.at;
                    const alt = car.altAt !== lastAltAt ? car.alt : null;
                    lastAltAt = car.altAt;
                    onEvent(meter.feed({ t: car.at, kmh: car.kmh, alt, src: 'car', hz: hzNow, sats: satsNow }), meter, history);
                }
            } else if (dm) {
                src = 'demo'; hzNow = 10; satsNow = 14;
                const s = demo.sample(now);
                kmhNow = s.kmh;
                onEvent(demoMeter.feed({ t: s.t, kmh: s.kmh, alt: s.alt, src: 'demo', hz: 10, sats: 14 }), demoMeter, demoHist);
            } else { src = null; hzNow = null; kmhNow = null; }
        }, SAMPLE_MS);

        // ---- the screen ------------------------------------------------------------------------------------------
        ctx.loop(SCREEN, 10, () => {
            const t = ctx.theme(), now = Date.now(), dm = demoWas;
            const M = dm ? demoMeter : meter, H = dm ? demoHist : history;
            const cv = ctx.canvas(1600, 520).clear(t.bg);
            G.frame(cv, t, PAGES.concat(['Save USB']), page,
                [brand.miniBadge(), ctx.spec && ctx.spec.version && { text: 'v' + ctx.spec.version, color: 'dim' }, dm && { text: 'DEMO' },
                    M.run && { text: 'RUN', color: t.crit }]);
            const runs = H.runs.slice().reverse(), best = H.best();
            if (page === 0) {
                const shown = (pickedId && H.runs.find((r) => r.id === pickedId)) || H.runs[H.runs.length - 1] || null;
                draw.run(cv, t, { limit: limit(), kmh: kmhNow, phase: M.phase, live: M.live(), shown, best, hz: hzNow, sats: satsNow, demo: dm,
                    note: src === null ? 'No speed yet' : null });
            } else {
                const m = { runs, best, scroll, pickedId, limit: limit() };
                draw.history(cv, t, m, act);
                maxScroll = m.maxScroll || 0;
            }
            agent.banner(cv, t, G.TOP + 6);
            if (now - toastT < 2500) draw.toast(cv, t, toastMsg);
            return ctx.ui.image('MAIN_GFX', cv);
        });

        dbg.startup({ poller: poller.mode, dataDir: ctx.dataDir, runs: history.runs.length });
        dbg.stats(() => ({ src, hz: hzNow, sats: satsNow, kmh: kmhNow, phase: meter.phase, runs: history.runs.length, poller: poller.stats, ext: ext.state(Date.now()), stopped: agent.stopped }));
        dbg.settingsRow();
        log.info('perf: ready (' + history.runs.length + ' runs in the history)');
    },
});

