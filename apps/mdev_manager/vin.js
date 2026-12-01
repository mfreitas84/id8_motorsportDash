'use strict';
/**
 * vin.js - the car's VIN, for the USB stick folder "<VIN>_logs" (0.1.32: one folder per car, owner's request, so a
 * stick can go from car to car). The SAME FILE in every app (tests/test_agent.js checks).
 *
 * Source: Harman's com.harman.infotainment.systemfunctions.logistic.logistic.LogisticInternalVIN, instance
 * SystemFunctionsLogisticDataVinInst1, method readInternalVIN() -> { length, internalVin: UInt8[] } (the unit's
 * SOME/IP catalog, 2026-12-01). Declared "_optional" in app.json: a unit without it builds the app without it.
 *
 * Found once per app start, then kept:
 *   - in the app's data folder (data/vin.txt), so a later start knows it at once;
 *   - in /dev/shm/mdev-apps/vin.json for the other mdev apps (each writes it only if it read it itself).
 * Until any app has ever read a VIN, folder() is "CAR_logs". The apps run only on BMW's MGU (iDrive 7 / 8), which
 * Harman builds, so the service is there on every unit they install on; a software version without it still
 * builds and runs the app ("_optional"), with CAR_logs. The VIN is only used on the stick; logs and the
 * repo never hold it (it is written to the app's own log as "...<last 6>").
 *
 *   const vin = new Vin(ctx, { fallback }); vin.start();   // async, never throws; fallback: async () => VIN text
 * Order: readInternalVIN (head unit, no car traffic) -> fallback (Track Dash: OBD 09 02 / UDS 22 F190 to the DME) ->
 * another app's vin.json.
 *   vin.folder()                                // '<VIN>_logs' or 'CAR_logs'
 */
const fs = require('fs');
const path = require('path');

const IFACE = 'com.harman.infotainment.systemfunctions.logistic.logistic.LogisticInternalVIN';
const INSTANCE = 'SystemFunctionsLogisticDataVinInst1';
const SHARED_DIR = process.env.MDEV_APPS_DIR || '/dev/shm/mdev-apps';
const FALLBACK = 'CAR_logs';      // no VIN read yet (0.1.31 and before wrote to M2_logs; the App Manager still lists it)
const VIN_RE = /^[A-HJ-NPR-Z0-9]{17}$/;          // ISO 3779: 17 characters, no I, O or Q

/** A VIN from readInternalVIN's answer (bytes, a Buffer, an array or a string), or null. */
function decode(r) {
    if (!r) return null;
    let bytes = r.internalVin !== undefined ? r.internalVin : r.vin !== undefined ? r.vin : r;
    if (typeof bytes === 'string') return clean(bytes);
    if (bytes && typeof bytes === 'object' && !Array.isArray(bytes) && !Buffer.isBuffer(bytes) && typeof bytes.length !== 'number') {
        bytes = Object.keys(bytes).sort((a, b) => a - b).map((k) => bytes[k]);         // { 0: .., 1: .. }
    }
    if (!bytes || typeof bytes.length !== 'number') return null;
    const n = typeof r.length === 'number' && r.length > 0 ? Math.min(r.length, bytes.length) : bytes.length;
    let s = '';
    for (let i = 0; i < n; i++) { const c = bytes[i]; if (c >= 32 && c < 127) s += String.fromCharCode(c); }
    return clean(s);
}
/** The 17 VIN characters if s holds them (a longer answer: the last 17), else null. */
function clean(s) {
    const t = String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (VIN_RE.test(t)) return t;
    const tail = t.slice(-17);
    return VIN_RE.test(tail) ? tail : null;
}
const short = (v) => (v ? '...' + v.slice(-6) : 'none');

class Vin {
    constructor(ctx, opts) {
        const o = opts || {};
        this.ctx = ctx;
        this.log = ctx.log || { info() {}, warn() {} };
        this.cacheFile = ctx.dataDir ? path.join(ctx.dataDir, 'vin.txt') : null;
        this.sharedFile = path.join(o.dir || SHARED_DIR, 'vin.json');
        this.vin = null;
        this.source = null;               // 'car' | 'shared' | 'cache'
        this.fallback = o.fallback || null;   // async () => VIN text: another way to ask the car (Track Dash: the DME)
        this._fromFiles();
    }

    _fromFiles() {
        try { const v = clean(JSON.parse(fs.readFileSync(this.sharedFile, 'utf8')).vin); if (v) { this.vin = v; this.source = 'shared'; return; } } catch (e) { /* none yet */ }
        try { const v = clean(fs.readFileSync(this.cacheFile, 'utf8')); if (v) { this.vin = v; this.source = 'cache'; } } catch (e) { /* none yet */ }
    }

    _keep(v, from) {
        const changed = v !== this.vin;
        this.vin = v; this.source = from;
        if (this.cacheFile) try { fs.writeFileSync(this.cacheFile, v); } catch (e) { /* read-only data: next start asks again */ }
        if (from === 'car') {
            try {
                try { fs.mkdirSync(path.dirname(this.sharedFile)); } catch (e) { /* there */ }
                const tmp = this.sharedFile + '.' + process.pid + '.tmp';
                fs.writeFileSync(tmp, JSON.stringify({ vin: v, t: Date.now() }));
                try { fs.chmodSync(tmp, 0o644); } catch (e) { /* */ }
                fs.renameSync(tmp, this.sharedFile);
            } catch (e) { /* another app's file there (not ours to replace): it holds the same car's VIN */ }
        }
        if (changed) this.log.info('vin: ' + short(v) + ' (' + from + ')');
    }

    /** Ask the car (once), else take what another app found. Resolves the VIN or null; never rejects. */
    async start() {
        const sig = this.ctx.signals;
        if (sig && (!sig.hasNative || sig.hasNative()) && typeof sig.proxy === 'function') {
            try {
                const p = await sig.proxy(IFACE, INSTANCE);
                const v = decode(await sig.call(p, 'readInternalVIN', {}, 5000));
                if (v) { this._keep(v, 'car'); return v; }
                this.log.warn('vin: readInternalVIN gave no VIN');
            } catch (e) { this.log.warn('vin: readInternalVIN: ' + (e && e.message || e)); }
        }
        // the app's own fallback (Track Dash: the engine unit, OBD 09 02 / UDS 22 F190, read-only through its gate)
        if (typeof this.fallback === 'function') {
            try { const v = clean(await this.fallback()); if (v) { this._keep(v, 'car'); return v; } } catch (e) { this.log.warn('vin: fallback: ' + (e && e.message || e)); }
        }
        // another app may have it (it starts later or earlier: look again for a minute)
        for (let i = 0; i < 6 && !this.vin; i++) {
            await new Promise((r) => setTimeout(r, 10000));
            const before = this.vin;
            this._fromFiles();
            if (this.vin && this.vin !== before) this._keep(this.vin, this.source);
        }
        return this.vin;
    }

    /** The stick folder: '<VIN>_logs', or 'CAR_logs' while no VIN is known. */
    folder() { return this.vin ? this.vin + '_logs' : FALLBACK; }
}

module.exports = { Vin, decode, clean, IFACE, INSTANCE, FALLBACK };
