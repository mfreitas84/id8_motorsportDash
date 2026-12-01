'use strict';
/**
 * splash.js - the #UNDER2 motorsport logo for 2 s once the app has loaded (0.1.24, owner's request).
 *
 * Shown on the first frames of the app's screen after start() finished (inputs, tracks, settings all ready),
 * once per app start, not each time the screen is opened. A tap skips it.
 *
 * The logo (logo.js, from tools/logo_import.py) is a mask; it is coloured once into RGBA here: white logo on
 * the theme's background. The kit's image path copies pixels without blending, so the background is baked in.
 * Drawn with cv.image (GPU renderer: kit/record.js setImage, via brand.js) or cv.drawImage (software canvas).
 */
const LOGO = require('./logo');
const brand = require('./brand');

const SHOW_MS = 2000;
const IMAGE_ID = 0x5a1a5;          // the logo's id in the renderer's image table

/** The splash logo in RGBA (white on bg): brand.colourMask with the big logo. */
const colour = (bg, fg) => brand.colourMask(LOGO, bg, fg);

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
        const bg = t.bg || '#000000', im = brand.image(LOGO, IMAGE_ID, bg, '#ffffff');
        cv.fillRect(A.x0, A.top, A.x1 - A.x0, A.bottom - A.top, bg);
        const w = Math.min(1000, (A.x1 - A.x0) * 0.62), h = Math.round(w * LOGO.h / LOGO.w);
        const x = Math.round((A.x0 + A.x1 - w) / 2), y = Math.round((A.top + A.bottom - h) / 2) - 24;
        if (typeof cv.image === 'function') cv.image(im.id, x, y, w, h);
        else if (typeof cv.drawImage === 'function') cv.drawImage(im.rgba, im.w, im.h, x, y, w, h);
        cv.text('TRACK DASH' + (version ? '   v' + version : ''), (A.x0 + A.x1) / 2, y + h + 64, 24, t.dim || '#8a8f98',
            { align: 'center', font: 'bold', spacing: 3, literal: true });
    }
}

module.exports = { Splash, colour, SHOW_MS };
