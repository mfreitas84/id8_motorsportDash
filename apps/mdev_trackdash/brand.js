'use strict';
/**
 * brand.js - the #UNDER2 motorsport logos (0.1.24): the splash (logo.js, splash.js) and the mini logo at the
 * right end of the menu bar (logo_mini.js), both masks from tools/logo_import.py.
 *
 * The kit's image path copies pixels without blending, so a mask is coloured into RGBA with its background
 * baked in: the logo in the theme's text colour on the theme's background. Registered once per colour pair in
 * the renderer's image table (kit/record.js setImage) for the GPU path; the RGBA also goes to cv.drawImage.
 * The menu-bar logo rides in the header as a badge { image } (kit patch in gauges.js badgeRow, tools/sync_kit.py).
 */
const zlib = require('zlib');
const MINI = require('./logo_mini');

let setImage = null;
try { setImage = require('./kit/record').setImage; } catch (e) { /* PC tests: no recorder */ }

const rgb = (c) => {
    if (Array.isArray(c)) return c.slice(0, 3);
    const s = String(c || '#000000').replace('#', '');
    return [parseInt(s.slice(0, 2), 16) || 0, parseInt(s.slice(2, 4), 16) || 0, parseInt(s.slice(4, 6), 16) || 0];
};

/** A logo module ({ w, h, mask }) in RGBA: fg where the mask is, bg elsewhere, blended at the edges. */
function colourMask(logo, bg, fg) {
    const mask = zlib.inflateSync(Buffer.from(logo.mask, 'base64'));
    const out = new Uint8Array(logo.w * logo.h * 4), B = rgb(bg), F = rgb(fg);
    for (let i = 0, o = 0; i < mask.length; i++, o += 4) {
        const a = mask[i] / 255;
        out[o] = Math.round(B[0] + (F[0] - B[0]) * a);
        out[o + 1] = Math.round(B[1] + (F[1] - B[1]) * a);
        out[o + 2] = Math.round(B[2] + (F[2] - B[2]) * a);
        out[o + 3] = 255;
    }
    return out;
}

/** A coloured logo, cached per colours and registered for the GPU path: { id, w, h, rgba }. */
const cache = new Map();
function image(logo, id, bg, fg) {
    const key = id + '|' + String(bg) + '|' + String(fg);           // (an array colour joins as 'r,g,b')
    let im = cache.get(key);
    if (!im) {
        im = { id, w: logo.w, h: logo.h, rgba: colourMask(logo, bg, fg), gpu: false };
        cache.set(key, im);
    }
    if (setImage && im.gpu !== true) { setImage(id, im.w, im.h, im.rgba); im.gpu = true; cache.forEach((x, k) => { if (k !== key && x.id === id) x.gpu = false; }); }
    return im;
}

const MINI_ID = 0x5a1a6;            // + i for each size
/**
 * The menu bar's logo as a header badge (first in the list = the right end). The image carries every size
 * (logo_mini.js: one per bar height); the kit's badge drawing takes the one as high as the bar (id8 patch),
 * so it is drawn 1:1, never rescaled.
 */
function miniBadge(t) {
    const bg = t.bg || '#000000', fg = t.text || '#ffffff';
    // the slim tab bar (24 px, software path) lays 7 % white over the background (kit gauges.js frame); the GPU
    // header's bar is the plain background: each size baked on its own bar's colour, so no box shows round it
    const slim = rgb(bg).map((v) => Math.round(v + (255 - v) * 0.07));
    const sizes = MINI.sizes.map((s, i) => image(s, MINI_ID + i, s.h === 24 ? slim : bg, fg));
    const big = sizes[sizes.length - 1];
    return { text: '', image: { id: big.id, w: big.w, h: big.h, rgba: big.rgba, sizes } };
}

module.exports = { colourMask, image, miniBadge, MINI_ID };
