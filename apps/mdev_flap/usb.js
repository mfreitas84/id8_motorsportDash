'use strict';
/**
 * usb.js - the USB stick: copy logs to it ("Save USB", the App Manager), list it and delete on it (App Manager).
 * The SAME FILE in every app. Everything goes under <stick>/<VIN>_logs/ (opts.folder, from vin.js; 0.1.32), one
 * folder per car, so one stick serves several cars; inside, one folder per app (<title>/<kind>/).
 *
 * The car mounts USB sticks read-only (for its media player), and an app runs as its own sandbox
 * user, so the app cannot make a stick writable itself. The Store tool "mdev USB helper"
 * (tools/mdev-usb, root) does that part:
 *   - it writes /dev/shm/mdev-usb/status every 2 s: { t, mount, label, freeMb, rw };
 *   - while /dev/shm/mdev-usb/request holds a recent time (epoch seconds) it makes the stick
 *     read-write; once the request is ~10 s old: sync, read-only again.
 * The stick's FAT permissions are open (fmask 0000), so once it is read-write the app writes to it
 * as its own user. save() keeps the request fresh, waits for rw, copies, flushes, lets go.
 *
 * Any time a stick is present (no parked rule since 0.1.16: the stick is writable for a few seconds per copy).
 */
const fs = require('fs');
const path = require('path');

const SHM = '/dev/shm/mdev-usb';
const STALE_S = 10;            // a status older than this: the helper is not running
const WAIT_RW_MS = 15000;      // how long save() waits for the stick to become writable
const FOLDER = 'CAR_logs';     // the stick folder while no VIN is known (opts.folder: '<VIN>_logs' from vin.js; 0.1.32)
const LOGS_DIR = /^[A-Za-z0-9-]+_logs$/;   // a car's folder on the stick (<VIN>_logs, CAR_logs, the old M2_logs)

/**
 * Copies by reading and writing, then fsync. NOT fs.copyFile: Node's copyfile also sets the file
 * mode (fchmod), and on the stick (FAT mounted for uid 2010) only that uid may: the app (uid 12201)
 * gets EPERM even though it may write. Seen on the G87, trackdash 0.1.8.
 */
// The car's Node is old: no fs.promises (0.1.9 failed with "Cannot read property 'open' of undefined").
// Plain callback fs only, wrapped here.
const call = (fn, ...a) => new Promise((ok, no) => fn(...a, (e, r) => (e ? no(e) : ok(r))));
async function copyPlain(from, to) {
    const src = await call(fs.open, from, 'r');
    let dst = null;
    try {
        dst = await call(fs.open, to, 'w');
        const buf = Buffer.alloc(256 * 1024);
        for (;;) {
            const got = await call(fs.read, src, buf, 0, buf.length, null);
            if (!got) break;
            let off = 0;
            while (off < got) off += await call(fs.write, dst, buf, off, got - off, null);
        }
        await call(fs.fsync, dst);
    } finally {
        await call(fs.close, src).catch(() => {});
        if (dst !== null) await call(fs.close, dst).catch(() => {});
    }
}

async function writePlain(to, data) {
    const fd = await call(fs.open, to, 'w');
    try {
        let off = 0;
        while (off < data.length) off += await call(fs.write, fd, data, off, data.length - off, null);
        await call(fs.fsync, fd);
    } finally {
        await call(fs.close, fd).catch(() => {});
    }
}

/* plain fs helpers for the stick (Node 8: no recursive mkdir / rm) */
function mkdirs(top, sub) {
    let dir = top;
    for (const part of [].concat(sub || [])) { dir = path.join(dir, part); if (!fs.existsSync(dir)) fs.mkdirSync(dir); }
    return dir;
}
const stat = (p) => { try { return fs.statSync(p); } catch (e) { return null; } };
const isDir = (p) => { const s = stat(p); return !!(s && s.isDirectory()); };
const readdir = (p) => { try { return fs.readdirSync(p); } catch (e) { return []; } };
/** Every file under dir: [{ n, b, t, sub }] (sub: the folder below dir, '' at its top). */
function walk(dir, sub) {
    const out = [];
    readdir(dir).forEach((n) => {
        const p = path.join(dir, n), s = stat(p);
        if (!s) return;
        if (s.isDirectory()) out.push(...walk(p, sub ? sub + '/' + n : n));
        else out.push({ n, b: s.size, t: s.mtime.getTime(), sub });
    });
    return out;
}
/** Remove a folder and everything in it; returns how many files went. */
function rmTree(p) {
    const s = stat(p);
    if (!s) return 0;
    if (!s.isDirectory()) { try { fs.unlinkSync(p); return 1; } catch (e) { return 0; } }
    let n = 0;
    readdir(p).forEach((x) => { n += rmTree(path.join(p, x)); });
    try { fs.rmdirSync(p); } catch (e) { /* not empty (a file it could not remove) */ }
    return n;
}

class UsbBridge {
    constructor(log, opts) {
        const o = opts || {};
        // the stick folder is <VIN>_logs: the VIN never goes in a log, so every line (and every dst handed back, which
        // the apps show in toasts that are logged too) has it cut to its last 6 characters
        this.log = { info: (m) => log.info(hideVin(m)), warn: (m) => (log.warn || log.info).call(log, hideVin(m)),
            error: (m) => (log.error || log.info).call(log, hideVin(m)) };
        this.shm = o.shm || SHM;
        this.now = o.now || (() => Date.now());
        this.tick = o.tick || 1000;
        this.folder = typeof o.folder === 'function' ? o.folder : () => FOLDER;   // the car's folder name, asked at each copy
        this.busy = false;
    }

    _status() {
        try { return JSON.parse(fs.readFileSync(path.join(this.shm, 'status'), 'utf8')); } catch (e) { return null; }
    }

    /** { present, label, freeMb, rw, mount, why } - why = the reason Save USB can't run now ('' when it can). */
    status() {
        const s = this._status();
        const no = (why) => ({ present: false, label: null, freeMb: null, rw: false, mount: null, why });
        if (!s) return no('install "mdev USB helper" from the Store');
        if (!(s.t > 0) || this.now() / 1000 - s.t > STALE_S) return no('the USB helper is not running');
        if (!s.mount) return no('no USB stick');
        if (this.busy) return Object.assign(no('copying already'), { present: true, label: s.label, mount: s.mount });
        return { present: true, label: s.label || null, freeMb: typeof s.freeMb === 'number' ? s.freeMb : null,
            rw: s.rw === true, mount: s.mount, why: '' };
    }

    _ask() { try { fs.writeFileSync(path.join(this.shm, 'request'), String(Math.floor(this.now() / 1000))); } catch (e) { /* */ } }
    _letGo() { try { fs.unlinkSync(path.join(this.shm, 'request')); } catch (e) { /* */ } }

    _waitRw() {
        const t0 = Date.now();
        return new Promise((resolve, reject) => {
            const check = () => {
                const s = this._status();
                if (s && s.mount && s.rw === true) return resolve(s);
                if (Date.now() - t0 > WAIT_RW_MS) return reject(new Error('the stick did not become writable'));
                setTimeout(check, Math.min(this.tick, 250));
            };
            check();
        });
    }

    /**
     * Copies the .csv files of dir to <stick>/<car>_logs/<sub...>/ (a file already there with the same size is
     * skipped; skip = a file name left out, the one being recorded). Resolves { copied, dst }.
     */
    save(dir, skip, sub) {
        const u = this.status();
        if (!u.present || u.why) return Promise.reject(new Error(u.why || 'no USB stick'));
        let names;
        const skipped = [].concat(skip || []);
        try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.csv') && skipped.indexOf(n) < 0).sort(); } catch (e) { names = []; }
        if (!names.length) return Promise.reject(new Error('no log yet'));
        const bytes = names.reduce((a, n) => a + fs.statSync(path.join(dir, n)).size, 0);
        if (u.freeMb !== null && bytes / 1048576 > u.freeMb - 1) return Promise.reject(new Error('the stick is full'));

        return this._withRw(async (top) => {
            const dst = mkdirs(top, sub);
            let copied = 0;
            for (const n of names) {
                const from = path.join(dir, n), to = path.join(dst, n);
                let same = false;
                try { same = fs.statSync(to).size === fs.statSync(from).size; } catch (e) { /* not there */ }
                if (same) continue;
                await copyPlain(from, to);
                copied++;
            }
            this.log.info('usb: ' + copied + ' of ' + names.length + ' logs copied to ' + dst);
            return { copied, total: names.length };
        });
    }

    /** Writes one text file (the diagnostics report) to <stick>/<car>_logs/<sub...>/name. Resolves { dst }. */
    saveText(name, text, sub) {
        const u = this.status();
        if (!u.present || u.why) return Promise.reject(new Error(u.why || 'no USB stick'));
        return this._withRw((top) => { const dst = mkdirs(top, sub); return writePlain(path.join(dst, name), Buffer.from(text, 'utf8')).then(() => {
            this.log.info('usb: wrote ' + name + ' to ' + dst);
            return {};
        }); }).then((r) => Object.assign(r, { dst: r.dst + '/' + [].concat(sub || [], [name]).join('/') }));
    }

    /**
     * Copies one file to <stick>/<car>_logs/<sub...>/name (the SOME/IP catalog: Settings > Diagnostics). Resolves { dst, bytes }.
     */
    saveFile(from, name, sub) {
        const u = this.status();
        if (!u.present || u.why) return Promise.reject(new Error(u.why || 'no USB stick'));
        let bytes;
        try { bytes = fs.statSync(from).size; } catch (e) { return Promise.reject(new Error('cannot read ' + from + ' (' + (e.code || e.message) + ')')); }
        if (u.freeMb !== null && bytes / 1048576 > u.freeMb - 1) return Promise.reject(new Error('the stick is full'));
        return this._withRw((top) => { const dst = mkdirs(top, sub); return copyPlain(from, path.join(dst, name)).then(() => {
            this.log.info('usb: copied ' + from + ' to ' + dst + '/' + name + ' (' + bytes + ' bytes)');
            return { bytes };
        }); }).then((r) => Object.assign(r, { dst: r.dst + '/' + [].concat(sub || [], [name]).join('/') }));
    }

    /**
     * Copies files to <stick>/<car>_logs/<sub...>/<name> (the App Manager's "Copy to USB", agent.js): list =
     * [{ from, sub: ['Track Dash', 'session'], name, bytes }]. A file already there with the same size is skipped.
     * Resolves { copied, total, dst }.
     */
    saveFiles(list) {
        const u = this.status();
        if (!u.present || u.why) return Promise.reject(new Error(u.why || 'no USB stick'));
        const bytes = list.reduce((a, f) => a + (f.bytes || 0), 0);
        if (u.freeMb !== null && bytes / 1048576 > u.freeMb - 1) return Promise.reject(new Error('the stick is full'));
        return this._withRw(async (dst) => {
            let copied = 0;
            for (const f of list) {
                let dir = dst;
                for (const part of f.sub || []) { dir = path.join(dir, part); if (!fs.existsSync(dir)) fs.mkdirSync(dir); }
                const to = path.join(dir, f.name);
                let same = false;
                try { same = fs.statSync(to).size === fs.statSync(f.from).size; } catch (e) { /* not there */ }
                if (same) continue;
                await copyPlain(f.from, to);
                copied++;
            }
            this.log.info('usb: ' + copied + ' of ' + list.length + ' files copied to ' + dst);
            return { copied, total: list.length };
        });
    }

    /**
     * What the stick holds (the App Manager's USB page; read-only, no helper needed): every car folder
     * (*_logs) with its apps (sub-folders) and their files, and the loose files at the car folder's top.
     * Returns { mount, label, cars: [{ name, files, bytes, apps: [{ name, files, bytes, list: [{ n, b, t, sub }] }],
     * loose: [{ n, b, t }] }] } or null without a stick.
     */
    listStick() {
        const u = this._status();
        if (!u || !u.mount) return null;
        let names = [];
        try { names = fs.readdirSync(u.mount); } catch (e) { return { mount: u.mount, label: u.label, cars: [], error: e.code || e.message }; }
        const cars = names.filter((n) => LOGS_DIR.test(n) && isDir(path.join(u.mount, n))).sort().map((car) => {
            const dir = path.join(u.mount, car), apps = [], loose = [];
            readdir(dir).forEach((n) => {
                const p = path.join(dir, n);
                if (isDir(p)) {
                    const list = walk(p, '').sort((a, b) => b.t - a.t);
                    apps.push({ name: n, files: list.length, bytes: list.reduce((a, f) => a + f.b, 0), list: list.slice(0, 200) });
                } else { const st = stat(p); if (st) loose.push({ n, b: st.size, t: st.mtime.getTime() }); }
            });
            const files = apps.reduce((a, x) => a + x.files, 0) + loose.length, bytes = apps.reduce((a, x) => a + x.bytes, 0) + loose.reduce((a, f) => a + f.b, 0);
            return { name: car, files, bytes, apps: apps.sort((a, b) => a.name.localeCompare(b.name)), loose: loose.sort((a, b) => b.t - a.t) };
        });
        return { mount: u.mount, label: u.label, cars };
    }

    /**
     * Deletes on the stick (the App Manager's USB page): targets = [{ car, app }] - a whole car folder (app null), or
     * one app folder in it; app '' = the car folder's loose files. Only inside *_logs folders, by name, never a path
     * from elsewhere. Resolves { removed (files), dst }.
     */
    removeOnStick(targets) {
        const u = this.status();
        if (!u.present || u.why) return Promise.reject(new Error(u.why || 'no USB stick'));
        const ok = (targets || []).filter((x) => x && LOGS_DIR.test(String(x.car)) && (x.app == null || x.app === '' || /^[^/\\]+$/.test(x.app) && x.app !== '..' && x.app !== '.'));
        if (!ok.length) return Promise.reject(new Error('nothing to delete'));
        return this._withRw(async () => {
            const s = this._status();
            let removed = 0;
            for (const x of ok) {
                const car = path.join(s.mount, x.car);
                if (x.app == null) removed += rmTree(car);
                else if (x.app === '') readdir(car).forEach((n) => { const p = path.join(car, n); if (!isDir(p)) { try { fs.unlinkSync(p); removed++; } catch (e) { /* */ } } });
                else removed += rmTree(path.join(car, x.app));
            }
            this.log.info('usb: removed ' + removed + ' files (' + ok.map((x) => x.car + (x.app == null ? '' : '/' + (x.app || '*'))).join(', ') + ')');
            return { removed };
        });
    }

    /** Ask the helper for read-write, run fn(<stick>/<car>_logs), let go. Resolves fn's result + { dst }. */
    _withRw(fn) {
        if (this.busy) return Promise.reject(new Error('a copy is already running'));
        this.busy = true;
        this._ask();
        const keep = setInterval(() => this._ask(), this.tick);
        const done = () => { clearInterval(keep); this._letGo(); this.busy = false; };
        return this._waitRw().then((s) => {
            const folder = this.folder();
            const dst = path.join(s.mount, folder);
            if (!fs.existsSync(dst)) fs.mkdirSync(dst);
            return Promise.resolve(fn(dst)).then((r) => { done(); return Object.assign(r || {}, { dst: hideVin((s.label || 'USB') + '/' + folder) }); });
        }).catch((e) => { if (this.busy) done(); throw e; });
    }
}

/** A <VIN>_logs folder name in a text, cut to ...<last 6>_logs (a VIN: 17 letters / digits, no I O Q). */
function hideVin(m) { return typeof m === 'string' ? m.replace(/\b[A-HJ-NPR-Z0-9]{11}([A-HJ-NPR-Z0-9]{6}_logs)/g, '...$1') : m; }

module.exports = { UsbBridge, SHM, FOLDER, LOGS_DIR, hideVin };
