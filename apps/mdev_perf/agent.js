'use strict';
/**
 * agent.js - how an mdev app reports to the App Manager (apps/mdev_manager) and does what it asks.
 * The SAME FILE in every app (tests/test_agent.js checks), like debug.js and uds_guard.js.
 *
 * Apps on the head unit run as different users: one app cannot read another's files, see its memory or stop it.
 * So, as the kit's "Stop all" does (panic.js), every app writes ONLY its own file in a shared tmpfs folder and
 * reads the others':
 *   /dev/shm/mdev-apps/<id>.json      this app's status, every 2 s (and at once after a request):
 *       { id, title, version, pid, t, started, stopped, mem: { rssMb, heapMb }, cpu (% of one core, last 2 s),
 *         logs: [{ cat, label, files, bytes, newest, list: [{ n, b, t }] }], done: [{ seq, op, ok, msg, at }] }
 *   /dev/shm/mdev-apps/manager.json   the App Manager's requests: { t, cmds: [{ seq, to: [ids] | '*', op, cats }] }
 *       op: stop | resume | deleteLogs | copyLogs (cats: which log kinds, e.g. ['app', 'debug', 'session', 'laps', 'runs'];
 *           or files: [{ id, cat, name }] = just those files, each app taking its own id's, by listed name only)
 *           | readFile (cat, name): the newest READ_MAX bytes of that log go to <id>.view.txt, described in the
 *             status's "view": { seq, cat, name, bytes, from } (from > 0: the start was cut off)
 * Only LOGS are listed, read, copied or deleted (owner's decision 2026-12-01): an app's other files (settings,
 * tracks) are not the App Manager's business.
 *
 * Load on the unit: the status is a few KB written to tmpfs (RAM) every 2 s; the request file is read once a
 * second; the log folders are listed every LIST_MS (10 s) and right after a request, not on every status.
 * A request is done once (its seq); requests already there when the app starts are not (no replay after a restart).
 *
 * STOP never ends the process: on this car an app that exits unexpectedly has its data wiped by the platform
 * (CorruptAppsHandler) and is uninstalled the second time (kit mgu.js, issue #39). Stopped = the app hands back
 * what it drives and stops its own work (opts.onStop); its process, settings and logs stay. Resume undoes it.
 *
 *   const agent = new Agent(ctx, { logs: [...extra kinds], onStop, onResume, usb });
 *   agent.stopped                      true while stopped by the App Manager
 *   agent.banner(cv, t)                the "Stopped by App Manager - tap to resume" strip over the page
 *
 * Log kinds: 'app' (the kit's <id>.log + .log.1) and 'debug' (data/debug/*.log) are built in; an app adds its own,
 * e.g. { cat: 'session', label: 'Sessions', dir, match: /\.csv$/, busy: () => [the file being recorded] }.
 * Copies go to <stick>/M2_logs/<app title>/<kind>/ through usb.js (the mdev-usb root helper makes the stick
 * writable while copying). A file being written (busy) is neither copied nor deleted.
 */
const fs = require('fs');
const path = require('path');

const DIR = process.env.MDEV_APPS_DIR || '/dev/shm/mdev-apps';
const MANAGER = 'manager.json';
const EVERY_MS = 2000, POLL_MS = 1000, LIST_MS = 10000, LIST_MAX = 100, DONE_MAX = 10;
const READ_MAX = 64 * 1024;      // a Read shows at most the newest 64 KB of a log (it passes through RAM)

/** The shared folder, made world-writable with the sticky bit (each app can only replace its own files). */
function ensureDir(dir) {
    try { fs.mkdirSync(dir); } catch (e) { if (e.code !== 'EEXIST') return false; }
    try { fs.chmodSync(dir, 0o1777); } catch (e) { /* made by another app: already 1777 */ }
    return true;
}

/** Write a file whole: tmp + rename, so a reader never sees half of it. */
function writeWhole(file, text) {
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, text);
    try { fs.chmodSync(tmp, 0o644); } catch (e) { /* ignore */ }
    fs.renameSync(tmp, file);
}

/** The files of one log kind: [{ n, b, t, path }], newest first. */
function listKind(k) {
    let names = [];
    try { names = fs.readdirSync(k.dir); } catch (e) { return []; }
    const out = [];
    names.forEach((n) => {
        if (!k.match.test(n)) return;
        try { const s = fs.statSync(path.join(k.dir, n)); if (s.isFile()) out.push({ n, b: s.size, t: s.mtime.getTime(), path: path.join(k.dir, n) }); } catch (e) { /* gone */ }
    });
    return out.sort((a, b) => b.t - a.t);
}

const safeName = (s) => String(s || 'app').replace(/[^A-Za-z0-9 ._-]/g, '').trim() || 'app';

class Agent {
    constructor(ctx, opts) {
        this.ctx = ctx;
        this.opts = opts || {};
        this.log = ctx.log || { info() {}, warn() {} };
        const spec = ctx.spec || {};
        this.id = spec.id || 'app';
        this.title = spec.title || this.id;
        this.version = spec.version || '';
        this.dir = this.opts.dir || DIR;
        this.started = Date.now();
        this.stopped = false;
        this.done = [];
        this.handled = null;            // highest seq seen; null until the first look (requests before start: not done)
        this.queue = Promise.resolve();
        const data = ctx.dataDir;
        this.kinds = [
            { cat: 'app', label: 'App log', dir: data, match: new RegExp('^' + this.id.replace(/[^\w]/g, '\\$&') + '\\.log(\\.\\d+)?$') },
            { cat: 'debug', label: 'Debug', dir: data ? path.join(data, 'debug') : null, match: /\.log$/ },
        ].concat(this.opts.logs || []).filter((k) => k.dir);
        this.cpuLast = process.cpuUsage ? process.cpuUsage() : null;
        this.cpuT = Date.now();
        this.cpu = 0;
        this.ok = ensureDir(this.dir);
        if (!this.ok) { this.log.warn('agent: ' + this.dir + ' not writable: the App Manager will not see this app'); return; }
        this._look();                                   // the baseline: requests already there are old
        this.write();
        this.timers = [setInterval(() => this.write(), EVERY_MS), setInterval(() => this._look(), POLL_MS)];
        this.timers.forEach((x) => { if (x.unref) x.unref(); });
    }

    /** Log kinds with their files (a file being written is listed, marked busy). Cached for LIST_MS. */
    logs(fresh) {
        const now = Date.now();
        if (!fresh && this._logs && now - this._logsT < LIST_MS) return this._logs;
        this._logsT = now;
        return (this._logs = this.kinds.map((k) => {
            const files = listKind(k), busy = k.busy ? [].concat(k.busy() || []) : [];
            return {
                cat: k.cat, label: k.label, files: files.length, bytes: files.reduce((a, f) => a + f.b, 0),
                newest: files.length ? files[0].n : null,
                list: files.slice(0, LIST_MAX).map((f) => ({ n: f.n, b: f.b, t: f.t, busy: busy.indexOf(f.n) >= 0 || undefined })),
            };
        }));
    }

    status() {
        const now = Date.now(), m = process.memoryUsage();
        if (this.cpuLast) {
            const u = process.cpuUsage(this.cpuLast), dt = (now - this.cpuT) * 1000;
            if (dt > 0) this.cpu = Math.round((u.user + u.system) / dt * 1000) / 10;
            this.cpuLast = process.cpuUsage(); this.cpuT = now;
        }
        return {
            id: this.id, title: this.title, version: this.version, pid: process.pid, t: now, started: this.started,
            stopped: this.stopped, mem: { rssMb: Math.round(m.rss / 104857.6) / 10, heapMb: Math.round(m.heapUsed / 104857.6) / 10 },
            cpu: this.cpu, logs: this.logs(), done: this.done, view: this.view || null,
        };
    }

    write() {
        if (!this.ok) return;
        try { writeWhole(path.join(this.dir, this.id + '.json'), JSON.stringify(this.status())); } catch (e) { /* tmpfs full or gone: next time */ }
    }

    /** Read the App Manager's requests; queue the new ones for this app. */
    _look() {
        let req = null;
        try { req = JSON.parse(fs.readFileSync(path.join(this.dir, MANAGER), 'utf8')); } catch (e) { req = null; }
        const cmds = req && Array.isArray(req.cmds) ? req.cmds : [];
        const top = cmds.reduce((a, c) => Math.max(a, Number(c.seq) || 0), 0);
        if (this.handled === null) { this.handled = top; return; }
        if (top < this.handled) this.handled = top;     // the manager started again (its seq from 1): follow it
        cmds.filter((c) => Number(c.seq) > this.handled).sort((a, b) => a.seq - b.seq).forEach((c) => {
            this.handled = Math.max(this.handled, Number(c.seq));
            if (c.to !== '*' && [].concat(c.to || []).indexOf(this.id) < 0) return;
            this.queue = this.queue.then(() => this.run(c)).catch(() => {});
        });
    }

    _ack(c, ok, msg) {
        this.done = [{ seq: c.seq, op: c.op, ok, msg, at: Date.now() }].concat(this.done).slice(0, DONE_MAX);
        this.log.info('agent: ' + c.op + ' #' + c.seq + ': ' + (ok ? 'ok' : 'failed') + ' - ' + msg);
        this.logs(true);                                // the lists as they are now (after a delete / copy)
        this.write();
    }

    /** Do one request. Resolves when done (copies take a few seconds). */
    run(c) {
        try {
            if (c.op === 'stop') return Promise.resolve(this.stop()).then(() => this._ack(c, true, 'stopped'));
            if (c.op === 'resume') return Promise.resolve(this.resume()).then(() => this._ack(c, true, 'running'));
            if (c.op === 'deleteLogs') return Promise.resolve(this._ack(c, true, this.deleteLogs(c.cats, c.files)));
            if (c.op === 'copyLogs') return this.copyLogs(c.cats, c.files).then((m) => this._ack(c, true, m), (e) => this._ack(c, false, e.message));
            if (c.op === 'readFile') return Promise.resolve(this._ack(c, true, this.readFile(c)));
            this._ack(c, false, 'unknown request ' + c.op);
        } catch (e) { this._ack(c, false, e.message); }
        return Promise.resolve();
    }

    stop() {
        if (this.stopped) return;
        this.stopped = true;
        this.log.info('agent: stopped by the App Manager');
        if (this.opts.onStop) return this.opts.onStop();
    }

    resume() {
        if (!this.stopped) return;
        this.stopped = false;
        this.log.info('agent: resumed');
        if (this.opts.onResume) return this.opts.onResume();
    }

    _pick(cats) {
        const want = cats && cats.length ? cats : this.kinds.map((k) => k.cat);
        return this.kinds.filter((k) => want.indexOf(k.cat) >= 0);
    }

    /**
     * The files a request means: [{ k, f, busy }]. files ([{ id, cat, name }], the App Manager's ticked files): this
     * app's entries only, matched against the listed logs by name (nothing else, no path from the request);
     * otherwise every file of the kinds in cats.
     */
    _targets(cats, files) {
        const mine = Array.isArray(files) ? files.filter((x) => x && x.id === this.id) : null;
        const out = [];
        (mine ? this.kinds.filter((k) => mine.some((x) => x.cat === k.cat)) : this._pick(cats)).forEach((k) => {
            const busy = k.busy ? [].concat(k.busy() || []) : [];
            listKind(k).forEach((f) => {
                if (mine && !mine.some((x) => x.cat === k.cat && x.name === f.n)) return;
                out.push({ k, f, busy: busy.indexOf(f.n) >= 0 });
            });
        });
        return out;
    }

    /** Delete the chosen kinds' files, or the files named (never one being written). Returns what it did, as text. */
    deleteLogs(cats, files) {
        let n = 0, bytes = 0, kept = 0;
        this._targets(cats, files).forEach((x) => {
            if (x.busy) { kept++; return; }
            try { fs.unlinkSync(x.f.path); n++; bytes += x.f.b; } catch (e) { kept++; }
        });
        return 'deleted ' + n + ' file' + (n === 1 ? '' : 's') + ' (' + Math.round(bytes / 1024) + ' KB)' + (kept ? ', ' + kept + ' in use kept' : '');
    }

    /**
     * Read: the newest READ_MAX bytes of one log (cat + name, as listed) to <id>.view.txt, from the start of a line
     * when cut. Only a file of the log kinds, by its listed name: no path from the request is used.
     */
    readFile(c) {
        const k = this.kinds.find((x) => x.cat === c.cat);
        const f = k && listKind(k).find((x) => x.n === c.name);
        if (!f) throw new Error('no such log: ' + c.cat + '/' + c.name);
        const size = f.b, from = Math.max(0, size - READ_MAX), len = size - from, buf = Buffer.alloc(len);
        const fd = fs.openSync(f.path, 'r');
        try { fs.readSync(fd, buf, 0, len, from); } finally { fs.closeSync(fd); }
        let text = buf.toString('utf8');
        if (from > 0) { const nl = text.indexOf('\n'); if (nl >= 0 && nl < 4096) text = text.slice(nl + 1); }
        writeWhole(path.join(this.dir, this.id + '.view.txt'), text);
        this.view = { seq: c.seq, cat: c.cat, name: f.n, bytes: size, from, t: Date.now() };
        return 'read ' + f.n + (from ? ' (newest ' + Math.round(len / 1024) + ' KB of ' + Math.round(size / 1024) + ' KB)' : '');
    }

    /** Copy the chosen kinds' files, or the files named, to <stick>/M2_logs/<title>/<kind>/. Resolves what it did. */
    copyLogs(cats, files) {
        const usb = this.opts.usb;
        if (!usb || typeof usb.saveFiles !== 'function') return Promise.reject(new Error('no USB copy in this app'));
        const list = this._targets(cats, files).filter((x) => !x.busy)
            .map((x) => ({ from: x.f.path, sub: [safeName(this.title), x.k.cat], name: x.f.n, bytes: x.f.b }));
        if (!list.length) return Promise.resolve('no log files');
        return usb.saveFiles(list).then((r) => 'copied ' + r.copied + ' of ' + list.length + ' to ' + r.dst);
    }

    /**
     * The strip over the page while stopped: "Stopped by App Manager", tap to resume (where the kit runs the
     * screen; elsewhere the App Manager's Resume). Draw it last.
     */
    banner(cv, t, top) {
        if (!this.stopped) return;
        const W = cv.w || 1600, y = top == null ? 50 : top, h = 52, x = 16, w = W - 32;
        cv.roundRect(x, y, w, h, 10, t.warn || '#ffb31a');
        cv.text('STOPPED BY APP MANAGER' + (cv.own ? '  -  tap to resume' : ''), x + w / 2, y + 35, 24, '#000000', { align: 'center', font: 'bold', spacing: 1.5, literal: true });
        if (cv.own && cv.target) cv.target(x, y, w, h, () => this.resume(), 'agent-resume', 10);
    }

    close() { (this.timers || []).forEach((x) => clearInterval(x)); }
}

/** Every app's status in the shared folder (the App Manager): [{ ...status, file }]; unreadable ones left out. */
function readAll(dir) {
    const d = dir || DIR;
    let names = [];
    try { names = fs.readdirSync(d); } catch (e) { return []; }
    const out = [];
    names.forEach((n) => {
        if (!/\.json$/.test(n) || n === MANAGER) return;          // (<id>.view.txt: a Read's text, not a status)
        try { const s = JSON.parse(fs.readFileSync(path.join(d, n), 'utf8')); if (s && s.id) out.push(s); } catch (e) { /* half written */ }
    });
    return out.sort((a, b) => String(a.title).localeCompare(String(b.title)));
}

/** The App Manager's request writer: send(to, op, cats) -> seq. Keeps the last 20 requests in manager.json. */
class Requests {
    constructor(dir) { this.dir = dir || DIR; this.seq = 0; this.cmds = []; ensureDir(this.dir); this._load(); }
    _load() {
        try {
            const r = JSON.parse(fs.readFileSync(path.join(this.dir, MANAGER), 'utf8'));
            this.cmds = Array.isArray(r.cmds) ? r.cmds : [];
            this.seq = this.cmds.reduce((a, c) => Math.max(a, Number(c.seq) || 0), 0);
        } catch (e) { /* none yet */ }
    }
    send(to, op, cats, extra) {
        const c = Object.assign({ seq: ++this.seq, to, op, cats: cats || null, at: Date.now() }, extra || {});
        this.cmds = this.cmds.concat([c]).slice(-20);
        writeWhole(path.join(this.dir, MANAGER), JSON.stringify({ t: Date.now(), cmds: this.cmds }));
        return c.seq;
    }
}

/** The text of an app's last Read (readFile), or null. */
function readView(id, dir) {
    try { return fs.readFileSync(path.join(dir || DIR, String(id).replace(/[^\w-]/g, '') + '.view.txt'), 'utf8'); } catch (e) { return null; }
}

module.exports = { Agent, Requests, readAll, readView, DIR, MANAGER, READ_MAX };
