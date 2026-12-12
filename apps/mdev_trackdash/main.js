'use strict';
/**
 * mdev_trackdash - track-day dashboard.
 *
 *   Header menu   DASH | LAPS | TRACKS | STATS   (+ the kit's Settings); REC LOG / STOP LOG is a button under the
 *                 Dash's map, Save to USB a row at the top of Settings (0.1.48)
 *   Dash          the track map with the car as a dot; coolant, oil, speed (gear in its corner); throttle (green),
 *                 brake (red) and steering bars; g long / lat. Under coolant / oil / speed / G: the highest value
 *                 since the screen was opened (stats.js ViewMax)
 *   Laps          the lap session (laps.js): every timed lap of every run, the best highlighted, the others' difference
 *                 to it; each track's best ever (kept after Clear session); Clear session. A finished lap pops up 4 s.
 *   Stats         min / max of the session and the distance driven (stats.js): reset at REC LOG, held at
 *                 STOP LOG; which values show: Settings "Stats: ..." 
 *   Tracks        saved tracks and stages; New circuit / New stage (maker.js: start here, drive, Finish here,
 *                 name, Save); start / finish; delete (built-ins too)
 *
 * The track line (CLAUDE.md, decided 2026-11-26): record once, reuse.
 *   - At a saved track (found by GPS: its detect circle), the map shows its clean recorded line.
 *   - Anywhere else it draws the live trail, which starts afresh on leaving a saved track / stage and on a
 *     2 s press on the Dash map. Saving a new circuit / stage never touches it (0.1.33, owner).
 *   - A new circuit / stage is recorded on the Tracks page (maker.js), separately from the trail. A circuit
 *     started on an imported track with no line (CanBusTrackAnalyser's tracks.json) gives it the line.
 *
 * Logging: REC LOG starts a new CSV in the app's data folder (logger.js), 10 rows a second, GPS
 * included; it keeps recording while the screen is hidden. SAVE USB copies the newest log to a stick:
 * any time a stick is present (usb.js + the mdev USB helper; the stick is writable only while copying).
 *
 * Polling (inputs.js) runs while the screen is shown or a log is recording, and stops otherwise.
 * Values: inputs.js (car) or demo.js (PC / no answer) -> position.js (smooth dot between GPS fixes).
 * GPS (0.1.39): a USB GPS through the mdev-gps root helper (ext_gps.js, 10 Hz) when it has a fix and Settings "GPS
 * source" is Auto; else the car's own 1 Hz GPS. Lap timing (laps.js) uses the USB GPS's own fix times; on the car's
 * GPS its laps are timed on the fused 10 Hz position (marked approx in the lap CSV only; no label on screen, owner).
 */
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const geo = require('./geo');
const draw = require('./draw');
const { Inputs, CALIBRATED } = require('./inputs');
const { Position } = require('./position');
const { TrackStore, TrailRecorder } = require('./tracks');
const TRACKDB = require('./trackdb');                // built-in tracks (tools/trackdb_import.js)
const names = require('./names');                   // Settings > Driver: names, on-screen keyboard
const menus = require('./menus');                   // Settings > Driver / Warnings
const { Alerts } = require('./alerts');              // warning overlay: which and when
const { drawOverlay } = require('./overlay');       // ... and how it looks
const { Splash } = require('./splash');              // #UNDER2 logo, 4 s at the app's start
const brand = require('./brand');                   // the mini logo at the right end of the menu bar
const { Agent } = require('./agent');               // reports to / obeys the App Manager (same file in every app)
const { Hold } = require('./hold');                 // press and hold the Dash map: clear the trail
const { MapZoom } = require('./zoom');
const ana = require('./analysis');                     // Analysis page (1.0.14): laps lined up by distance, graphs, compare                 // Laps page track layout: double tap / + - zoom, drag to move
const { Vin } = require('./vin');                   // the car's VIN: the USB folder <VIN>_logs (same file in every app)
const { Maker } = require('./maker');               // Tracks page: New circuit / New stage
const { GnssProbe } = require('./gnss_probe');      // GPS test: the unit's other GPS sources (listen + log only)
const { ExtGps, GpsCsv } = require('./ext_gps');     // a USB GPS (10 Hz) through the mdev-gps helper
const { LapTimer, lapText } = require('./laps');              // lap / stage timing and the lap session
const { OverlayCsv } = require('./overlay_csv');             // the overlay CSV for video tools (1.0.4)
const path = require('path');
const fs = require('fs');
const { SessionLogger, Recorder } = require('./logger');
const { FrameLogger } = require('./canlog');
const { UsbBridge } = require('./usb');
const diag = require('./diag');
const { Demo } = require('./demo');
const { Debug } = require('./debug');
const { Stats, ViewMax, STATS } = require('./stats');
const { EngineReads } = require('./engine_reads');
const { Weather } = require('./weather');
const { Elevation } = require('./elev');                // track heights for the Laps page's 3D view (1.0.11)
const { Orbit } = require('./view3d');
const { SessionInfo } = require('./session_info');
const { UdsGuard } = require('./uds_guard');
const { gearText } = require('./inputs');

const SCREEN = 'MAIN';
const SAMPLE_MS = 100;            // 10 Hz: dashboard model, dead reckoning, log rows
const DEMO_AFTER_MS = 5000;
const PAGES = ['Dash', 'Laps', 'Analysis', 'Tracks', 'Stats'];
const P_DASH = 0, P_LAPS = 1, P_ANALYSIS = 2, P_TRACKS = 3, P_STATS = 4;     // Analysis (1.0.14, owner)
const LAP_POP_MS = 4000;          // a finished lap pops up this long (owner, 0.1.39)

const { COLUMNS, logColumns } = require('./columns');

mgu.run({
    async start(ctx) {
        const log = ctx.log, S = ctx.settings;
        // Settings > Logging (Normal / Debug / Off): first, so the debug file sees everything that follows
        const dbg = new Debug(ctx);
        log.info('trackdash: start');

        const inputs = new Inputs(ctx);
        const lastRaw = {};                                    // the newest raw value of each record (Diagnostics)
        inputs.onRaw = (name, v) => { lastRaw[name] = v; dbg.raw(name, v); };   // raw car values, once a second, in Debug
        await inputs.init();
        // GPS test (0.1.34): other GPS sources, listened to and logged only; Settings "GPS test"
        const gnss = new GnssProbe(ctx, { onRaw: (name, v) => { lastRaw[name] = v; dbg.raw(name, v); } });
        const gnssOn = () => S.get('gnssProbe') !== false;
        if (gnssOn()) gnss.init().catch((e) => log.warn('gnss: ' + e));
        const demo = new Demo();
        const pos = new Position();
        const trail = new TrailRecorder();
        const maker = new Maker(ctx.dataDir, log);
        const demoMaker = new Maker(null, log);                                    // demo: nothing written
        const realStore = new TrackStore(ctx.dataDir, log, { builtin: TRACKDB.tracks });
        const demoStore = new TrackStore(null, log, { memoryOnly: true, builtin: TRACKDB.tracks.concat([demo.track()]) });     // demo laps are never written
        // USB GPS (ext_gps.js) and lap timing (laps.js); the demo has its own timer that writes nothing
        const ext = new ExtGps();
        const gps10 = new GpsCsv(log);
        const extOn = () => S.get('gpsSource') !== 'car';
        const driverNow = () => names.nameOf(S, S.get('driverName')) || '';
        const lapRef = () => S.get('lapRef') || 'track';         // Settings "Predict against" (1.0.4)
        // the car's outside temperature (engine_reads.js OBD 01 46) kept with each lap (1.0.6, Tracks page weather)
        const ambientNow = () => (engine.at.ambient && Date.now() - engine.at.ambient < 120000 ? engine.v.ambient : null);
        const laps = new LapTimer(ctx.dataDir, log, { driver: driverNow, ref: lapRef, ambient: ambientNow });
        const demoLaps = new LapTimer(null, log, { driver: driverNow, ref: lapRef });
        const lapsDir = ctx.dataDir ? path.join(ctx.dataDir, 'laps') : null;
        const overlay = new OverlayCsv(ctx.dataDir, log);
        // internet weather for each track's best lap / top speed at their hour (weather.js, Open-Meteo; 1.0.6). Asked only
        // when a record is saved (a lap ends) and once after the app starts (records still without it); the weather
        // hardly changes in a session, so one answer serves every record of that track and hour (wxSeen, no request).
        // A failure is tried again after 15 min, at most 3 times a record (laps.js WX_TRIES). Nothing polls otherwise.
        const weather = new Weather(log);
        // track heights for the Laps page's 3D view (elev.js, 1.0.11): the USB GPS laps' average, else Open-Meteo terrain
        // data (asked once per track, only while its 3D view shows and it has no heights; Settings "Weather from the internet")
        const elev = new Elevation(ctx.dataDir, log), demoElev = new Elevation(null, log);
        let lapBinsKey = '', lapBins = null;
        const wxSeen = new Map();                                 // 'track|YYYY-MM-DDTHH' -> wx
        // REC LOG's session weather (1.0.7, session_info.js): the conditions where the car is, asked when a recording starts and again only
        // when the hour or the area (0.1 deg, ~10 km) changes: one or two requests an hour of recording; 15 min after a failure
        let wxRec = null, wxRecKey = '', wxRecRetry = 0;
        const info = new SessionInfo(log);
        let infoAt = 0;
        const wxRecTick = (now, at, dm) => {
            if (!logger.on || dm || !at || S.get('weatherNet') === false || S.get('logWeather') === false || weather.busy) return;
            const iso = new Date(now).toISOString(), key = 'here|' + iso.slice(0, 13) + '|' + at[0].toFixed(1) + '|' + at[1].toFixed(1);
            if (key === wxRecKey || now < wxRecRetry) return;
            if (wxSeen.has(key)) { wxRec = wxSeen.get(key); wxRecKey = key; return; }
            wxRecKey = key;
            weather.at(at[0], at[1], iso).then((wx) => {
                if (wx) { wxSeen.set(key, wx); wxRec = wx; } else { wxRecKey = ''; wxRecRetry = Date.now() + 15 * 60000; }
            });
        };
        let wxDue = true, wxRetryAt = 0, wxNext = 0;
        const wxTick = (now) => {
            if ((!wxDue && (!wxRetryAt || now < wxRetryAt)) || now < wxNext || weather.busy || S.get('weatherNet') === false || demoWas) return;
            wxRetryAt = 0;
            const jobs = laps.wxMissing(now, 15 * 60000), job = jobs[0];
            if (!job) { wxDue = false; if (laps.wxMissing(now, 0).length) wxRetryAt = now + 15 * 60000; return; }
            const key = job.id + '|' + job.date.slice(0, 13);
            if (wxSeen.has(key)) { laps.setWx(job.kind, job.id, job.date, wxSeen.get(key), now); return; }      // same hour: no request
            const tr = realStore.get(job.id);
            const at = tr && tr.detect && G.isNum(tr.detect.lat) ? [tr.detect.lat, tr.detect.lon] : tr && tr.line && tr.line.length ? tr.line[0] : null;
            if (!at) { laps.setWx(job.kind, job.id, job.date, null, now); return; }
            wxNext = now + 5000;                                 // a few seconds between requests
            weather.at(at[0], at[1], job.date).then((wx) => { if (wx) wxSeen.set(key, wx); laps.setWx(job.kind, job.id, job.date, wx, Date.now()); });
        };          // overlay CSV for on-board video (1.0.4), exported from the Laps page
        let lapPop = null;                                         // { lap, t }: the popup of the lap just finished
        let extUsed = false;                                       // the position comes from the USB GPS right now
        // REC LOG: the column CSV and / or the Track Analyser frame CSV (Settings > Log format)
        const colLog = new SessionLogger(ctx.dataDir, log, COLUMNS);
        const logger = new Recorder({ columns: colLog, analyser: new FrameLogger(ctx.dataDir, log) },
            () => S.get('logFormat'));
        let logCols = COLUMNS, logOn = {};             // fixed at REC LOG for the whole session
        // intake air + gearbox oil: read-only UDS, through our gate (engine_reads.js); Settings "Engine unit reads"
        const guard = new UdsGuard({ freshMs: 2000 });
        const engine = new EngineReads(ctx, guard);
        engine.onTrace = (what, x) => dbg.event('uds ' + what, x);
        engine.wantGearbox = () => !inputs.gearboxMoved;          // the car's own gearbox signal moves: no need to ask
        if (ctx.onPanic) ctx.onPanic((on) => engine.panic(on));
        const stats = new Stats(), viewMax = new ViewMax();
        let statsFrom = 'app';                                     // 'app' until the first REC LOG, then 'rec'
        stats.reset(Date.now());
        // USB stick folder per car, <VIN>_logs: the head unit's readInternalVIN, else the engine unit (OBD 09 02 / UDS
        // 22 F190, read-only through the gate, only with Settings "Engine unit reads" on), else another app's
        const vin = new Vin(ctx, { fallback: () => (S.get('engineReads') !== false ? engine.readVin() : null) });
        vin.start();
        const usb = new UsbBridge(log, { folder: () => vin.folder() });
        const alerts = new Alerts((k) => S.get(k));
        // Settings "Splash screen" (s, 0 = off; owner, 0.1.39), read at the first frame
        const splash = new Splash(() => { const v = S.get('splashS'); return (typeof v === 'number' ? v : 4) * 1000; }, 'TRACK DASH');
        // App Manager (apps/mdev_manager): status, Stop / Resume, logs. Stop = idle, never a process exit
        const agent = new Agent(ctx, {
            usb,
            logs: [{ cat: 'session', label: 'Sessions', dir: logger.dir, match: /\.csv$/, busy: () => logger.current().concat(gnss.current(), gps10.current(), info.current()) },
                { cat: 'laps', label: 'Laps', dir: lapsDir, match: /\.csv$/, busy: () => [] },
                // overlay CSVs (1.0.4): appended once a second, so a copy is whole up to the last second (as Export overlay)
                { cat: 'overlay', label: 'Overlay', dir: overlay.dir, match: /\.csv$/, busy: () => [] }],
            onStop: () => {
                if (logger.on) { const rows = logger.status().rows; logger.stop(); stats.hold(Date.now()); info.stop(rows); }
                gnss.stop();
                gps10.stop();
                overlay.stop();
                inputs.run(false); engine.run(false);
                toast('Stopped by App Manager');
            },
            onResume: () => toast('Resumed'),
        });

        let lastDetect = 0;                                        // detect() every 2 s (0 = at the next sample)
        let listScroll = 0, listMax = 0;                           // Tracks page list (px; draw.tracks says how far it can go)
        let lapScroll = 0, lapMax = 0;                             // Laps page list
        let overlaySeen = { t: 0, n: 0 };                         // Laps page: overlay CSVs there are (read every 2 s)
        let lapFilter = { driver: null, run: null, track: null }, filterOpen = null;     // Laps page filters (1.0.5)
        let lapSel = null;                                       // Laps page: the lap tapped { run, lap } (1.0.5)
        // Laps page, Sectors view (1.0.18, owner): each lap's sector times from its own path and its track's splits (else
        // thirds), as the Analysis page does; worked out a few laps per frame, kept until the lap / splits change
        let lapSecView = false;
        const secCache = new Map();
        const lapSectors = (timer, l, budget, dm) => {
            const tr = store().get(l.track), splits = tr && Array.isArray(tr.sectors) ? tr.sectors : [];
            const key = (dm ? 'd|' : '') + timer.data.session.id + '|' + l.run + '.' + l.lap + '.' + l.ms + '|' + JSON.stringify(splits);
            if (secCache.has(key)) return secCache.get(key);
            if (budget.n <= 0) return undefined;                  // next frame
            budget.n--;
            let res = null;
            try {
                const T = timer.lapTrace(l.run, l.lap);
                const P = T && T.pts && T.pts.length > 10 ? ana.prepare({ ms: l.ms, pts: T.pts }, null, { splits }) : null;
                if (P && P.sectors.A && P.sectors.A.length) res = { ms: P.sectors.A, custom: P.sectors.custom };
            } catch (e) { log.warn('sectors ' + l.run + '.' + l.lap + ': ' + e.message); }
            if (secCache.size > 400) secCache.clear();
            secCache.set(key, res);
            return res;
        };
        let lapLayout = false, colourOpen = false, lastLv = null, zoomTrack = null, lap3d = false;
        // Analysis page (1.0.14): lap A { run, lap } (null = the Laps page's selected lap, else the newest with a path), lap B
        // 'none' | 'lap:<run>.<lap>' | 'ref:all' | 'ref:<driver>' (null = the session best on A's track, else the best ever),
        // the graphs shown (hidden setting anaGraphs), the open picker ('A' | 'B' | 'graphs'), its page, the prepared pair
        let anaA = null, anaB = null, anaPick = null, anaPickPage = 0, anaCache = { key: null, P: null };
        let anaScroll = 0, anaMax = 0;                            // graphs past 4 scroll (1.0.16): px, kit page scroll                // Laps page: track layout instead of Best laps (1.0.1)
        let page = 0, selId = null, track = null, toastMsg = '', toastT = 0, demoWas = null;
        const t0 = Date.now();
        const toast = (s) => { toastMsg = s; toastT = Date.now(); log.info('toast: ' + s); };
        const toastFn = toast;
        let usbMsg = '';                                                 // the last Save to USB message (Settings card)
        const demoOn = () => {
            const mode = S.get('demo');
            return mode === 'on' || (mode !== 'off' && !inputs.anyLive() && Date.now() - t0 > DEMO_AFTER_MS);
        };
        const store = () => (demoWas ? demoStore : realStore);
        const mk = () => (demoWas ? demoMaker : maker);
        const sheetKit = () => { try { return require('./kit/sheet'); } catch (e) { return null; } };


        // ---- actions (header tabs, HMI bar buttons and page buttons all land here) -------------------
        const act = {
            page: (i) => { page = i; filterOpen = null; anaPick = null; },
            toggleRec: () => {
                if (logger.on) {
                    // the count BEFORE stopping: afterwards status() falls back to the columns logger, which never ran
                    // with Log format = Track Analyser ("Log saved: 0 rows" though the file was written; owner, 0.1.27)
                    const st = logger.status(), files = logger.current().length;
                    logger.stop(); stats.hold(Date.now()); gnss.stopCsv(); gps10.stop(); info.stop(st.rows);
                    toast('Log saved: ' + st.rows + ' rows' + (files > 1 ? ' in ' + files + ' files' : ''));
                    return;
                }
                logCols = logColumns((k) => S.get(k)); colLog.columns = logCols;
                logOn = {}; logCols.forEach((c) => { logOn[c] = true; });
                if (logger.start()) {
                    stats.reset(Date.now()); statsFrom = 'rec'; toast('Recording to ' + logger.current().join(' + '));
                    wxRec = null; wxRecKey = ''; wxRecRetry = 0;         // session weather: asked afresh for this recording
                    // GPS test: its own CSV beside the session's, same time in the name
                    const m = /(\d{8})[-_](\d{6})/.exec(logger.current()[0] || '');
                    const stamp = m ? m[1] + '-' + m[2] : new Date().toISOString().replace(/[-:]/g, '').slice(0, 15).replace('T', '-');
                    if (gnssOn() && !demoWas) gnss.startCsv(logger.dir, stamp);
                    if (!demoWas) gps10.start(logger.dir, stamp);          // every USB GPS fix (written only while one arrives)
                    info.start(logger.dir, stamp, { app: ctx.spec && ctx.spec.id, version: ctx.spec && ctx.spec.version, format: S.get('logFormat') || 'both',
                        weather: S.get('logWeather') !== false });
                }
                else toast('Cannot record: ' + logger.error);
            },
            saveUsb: () => {
                const toast = (msg) => { usbMsg = msg; toastFn(msg); };       // (also the Settings card's note line)
                const u = usb.status();
                if (!u.present) return toast('Save USB: ' + (u.why || 'no USB stick'));
                toast('Save USB: copying to ' + (u.label || 'the stick') + '...');
                const skip = logger.current().concat(gnss.current(), gps10.current(), info.current());   // still recording
                // the session logs, then the lap sessions (laps.js CSVs): where the App Manager copies them too
                const none = (e) => (/no log yet/.test(e.message) ? { copied: 0, total: 0, none: true } : Promise.reject(e));
                return usb.save(logger.dir, skip, ['Track Dash', 'session']).catch(none)
                    .then((a) => (lapsDir ? usb.save(lapsDir, [], ['Track Dash', 'laps']).catch(none) : { copied: 0, total: 0, none: true }).then((b) => {
                        if (a.none && b.none) return toast('Save USB: no log or laps yet');
                        const n = a.copied + b.copied, dst = a.dst || b.dst;
                        toast(n ? 'Saved ' + (a.copied ? a.copied + ' log' + (a.copied > 1 ? 's' : '') : '') + (a.copied && b.copied ? ' + ' : '')
                            + (b.copied ? b.copied + ' lap file' + (b.copied > 1 ? 's' : '') : '') + ' to ' + dst
                            : 'USB: all ' + (a.total + b.total) + ' files already on ' + dst);
                    }))
                    .catch((e) => toast('Save USB: ' + e.message));
            },
            select: (id) => { selId = id; },
            // New circuit / New stage (maker.js). Allowed while moving: a passenger presses (owner, 0.1.33)
            makeStart: (kind) => {
                const ll = pos.latLon();
                if (!mk().start(kind, ll, pos.heading(), Date.now())) return toast('New ' + kind + ' needs a GPS fix');
                const here = kind === 'circuit' ? store().detect(ll) : null;       // an imported track with no line gets it
                if (here && !here.line) mk().target(here);
                selId = null;
                toast(kind === 'stage' ? 'Stage: recording from here' : 'Circuit: recording from here');
            },
            makeFinish: () => {
                if (!mk().finish(pos.latLon(), pos.heading(), Date.now())) toast('Too short to save: drive on, or Cancel');
            },
            makeCancel: () => { mk().clear(); toast('Recording cancelled'); },
            makeDiscard: () => { mk().clear(); toast('Discarded'); },
            makeRename: () => {
                const sh = sheetKit();
                if (!sh || !ctx.sheet) return toast('Renaming needs the GPU renderer');
                ctx.sheet(names.namesSheet({ S, sheet: sh, moving: () => !demoWas && inputs.v.speed > 3,
                    text: { label: 'Track name', get: () => (mk().view() || {}).name || '', set: (v) => mk().rename(v) } }));
            },
            makeSave: () => {
                const m = mk(), v = m.view();
                if (!v) return;
                const tgt = m.d && m.d.target ? store().get(m.d.target.id) : null;
                const tr = m.build(tgt && !tgt.line ? tgt : null);
                if (!tr) return toast('Nothing to save');
                store().add(tr);
                // the drive's USB GPS heights = the new track's first height profile (3D view, elev.js)
                if (!demoWas && v.alt && v.alt.some((a) => typeof a === 'number')) elev.addLap(tr, v.line.map((p, i) => [p[0], p[1], null, null, null, null, v.alt[i]]));
                m.clear();
                selId = tr.id; lastDetect = 0; listScroll = 0;                   // (the trail stays as it is; the new one is on top)
                toast('Saved ' + tr.name + ' (' + (tr.length_m / 1000).toFixed(2) + ' km)');
            },
            layout: () => { lapLayout = !lapLayout; colourOpen = false; zoom.fit(); },
            // Analysis page (1.0.14)
            analyse: (run, lap) => { anaA = { run, lap }; anaB = null; anaPick = null; page = P_ANALYSIS; },
            anaPick: (k) => { anaPick = anaPick === k ? null : k; anaPickPage = 0; },
            anaMore: (n) => { anaPickPage = (anaPickPage + 1) % Math.max(1, n); },
            anaSetA: (run, lap) => { anaA = { run, lap }; anaB = null; anaPick = null; },
            anaSetB: (key) => { anaB = key; anaPick = null; },
            anaGraph: (key) => {
                const was = ana.graphList(S.get('anaGraphs')), now = ana.toggleGraph(was, key);
                S.set('anaGraphs', now.join(','));
                if (now.length > was.length) anaScroll = 1e9;         // added: scrolled to it (the end; clamped when drawn)
            },
            // own sector splits (1.0.15): a split at the line, on lap A's path; Remove = the split nearest the line
            anaSplit: () => {
                const P = anaCache.P, tr = anaCache.track && store().get(anaCache.track);
                if (!P || !tr) return toast('Splits need a saved track');
                const ll = P.pl.ll(P.xy[Math.max(0, Math.min(P.n - 1, anaCur.i))]);
                const pts = (tr.sectors || []).concat([ll]);
                const chk = ana.splitsOn(P.xy, P.pl, pts);
                if (chk.idx.length < (P.sectors.custom ? P.sectors.splitI.length : 0) + 1) return toast('Too close to the line or another split');
                store().setSectors(tr.id, pts); toast('Split ' + chk.idx.length + ' added (' + tr.name + ')');
            },
            anaUnsplit: () => {
                const P = anaCache.P, tr = anaCache.track && store().get(anaCache.track);
                if (!P || !tr || !P.sectors.custom) return;
                let bk = 0, bd = Infinity;
                P.sectors.splitI.forEach((i, j) => { const dd = Math.abs(i - anaCur.i); if (dd < bd) { bd = dd; bk = P.sectors.splitK[j]; } });
                store().setSectors(tr.id, (tr.sectors || []).filter((q, k) => k !== bk));
                toast('Split removed' + ((tr.sectors || []).length <= 1 ? ': back to thirds' : ''));
            },
            anaZoomIn: () => anaCur.zoomIn(), anaZoomOut: () => anaCur.zoomOut(), anaZoomFit: () => anaCur.fit(),                     // Laps: Layout <-> Best laps
            view3d: () => { lap3d = !lap3d; colourOpen = false; zoom.fit(); orbit.reset(); },           // Laps layout: 2D <-> 3D (1.0.11)
            track3d: () => { trk3d = !trk3d; trkOrbit.reset(); },
            dash3d: () => { dash3d = !dash3d; S.set('dash3d', dash3d); },                                // Dash map: 2D <-> 3D (1.0.13), kept                                          // Tracks page map / drawing: 2D <-> 3D (1.0.12)
            colourMenu: () => { colourOpen = !colourOpen; filterOpen = null; },
            // Laps page filters (1.0.5, owner): driver / run / track, each a drop-down; the list back to its top on a change
            selectLap: (run, lap) => { lapSel = { run, lap }; },
            lapSectors: () => { lapSecView = !lapSecView; filterOpen = null; },
            filterMenu: (k) => { filterOpen = filterOpen === k ? null : k; colourOpen = false; },
            filter: (k, val) => { lapFilter = Object.assign({}, lapFilter, { [k]: val }); filterOpen = null; lapScroll = 0; },
            zoomIn: () => zoom.zoomIn(), zoomOut: () => zoom.zoomOut(), zoomFit: () => zoom.fit(),      // Laps: track layout zoom
            colour: (c) => { S.set('lapColour', c); colourOpen = false; },                     // White / Speed / G (kept)
            // Laps page "Export overlay" (1.0.4): the overlay CSVs to <VIN>_logs/Track Dash/overlay/ (the one being written: flushed first)
            exportOverlay: () => {
                const u = usb.status();
                if (!u.present) return toast('Export overlay: ' + (u.why || 'no USB stick'));
                overlay.flush();
                toast('Export overlay: copying to ' + (u.label || 'the stick') + '...');
                return usb.save(overlay.dir, [], ['Track Dash', 'overlay'])
                    .then((r) => toast(r.copied ? 'Overlay CSV: ' + r.copied + ' file' + (r.copied > 1 ? 's' : '') + ' saved to USB' : 'Overlay CSV: all ' + r.total + ' already on the stick'),
                        (e) => toast('Export overlay: ' + (/no log yet/.test(e.message) ? 'no overlay data yet (it is recorded on a timed track)' : e.message)));
            },
            clearSession: () => { (demoWas ? demoLaps : laps).clearSession(); lapScroll = 0; lapFilter = { driver: null, run: null, track: null }; filterOpen = null; lapSel = null; lapPop = null; toast('Lap session cleared (track bests kept)'); },
            closeLapPop: () => { lapPop = null; },
            rightBox: () => { S.set('rightBox', S.get('rightBox') === 'tyres' ? 'g' : 'tyres', 'user'); },
            startFinish: () => {
                const id = selId || (track && track.id);
                if (store().setStartFinish(id, pos.latLon(), pos.heading())) toast('Start/finish set here');
                else toast('Start/finish needs a GPS fix and a heading (drive a little)');
            },
            remove: () => {
                const id = selId || (track && track.id);
                if (!id) return;
                const tr = store().get(id);
                store().remove(id);                                       // built-ins too (0.1.33, owner)
                if (track && track.id === id) track = null;
                selId = null; toast((tr && tr.type === 'stage' ? 'Stage' : 'Track') + ' deleted');
            },
        };
        // every action is one line in the debug log
        Object.keys(act).forEach((k) => { const fn = act[k]; act[k] = (...a) => { dbg.event('action ' + k, a.length ? a : undefined); return fn(...a); }; });
        ctx.ui.onVisible((name, on) => { dbg.event('screen ' + name + (on ? ' shown' : ' hidden')); if (on && name === SCREEN) viewMax.reset(); });
        // press and hold the Dash map for 2 s: the live trail starts afresh (also on leaving a saved track / stage). Only where
        // the trail is what the map shows (no saved track line), with nothing over the page; the rect is last frame's
        const hold = new Hold({ ms: 2000 });
        let holdRect = null;
        // Laps page track layout: a double tap zooms, a drag moves the map (zoom.js; one finger only on the car, no pinch)
        const zoom = new MapZoom();
        const orbit = new Orbit();                                // 3D layout (1.0.11): a drag turns / tilts, double tap resets
        const trkOrbit = new Orbit();                             // Tracks page 3D (1.0.12)
        let trk3d = false, trkRect = null, trkSkip = [];
        let dash3d = S.get('dash3d') === true;                    // Dash map 3D (1.0.13), kept over restarts (hidden setting)
        const anaCur = new ana.Cursor();                          // Analysis page (1.0.14): the graphs' line, zoom
        let anaRect = null, anaSkip = [], anaMap = null;
        const zt = () => (page === P_TRACKS ? trkOrbit : page === P_ANALYSIS ? anaCur : lap3d ? orbit : zoom);
        const rectOf = (o) => (o === trkOrbit ? trkRect : o === anaCur ? anaRect : zoomRect);
        const skipOf = (o) => (o === trkOrbit ? trkSkip : o === anaCur ? anaSkip : zoomSkip);
        let zoomRect = null, zoomSkip = [], touchBy = null;
        if (ctx.onTouch) ctx.onTouch((phase, x, y) => {
            const now = Date.now();
            if (phase === 1) {
                const z = zt();
                touchBy = hold.touch(1, x, y, now, holdRect) ? hold : z.touch(1, x, y, now, rectOf(z), skipOf(z), z === anaCur ? anaMap : null) ? z : null;
                return !!touchBy;
            }
            const by = touchBy; if (phase === 3) touchBy = null;
            return by === hold ? hold.touch(phase, x, y, now, holdRect) : by ? by.touch(phase, x, y, now, rectOf(by), skipOf(by), by === anaCur ? anaMap : null) : false;
        });
        // Tracks page: the list scrolls (a drag on the page, or the controller); false at either end
        if (ctx.onScroll) ctx.onScroll((dy) => {
            if (page === P_LAPS) {
                const was = lapScroll;
                lapScroll = Math.max(0, Math.min(lapMax, lapScroll + dy));
                return lapScroll !== was;
            }
            if (page === P_ANALYSIS) {
                const was = anaScroll;
                anaScroll = Math.max(0, Math.min(anaMax, anaScroll + dy));
                return anaScroll !== was;
            }
            if (page !== P_TRACKS) return false;
            const was = listScroll;
            listScroll = Math.max(0, Math.min(listMax, listScroll + dy));
            return listScroll !== was;
        });
        if (ctx.onTab) ctx.onTab((i) => {
            return act.page(i);
        });
        ctx.ui.onClick('BTN_PAGE', () => act.page((page + 1) % PAGES.length));
        ctx.ui.onClick('BTN_REC', () => act.toggleRec());
        ctx.ui.onClick('BTN_USB', () => act.saveUsb());
        // where the kit runs the screen the header tabs do these jobs, so the bar buttons go
        if (ctx.hideButton) ['BTN_PAGE', 'BTN_REC', 'BTN_USB'].forEach((b) => ctx.hideButton(b));

        // the running lap's clock: the USB GPS's time (its fixes' UTC + the time since the newest one), else this clock
        const lapClock = (timer, now) => (timer.lapSrc === 'usb' && ext.last && ext.last.utc !== null ? ext.last.utc + (now - ext.last.t) : now);

        // ---- the 10 Hz sample: values -> position -> track / trail -> log -------------------------
        let lastFixT = 0, d = inputs.v;
        let gpsHzNow = null, gpsSatsNow = null, carNoFix = false;                          // the GPS in use: fixes / s, satellites (Dash map corner)
        const carFixTimes = [];                                          // new car GPS fixes over the last 5 s (its rate)
        setInterval(() => {
            if (agent.stopped) return;                                    // App Manager: Stop (idle; nothing polled)
            const now = Date.now(), dm = demoOn();
            if (dm !== demoWas) {                                         // live <-> demo: start the map afresh
                demoWas = dm; pos.reset(); trail.reset(); track = null; lastFixT = 0; demoMaker.clear();
                log.info(dm ? 'demo data on' : 'live car data');       // (also in the debug log: ctx.log is wrapped)
            }
            if (dm) d = demo.sample(now);
            else {
                // the car's values, with the two the control units give (fresh ones only)
                const iv = inputs.v;
                d = Object.assign({}, iv, {
                    iat: engine.status('iat', now) === 'ok' ? engine.v.iat : null,
                    gearbox: inputs.gearboxMoved && inputs.at.gearboxBds && now - inputs.at.gearboxBds < 10000 ? iv.gearboxBds
                        : engine.status('gearbox', now) === 'ok' ? engine.v.gearbox : null,
                });
                guard.speed(iv.speed); guard.rpm(iv.rpm);
            }
            // GPS: the USB GPS's fixes while it has one (Settings "GPS source" Auto), else the car's 1 Hz fix
            const extFixes = dm ? [] : ext.poll(now);
            const useExt = !dm && extOn() && ext.state(now) === 'ok';
            if (useExt !== extUsed) { extUsed = useExt; log.info(useExt ? 'gps: USB GPS in use' : 'gps: car GPS in use'); }
            if (useExt) extFixes.forEach((f) => pos.fix(f.lat, f.lon, f.t, f.course));
            // the car's position counts only while its own GNSS has a fix (0.1.42, owner): without one GPSPositionCAN
            // repeats the LAST position every second. Unknown (GPS test off) = taken as before.
            carNoFix = !dm && gnss.carFix(now) === false;
            const carFix = d.fixT && d.fixT !== lastFixT && !carNoFix;
            if (d.fixT) lastFixT = d.fixT;
            if (carFix) carFixTimes.push(now);
            while (carFixTimes.length && now - carFixTimes[0] > 5000) carFixTimes.shift();
            // the GPS in use: its fix rate (Hz) and satellites, for the logs and each lap (owner, 0.1.39)
            const gpsHz = dm ? 10 : useExt ? ext.rate(now) : carFixTimes.length / 5;
            gpsHzNow = gpsHz;
            const xs = useExt && ext.last ? ext.last.sats : null;
            const gpsSats = dm ? null : useExt ? (typeof xs === 'number' ? xs : null) : gnss.sats(now);
            gpsSatsNow = dm ? 12 : gpsSats;                                  // (demo: a made-up count for the map corner only)
            if (carFix && !useExt) pos.fix(d.fix[0], d.fix[1], d.fixT);
            if (logger.on) extFixes.forEach((f) => gps10.row(f, ext.rate(now)));
            if (logger.on && useExt) extFixes.forEach((f) => logger.gpsFix(f));   // every fix in the CAN log, at its own time
            pos.step(d.speed, d.yaw, now);
            const ll = pos.latLon();
            if (now - lastDetect > 2000) {
                lastDetect = now;
                const was = track; track = store().detect(ll);
                // left a saved track / stage: the trail starts afresh there (owner, 0.1.33: no jump from where it entered)
                if (was && was.line && !(track && track.line)) { trail.reset(); dbg.event('trail restarted (left ' + was.id + ')'); }
            }
            if (!(track && track.line)) trail.feed(ll, pos.heading(), now);
            // lap timing: on the USB GPS's own fix times (exact), else on the fused 10 Hz position (approx)
            const timer = dm ? demoLaps : laps;
            // Settings "Lap timing": Auto = the USB GPS, else the car's GPS (approx); "USB GPS only" = no timing without it
            const lapsAllowed = dm || useExt || S.get('lapTiming') !== 'usb';
            timer.setTrack(lapsAllowed ? track : null);
            const lapEvents = [];
            // video overlay CSV (overlay_csv.js, 1.0.4): a row per position while a timed track is detected, after its feed
            // (so a crossing's first row already has the new lap); not in the demo
            const vb = timer.track && !dm ? brake(d, dm) : null;
            const overlayRow = (ts, lat, lon, kmh, src, alt) => {
                if (!vb) return;
                const on = timer.lapStart !== null;
                overlay.row(timer.data.session.id, { t: ts, lat, lon, alt, kmh, run: timer.run, lap: on ? timer.lapN + 1 : 0, lapMs: on ? ts - timer.lapStart : null,
                    gLat: d.gLat, gLong: d.gLong, throttle: d.throttle, brakePct: vb.pct, braking: d.braking, steer: d.steer, rpm: d.rpm,
                    gear: gearText(d.gear, d.stage), coolant: d.coolant, oil: d.oil, iat: d.iat, boost: d.boost, gps: src, driver: driverNow(), track: timer.track.name || timer.track.id });
            };
            if (useExt) extFixes.forEach((f) => { if (f.utc !== null) { lapEvents.push(timer.feed(f.utc, f.lat, f.lon, 'usb')); overlayRow(f.utc, f.lat, f.lon, G.isNum(f.kmh) ? f.kmh : d.speed, 'usb', f.alt); } });
            else if (ll && !carNoFix) { lapEvents.push(timer.feed(now, ll[0], ll[1], 'car')); overlayRow(now, ll[0], ll[1], d.speed, 'car'); }   // no fix: timing waits for it
            timer.note(gpsHz, gpsSats, d.speed);
            // the lap's path with speed, total / lateral / longitudinal G (Laps page track layout, 1.0.1): the USB GPS's fixes, else the 10 Hz position
            const gTot = G.isNum(d.gLat) && G.isNum(d.gLong) ? Math.hypot(d.gLat, d.gLong) : null;
            // + the time on the lap's clock and the logged channels (1.0.14, Analysis page)
            const ch = timer.lapStart !== null ? { thr: d.throttle, brk: brake(d, dm).pct, steer: d.steer, rpm: d.rpm, gear: d.gear, boost: d.boost, iat: d.iat, oil: d.oil, cool: d.coolant, gbox: d.gearbox, yaw: d.yaw } : null;
            if (useExt) extFixes.forEach((f) => timer.sample(f.lat, f.lon, G.isNum(f.kmh) ? f.kmh : d.speed, gTot, d.gLat, d.gLong, f.alt, f.utc, ch));
            else if (ll && !carNoFix) timer.sample(ll[0], ll[1], d.speed, gTot, d.gLat, d.gLong, null, now, ch);
            lapEvents.forEach((e) => { if (e && (e.type === 'lap' || e.type === 'finish')) { lapPop = { lap: e, t: now, kind: e.type }; dbg.event('lap', e); if (!dm) wxDue = true;
                // the lap's USB GPS heights into its track's profile (3D view, elev.js)
                if (!dm && e.path) { const T = timer.lapTrace(e.run, e.lap), tr = realStore.get(e.track); if (T && tr) elev.addLap(tr, T.pts); } } });
            mk().feed(ll, pos.heading(), now, useExt && ext.last ? ext.last.alt : null);                                    // a new circuit / stage, whatever the map shows
            // polling: while the screen shows, REC LOG records, or a timed track is detected (laps are timed with
            // no one looking at the dash: owner, 0.1.39). The car's GPS is read always (1 Hz), so the track is found.
            const visible = ctx.ui.isVisible(SCREEN), wanted = visible || logger.on || (!dm && !!timer.track);
            inputs.run(wanted, true);
            engine.run(wanted && !dm && S.get('engineReads') !== false);
            wxTick(now);
            gnss.ref = pos.fixLatLon();                                       // the dash's own fix: the probe checks scales against it
            gnss.run(wanted && !dm && gnssOn());
            stats.feed(d, now);
            if (logger.on) {
                const fixLL = !useExt && carNoFix ? null : pos.fixLatLon(), b = brake(d, dm);   // no fix: no GPS position logged
                const row = {
                    t_iso: new Date(now).toISOString(), t_ms: now,
                    lat: ll && ll[0], lon: ll && ll[1], gps_lat: fixLL && fixLL[0], gps_lon: fixLL && fixLL[1],
                    gps_age_ms: pos.fixAge(now), heading_deg: pos.heading(),
                    speed_kmh: d.speed, rpm: d.rpm, coolant_c: d.coolant, oil_c: d.oil,
                    throttle_pct: d.throttle, brake_on: d.braking, brake_pct: b.pct, steer_deg: d.steer,
                    g_long: d.gLong, g_lat: d.gLat, yaw_dps: d.yaw, track_id: track ? track.id : '', demo: dm,
                    gps_speed_raw: dm ? null : inputs.v.gpsSpeedRaw, gps_quality_raw: dm ? null : inputs.v.gpsQualityRaw,
                    gps_lat_raw: dm ? null : inputs.v.gpsLatRaw, gps_lon_raw: dm ? null : inputs.v.gpsLonRaw,
                    throttle_raw: dm ? null : inputs.v.throttleRaw, throttle_virtual_raw: dm ? null : inputs.v.throttleVirtRaw, throttle_gradient_raw: dm ? null : inputs.v.throttleGradRaw, steer_raw: dm ? null : inputs.v.steerRaw, steer_raw_nocrc: dm ? null : inputs.v.steerRawNc,
                    gear: gearText(d.gear, d.stage), boost_bar: d.boost, iat_c: d.iat, gearbox_c: d.gearbox, distance_m: stats.distanceM,
                };
                // 0.1.39: the GPS in use and the USB GPS's newest fix; the lap running
                const xf = !dm && ext.last && now - ext.last.t < 1500 ? ext.last : null, lv = timer.view(lapClock(timer, now));
                Object.assign(row, { gps_src: dm ? 'demo' : useExt ? 'usb' : 'car', gps_hz: Math.round(gpsHz * 10) / 10, gps_sats: gpsSats, ext_lat: xf && xf.lat, ext_lon: xf && xf.lon,
                    ext_kmh: xf && xf.kmh, ext_sats: xf && xf.sats, ext_hdop: xf && xf.hdop,
                    lap_run: lv && lv.running ? timer.run : null, lap_n: lv && lv.running ? timer.lapN + 1 : null, lap_ms: lv && lv.running ? Math.round(lv.curMs) : null });
                ['fl', 'fr', 'rl', 'rr'].forEach((k) => {
                    row['tyre_p_' + k + '_raw'] = dm || !inputs.v.tyreP ? null : inputs.v.tyreP[k];
                    row['tyre_t_' + k + '_raw'] = dm || !inputs.v.tyreT ? null : inputs.v.tyreT[k];
                });
                // 1.0.7: the session's header values (session_info.js: info_<time>.csv), weather included (Log values > Weather)
                wxRecTick(now, fixLL || (track && track.detect && G.isNum(track.detect.lat) ? [track.detect.lat, track.detect.lon] : null), dm);
                if (now - infoAt >= 1000) {
                    infoAt = now;
                    info.note({ driver: driverNow(), track: track ? track.name || track.id : '', gps: row.gps_src, demo: dm, rows: logger.status().rows,
                        outside: dm ? null : ambientNow(), wx: dm ? null : wxRec, wxHour: wxRecKey.split('|')[1] || '', pos: dm ? null : fixLL });
                }
                // a group turned off (Settings > Log: ...) goes as null to both formats
                Object.keys(row).forEach((k) => { if (!logOn[k]) row[k] = null; });
                logger.row(row);
            }
        }, SAMPLE_MS);

        // ---- Analysis page (1.0.14, owner): lap A vs lap B by distance -------------------------------------
        const lapLabel = (l, withTrack) => 'R' + l.run + ' L' + l.lap + '  ' + lapText(l.ms) + (l.driver ? '  ' + l.driver : '') + (withTrack ? '  ' + (l.name || l.track) : '');
        const refLabel = (r) => r.label + '  ' + lapText(r.ms) + (r.label.indexOf(r.driver) < 0 && r.driver ? '  ' + r.driver : '') + '  ' + String(r.date || '').slice(0, 10);
        function drawAnalysis(cv, t, timer, dm) {
            const S0 = timer.sessionView();
            const best = {}; S0.laps.forEach((l) => { if (l.best) best[l.track] = l; });
            const hasPath = (l) => !!l.path || (() => { const B = timer.traceOf(l.track); return !!(B && B.run === l.run && B.lap === l.lap); })();
            const withPath = S0.laps.filter(hasPath);                        // newest first
            const several = S0.tracks.length > 1;
            // lap A: the one picked here, else the Laps page's selected one, else the newest with a path
            const find = (q) => q && S0.laps.find((l) => l.run === q.run && l.lap === q.lap);
            const A = find(anaA) || find(lapSel) || withPath[0] || null;
            const choicesA = withPath.map((l) => ({ key: 'lap:' + l.run + '.' + l.lap, label: lapLabel(l, several), run: l.run, lap: l.lap, best: l.best }));
            let choicesB = [{ key: 'none', label: 'None' }];
            let bKey = 'none';
            if (A) {
                const refs = timer.refsOf(A.track).filter((r) => !(r.ms === A.ms && r.date === A.date));
                const same = withPath.filter((l) => l.track === A.track && !(l.run === A.run && l.lap === A.lap)).sort((a, b) => a.ms - b.ms);
                choicesB = choicesB.concat(refs.map((r) => ({ key: r.key, label: refLabel(r), ms: r.ms, ref: r })),
                    same.map((l) => ({ key: 'lap:' + l.run + '.' + l.lap, label: lapLabel(l), ms: l.ms, run: l.run, lap: l.lap, best: l.best })));
                // default: the session best on A's track (when A is not it), else the best ever when faster than A, else the
                // session's next fastest lap there
                const sb = best[A.track], ever = refs.find((r) => r.key === 'ref:all');
                bKey = anaB && choicesB.some((c) => c.key === anaB) ? anaB
                    : sb && hasPath(sb) && !(sb.run === A.run && sb.lap === A.lap) ? 'lap:' + sb.run + '.' + sb.lap
                    : ever && ever.ms < A.ms ? ever.key
                    : same.length ? 'lap:' + same[0].run + '.' + same[0].lap : refs.length ? refs[0].key : 'none';
            }
            const Bc = choicesB.find((c) => c.key === bKey) || choicesB[0];
            const trA = A ? store().get(A.track) : null, splits = trA && Array.isArray(trA.sectors) ? trA.sectors : [];
            const base = (dm ? 'd|' : '') + S0.id + '|' + (A ? A.run + '.' + A.lap + '.' + A.ms : '') + '|' + Bc.key + '.' + (Bc.ms || '');
            const key = base + '|' + JSON.stringify(splits);
            if (key !== anaCache.key) {
                const TA = A ? timer.lapTrace(A.run, A.lap) : null;
                const TB = Bc.ref ? timer.refTrace(Bc.ref.trace) : Bc.run ? timer.lapTrace(Bc.run, Bc.lap) : null;
                const P = TA ? ana.prepare({ ms: A.ms, pts: TA.pts }, TB ? { ms: TB.ms, pts: TB.pts } : null, { splits }) : null;
                // the same pair with other splits: the line and zoom stay where they are
                const same = anaCache.base === base;
                anaCache = { key, base, P, track: trA ? trA.id : null };
                if (!same) anaCur.reset(P ? P.len : 0);
            }
            const av = { A, B: Bc.key === 'none' ? null : Bc, P: anaCache.P, cur: anaCur, graphs: ana.graphList(S.get('anaGraphs')), graphScroll: anaScroll, pick: anaPick, pickPage: anaPickPage,
                choicesA, choicesB, bKey, aKey: A ? 'lap:' + A.run + '.' + A.lap : null, several, track: A ? store().get(A.track) : null, demo: dm };
            draw.analysis(cv, t, av, act);
            anaRect = av.graphRect || null; anaSkip = av.graphSkip || []; anaMap = av.mapTouch || null;
            anaMax = av.graphMaxPx || 0; anaScroll = Math.min(anaScroll, anaMax);
        }

        // the track's own sector splits (1.0.16) on its 3D line: a bin each (each located on its own: no carry-over)
        const splitBins = (E, tr) => (E.ref(tr) && Array.isArray(tr.sectors) ? tr.sectors.map((p) => E.locate(tr, [p])[0]) : []);

        // ---- the screen ------------------------------------------------------------------------------
        ctx.loop(SCREEN, 10, () => {
            const t = ctx.theme(), now = Date.now(), dm = !!demoWas;
            const cv = ctx.canvas(1600, 520).clear(t.bg);
            if (splash.active(now)) {                      // the logo at the app's start (Settings, 4 s default; all loaded by then)
                holdRect = null;                           // (a touch skips the splash, never holds the map)
                const sp = draw.span(cv);
                splash.draw(cv, t, ctx.spec && ctx.spec.version, { x0: sp.x0 - 16, x1: sp.x1 + 16, top: 0, bottom: 520 });
                if (cv.own && cv.target) cv.target(sp.x0 - 16, 0, sp.x1 - sp.x0 + 32, 520, () => splash.skip(), 'splash', 0);
                return ctx.ui.image('MAIN_GFX', cv);
            }
            const st = logger.status(), make = mk().view();
            const mmss = (ms) => { const s = Math.floor(ms / 1000); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
            G.frame(cv, t, PAGES, page,
                [brand.miniBadge(), ctx.spec && ctx.spec.version && { text: 'v' + ctx.spec.version, color: 'dim' }, dm && { text: 'DEMO' }, st.on && { text: 'REC ' + mmss(now - st.since), color: t.crit },
                    make && make.state === 'rec' && { text: 'REC ' + make.kind.toUpperCase() + ' ' + (make.lengthM / 1000).toFixed(1) + ' km', color: t.crit }]);   // first = top right corner (the logo)

            viewMax.feed(d);                               // (this loop runs only while the screen is shown)
            const src = inputs.status(now), b = brake(d, dm);
            const m = {
                d, demo: dm, src, settings: { coolWarn: S.get('coolWarn'), oilWarn: S.get('oilWarn'), steerRange: S.get('steerRange'), driverName: names.nameOf(S, S.get('driverName')), rightBox: S.get('rightBox'),
                    tyreBy: S.get('tyreBy'), tyreColdT: S.get('tyreColdT'), tyreHotT: S.get('tyreHotT'), tyreColdP: S.get('tyreColdP'), tyreHotP: S.get('tyreHotP') },
                tyres: dm ? { p: d.tyreP, t: d.tyreT, target: d.tyreTarget, raw: false } : inputs.tyres(now), act,
                pos: pos.latLon(), heading: pos.heading(), fixAge: pos.fixAge(now),
                gpsState: dm || extUsed ? 'ok' : carNoFix ? 'nofix' : src.gps, gpsNoFix: !dm && !extUsed && carNoFix, track, trail, store: store(), selId, make,
                mapTitle: track ? track.name : 'Track', gpsHz: gpsHzNow, gpsSats: gpsSatsNow,
                brakePct: b.pct, brakeNote: b.note,
                // not calibrated yet: the bars show the raw number instead of a wrong % / angle
                raw: dm ? null : { throttle: CALIBRATED.throttle ? null : inputs.v.throttleRaw, steer: CALIBRATED.steer ? null : inputs.v.steerRaw },
                max: viewMax.v, gear: gearText(d.gear, d.stage),
            };
            const timer = dm ? demoLaps : laps;
            m.lap = timer.view(lapClock(timer, now));                  // Dash: the running lap and the previous one
            if (m.lap) Object.assign(m.lap, { predictOn: S.get('lapPredict') !== false, refMode: lapRef() });   // prediction (1.0.4)
            if (hold.tick(now) === 'fired') { trail.reset(); dbg.event('trail cleared (hold)'); }
            m.hold = page === P_DASH ? hold.view(now) : null;
            m.logBtns = { rec: st.on, toggleRec: act.toggleRec };
            // track heights for the 3D views (elev.js): the USB GPS laps' average, else terrain data (asked once per track)
            const elevOf = (tr) => {
                const E = dm ? demoElev : elev;
                if (dm && !E.profile(tr)) E.demoHills(tr);
                if (!dm && S.get('weatherNet') !== false && E.demNeeded(tr, now)) E.fetchDem(tr);
                const ref = E.ref(tr), sf = tr.start_finish && tr.type !== 'stage' ? [(tr.start_finish.a[0] + tr.start_finish.b[0]) / 2, (tr.start_finish.a[1] + tr.start_finish.b[1]) / 2] : null;
                return { ref, prof: E.profile(tr), state: E.state, net: S.get('weatherNet') !== false && !dm, sfBin: ref && sf ? E.locate(tr, [sf])[0] : null,
                    dotBin: (p) => E.locate(tr, [p])[0], splitBins: splitBins(E, tr) };
            };
            // the Dash map in 3D (1.0.13, owner): its own button, a fixed view (no drag: a glance while driving)
            m.dash3d = dash3d; m.act3d = act.dash3d; m.elevOf = elevOf;
            if (page === P_DASH) draw.dash(cv, t, m);
            else if (page === P_LAPS) {
                if (now - overlaySeen.t > 2000) overlaySeen = { t: now, n: overlay.files().length };
                const lv = { session: timer.sessionView(), lap: m.lap, track, listScroll: lapScroll, filter: lapFilter, filterOpen, demo: dm, gps: dm ? 'demo' : extUsed ? 'usb' : 'car', overlayFiles: dm ? 0 : overlaySeen.n };
                // the selected lap (1.0.5, owner: the right box, info or layout, is about it): the one tapped, while the
                // filters show it, else the newest shown
                const shown = lv.session.laps.filter((l) => draw.lapMatches(l, lapFilter));
                lv.sel = (lapSel && shown.find((l) => l.run === lapSel.run && l.lap === lapSel.lap)) || shown[0] || null;
                if (lapSecView) { const budget = { n: 6 }; Object.assign(lv, { sectorView: true, sectorsOf: (l) => lapSectors(timer, l, budget, dm) }); }
                if (lapLayout) {
                    // the track shown: the selected lap's, else the one here, else the session's first; that lap's own path
                    const id = lv.sel ? lv.sel.track : track ? track.id : lv.session.tracks.length ? lv.session.tracks[0].id : null;
                    if (id !== zoomTrack) { zoom.fit(); zoomTrack = id; }                   // another track: whole map again
                    Object.assign(lv, { layout: true, colourOpen, colour: S.get('lapColour') || 'white', zoom,
                        layoutTrack: track && track.id === id ? track : id ? store().get(id) : null,
                        trace: lv.sel ? timer.lapTrace(lv.sel.run, lv.sel.lap) : id ? timer.traceOf(id) : null });
                    if (lap3d) {
                        // 3D (1.0.11): the line's bins, their heights, the lap's points on the bins (cached per lap shown)
                        const E = dm ? demoElev : elev, tr3 = lv.layoutTrack;
                        if (dm && tr3 && !E.profile(tr3)) E.demoHills(tr3);
                        if (!dm && tr3 && S.get('weatherNet') !== false && E.demNeeded(tr3, now)) E.fetchDem(tr3);
                        const ref = tr3 ? E.ref(tr3) : null, T = lv.trace;
                        const key = (dm ? 'd|' : '') + (tr3 ? tr3.id : '') + '|' + (T ? T.run + '.' + T.lap + '.' + T.ms + '.' + (T.pts || []).length : '');
                        if (key !== lapBinsKey) { lapBinsKey = key; lapBins = ref && T && T.pts ? E.locate(tr3, T.pts.filter((p) => typeof p[0] === 'number' && typeof p[1] === 'number')) : null; }
                        const sfMid = tr3 && tr3.start_finish ? [(tr3.start_finish.a[0] + tr3.start_finish.b[0]) / 2, (tr3.start_finish.a[1] + tr3.start_finish.b[1]) / 2] : null;
                        Object.assign(lv, { view3d: true, orbit, elev: { ref, prof: tr3 ? E.profile(tr3) : null, state: E.state, net: S.get('weatherNet') !== false && !dm,
                            lapBins, sfBin: ref && sfMid && tr3.type !== 'stage' ? E.locate(tr3, [sfMid])[0] : null, splitBins: tr3 ? splitBins(E, tr3) : [] } });
                    }
                }
                draw.laps(cv, t, lv, act); lastLv = lv; lapMax = lv.listMaxPx || 0; lapScroll = Math.min(lapScroll, lapMax);
            }
            else if (page === P_ANALYSIS) drawAnalysis(cv, t, timer, dm);
            else if (page === P_TRACKS) {
                m.listScroll = listScroll; m.bestOf = (id) => timer.bestOf(id); m.topOf = (id) => timer.topOf(id);
                // 2D / 3D (1.0.12, owner): the saved track's map and a new circuit / stage drawing; heights as the Laps page's 3D
                m.trk3d = trk3d; m.orbit = trkOrbit;
                draw.tracks(cv, t, m, act); listMax = m.listMaxPx || 0; listScroll = Math.min(listScroll, listMax);
                trkRect = trk3d ? m.orbitRect : null; trkSkip = m.orbitSkip || [];
            }
            else draw.stats(cv, t, {
                stats, now, from: statsFrom, rec: st.on, shown: STATS.filter((x) => S.get(x.setting) !== false),
                settings: m.settings,
                src: { iat: dm ? 'ok' : S.get('engineReads') === false ? 'off' : engine.status('iat', now), gearbox: dm || G.isNum(d.gearbox) ? 'ok' : engine.status('gearbox', now) },
            });
            // warning overlay over any page (alerts.js decides, overlay.js draws); a tap anywhere closes it
            if (!agent.stopped) alerts.update(d, m.tyres, now);
            const al = alerts.overlay();
            if (lapPop && now - lapPop.t > LAP_POP_MS) lapPop = null;
            zoomRect = page === P_LAPS && lapLayout && !colourOpen && !filterOpen && !lapPop && !al && !agent.stopped ? lastLv && lastLv.zoomRect : null;
            zoomSkip = (lastLv && lastLv.zoomSkip) || [];
            if (page !== P_TRACKS || lapPop || al || agent.stopped) trkRect = null;                    // Tracks 3D: nothing over the page
            if (page !== P_ANALYSIS || anaPick || lapPop || al || agent.stopped) { anaRect = null; anaMap = null; }       // Analysis: a picker open = its buttons
            holdRect = page === P_DASH && !lapPop && !al && !agent.stopped && !(track && track.line) && m.holdRect ? m.holdRect : null;
            if (al) {
                const sp = draw.span(cv), area = { x0: sp.x0 - 16, x1: sp.x1 + 16, top: G.TOP, bottom: G.BOTTOM };
                drawOverlay(cv, t, al, area);
                if (cv.own && cv.target) {
                    if (Array.isArray(cv.targets)) cv.targets.length = 0;          // nothing under it can be pressed
                    cv.target(area.x0, area.top, area.x1 - area.x0, area.bottom - area.top, () => alerts.close(Date.now()), 'alertClose', 0);
                }
            } else if (lapPop && !agent.stopped) {
                // the lap just finished, 4 s over any page (a warning goes first); a tap closes it
                const sp = draw.span(cv), area = { x0: sp.x0 - 16, x1: sp.x1 + 16, top: G.TOP, bottom: G.BOTTOM };
                draw.lapPopup(cv, t, lapPop, timer.sessionView(), area);
                if (cv.own && cv.target) {
                    if (Array.isArray(cv.targets)) cv.targets.length = 0;
                    cv.target(area.x0, area.top, area.x1 - area.x0, area.bottom - area.top, act.closeLapPop, 'lapPopClose', 0);
                }
            }
            agent.banner(cv, t, G.TOP + 6);
            if (now - toastT < 2500) draw.toast(cv, t, toastMsg);
            return ctx.ui.image('MAIN_GFX', cv);
        });

        // ---- Settings > Diagnostics: a read-only report to the USB stick (diag.js) -------------------
        let diagMsg = '';
        const usbProbe = new (require('./usb_probe').UsbProbe)();      // read-only: what USB devices / serial drivers this unit has
        // GPS test in one tile: how many sources send, the fastest rate (the full list is in the report)
        const gnssTile = () => {
            if (!gnssOn()) return 'off';
            const r = gnss.summary().filter((x) => /\/s new/.test(x[1]));
            return r.length ? r.length + ' x ' + r[0][1].replace(' new', '').split(',')[0] : 'none yet';
        };
        const diagText = () => diag.report({ app: ctx.spec && ctx.spec.id, version: ctx.spec && ctx.spec.version,
            sources: inputs.sources(), lastRaw, usb: usb.status(), helper: null,
            sections: [{ title: 'USB GPS feed (ext_gps.js + mdev-gps helper; Settings "GPS source" ' + (extOn() ? 'Auto' : 'Car only') + ')', lines: ext.report(Date.now()) },
                { title: 'GPS test (gnss_probe.js; Settings "GPS test" ' + (gnssOn() ? 'on' : 'off') + ')', lines: gnss.report() },
                { title: 'USB devices (usb_probe.js: can a USB GPS work here?)', lines: usbProbe.report() },
                { title: 'Weather (weather.js, Open-Meteo; outside air = engine_reads.js OBD 01 46)', lines: [
                    'internet: ' + (S.get('weatherNet') === false ? 'off' : weather.state) + ', ' + weather.ok + ' ok, ' + weather.fail + ' failed' + (weather.note ? ' (' + weather.note + ')' : ''),
                    'track heights (3D): terrain ' + elev.state + ', ' + elev.ok + ' ok, ' + elev.fail + ' failed' + (elev.note ? ' (' + elev.note + ')' : '') + '; tracks ' +
                        (Object.keys(elev.data).map((k) => k + ' ' + (elev.data[k].gps ? elev.data[k].gps.laps + ' GPS laps' : '') + (elev.data[k].dem ? ' terrain' : '')).join(', ') || 'none'),
                    'outside air: ' + (G.isNum(engine.v.ambient) ? engine.v.ambient + ' C, ' + Math.round((Date.now() - engine.at.ambient) / 1000) + ' s ago' : 'none (' + engine.status('ambient', Date.now()) + ', ' + engine.fails.ambient + ' misses)'),
                    'records waiting for weather: ' + laps.wxMissing(Date.now(), 0).length] }] });
        const diagRow = () => {
            if (!ctx.settingsRow) return;
            let cardSheet;
            try { cardSheet = require('./kit/sheet').cardSheet; } catch (e) { return; }
            const toUsb = () => {
                const u = usb.status();
                if (!u.present) { diagMsg = 'USB: ' + (u.why || 'no USB stick'); return null; }
                const name = 'diag-' + new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-') + '.txt';
                diagMsg = 'Writing ' + name + '...';
                return usb.saveText(name, diagText(), ['Track Dash', 'diag']).then((r) => { diagMsg = 'Saved ' + r.dst; }, (e) => { diagMsg = 'USB: ' + e.message; });
            };
            // the whole SOME/IP catalog (~5 MB) to the stick, for browsing every signal on the PC
            const catToUsb = () => {
                const u = usb.status();
                if (!u.present) { diagMsg = 'USB: ' + (u.why || 'no USB stick'); return null; }
                const from = diag.catalogPath();
                if (!from) { diagMsg = 'Catalog: not readable (update "mdev USB helper" in the Store)'; return null; }
                diagMsg = 'Copying someip-interfaces.json...';
                return usb.saveFile(from, 'someip-interfaces.json').then((r) => { diagMsg = 'Saved ' + r.dst + ' (' + Math.round(r.bytes / 1024) + ' KB)'; },
                    (e) => { diagMsg = 'USB: ' + e.message; });
            };
            const toLog = () => {
                diagText().split('\n').forEach((l) => { if (l) log.info('diag ' + l); });
                diagMsg = 'Written to the app log' + (dbg.on ? ' and the debug log (Debug log (QR))' : ' (Logging = Debug puts it in the QR log too)');
                return null;
            };
            ctx.settingsRow({
                label: 'Diagnostics',
                value: () => { const u = usb.status(); return u.present ? 'stick ' + u.label : u.why; },
                open: () => { diagMsg = ''; return cardSheet({
                    title: 'Diagnostics',
                    heading: 'Read-only report for the developer',
                    subtitle: 'catalog GPS names, raw car values, versions, USB devices; or the whole catalog',
                    color: '#1c69d4',
                    rows: () => {
                        const u = usb.status(), now = Date.now();
                        // the USB GPS tile: the feed through the mdev-gps helper once it runs, else whether one could work here
                        const tiles = usbProbe.tiles();
                        if (ext.state(now) !== 'nohelper') tiles[0] = ['USB GPS', ext.short(now)];
                        return [['USB stick', u.present ? u.label + (u.freeMb !== null ? ' (' + u.freeMb + ' MB free)' : '') : u.why], ['Records seen', String(Object.keys(lastRaw).length)]]
                            .concat(tiles).concat([['GPS test', gnssTile()],
                                ['Weather', S.get('weatherNet') === false ? 'off' : weather.state],
                                ['Outside air', G.isNum(engine.v.ambient) ? engine.v.ambient + ' C' : engine.status('ambient', now)]]);
                    },
                    note: () => diagMsg || (usbProbe.line() + ' ' + (diag.catalogPath() ? 'Report: <VIN>_logs/Track Dash/diag/. Runs nothing, changes nothing.'
                        : 'Report: <VIN>_logs/Track Dash/diag/. Signal catalog not readable: update "mdev USB helper" in the Store.')),
                    actions: [{ label: 'Save to USB', primary: true, run: toUsb }, { label: 'Catalog to USB', run: catToUsb }, { label: 'To log', run: toLog }],
                }); },
            });
        };

        // ---- Settings > Save to USB (0.1.48, owner: off the Dash): the session logs + lap files to the stick ----------
        // A row at the top of Settings (after Driver / Warnings); its card shows the stick and what there is to copy.
        // The card can't grey a button out: with no stick the Save button is left out and the card says why.
        const usbRow = () => {
            let cardSheet;
            try { cardSheet = require('./kit/sheet').cardSheet; } catch (e) { return; }
            let seen = { t: 0, logs: 0, laps: 0 };
            const count = () => {                                       // files there (a directory read: every 2 s at most)
                const now = Date.now();
                if (now - seen.t < 2000) return seen;
                const n = (dir) => { try { return dir ? fs.readdirSync(dir).filter((f) => /\.csv$/.test(f)).length : 0; } catch (e) { return 0; } };
                seen = { t: now, logs: n(logger.dir), laps: n(lapsDir) };
                return seen;
            };
            const ok = () => { const u = usb.status(); return u.present && !u.why; };
            const row = {
                label: 'Save to USB',
                value: () => { const u = usb.status(); return u.present && !u.why ? 'stick ' + (u.label || 'found') : u.why || 'no USB stick'; },
                open: () => { usbMsg = ''; return cardSheet({
                    title: 'Save to USB',
                    heading: 'Session logs and lap files to the stick',
                    subtitle: '<VIN>_logs/Track Dash/session and /laps; files already there are skipped',
                    color: '#1c69d4',
                    rows: () => {
                        const u = usb.status(), c = count();
                        const free = u.present && typeof u.freeMb === 'number' ? (u.freeMb >= 1024 ? (u.freeMb / 1024).toFixed(1) + ' GB' : u.freeMb + ' MB') : '--';
                        return [['USB stick', u.present ? u.label || 'found' : 'none'], ['Free', free], ['Session logs', String(c.logs)], ['Lap files', String(c.laps)]];
                    },
                    note: () => usbMsg || (ok() ? (logger.on ? 'Recording: the file being written is copied after STOP LOG.' : 'Ready.')
                        : 'No USB stick found: plug one in (the "mdev USB helper" from the Store finds it).'),
                    actions: () => (ok() ? [{ label: 'Save to USB', primary: true, run: () => { act.saveUsb(); return null; } }] : []),
                }); },
            };
            const before = ctx.kitFirstRows;
            ctx.kitFirstRows = () => (typeof before === 'function' ? before() : []).concat([row]);
        };

        // ---- debug log: how things stand at start, then counters every 5 s ----------------------------
        dbg.startup({ sources: inputs.sources(), tracks: realStore.tracks.map((x) => x.id), dataDir: ctx.dataDir });
        dbg.stats(() => {
            const now = Date.now(), ages = {};
            Object.keys(inputs.at).forEach((k) => { ages[k] = inputs.at[k] ? now - inputs.at[k] : null; });
            const st = logger.status();
            return {
                demo: !!demoWas, stopped: agent.stopped, page: PAGES[page], visible: ctx.ui.isVisible(SCREEN),
                poll: Object.assign({ running: !!inputs.poller.timer }, inputs.poller.stats), src: inputs.status(now), ageMs: ages,
                gps: Object.assign({ state: inputs.gpsState(now), fixAgeMs: pos.fixAge(now), heading: pos.heading() }, inputs.gps.state()),
                track: track ? track.id : null,
                trailM: Math.round(trail.lengthM()), make: maker.on ? { kind: maker.d.kind, state: maker.d.state, m: Math.round(maker.d.len) } : null, rec: st.on ? { rows: st.rows, kb: Math.round(st.bytes / 1024) } : false,
                engine: { state: engine.state, note: engine.note, iat: engine.v.iat, gearbox: engine.v.gearbox, stats: engine.stats, bdsGearbox: inputs.v.gearboxBds, bdsMoved: inputs.gearboxMoved },
                gear: { gear: inputs.v.gear, stage: inputs.v.stage, seen: inputs.gearSeen }, boost: inputs.v.boost,
                gnss: gnssOn() ? gnss.summary(now).map((r) => r.join(' ')) : 'off',
                ext: { state: ext.state(now), used: extUsed, rate: ext.rate(now), stats: ext.stats, bridge: ext.bridge && ext.bridge.state },
                laps: { track: laps.track ? laps.track.id : null, running: laps.lapStart !== null, run: laps.run, session: laps.data.session.laps.length },
            };
        });
        dbg.settingsRow();
        // Settings: "Driver" and "Warnings" rows at the top, each its own list (menus.js; GPU settings only)
        names.labels(S);
        menus.install(ctx, S, () => !demoWas && inputs.v.speed > 3);
        diagRow();
        usbRow();
        // ---- Settings > GPS diagnostics: the car's GPS and the USB GPS side by side, live (gps_diag.js; owner 0.1.45) ----
        if (ctx.settingsRow) {
            const gpsDiag = require('./gps_diag');
            const gpsSrc = () => {
                const now = Date.now();
                return { carNmea: gnss.carNmea, carNmeaHz: gnss.nmeaRate(now), carHz: carFixTimes.length / 5, carNoFix,
                    carFix: d.fix && d.fixT ? { lat: d.fix[0], lon: d.fix[1], t: d.fixT } : null, ext, roadKmh: d.speed };
            };
            ctx.settingsRow({
                label: 'GPS diagnostics',
                value: () => { const now = Date.now(), c = gnss.carFix(now); return 'car ' + (c === null ? '?' : c ? 'fix' : 'no fix') + ', USB ' + ext.short(now); },
                open: () => gpsDiag.sheet(() => gpsDiag.model(gpsSrc(), Date.now())),
            });
        }
        log.info('trackdash: ready');
    },
});

/**
 * Brake bar: { pct, note }. The car tells "driver braking" (on / off), not how hard; the deceleration
 * says how hard. 1.3 g of deceleration = 100 %.
 */
function brake(d, demo) {
    const decel = G.isNum(d.gLong) ? Math.max(0, -d.gLong) : null;
    const fromG = decel === null ? null : Math.min(100, (decel / 1.3) * 100);
    if (d.braking === true) return { pct: Math.max(8, fromG || 0), note: '' };
    if (d.braking === false) return { pct: 0, note: '' };
    if (fromG === null) return { pct: null, note: 'no data' };          // neither the flag nor g: "--", not 0 %
    return { pct: decel > 0.15 ? fromG : 0, note: 'est. from decel' };
}
