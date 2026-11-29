'use strict';
/**
 * flap.js - the exhaust flap over the head unit's diagnostic transport (TASU), to the DME (0x12).
 * NOT raw CAN: UDS requests through the kit's Diag (sendTasuRequest, tester 0xF2); the reply's ECU is byte 6,
 * the UDS reply from byte 9 (kit/runtime/diag.js). Written from Miguel's design notes (2026-11-29) and the MIT
 * live_adjustments app (idrive7-apps); no IterioDev (PolyForm) code.
 *
 * Services: 0x2F InputOutputControlByIdentifier (the command) and 0x22 ReadDataByIdentifier (discovery,
 * position). Nothing else. Every request passes uds_guard.js right before it goes, with the target named, so
 * the flap exception (any speed, these exact bytes only) applies; anything else 0x2F would be refused while moving.
 *
 * Command paths, in this order (uds_guard.js FLAP_COMMANDS holds the exact bytes):
 *   1. MHD vendor job (tuned DME)   2F 02 01 open · 2F 02 02 close · 2F 02 00 back to the tune; ok = 6F 02 nn.
 *                                   A hard refusal = an untuned DME: not tried again this run.
 *   2. BMW regulated, DID 0x611E    2F 611E 03 0333 (10 %) open · 03 1CCD (90 %) close · 00 back to the DME
 *                                   (value = % x 81.92). Position 22 651E: counts / 81.92 = %.
 *   3. BMW plain, DID 0x60FD        2F 60FD 03 03E8 (10 %) open · 03 2328 (90 %) close · 00 back to the DME
 *                                   (value = % x 100). Position 22 64FD: signed % x 100.
 *   Convention: <= 20 % = OPEN, >= 80 % = CLOSED.
 *
 * Discovery (once, then again while undecided): 22 651E -> positive = regulated; hard refusal -> 22 64FD ->
 * positive = plain; hard refusal there too = no electric flap. Transient NRCs (21 busy, 22 conditions not
 * correct, 78 pending) and no reply = ask again later, not a verdict.
 *
 * Holding: the DME takes the flap back after a few seconds (BMW's job), so OPEN / CLOSE are re-sent every
 * `everyMs()` (Settings "Open: re-send every" / "Close: re-send every") until OEM. OEM is sent once, to the path
 * that holds the flap, and stops the re-sending. A drop of the diagnostic link stops the re-sending until it is
 * back (the mode is kept, and asserting resumes); "Stop all" (ctx.onPanic) hands back and stops.
 *
 *   const f = new Flap({ link, guard, log, everyMs: (mode) => ms });
 *   await f.init();  f.set('open' | 'close' | 'oem');  f.readPosition();  f.state  (see below)
 */
const { FLAP_COMMANDS } = require('./uds_guard');

const DME = 0x12;
const TRANSIENT = [0x21, 0x22, 0x78];
const POS = { regulated: { did: [0x65, 0x1E], pct: (u) => u16(u) / 81.92 }, plain: { did: [0x64, 0xFD], pct: (u) => s16(u) / 100 } };
const PATH_NAME = { mhd: 'MHD', regulated: 'BMW regulated (611E)', plain: 'BMW plain (60FD)' };
const RETRY_MS = 1000, DISCOVER_RETRY_MS = 3000, TIMEOUT_MS = 2000;

const u16 = (u) => (u[3] << 8) | u[4];
const s16 = (u) => { const v = u16(u); return v >= 0x8000 ? v - 0x10000 : v; };
const hexs = (a) => (a || []).map((b) => (b < 16 ? '0' : '') + b.toString(16).toUpperCase()).join(' ');
/** The positive reply to 2F / 22 echoes the request: 2F the first 3 bytes (MHD: its 2), 22 the DID. */
function ours(sid, data) {
    const echo = data.slice(0, sid === 0x2F ? 3 : 2);
    return (u) => (u[0] === sid + 0x40 && echo.every((b, i) => u[i + 1] === b)) || (u[0] === 0x7F && u[1] === sid);
}
/** 'ok' | 'transient' | 'hard' | 'none' (no reply) for a reply. */
function verdict(u) {
    if (!u) return 'none';
    if (u[0] === 0x7F) return TRANSIENT.indexOf(u[2]) >= 0 ? 'transient' : 'hard';
    return 'ok';
}
const NRC = { 0x10: 'general reject', 0x11: 'service not supported', 0x12: 'sub-function not supported', 0x13: 'bad length',
    0x21: 'busy', 0x22: 'conditions not correct', 0x31: 'out of range', 0x33: 'security access denied', 0x78: 'pending',
    0x7E: 'not supported in session', 0x7F: 'not supported in session' };
function describe(u) {
    if (!u) return 'no reply';
    if (u[0] === 0x7F) return 'refused: NRC ' + hexs([u[2]]) + (NRC[u[2]] ? ' ' + NRC[u[2]] : '');
    return 'accepted (' + hexs(u.slice(0, 6)) + ')';
}

class Flap {
    constructor(o) {
        this.link = o.link; this.guard = o.guard; this.log = o.log;
        this.everyMs = o.everyMs || (() => 3000);
        this.now = o.now || Date.now;
        this.onTrace = null;
        this.state = {
            kind: null,             // 'regulated' | 'plain' | 'none' (no electric flap) | null (not known yet)
            mhd: null,              // null = not tried, true = the DME took it, false = refused for good
            mode: 'oem',            // what the user picked: 'open' | 'close' | 'oem'
            holding: null,          // the path that holds the flap now: 'mhd' | 'regulated' | 'plain' | null
            pct: null, pctAt: 0,    // position read back
            last: '', lastAt: 0,    // the DME's last answer, in words
            nextAt: 0,              // when the next re-send goes (0 = none)
            sent: 0, refused: 0,
            link: 'connecting',     // 'connecting' | 'ok' | 'down'
        };
        this.timer = null; this.busy = Promise.resolve(); this.discoverTimer = null;
    }

    _trace(what, d) { if (this.onTrace) this.onTrace(what, d); }

    /** One request: gate, then the link; resolves the UDS reply or null. Throws only for a refused gate. */
    async _req(sid, data) {
        const g = this.guard.check(sid, data, DME);
        if (!g.ok) { this.state.refused++; this._trace('refused by gate', { sid, data: hexs(data), why: g.why }); throw new Error('gate: ' + g.why); }
        this.state.sent++;
        let u = null;
        try { u = await this.link.physical(DME, sid, data, TIMEOUT_MS, ours(sid, data)); } catch (e) { this._trace('link error', String(e.message || e)); u = null; }
        this._trace(hexs([sid].concat(data)), u ? hexs(u) : 'no reply');
        return u || null;
    }

    /** Requests one at a time (a press during a re-send waits its turn). */
    _serial(fn) { const p = this.busy.then(fn, fn); this.busy = p.catch(() => {}); return p; }

    async init() {
        if (this.link.on) this.link.on('available', (a) => this._available(a));
        this.state.link = this.link.available === false ? 'down' : 'ok';
        await this.discover();
    }

    _available(a) {
        this.state.link = a ? 'ok' : 'down';
        this.log.info('flap: diagnostic link ' + (a ? 'back' : 'down'));
        if (!a) { this._stopTimer(); return; }
        if (this.state.kind === null) this.discover();
        if (this.state.mode !== 'oem') this._assert();          // the user still wants it held
    }

    /** 22 651E, then 22 64FD (see the top). Transient / no reply: again in DISCOVER_RETRY_MS. */
    discover() {
        return this._serial(async () => {
            if (this.state.kind !== null) return this.state.kind;
            const r = await this._req(0x22, POS.regulated.did), vr = verdict(r);
            if (vr === 'ok') return this._found('regulated', r);
            if (vr === 'hard') {
                const p = await this._req(0x22, POS.plain.did), vp = verdict(p);
                if (vp === 'ok') return this._found('plain', p);
                if (vp === 'hard') { this.state.kind = 'none'; this.log.warn('flap: no electric flap (651E and 64FD refused)'); return 'none'; }
            }
            clearTimeout(this.discoverTimer);
            this.discoverTimer = setTimeout(() => this.discover(), DISCOVER_RETRY_MS);
            return null;
        });
    }

    _found(kind, reply) {
        this.state.kind = kind;
        this._position(kind, reply);
        this.log.info('flap: ' + PATH_NAME[kind]);
        return kind;
    }

    _position(kind, u) {
        if (u && u[0] === 0x62 && u.length >= 5) { this.state.pct = POS[kind].pct(u); this.state.pctAt = this.now(); }
    }

    /** The position, read once (the screen asks every 2 s while it is shown). */
    readPosition() {
        const k = this.state.kind;
        if (k !== 'regulated' && k !== 'plain') return Promise.resolve(null);
        return this._serial(async () => { const u = await this._req(0x22, POS[k].did); this._position(k, u); return this.state.pct; });
    }

    /** 'open' | 'close' | 'oem': the user's choice. */
    set(mode) {
        if (['open', 'close', 'oem'].indexOf(mode) < 0) return Promise.resolve(false);
        this.state.mode = mode;
        this._stopTimer();
        if (mode === 'oem') return this._handBack();
        return this._assert();
    }

    /** Send OPEN / CLOSE now on the first path that takes it, then schedule the next re-send. */
    _assert() {
        const mode = this.state.mode;
        if (mode === 'oem') return Promise.resolve(false);
        return this._serial(async () => {
            if (this.state.mode !== mode) return false;           // changed while waiting
            if (this.state.link === 'down') { this.state.last = 'no diagnostic link'; return false; }
            let ok = false, transient = false;
            for (const path of this._paths()) {
                let u;
                try { u = await this._req(0x2F, FLAP_COMMANDS[path][mode]); } catch (e) { this.state.last = e.message; break; }
                const v = verdict(u);
                this.state.last = (path === 'mhd' ? 'MHD: ' : '') + describe(u); this.state.lastAt = this.now();
                if (v === 'ok') { ok = true; this.state.holding = path; if (path === 'mhd') this.state.mhd = true; break; }
                if (v === 'hard' && path === 'mhd') { this.state.mhd = false; continue; }   // an untuned DME: BMW's job
                transient = v !== 'hard';
                break;
            }
            if (this.state.mode === mode) this._schedule(ok || transient ? (ok ? this.everyMs(mode) : RETRY_MS) : null);
            return ok;
        });
    }

    /** The paths to try now: MHD unless refused for good, then the BMW job found by discovery. */
    _paths() {
        const out = [];
        if (this.state.mhd !== false) out.push('mhd');
        if (this.state.kind === 'regulated' || this.state.kind === 'plain') out.push(this.state.kind);
        return out;
    }

    _schedule(ms) {
        this._stopTimer();
        if (ms === null) { this.state.nextAt = 0; return; }
        this.state.nextAt = this.now() + ms;
        this.timer = setTimeout(() => { this.timer = null; this._assert(); }, ms);
    }

    _stopTimer() { if (this.timer) { clearTimeout(this.timer); this.timer = null; } this.state.nextAt = 0; }

    /** OEM: once, to the path that holds the flap (else the BMW job, and MHD if the DME took it). No re-send. */
    _handBack() {
        return this._serial(async () => {
            const paths = this.state.holding ? [this.state.holding] : this._paths().filter((p) => p !== 'mhd' || this.state.mhd === true);
            let ok = false;
            for (const path of paths) {
                let u;
                try { u = await this._req(0x2F, FLAP_COMMANDS[path].oem); } catch (e) { this.state.last = e.message; continue; }
                this.state.last = 'back to ' + (path === 'mhd' ? 'the tune' : 'the DME') + ': ' + describe(u); this.state.lastAt = this.now();
                ok = ok || verdict(u) === 'ok';
            }
            this.state.holding = null;
            return ok;
        });
    }

    /** "Stop all": hand back and stop. */
    panic() { this.state.mode = 'oem'; this._stopTimer(); return this._handBack(); }

    stop() { this._stopTimer(); clearTimeout(this.discoverTimer); }

    /** For the screen: 'OPEN' / 'CLOSED' / 'between' from the read-back, or null. */
    static label(pct) { return typeof pct !== 'number' ? null : pct <= 20 ? 'OPEN' : pct >= 80 ? 'CLOSED' : 'between'; }
}

module.exports = { Flap, PATH_NAME, verdict, describe, ours, DME };
