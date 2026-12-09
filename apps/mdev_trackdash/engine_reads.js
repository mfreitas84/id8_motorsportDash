'use strict';
/**
 * engine_reads.js - the two values only the control units give, READ-ONLY over UDS (TASU):
 *   intake air temperature   engine unit (DME, 0x12)    22 F40F (A - 40), else OBD 01 0F (A - 40)       every 1 s
 *   gearbox oil temperature  gearbox unit (EGS, 0x18)   22 6000 (A - 40, ZF 8HP), else 22 DA12 (A - 48)  every 5 s
 *   outside air temperature  engine unit (DME, 0x12)    OBD 01 46 (A - 40, SAE J1979 ambient air)        every 30 s
 *                            (1.0.6, kept with each lap for the Tracks page's weather; whether the S58 DME answers
 *                            PID 46 is not confirmed yet: 3 misses = once a minute, as the others)
 * (the candidates of the kit's Car Vitals / Redline, MIT: kit/runtime/dids.js tries them in order and keeps the
 * first that answers with a plausible number).
 *
 * Every request passes uds_guard.js (ours, CLAUDE.md SAFETY RULE) right before it goes, then the kit's
 * ReadOnlyDiag, which on its own lets nothing but 22 / 01 / 09 leave the head unit. Both are reads: allowed
 * while driving. One request at a time.
 *
 * Runs only while run(true) (main.js: screen shown or a log recording, AND Settings "Engine unit reads" on).
 * The TASU link is built on first use, so with the setting off the app never touches the diagnostic transport.
 * A value that fails 3 times in a row is asked again only once a minute (the unit may not have it).
 * ctx.onPanic ("Stop all" in any app's settings) -> panic(true): stops and sends nothing until it ends.
 *
 *   const er = new EngineReads(ctx, guard);
 *   er.run(true);  er.v.iat / er.v.gearbox (deg C or null);  er.at.iat (ms);  er.state / er.note
 *   er.wantGearbox = () => false      // main.js: the car's own gearbox signal moves, no need to ask the EGS
 *   await er.readVin()                // once: the VIN from the DME (OBD 09 02, else 22 F190), for vin.js
 */
const { DidReader } = require('./kit/dids');

const IAT = [
    { ecu: 0x12, did: 'F40F', bytes: 1, at: 0, factor: 1, offset: -40, min: -40, max: 150, timeoutMs: 1500 },
    { ecu: 0x12, obd: '0F', bytes: 1, at: 0, factor: 1, offset: -40, min: -40, max: 150, timeoutMs: 1500 },
];
const GEARBOX = [
    { ecu: 0x18, did: '6000', bytes: 1, at: 0, factor: 1, offset: -40, min: -40, max: 160, timeoutMs: 1500 },
    { ecu: 0x18, did: 'DA12', bytes: 1, at: 0, factor: 1, offset: -48, min: -40, max: 160, timeoutMs: 1500 },
];
const AMBIENT = [
    { ecu: 0x12, obd: '46', bytes: 1, at: 0, factor: 1, offset: -40, min: -40, max: 70, timeoutMs: 1500 },
];
const PERIOD = { iat: 1000, gearbox: 5000, ambient: 30000 }, LIST = { iat: IAT, gearbox: GEARBOX, ambient: AMBIENT };
const FAIL_AFTER = 3, FAIL_RETRY_MS = 60000, TICK_MS = 200;

class EngineReads {
    /** opts.link: () => a link object (tests); default the kit's ReadOnlyDiag. */
    constructor(ctx, guard, opts) {
        this.ctx = ctx; this.log = ctx.log; this.guard = guard;
        this.mk = (opts && opts.link) || (() => { const { ReadOnlyDiag } = require('./kit/readonly-diag'); return new ReadOnlyDiag(ctx.signals, ctx.log); });
        this.link = null; this.rd = null;
        this.on = false; this.paused = false; this.timer = null; this.busy = false;
        this.v = { iat: null, gearbox: null, ambient: null };
        this.at = { iat: 0, gearbox: 0, ambient: 0 };
        this.next = { iat: 0, gearbox: 0, ambient: 0 };
        this.fails = { iat: 0, gearbox: 0, ambient: 0 };
        this.state = 'off'; this.note = '';
        this.stats = { asked: 0, values: 0, refused: 0 };
        this.wantGearbox = () => true;
        this.onTrace = null;          // fn(what, details): the debug log
    }

    run(on) {
        on = !!on && !this.paused;
        if (on === this.on) return;
        this.on = on;
        if (on) this._start(); else this._stop();
    }

    panic(p) {
        this.paused = !!p;
        if (p) { this.run(false); this.state = 'stopped (Stop all)'; }
        else if (this.state === 'stopped (Stop all)') this.state = 'off';
    }

    /** The gated link, built on first use. Resolves true when there is one (else state 'no link'). */
    async _link() {
        if (this.link) return true;
        if (!this._linking) this._linking = (async () => {
            try {
                const l = this.mk();
                await l.init();
                if (l.error) throw new Error(l.error);
                this.link = l;
                // the gate in front of the link: DidReader only ever reaches the car through this
                const gated = { physical: (ecu, sid, data, ...rest) => {
                    const g = this.guard.check(sid, data);
                    if (!g.ok) { this.stats.refused++; this._trace('refused by gate', g.why); return Promise.reject(new Error('gate: ' + g.why)); }
                    this.stats.asked++;
                    return l.physical(ecu, sid, data, ...rest);
                } };
                this.gated = gated;
                this.rd = new DidReader(gated, { ecu: 0x12 });
                return true;
            } catch (e) {
                this.state = 'no link'; this.note = String((e && e.message) || e); this.on = false;
                this.log.warn('engine reads: ' + this.note);
                return false;
            } finally { this._linking = null; }
        })();
        return this._linking;
    }

    async _start() {
        if (!(await this._link())) return;
        if (!this.on) return;
        this.state = 'running'; this.note = '';
        this.log.info('engine reads: start (IAT from DME 0x12 every 1 s, gearbox oil from EGS 0x18 every 5 s)');
        this.timer = setInterval(() => this._tick(), TICK_MS);
        this._tick();
    }

    _stop() {
        if (this.timer) { clearInterval(this.timer); this.timer = null; this.log.info('engine reads: stop'); }
        if (this.link) this.link.cancel();
        if (this.state === 'running') this.state = 'off';
    }

    /** The next value due, or null. */
    _due(now) {
        if (now >= this.next.iat) return 'iat';
        if (now >= this.next.gearbox && this.wantGearbox()) return 'gearbox';
        if (now >= this.next.ambient) return 'ambient';
        return null;
    }

    async _tick() {
        if (this.busy || !this.on || !this.rd) return;
        const now = Date.now(), k = this._due(now);
        if (!k) return;
        this.busy = true;
        try {
            const v = await this.rd.value(k, LIST[k]);
            const t = Date.now();
            if (v !== null && v !== undefined) {
                this.v[k] = v; this.at[k] = t; this.fails[k] = 0; this.stats.values++;
                this.next[k] = t + PERIOD[k];
            } else {
                this.fails[k]++;
                this.next[k] = t + (this.fails[k] >= FAIL_AFTER ? FAIL_RETRY_MS : PERIOD[k]);
                if (this.fails[k] === FAIL_AFTER) {
                    const why = Object.keys(this.rd.raws).filter((x) => x.indexOf(LIST[k][0].ecu + ':') === 0).map((x) => x + ' ' + this.rd.raws[x].why).join('; ');
                    this.log.warn('engine reads: no ' + k + ' (' + why + '), asking once a minute');
                    this._trace('no ' + k, why);
                }
            }
        } catch (e) {
            this.note = String((e && e.message) || e);
        } finally { this.busy = false; }
    }

    /**
     * The VIN from the engine unit, once (vin.js fallback when the head unit's readInternalVIN gives none): OBD-II
     * mode 09 PID 02 (SAE J1979, every petrol car since 2001), else UDS 22 F190 (the standard VIN identifier). Both
     * reads, through the gate like the rest. Resolves the 17 characters' text (vin.js cleans it) or null.
     */
    async readVin() {
        if (this.paused || !(await this._link())) return null;
        const ascii = (b, from) => (b || []).slice(from).filter((c) => c >= 32 && c < 127).map((c) => String.fromCharCode(c)).join('');
        const ask = async (sid, data, ok, from) => {
            try {
                const r = await this.gated.physical(0x12, sid, data, 3000);
                const b = r ? Array.prototype.slice.call(r) : null;
                return b && b[0] === ok ? ascii(b, from) : null;
            } catch (e) { return null; }
        };
        const obd = await ask(0x09, [0x02], 0x49, 3);          // 49 02 <count> <17 bytes>
        if (obd && obd.replace(/[^A-Z0-9]/gi, '').length >= 17) return obd;
        return ask(0x22, [0xF1, 0x90], 0x62, 3);                 // 62 F1 90 <17 bytes>
    }

    /** 'ok' / 'waiting' / 'off' / 'none' (no link) for one value. */
    status(k, t) {
        if (this.at[k] && t - this.at[k] < Math.max(3000, PERIOD[k] * 2.5)) return 'ok';
        if (this.state === 'no link') return 'none';
        return this.on ? 'waiting' : 'off';
    }

    _trace(what, d) { if (this.onTrace) this.onTrace(what, d); }
}

module.exports = { EngineReads, IAT, GEARBOX, AMBIENT };
