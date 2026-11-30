'use strict';
/**
 * preview_overlay.js - PNGs of Track Dash's warning overlay (apps/mdev_trackdash/overlay.js) drawn over a
 * Dash frame, for the "preview before visual changes" rule.
 *
 *   node tools/preview_overlay.js <dash.png> [outDir]
 *
 * dash.png: a Dash frame from kit/tools/preview.js (1600 x 520 RGBA, as the kit's Canvas writes it).
 * Writes one picture per warning, and every background colour for one warning.
 */
const path = require('path'), fs = require('fs'), zlib = require('zlib');
const root = path.join(__dirname, '..');
const K = (m) => require(path.join(root, 'kit/runtime', m));
const { Canvas } = K('canvas'), themes = K('themes');
const { drawOverlay, COLORS } = require(path.join(root, 'apps/mdev_trackdash/overlay'));

const src = process.argv[2], outDir = path.resolve(process.argv[3] || path.join(root, 'preview', 'overlay'));
if (!src) { console.error('usage: node tools/preview_overlay.js <dash.png> [outDir]'); process.exit(2); }
fs.mkdirSync(outDir, { recursive: true });

/** The kit Canvas's own PNGs only: 8-bit RGBA, filter 0 on every row. */
function readPng(file) {
    const b = fs.readFileSync(file);
    let p = 8, w = 0, h = 0; const idat = [];
    while (p < b.length) {
        const len = b.readUInt32BE(p), type = b.toString('ascii', p + 4, p + 8), body = b.slice(p + 8, p + 8 + len);
        if (type === 'IHDR') { w = body.readUInt32BE(0); h = body.readUInt32BE(4); if (body[9] !== 6) throw new Error('RGBA only'); }
        if (type === 'IDAT') idat.push(body);
        p += 12 + len;
    }
    const raw = zlib.inflateSync(Buffer.concat(idat)), d = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) {
        if (raw[y * (w * 4 + 1)] !== 0) throw new Error('filtered PNG rows not supported');
        raw.copy(Buffer.from(d.buffer), y * w * 4, y * (w * 4 + 1) + 1, (y + 1) * (w * 4 + 1));
    }
    return { w, h, d };
}

const bg = readPng(src);
const t = (themes.theme || themes.default.theme)('m_tricolour');
const shot = (a, name) => {
    const cv = new Canvas(bg.w, bg.h);
    cv.d.set(bg.d);
    drawOverlay(cv, t, a, { x0: 0, x1: bg.w, top: 46, bottom: bg.h - 8 });
    fs.writeFileSync(path.join(outDir, name), cv.png());
};

// sample values (demo); limits as the Settings defaults would be
const A = {
    coolant: { kind: 'coolant', title: 'Coolant temperature high', value: 118, unit: '°C', limit: 'LIMIT 110 °C', auto: 0, color: 'red' },
    oil: { kind: 'oil', title: 'Oil temperature high', value: 136, unit: '°C', limit: 'LIMIT 130 °C', auto: 2000, left: 1400, color: 'red' },
    cold: { kind: 'cold', title: 'Engine cold', value: 54, unit: '°C', limit: 'OIL UNDER 70 °C - GO EASY', auto: 0, color: 'blue' },
    tyreHot: { kind: 'tyreHot', title: 'Tyre too hot', sub: 'FRONT LEFT', value: 104, unit: '°C', limit: 'LIMIT 95 °C', auto: 2000, left: 1400, color: 'yellow' },
    tyrePress: { kind: 'tyrePress', title: 'Tyre pressure high', sub: 'REAR RIGHT', value: '2.9', unit: 'bar', limit: 'LIMIT 2.6 bar', auto: 2000, left: 1400, color: 'yellow' },
};
Object.keys(A).forEach((k, i) => shot(Object.assign({ repeatS: 60 }, A[k]), 'overlay-' + (i + 1) + '-' + k + '.png'));
Object.keys(COLORS).forEach((c) => shot(Object.assign({ repeatS: 60 }, A.oil, { color: c }), 'overlay-color-' + c + '.png'));
console.log('overlay previews in ' + outDir);
