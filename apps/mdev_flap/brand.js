'use strict';
/**
 * brand.js - the #UNDER2 motorsport logos (0.1.24): the splash (logo.js, splash.js) and the mini logo at the
 * right end of the menu bar (logo_mini.js), both 8-bit masks from tools/logo_import.py.
 *
 * Drawn as GLYPHS of two app fonts ('u2logo', 'u2mini'), registered with the kit's fonts.register (id8 patch):
 * the Store's renderer (mgu-render/1, the dialect the kit uses for apps with a header) takes glyph atlases but
 * no pixel images - 0.1.24's first build drew them with setImage and nothing showed on the car. As glyphs the
 * logos get the text colour, real transparency (no baked background) and smooth edges, on the GPU and in
 * software alike. Each mask is one glyph (U+E000) of one size; the mini logo has a size per bar height (24, 30)
 * so it is drawn 1:1.
 */
const crypto = require('crypto');
const zlib = require('zlib');
const LOGO = require('./logo');
const MINI = require('./logo_mini');

const CH = '';
let fonts = null;
try { fonts = require('./kit/fonts'); } catch (e) { /* tests pass kit/runtime/fonts via use() */ }

/**
 * One atlas size whose only glyph (U+E000) is the whole mask: baseline at its bottom, advance = its width. The
 * atlas rows are padded to 1024, the width of every atlas the kit bakes (the renderer's texture columns), so the
 * renderer gets nothing it hasn't met before.
 */
const ATLAS_W = 1024;
const size = (m) => {
    const src = zlib.inflateSync(Buffer.from(m.mask, 'base64')), out = Buffer.alloc(ATLAS_W * m.h);
    for (let y = 0; y < m.h; y++) src.copy(out, y * ATLAS_W, y * m.w, (y + 1) * m.w);
    return {
        size: m.h, ascent: m.h, descent: 0, atlasW: ATLAS_W, atlasH: m.h, alpha: zlib.deflateSync(out).toString('base64'),
        glyphs: { [CH.codePointAt(0)]: [0, 0, m.w, m.h, 0, -m.h, m.w] },
    };
};
// (the renderer shares atlases by family + size + cacheKey across apps and runs: the key follows the masks)
const key = (list) => crypto.createHash('sha1').update(list.map((m) => m.mask).join('|')).digest('hex').slice(0, 12);

let registered = false;
function register(fontsModule) {
    if (fontsModule) { fonts = fontsModule; registered = false; }
    if (registered || !fonts || typeof fonts.register !== 'function') return registered;
    fonts.register('u2logo', { cacheKey: 'u2logo-' + key([LOGO]), sizes: [size(LOGO)] });
    fonts.register('u2mini', { cacheKey: 'u2mini-' + key(MINI.sizes), sizes: MINI.sizes.map(size) });
    registered = true;
    return true;
}

/** The menu bar's logo as a header badge (first in the list = the right end), in the theme's text colour. */
function miniBadge() {
    register();
    const big = MINI.sizes[MINI.sizes.length - 1];
    // right: the kit puts the badges (this, the version, DEMO / REC) at the header's right end (id8 patch)
    return { text: '', color: 'text', right: true, image: { font: 'u2mini', ch: CH, w: big.w, h: big.h, sizes: MINI.sizes.map((m) => ({ font: 'u2mini', ch: CH, w: m.w, h: m.h })) } };
}

/** Draw the big logo w wide with its top left at (x, y), colour c. False when the font couldn't be registered. */
function drawLogo(cv, x, y, w, c) {
    if (!register()) return false;
    const h = w * LOGO.h / LOGO.w;
    cv.text(CH, x, y + h, h, c, { font: 'u2logo', literal: true });
    return true;
}

module.exports = { register, miniBadge, drawLogo, CH, LOGO, MINI };
