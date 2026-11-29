'use strict';
/**
 * sim.js - a pretend DME for the PC (preview, emulator) and the tests: the same physical() as the kit's Diag,
 * answering the flap requests like an untuned S58 with the regulated flap (GER_EL_AGK):
 *   2F 02 nn       7F 2F 31 (no MHD: refused for good)
 *   22 651E        62 65 1E <position, % x 81.92>
 *   2F 611E 03 ..  6F 61 1E 03 ..; the position moves there over ~1 s; the DME takes it back after holdMs
 *   2F 611E 00     6F 61 1E 00; back to the DME's own position (closed, 90 %)
 * Never used on the car (main.js picks it only when there is no SOME/IP).
 */
const EventEmitter = require('events');

class SimDme extends EventEmitter {
    constructor(opts) {
        super();
        const o = opts || {};
        this.available = true;
        this.holdMs = o.holdMs || 4000;            // "the BMW job takes over after a few seconds"
        this.oemPct = 90; this.pct = 90; this.target = 90; this.until = 0; this.t = Date.now();
        this.log = [];
    }

    _move() {
        const now = Date.now(), dt = Math.min(1, (now - this.t) / 1000);
        this.t = now;
        if (this.until && now > this.until) { this.target = this.oemPct; this.until = 0; }
        this.pct += Math.max(-80 * dt, Math.min(80 * dt, this.target - this.pct));
    }

    async physical(target, sid, data) {
        this._move();
        this.log.push([sid].concat(data));
        await new Promise((r) => setTimeout(r, 20));
        if (sid === 0x2F && data[0] === 0x02 && data.length === 2) return [0x7F, 0x2F, 0x31];
        if (sid === 0x22 && data[0] === 0x65 && data[1] === 0x1E) { const c = Math.round(this.pct * 81.92); return [0x62, 0x65, 0x1E, c >> 8, c & 0xFF]; }
        if (sid === 0x22) return [0x7F, 0x22, 0x31];
        if (sid === 0x2F && data[0] === 0x61 && data[1] === 0x1E) {
            if (data[2] === 0x03) { this.target = ((data[3] << 8) | data[4]) / 81.92; this.until = Date.now() + this.holdMs; }
            else { this.target = this.oemPct; this.until = 0; }
            return [0x6F].concat(data.slice(0, 3));
        }
        return [0x7F, sid, 0x31];
    }
}

module.exports = { SimDme };
