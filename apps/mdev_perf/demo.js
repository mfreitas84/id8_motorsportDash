'use strict';
/**
 * demo.js - a pretend car for the PC preview and the emulator (and the car when no speed arrives for 5 s): stands
 * 3 s, accelerates flat out to 305 km/h on a 1 % uphill, brakes to a stop, again. Traction-limited at first, then
 * power-limited against air drag. Numbers made up (no real car's data); 10 Hz, a little speed noise like a GPS.
 */
const G0 = 9.80665;
class Demo {
    constructor() { this.t = null; this.v = 0; this.d = 0; this.phase = 'stand'; this.since = 0; this.seed = 7; }
    _noise() { this.seed = (this.seed * 16807) % 2147483647; return (this.seed / 2147483647 - 0.5) * 0.4; }
    /** { t, kmh, alt } at time now (ms). */
    sample(now) {
        if (this.t === null) { this.t = now; this.since = now; }
        const dt = Math.min(0.5, (now - this.t) / 1000);
        this.t = now;
        let a = 0;
        if (this.phase === 'stand') { if (now - this.since > 3000) { this.phase = 'go'; this.since = now; } }
        else if (this.phase === 'go') {
            a = Math.min(0.95 * G0, 260 * 0.9 / Math.max(1, this.v)) - 2.5e-4 * this.v * this.v - 0.01 * G0;   // traction / power, drag, 1 % uphill
            if (this.v * 3.6 >= 305) { this.phase = 'brake'; this.since = now; }
        } else if (this.phase === 'brake') { a = -1.0 * G0; }
        this.v = Math.max(0, this.v + a * dt);
        this.d += this.v * dt;
        if (this.phase === 'brake' && this.v === 0) { this.phase = 'stand'; this.since = now; this.d = 0; }
        const kmh = this.v * 3.6;
        return { t: now, kmh: kmh > 0.5 ? Math.max(0, kmh + this._noise()) : 0, alt: 120 + this.d * 0.01 };
    }
}
module.exports = { Demo };
