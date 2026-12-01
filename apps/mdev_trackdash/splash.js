'use strict';
/**
 * splash.js - the #UNDER2 motorsport logo for 2 s once the app has loaded (0.1.24, owner's request).
 *
 * Shown on the first frames of the app's screen after start() finished (inputs, tracks, settings all ready),
 * once per app start, not each time the screen is opened. A tap skips it.
 *
 * The logo (logo.js, from tools/logo_import.py) is drawn as one glyph of an app font (brand.js): the Store's
 * renderer takes no pixel images, only glyph atlases.
 */
const LOGO = require('./logo');
const brand = require('./brand');

const SHOW_MS = 2000;

class Splash {
    constructor(ms) { this.ms = ms === undefined ? SHOW_MS : ms; this.until = null; this.done = false; }

    /** True while the splash shows (call each frame with now; the first call starts the 2 s). */
    active(now) {
        if (this.done) return false;
        if (this.until === null) this.until = now + this.ms;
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
        cv.text('TRACK DASH' + (version ? '   v' + version : ''), (A.x0 + A.x1) / 2, y + h + 64, 24, t.dim || '#8a8f98',
            { align: 'center', font: 'bold', spacing: 3, literal: true });
    }
}

module.exports = { Splash, SHOW_MS };
