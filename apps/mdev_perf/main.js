'use strict';
/**
 * mdev_perf - Performance: acceleration times (owner, 2026-12-02).
 *
 *   Run      the speed now and READY when a standing start is armed | 0-100, 100-200, 200-250, 200-300, 250-300 of
 *            the run shown (green = best in the history, red = invalid by slope) | speed over time with the run's time,
 *            distance, height, slope and peak. The run shown: the one running (live), else the newest, else the one
 *            tapped in History.
 *   History  every run, kept until Clear history (pressed twice); best of each range in green; tap a run = its summary
 *            (0.1.8: ranges with time / distance / slope | drag distances with time / speed, Graph switches that box to the
 *            whole run's speed / time graph and Distances back), tap a
 *            range there = its 10 km/h blocks (BLOCK, ABSOLUTE) and its own speed / time graph.
 *   Settings > Save to USB (1.0.4; was a header tab): the history CSVs to <VIN>_logs/Performance/runs/ (also the App Manager's kind "Runs").
 *
 * USB GPS ONLY (owner, 0.1.2): the mdev-gps Store helper + the 10 Hz GPS (gps_bridge / a u-blox). Its Doppler speed
 * and altitude, timed on the GPS's own fix times (perf.js has the timing rules). No USB GPS detected = the app is
 * locked: a popup says why; closed, the pages stay grayed and nothing is timed (the helper's file is read once a
 * second to notice the GPS). Detected (it sends NMEA) = unlocked by itself; sending but no fix yet = "waiting for a fix".
 * Read only: the helper's file. Nothing is sent to the car. Settings "Demo" (hidden; previews / emulator) = a pretend
 * car (demo.js), its runs in memory only, never in the history.
 */
const fs = require('fs');
const path = require('path');
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const draw = require('./draw');
const brand = require('./brand');
const { PerfMeter, History, runStatus, DEFAULT_SLOPE_LIMIT } = require('./perf');
const { ExtGps } = require('./ext_gps');
const { Demo } = require('./demo');
const { Splash } = require('./splash');
const names = require('./names');                   // driver names with the on-screen keyboard (as Track Dash)
const menus = require('./menus');                   // Settings > Driver (top row; same file as Track Dash's)            // #UNDER2 logo at the app's start (same file as Track Dash's)
const { Debug } = require('./debug');
const { Agent } = require('./agent');
const { UsbBridge } = require('./usb');
const { Vin } = require('./vin');

const SCREEN = 'MAIN';
const PAGES = ['Run', 'History'];
const SAMPLE_MS = 100;
const LOCKED_POLL_MS = 1000;      // locked: the helper's file read once a second, just to notice the GPS

/** The USB GPS sends NMEA (fix or not) = detected. Else why not, for the popup. */
const detected = (st) => st === 'ok' || st === 'nofix';
const WHY = {
    nohelper: ['The USB GPS helper is not running.', 'Install "mdev USB GPS helper" from the Store, then plug in the GPS.'],
    noport: ['No USB GPS is plugged in.', 'Plug the GPS into a USB socket of the car.'],
    nodata: ['The USB GPS sends nothing.', 'Check its cable, or unplug it and plug it in again.'],
    nogps: ['The Arduino gets no usable data from the GPS module.', 'Check the GPS wiring and power; it looks for the GPS by itself.'],
};
// Once detected, a short gap (damaged lines, a USB reconnect, the bridge looking for its GPS) does not lock:
// only this long without the GPS does (owner's 3 Dec logs: it flickered between detected and not).
const LOSE_MS = 10000;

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
        // Settings "Splash screen at start" (s, 0 = off), as Track Dash: read at the first frame, once per app start
        const splash = new Splash(() => { const v = S.get('splashS'); return (typeof v === 'number' ? v : 4) * 1000; }, 'PERFORMANCE');

        let page = 0, scroll = 0, maxScroll = 0, pickedId = null, detailId = null, detailRange = null, sumGraph = false, cmpId = null, cmpPick = false, toastMsg = '', toastT = 0;
        // the lock (no USB GPS): popup until closed; closed = grayed pages. A new loss of the GPS shows it again.
        let locked = false, popupClosed = false, gpsState = 'nohelper', lastPoll = 0;
        let hadGps = false, lostAt = null;          // detected once since the last lock; when it went missing
        const toastFn = (s) => { toastMsg = s; toastT = Date.now(); log.info('toast: ' + s); }, toast = toastFn;
        let usbMsg = '';                                                 // the last Save to USB message (Settings card)
        const agent = new Agent(ctx, {
            usb, logs: [{ cat: 'runs', label: 'Runs', dir: runsDir, match: /\.csv$/ }],
            onStop: () => toast('Stopped by App Manager'),
            onResume: () => toast('Resumed'),
        });

        const driver = () => names.nameOf(S, S.get('driverName')) || '';

        const act = {
            closePopup: () => { popupClosed = true; dbg.event('no USB GPS popup closed'); },
            page: (i) => { page = i; scroll = 0; detailId = null; detailRange = null; cmpId = null; cmpPick = false; },
            pick: (id) => { detailId = id; detailRange = null; sumGraph = false; },   // History: a run's summary (0.1.8)
            range: (k) => { detailRange = k; cmpId = null; cmpPick = false; },  // ... a range of it: blocks + graph
            back: () => { cmpId = null; cmpPick = false; if (detailRange) detailRange = null; else detailId = null; },
            // a range's Compare (1.0.1): the list of other runs with it; Reset (same button) = back to this run alone
            compare: () => { if (cmpId || cmpPick) { cmpId = null; cmpPick = false; } else { cmpPick = true; scroll = 0; } },
            cmp: (id) => { cmpId = id; cmpPick = false; },
            graph: () => { sumGraph = !sumGraph; },                          // summary: whole-run graph <-> drag distances
            clear: () => { (demoWas ? demoHist : history).clear(); pickedId = null; detailId = null; detailRange = null; scroll = 0; toast('History cleared'); },
            saveUsb: () => {
                const toast = (msg) => { usbMsg = msg; toastFn(msg); };       // (also the Settings card's note line)
                const u = usb.status();
                if (!u.present) return toast('Save USB: ' + (u.why || 'no USB stick'));
                if (!runsDir) return toast('Save USB: no data folder');
                toast('Save USB: copying to ' + (u.label || 'the stick') + '...');
                return usb.save(runsDir, [], ['Performance', 'runs'])
                    .then((r) => toast(r.copied ? 'Saved ' + r.copied + ' file' + (r.copied > 1 ? 's' : '') + ' to ' + r.dst : 'USB: all ' + r.total + ' files already on ' + r.dst))
                    .catch((e) => toast('Save USB: ' + (/no log yet/.test(e.message) ? 'no runs yet' : e.message)));
            },
        };
        // the no-USB-GPS popup: any tab / button press closes it first (also where there is no on-screen Close)
        const popupUp = () => locked && !popupClosed && !demoWas && splash.done;
        const press = (fn) => (...a) => (popupUp() ? act.closePopup() : fn(...a));
        if (ctx.onTab) ctx.onTab(press((i) => act.page(i)));            // (Save USB: a Settings row since 1.0.4)
        if (ctx.onScroll) ctx.onScroll((dy) => {
            if (page !== 1 || (detailId && !cmpPick) || (locked && !demoWas)) return false;
            const was = scroll; scroll = Math.max(0, Math.min(maxScroll, scroll + dy)); return scroll !== was;
        });
        ctx.ui.onClick('BTN_PAGE', press(() => act.page((page + 1) % PAGES.length)));
        ctx.ui.onClick('BTN_USB', press(() => act.saveUsb()));
        if (ctx.hideButton) ['BTN_PAGE', 'BTN_USB'].forEach((b) => ctx.hideButton(b));
        ctx.ui.onVisible((name, on) => dbg.event('screen ' + name + (on ? ' shown' : ' hidden')));

        // ---- 10 Hz: the USB GPS's fixes -> the meter ---------------------------------------------------------------
        let demoWas = false, hzNow = null, satsNow = null, kmhNow = null;
        const onEvent = (e, h) => {
            if (!e) return;
            if (e.type === 'run') {
                h.add(e.run, driver());
                pickedId = null;
                const r = e.run.ranges, best = r['0-100'] ? '0-100 ' : r['100-200'] ? '100-200 ' : Object.keys(r)[0] + ' ';
                const st = runStatus(e.run, limit());
                toast('Run saved: ' + best + (r[best.trim()].ms / 1000).toFixed(2) + ' s' + (st.status === 'invalid' ? '  (INVALID: slope)' : st.status === 'partial' ? '  (PARTIAL: ' + st.valid + ' of ' + st.total + ' ranges valid)' : ''));
                dbg.event('run', { ranges: Object.keys(r), peak: e.run.peak, src: e.run.src });
            } else if (e.type === 'drop') dbg.event('run dropped', e.why);
        };
        let limWas = limit();
        setInterval(() => {
            if (agent.stopped) return;
            const now = Date.now();
            if (limit() !== limWas) { limWas = limit(); history.rewrite(); log.info('perf: slope limit ' + limWas + ' %'); }
            const dm = S.get('demo') === 'on';
            if (dm !== demoWas) { demoWas = dm; log.info(dm ? 'perf: demo on' : 'perf: demo off'); pickedId = null; }
            if (dm) {
                hzNow = 10; satsNow = 14;
                const q = demo.sample(now);
                kmhNow = q.kmh;
                onEvent(demoMeter.feed({ t: q.t, kmh: q.kmh, alt: q.alt, src: 'demo', hz: 10, sats: 14 }), demoHist);
                return;
            }
            // locked: read the helper's file once a second only, to notice the GPS
            if (locked && now - lastPoll < LOCKED_POLL_MS) return;
            lastPoll = now;
            const fixes = ext.poll(now);
            const silent = ext.gpsSilent(now), st = silent && ext.state(now) !== 'ok' ? 'nogps' : ext.state(now);
            if (st !== gpsState) { dbg.event('USB GPS ' + st); gpsState = st; }
            // seen = it sends NMEA, or at least bytes, and the bridge does not say its GPS is silent
            const seen = !silent && (detected(st) || ext.feeding(now));
            if (seen) { hadGps = true; lostAt = null; } else if (hadGps && lostAt === null) lostAt = now;
            const lock = !seen && (!hadGps || now - lostAt >= LOSE_MS);
            if (lock) hadGps = false;
            if (lock !== locked) {
                locked = lock;
                if (lock) { popupClosed = false; kmhNow = null; hzNow = null; satsNow = null; log.info('perf: locked (USB GPS ' + st + ')'); }
                else { log.info('perf: USB GPS detected'); toast('USB GPS detected'); }
            }
            if (lock) return;
            hzNow = ext.rate(now); satsNow = ext.last ? ext.last.sats : null;
            if (st !== 'ok') { kmhNow = null; return; }                  // sending, no fix yet
            fixes.forEach((f) => {
                if (f.utc === null || f.kmh === null) return;
                kmhNow = f.kmh;
                onEvent(meter.feed({ t: f.utc, kmh: f.kmh, alt: f.alt, src: 'usb', hz: hzNow, sats: f.sats }), history);
            });
        }, SAMPLE_MS);

        // ---- the screen ------------------------------------------------------------------------------------------
        ctx.loop(SCREEN, 10, () => {
            const t = ctx.theme(), now = Date.now(), dm = demoWas, off = locked && !dm;
            const M = dm ? demoMeter : meter, H = dm ? demoHist : history;
            const cv = ctx.canvas(1600, 520).clear(t.bg);
            if (splash.active(now)) {                      // the logo first (a tap skips it); the no-GPS popup comes after
                const sp = draw.span(cv);
                splash.draw(cv, t, ctx.spec && ctx.spec.version, { x0: sp.x0 - 16, x1: sp.x1 + 16, top: 0, bottom: 520 });
                if (cv.own && cv.target) cv.target(sp.x0 - 16, 0, sp.x1 - sp.x0 + 32, 520, () => splash.skip(), 'splash', 0);
                return ctx.ui.image('MAIN_GFX', cv);
            }
            G.frame(cv, t, PAGES, page,
                [brand.miniBadge(), ctx.spec && ctx.spec.version && { text: 'v' + ctx.spec.version, color: 'dim' }, dm && { text: 'DEMO' },
                    M.run && { text: 'RUN', color: t.crit }, off && { text: 'NO USB GPS', color: t.crit }]);
            const runs = H.runs.slice().reverse(), best = H.best();
            if (page === 0) {
                const shown = (pickedId && H.runs.find((r) => r.id === pickedId)) || H.runs[H.runs.length - 1] || null;
                draw.run(cv, t, { limit: limit(), kmh: kmhNow, phase: M.phase, live: M.live(), shown, best, hz: hzNow, sats: satsNow, demo: dm,
                    note: off ? 'Needs the USB GPS' : !dm && gpsState === 'nofix' ? 'USB GPS: waiting for a fix (open sky)' : null });
            } else {
                const det = detailId && H.runs.find((r) => r.id === detailId);
                if (det && detailRange && det.ranges[detailRange]) {
                    const cmp = cmpId && H.runs.find((r) => r.id === cmpId) || null;
                    if (cmpId && !cmp) cmpId = null;
                    const m = { run: det, key: detailRange, limit: limit(), best, runs: H.runs, picking: cmpPick, cmp, scroll };
                    draw.rangeDetail(cv, t, m, act);
                    if (cmpPick) maxScroll = m.maxScroll || 0;
                }
                else if (det) { detailRange = null; draw.summary(cv, t, { run: det, limit: limit(), best, graph: sumGraph }, act); }
                else {
                    detailId = null; detailRange = null;
                    const m = { runs, best, scroll, pickedId, limit: limit() };
                    draw.history(cv, t, m, off ? { pick() {}, clear() {} } : act);
                    maxScroll = m.maxScroll || 0;
                }
            }
            if (off) {
                // no USB GPS: the pages grayed (nothing timed); the popup on top until closed
                draw.gray(cv, t, popupClosed ? WHY[gpsState] || WHY.noport : null);
                if (!popupClosed) draw.noGps(cv, t, WHY[gpsState] || WHY.noport, act.closePopup);
            }
            agent.banner(cv, t, G.TOP + 6);
            if (now - toastT < 2500) draw.toast(cv, t, toastMsg);
            return ctx.ui.image('MAIN_GFX', cv);
        });

        dbg.startup({ dataDir: ctx.dataDir, runs: history.runs.length });
        dbg.stats(() => ({ gps: gpsState, locked, hz: hzNow, sats: satsNow, kmh: kmhNow, phase: meter.phase, runs: history.runs.length, ext: ext.stats, stopped: agent.stopped }));
        dbg.settingsRow();
        // Settings: the "Driver" row at the top (who drives + Driver 1-3 names with the keyboard; keys off while moving)
        names.labels(S);
        menus.install(ctx, S, () => typeof kmhNow === 'number' && kmhNow > 3);
        // ---- Settings > Save to USB (1.0.4, owner: as Track Dash, off the header): the run CSVs to the stick ----------
        // A row at the top of Settings (after Driver); its card shows the stick and what there is to copy. The card can't
        // grey a button out: with no stick the Save button is left out and the card says why.
        (() => {
            let cardSheet;
            try { cardSheet = require('./kit/sheet').cardSheet; } catch (e) { return; }
            let seen = { t: 0, files: 0 };
            const count = () => {                                       // files there (a directory read: every 2 s at most)
                const now = Date.now();
                if (now - seen.t < 2000) return seen;
                let n = 0; try { n = runsDir ? fs.readdirSync(runsDir).filter((f) => /\.csv$/.test(f)).length : 0; } catch (e) { n = 0; }
                seen = { t: now, files: n };
                return seen;
            };
            const ok = () => { const u = usb.status(); return u.present && !u.why; };
            const row = {
                label: 'Save to USB',
                value: () => { const u = usb.status(); return u.present && !u.why ? 'stick ' + (u.label || 'found') : u.why || 'no USB stick'; },
                open: () => { usbMsg = ''; return cardSheet({
                    title: 'Save to USB',
                    heading: 'Run history to the stick',
                    subtitle: '<VIN>_logs/Performance/runs; files already there are skipped',
                    color: '#1c69d4',
                    rows: () => {
                        const u = usb.status(), c = count();
                        const free = u.present && typeof u.freeMb === 'number' ? (u.freeMb >= 1024 ? (u.freeMb / 1024).toFixed(1) + ' GB' : u.freeMb + ' MB') : '--';
                        return [['USB stick', u.present ? u.label || 'found' : 'none'], ['Free', free], ['Runs', String(history.runs.length)], ['Run files', String(c.files)]];
                    },
                    note: () => usbMsg || (ok() ? 'Ready.' : 'No USB stick found: plug one in (the "mdev USB helper" from the Store finds it).'),
                    actions: () => (ok() ? [{ label: 'Save to USB', primary: true, run: () => { act.saveUsb(); return null; } }] : []),
                }); },
            };
            const before = ctx.kitFirstRows;
            ctx.kitFirstRows = () => (typeof before === 'function' ? before() : []).concat([row]);
        })();
        log.info('perf: ready (' + history.runs.length + ' runs in the history)');
    },
});

