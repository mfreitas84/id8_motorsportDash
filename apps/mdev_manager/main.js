'use strict';
/**
 * mdev_manager - App Manager: this repo's apps (mdev_*) on one screen.
 *
 *   Apps   each app: running / stopped / no answer, memory, CPU, logs; Stop / Resume
 *   Logs   list the logs of the apps and kinds picked; Read one; Copy to USB; Delete (logs only: owner's decision)
 *   USB    the stick's car folders (<VIN>_logs), their apps and files; delete an app folder or a car folder (0.1.2)
 *   Header how many of our apps report, how many run; version; the #UNDER2 mini logo (right end)
 *
 * How (agent.js, the same file in every app): apps run as different users, so the App Manager cannot read another
 * app's files or stop its process. Every app writes its own status to /dev/shm/mdev-apps/<id>.json every 2 s; the
 * App Manager writes numbered requests to /dev/shm/mdev-apps/manager.json; each app does those addressed to it and
 * answers in its status. Only apps with the agent appear (Track Dash 0.1.27+, Exhaust Flap 0.1.1+, this one).
 *
 * STOP is "go idle", never a process kill (owner's decision 2026-12-01): on this car an app process that exits
 * unexpectedly has its data wiped by the platform (CorruptAppsHandler), and is uninstalled the second time.
 * Copy to USB goes through the mdev-usb root helper (Store tool), as Track Dash's Save USB.
 */
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const ui = require('./ui');
const brand = require('./brand');
const { Agent, Requests, readAll, readView } = require('./agent');
const { UsbBridge } = require('./usb');
const { Vin } = require('./vin');
const { Debug } = require('./debug');

const SCREEN = 'MAIN';
const PAGES = ['Apps', 'Logs', 'USB'];
const STICK_EVERY_MS = 5000;    // the USB page lists the stick again this often while it shows (it is read-only)
const STALE_MS = 6000;          // no status for this long: the app does not answer (gone, or not started)
const HIST = 30;                // CPU bars kept per app (one a status, every 2 s: a minute)
const RESULT_MS = 30000;        // how long a request waits for answers
const READ_EVERY_MS = 1000;     // the apps' status files are read once a second, not every frame

mgu.run({
    async start(ctx) {
        const log = ctx.log;
        const dbg = new Debug(ctx);
        const vin = new Vin(ctx); vin.start();
        const usb = new UsbBridge(log, { folder: () => vin.folder() });
        // the App Manager is an mdev app too: it reports itself (its own logs can be listed / copied / deleted)
        const agent = new Agent(ctx, { usb });
        const req = new Requests();

        let page = 0, toastMsg = '', toastT = 0;
        const toast = (s) => { toastMsg = s; toastT = Date.now(); log.info('toast: ' + s); };
        const sel = { apps: new Set(), kinds: new Set(['app', 'debug', 'session', 'laps', 'runs', 'overlay']), row: null, files: new Set(), seeded: false };
        const hist = {};                  // id -> CPU values
        let lastT = {};                   // id -> status time last added to hist
        let pending = null;               // { seq, op, ids, at }
        let view = null;                  // Read: { id, seq, title, name, text, cut, bytes, scroll, failed }
        // USB page: the stick's listing (usb.listStick, read-only), what is picked, the last delete's result
        let stickList = null, stickT = 0, stickMsg = '';
        const usbSel = { car: null, app: null };
        // the lists that scroll (ui.scrollList): px per list; where each list was drawn last frame; the list a drag
        // started on (ctx.onTouch sees the finger go down, the kit then hands the drag to ctx.onScroll)
        const scrolls = {}, MAIN_LIST = ['', 'files', 'sfiles'];
        let areas = [], dragList = null;
        const resetScroll = (...keys) => keys.forEach((k) => { scrolls[k] = 0; });
        const listStick = () => { stickList = usb.listStick(); stickT = Date.now();
            if (stickList && !stickList.cars.some((c) => c.name === usbSel.car)) { usbSel.car = (stickList.cars.find((c) => c.name === vin.folder()) || stickList.cars[0] || {}).name || null; usbSel.app = null; } };
        const removeOnStick = (target, what) => {
            stickMsg = 'Deleting ' + what + '...';
            usb.removeOnStick([target]).then((r) => { stickMsg = 'Deleted ' + what + ': ' + r.removed + ' file' + (r.removed === 1 ? '' : 's'); usbSel.app = null; listStick(); },
                (e) => { stickMsg = 'USB: ' + e.message; listStick(); });
            dbg.event('usb delete', target);
        };

        let cache = [], cacheT = 0;
        const statuses = (now) => { if (now - cacheT >= READ_EVERY_MS) { cache = readAll(); cacheT = now; } return cache; };
        /** The apps now: their status + state (running / stopped / gone) + CPU history. */
        const list = (now) => statuses(now).map((a) => {
            const fresh = now - a.t < STALE_MS;
            if (fresh && lastT[a.id] !== a.t) { lastT[a.id] = a.t; (hist[a.id] = hist[a.id] || []).push(a.cpu || 0); if (hist[a.id].length > HIST) hist[a.id].shift(); }
            return Object.assign({}, a, { state: !fresh ? 'gone' : a.stopped ? 'stopped' : 'running', cpuHist: hist[a.id] || [] });
        });

        const send = (ids, op, cats, files) => {
            const seq = req.send(ids, op, cats, files ? { files } : null);
            pending = { seq, op, ids: [].concat(ids), at: Date.now() };
            dbg.event('request ' + op, { seq, to: ids, cats, files: files ? files.length : undefined });
            return seq;
        };
        const picked = (apps) => apps.filter((a) => sel.apps.has(a.id) && a.state !== 'gone').map((a) => a.id);
        const act = {
            stop: (id) => { send([id], 'stop'); toast('Stop sent'); },
            resume: (id) => { send([id], 'resume'); toast('Resume sent'); },
            toggleApp: (id) => { if (sel.apps.has(id)) sel.apps.delete(id); else sel.apps.add(id); },
            allApps: () => { const apps = list(Date.now()); const all = apps.every((a) => sel.apps.has(a.id)); sel.apps = new Set(all ? [] : apps.map((a) => a.id)); },
            toggleKind: (cat) => { if (sel.kinds.has(cat)) sel.kinds.delete(cat); else sel.kinds.add(cat); },
            pickRow: (id, cat) => { sel.row = sel.row && sel.row.id === id && sel.row.cat === cat ? null : { id, cat }; pending = null; resetScroll('files'); },
            read: (id, cat, name) => {
                const a = list(Date.now()).find((x) => x.id === id);
                const seq = req.send([id], 'readFile', null, { cat, name });
                view = { id, seq, title: a ? a.title : id, name, text: null, cut: 0, bytes: 0, scroll: null, at: Date.now() };
                dbg.event('request readFile', { seq, to: id, cat, name });
            },
            scroll: (n) => { if (view) view.scroll = Math.max(0, (view.scroll || 0) + n); },
            closeView: () => { view = null; },
            pickCar: (name) => { usbSel.car = name; usbSel.app = null; stickMsg = ''; resetScroll('apps', 'sfiles'); },
            pickStickApp: (name) => { usbSel.app = usbSel.app === name ? null : name; resetScroll('sfiles'); },
            refresh: () => { listStick(); stickMsg = ''; },
            delApp: () => { if (usbSel.car && usbSel.app != null) removeOnStick({ car: usbSel.car, app: usbSel.app }, usbSel.car + '/' + (usbSel.app || 'loose files')); },
            delCar: () => { if (usbSel.car) removeOnStick({ car: usbSel.car, app: null }, usbSel.car); },
            toggleFile: (id, cat, name) => { const k = ui.fileKey(id, cat, name); if (sel.files.has(k)) sel.files.delete(k); else sel.files.add(k); pending = null; },
            clearFiles: () => { sel.files.clear(); },
            // Copy / Delete: the ticked files when there are some (one request, each app takes its own), else whole kinds
            copy: () => {
                const apps = list(Date.now()), tk = ui.ticked({ apps, sel });
                if (tk.length) {
                    const ids = Array.from(new Set(tk.map((f) => f.id)));
                    send(ids, 'copyLogs', null, tk.map((f) => ({ id: f.id, cat: f.cat, name: f.name })));
                    return toast('Copy to USB: ' + tk.length + ' file' + (tk.length === 1 ? '' : 's'));
                }
                const ids = picked(apps);
                if (!ids.length) return toast('No app picked that answers');
                send(ids, 'copyLogs', Array.from(sel.kinds));
                toast('Copy to USB: asked ' + ids.length + ' app' + (ids.length === 1 ? '' : 's'));
            },
            del: () => {
                const apps = list(Date.now()), tk = ui.ticked({ apps, sel });
                if (tk.length) {
                    const ids = Array.from(new Set(tk.map((f) => f.id)));
                    send(ids, 'deleteLogs', null, tk.map((f) => ({ id: f.id, cat: f.cat, name: f.name })));
                    sel.files.clear();
                    return toast('Delete: ' + tk.length + ' file' + (tk.length === 1 ? '' : 's'));
                }
                const ids = picked(apps);
                if (!ids.length) return toast('No app picked that answers');
                send(ids, 'deleteLogs', Array.from(sel.kinds));
                toast('Delete: asked ' + ids.length + ' app' + (ids.length === 1 ? '' : 's'));
            },
        };
        if (ctx.onTab) ctx.onTab((i) => { page = i; view = null; });
        if (ctx.onTouch) ctx.onTouch((phase, x, y) => {
            if (phase === 1) { const a = areas.find((q) => x >= q.x && x <= q.x + q.w && y >= q.y && y <= q.y + q.h); dragList = a ? a.key : null; }
            return false;                                           // never takes the gesture: taps and drags stay the kit's
        });
        if (ctx.onScroll) ctx.onScroll((dy) => {
            const key = dragList || MAIN_LIST[page];
            const a = areas.find((q) => q.key === key);
            if (!a || view) return false;
            const was = scrolls[key] || 0;
            scrolls[key] = Math.max(0, Math.min(a.max, was + dy));
            return scrolls[key] !== was;
        });
        ctx.ui.onClick('BTN_PAGE', () => { page = (page + 1) % PAGES.length; });
        if (ctx.hideButton) ctx.hideButton('BTN_PAGE');

        /** The answers to the last request: one line per app asked ({ title, ok (null = waiting), msg }). */
        const results = (apps, now) => {
            if (!pending || pending.op === 'stop' || pending.op === 'resume' || now - pending.at > RESULT_MS + 60000) return [];   // (Read: its own view)
            return pending.ids.map((id) => {
                const a = apps.find((x) => x.id === id) || { title: id, done: [] };
                const d = (a.done || []).find((x) => x.seq === pending.seq);
                return d ? { title: a.title, ok: d.ok, msg: d.msg } : { title: a.title, ok: null, msg: now - pending.at > RESULT_MS ? 'no answer' : 'working...' };
            });
        };

        ctx.loop(SCREEN, 5, () => {
            const t = ctx.theme(), now = Date.now();
            const apps = list(now);
            if (!sel.seeded && apps.length) { sel.seeded = true; apps.forEach((a) => sel.apps.add(a.id)); }
            const cv = ctx.canvas(1600, 520).clear(t.bg);
            G.frame(cv, t, PAGES, page, [brand.miniBadge(), ctx.spec && ctx.spec.version && { text: 'v' + ctx.spec.version, color: 'dim' },
                { text: ui.summary(apps), color: 'text' }]);       // first = the right end (the logo; right: true)
            const m = { apps, now, sel, usb: usb.status(), results: results(apps, now), self: ctx.spec && ctx.spec.id,
                scrolls, areas: [], mainList: MAIN_LIST[page] };
            // Read: the app answers in its status ("view" with this request's seq), its text in <id>.view.txt
            if (view && view.text === null) {
                const a = apps.find((x) => x.id === view.id) || {};
                const done = (a.done || []).find((x) => x.seq === view.seq);
                if (a.view && a.view.seq === view.seq) {
                    view.text = readView(view.id) || ''; view.cut = a.view.from; view.bytes = a.view.bytes;
                } else if (done && !done.ok) view.failed = 'Could not read: ' + done.msg;
                else if (now - view.at > 15000) view.failed = view.title + ' did not answer';
            }
            m.view = view;
            if (view) ui.reader(cv, t, m, act);
            else if (page === 0) ui.apps(cv, t, m, act);
            else if (page === 1) ui.logs(cv, t, m, act);
            else {
                if (now - stickT > STICK_EVERY_MS && !usb.busy) listStick();
                Object.assign(m, { stick: stickList, usbSel, folder: vin.folder(), stickMsg });
                ui.stick(cv, t, m, act);
            }
            areas = m.areas;
            areas.forEach((a) => { if ((scrolls[a.key] || 0) > a.max) scrolls[a.key] = a.max; });
            agent.banner(cv, t, G.TOP + 6);
            if (now - toastT < 2500 && toastMsg) {
                const w = Math.min(1200, cv.textWidth(toastMsg, 26) + 60), x = (1600 - w) / 2, y = G.BOTTOM - 70;
                cv.roundRect(x, y, w, 52, 10, G.withAlpha('#000000', 0.85));
                cv.text(toastMsg, 800, y + 35, 26, t.text, { align: 'center', literal: true });
            }
            return ctx.ui.image('MAIN_GFX', cv);
        });

        dbg.startup({ dir: require('./agent').DIR });
        dbg.stats(() => ({ page: PAGES[page], apps: readAll().map((a) => a.id + ':' + (Date.now() - a.t < STALE_MS ? (a.stopped ? 'stopped' : 'running') : 'gone')), pending }));
        dbg.settingsRow();
        log.info('manager: ready');
    },
});
