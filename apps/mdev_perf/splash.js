'use strict';
/**
 * splash.js - the #UNDER2 motorsport logo for 4 s when the app starts (0.1.24; 4 s since 0.1.26; 0.1.30: start only).
 *
 * Shown on the first frames of the app's screen after start() finished (inputs, tracks, settings all ready), once
 * per app start. A tap skips it. 0.1.26 showed it again after any gap in the frames (the app keeps running when
 * left), but a car popup (a call, a warning) stops the frames the same way, so the splash came back after every
 * popup (owner: annoying): now only at the real start.
 *
 * The logo (logo.js, from tools/logo_import.py) is drawn as one glyph of an app font (brand.js): the Store's
 * renderer takes no pixel images, only glyph atlases.
 *
 * The same file in Track Dash and Performance (tests/test_perf.js): each passes its name for the line under the logo.
 */
const LOGO = require('./logo');
const brand = require('./brand');

const SHOW_MS = 4000;

class Splash {
    /**
     * ms: how long (a number, or a function read at the first frame: Settings "Splash screen", s x 1000); 0 = off.
     * name: the app's name under the logo (e.g. 'TRACK DASH').
     */
    constructor(ms, name) { this.ms = ms === undefined ? SHOW_MS : ms; this.name = name || ''; this.until = null; this.done = false; }

    /** True while the splash shows. Call every frame with now: the first frame after the start starts the time. */
    active(now) {
        if (this.done) return false;
        if (this.until === null) {
            const ms = Number(typeof this.ms === 'function' ? this.ms() : this.ms);
            if (!(ms > 0)) { this.done = true; return false; }               // 0 (or unset / bad) = no splash
            this.until = now + ms;
        }
        if (now >= this.until) { this.done = true; return false; }
        return true;
    }
    skip() { this.done = true; }

    /** Draw it over the whole page: theme background, the logo centred, the app's name and version under it. */
    draw(cv, t, version, area) {
        const A = area || { x0: 0, x1: 1600, top: 0, bottom: 520 };
        const bg = t.bg || '#000000';
        cv.fillRect(A.x0, A.top, A.x1 - A.x0, A.bottom - A.top, bg);
        const w = Math.min(1000, (A.x1 - A.x0) * 0.62), h = Math.round(w * LOGO.h / LOGO.w);
        const x = Math.round((A.x0 + A.x1 - w) / 2), y = Math.round((A.top + A.bottom - h) / 2) - 24;
        brand.drawLogo(cv, x, y, w, '#ffffff');
        cv.text(this.name + (version ? (this.name ? '   ' : '') + 'v' + version : ''), (A.x0 + A.x1) / 2, y + h + 64, 24, t.dim || '#8a8f98',
            { align: 'center', font: 'bold', spacing: 3, literal: true });
    }
}

module.exports = { Splash, SHOW_MS };
