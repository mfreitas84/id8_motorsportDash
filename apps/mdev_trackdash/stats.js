'use strict';
/**
 * stats.js - min / max of a session, and the distance driven, for the Stats page.
 *
 * A session starts at REC LOG (reset) and is held at STOP LOG (hold): the numbers stay on the page until the
 * next REC LOG. Before the first recording it counts from the app's start (main.js says so on the page).
 *
 *   const s = new Stats();  s.reset(t);  s.feed(d, t);  s.hold(t);
 *   s.get('speed') -> { min, max } (null until a value came);  s.distanceM;  s.since;  s.held
 *
 * The values (STATS, in the page's order). G forces are split by direction, max only:
 *   gBrake = -gLong (decelerating), gAccel = +gLong, gLeft / gRight = lateral (+ gLat = left, as the demo; the
 *   car's sign is still to be confirmed on a drive: Calibration Backlog "Lateral g sign").
 * Distance: road speed integrated every sample (trapezoid); gaps over 1 s are skipped, not guessed.
 */
const STATS = [
    { key: 'speed', label: 'Speed', unit: 'km/h', dec: 0, min: false, setting: 'statSpeed' },
    { key: 'rpm', label: 'RPM', unit: 'rpm', dec: 0, min: false, setting: 'statRpm' },
    { key: 'gBrake', label: 'Braking G', unit: 'g', dec: 2, min: false, setting: 'statGBrake' },
    { key: 'gAccel', label: 'Accel G', unit: 'g', dec: 2, min: false, setting: 'statGAccel' },
    { key: 'gLeft', label: 'Lateral G left', unit: 'g', dec: 2, min: false, setting: 'statGLeft' },
    { key: 'gRight', label: 'Lateral G right', unit: 'g', dec: 2, min: false, setting: 'statGRight' },
    { key: 'oil', label: 'Oil temp', unit: '°C', dec: 0, min: true, setting: 'statOil' },
    { key: 'coolant', label: 'Coolant temp', unit: '°C', dec: 0, min: true, setting: 'statCoolant' },
    { key: 'iat', label: 'Intake air temp', unit: '°C', dec: 0, min: true, setting: 'statIat' },
    { key: 'boost', label: 'Boost', unit: 'bar', dec: 2, min: true, setting: 'statBoost' },
    { key: 'gearbox', label: 'Gearbox oil temp', unit: '°C', dec: 0, min: true, setting: 'statGearbox' },
];

const isNum = (x) => typeof x === 'number' && isFinite(x);

/** The stat values of one sample d (inputs.v / demo names). */
function pick(d) {
    const gl = isNum(d.gLong) ? d.gLong : null, ga = isNum(d.gLat) ? d.gLat : null;
    return {
        speed: d.speed, rpm: d.rpm, oil: d.oil, coolant: d.coolant, iat: d.iat, boost: d.boost, gearbox: d.gearbox,
        gBrake: gl === null ? null : Math.max(0, -gl), gAccel: gl === null ? null : Math.max(0, gl),
        gLeft: ga === null ? null : Math.max(0, ga), gRight: ga === null ? null : Math.max(0, -ga),
    };
}

class Stats {
    constructor() { this.reset(0); this.started = false; }

    reset(t) {
        this.v = {};
        STATS.forEach((s) => { this.v[s.key] = { min: null, max: null }; });
        this.distanceM = 0; this.since = t; this.until = null; this.held = false;
        this.lastT = 0; this.lastSpeed = null; this.started = true;
    }

    hold(t) { this.held = true; this.until = t; }

    feed(d, t) {
        if (this.held) return;
        const p = pick(d);
        STATS.forEach((s) => {
            const x = p[s.key];
            if (!isNum(x)) return;
            const o = this.v[s.key];
            if (o.min === null || x < o.min) o.min = x;
            if (o.max === null || x > o.max) o.max = x;
        });
        if (isNum(d.speed)) {
            if (this.lastSpeed !== null && t - this.lastT > 0 && t - this.lastT <= 1000) this.distanceM += ((d.speed + this.lastSpeed) / 2 / 3.6) * ((t - this.lastT) / 1000);
            this.lastSpeed = d.speed; this.lastT = t;
        } else this.lastSpeed = null;
    }

    get(k) { return this.v[k]; }
    durationMs(t) { return (this.held ? this.until : t) - this.since; }
}

/**
 * Highest value while the Dash is on screen (the MAX line under each tile): reset() when the screen opens.
 * Keys: coolant, oil, speed, g (the largest total g, any direction).
 */
class ViewMax {
    constructor() { this.reset(); }
    reset() { this.v = { coolant: null, oil: null, speed: null, g: null }; }
    feed(d) {
        const up = (k, x) => { if (isNum(x) && (this.v[k] === null || x > this.v[k])) this.v[k] = x; };
        up('coolant', d.coolant); up('oil', d.oil); up('speed', d.speed);
        if (isNum(d.gLat) && isNum(d.gLong)) up('g', Math.hypot(d.gLat, d.gLong));
    }
}

module.exports = { Stats, ViewMax, STATS, pick };
