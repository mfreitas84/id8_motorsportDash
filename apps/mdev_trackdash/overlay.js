'use strict';
/**
 * overlay.js - the warning overlay drawn over the Dash (engine cold, tyres hot, tyre pressure high,
 * oil hot, coolant hot). DRAWING ONLY: which warning shows, when and for how long is alerts.js.
 *
 * Size: the G87's centre display is 14.9" at 2880 x 960 (~8 px/mm); the app's 1600 x 520 page is
 * scaled ~1.47x onto it, so 1 page px ~ 0.18 mm. The box is 1400 x 272 page px: 88 % of the page
 * width and ~5 cm high on the glass.
 *
 * Layout (as an ECUMaster dash's alarm): a darker title band with the warning's name; the symbol left,
 * the value big on the right; a footer with the limit and how it goes away. Background colour from
 * Settings (gray, blue, yellow, red, green); text black on yellow, white on the others.
 *
 * a = { kind: 'cold'|'tyreHot'|'tyrePress'|'oil'|'coolant', title, value (text), unit, sub (e.g. wheel),
 *       limit (text), auto (ms the overlay stays, 0 = until the condition clears), left (ms left of auto),
 *       repeatS, color: 'gray'|'blue'|'yellow'|'red'|'green' }
 */

const BOX_W = 1400, BOX_H = 272;
const COLORS = {
    gray: { bg: '#4b525b', band: '#2f343a', text: '#ffffff' },
    blue: { bg: '#1c69d4', band: '#114a9c', text: '#ffffff' },
    yellow: { bg: '#ffc21a', band: '#d99a00', text: '#000000' },
    red: { bg: '#d9001a', band: '#9c0013', text: '#ffffff' },
    green: { bg: '#1f9d55', band: '#14703b', text: '#ffffff' },
};
const alpha = (hex, a) => hex + ('0' + Math.round(a * 255).toString(16)).slice(-2);

/* ---------------- symbols, drawn in a box s x s at (x, y), colour c ---------------- */

function thermometer(cv, x, y, s, c, level) {
    const cx = x + s * 0.5, stemW = s * 0.16, top = y + s * 0.06, bulbY = y + s * 0.76, bulbR = s * 0.15;
    cv.roundRect(cx - stemW / 2, top, stemW, bulbY - top, stemW / 2, c);
    cv.roundRect(cx - stemW / 2 + s * 0.035, top + s * 0.035, stemW - s * 0.07, bulbY - top, stemW / 2, alpha(c === '#000000' ? '#ffffff' : '#000000', 0.35));
    const fillTop = top + (bulbY - top) * (1 - level);
    cv.roundRect(cx - stemW / 2 + s * 0.035, fillTop, stemW - s * 0.07, bulbY - fillTop, stemW / 4, c);
    cv.circle(cx, bulbY, bulbR, c);
    // scale marks on the right
    for (let i = 0; i < 3; i++) cv.line(cx + stemW / 2 + s * 0.04, top + s * (0.12 + i * 0.14), cx + stemW / 2 + s * 0.16, top + s * (0.12 + i * 0.14), s * 0.035, c);
}

/** Coolant: thermometer standing in waves (the car's own coolant symbol). */
function coolantIcon(cv, x, y, s, c) {
    thermometer(cv, x, y - s * 0.06, s, c, 0.75);
    for (let k = 0; k < 2; k++) {
        const wy = y + s * (0.9 + k * 0.1), pts = [];
        for (let i = 0; i <= 16; i++) pts.push([x + s * 0.08 + i * s * 0.84 / 16, wy + Math.sin(i / 16 * Math.PI * 4) * s * 0.025]);
        cv.polyline(pts, s * 0.035, c);
    }
}

/** Engine cold: thermometer low, with a snowflake. */
function coldIcon(cv, x, y, s, c) {
    thermometer(cv, x - s * 0.12, y, s, c, 0.2);
    const fx = x + s * 0.8, fy = y + s * 0.28, r = s * 0.17;
    for (let i = 0; i < 3; i++) {
        const a = i * Math.PI / 3;
        cv.line(fx - Math.cos(a) * r, fy - Math.sin(a) * r, fx + Math.cos(a) * r, fy + Math.sin(a) * r, s * 0.035, c);
    }
}

/** Oil: the oil can with a drop. */
function oilIcon(cv, x, y, s, c) {
    const by = y + s * 0.42, bh = s * 0.3;
    cv.fill([[x + s * 0.18, by], [x + s * 0.62, by], [x + s * 0.92, by - s * 0.1], [x + s * 0.92, by - s * 0.05], [x + s * 0.66, by + bh], [x + s * 0.18, by + bh]], c);
    cv.roundRect(x + s * 0.02, by + s * 0.02, s * 0.18, s * 0.1, s * 0.03, c);          // handle
    cv.roundRect(x + s * 0.34, by - s * 0.09, s * 0.12, s * 0.09, s * 0.02, c);         // cap
    cv.fill([[x + s * 0.9, by + s * 0.04], [x + s * 0.95, by + s * 0.16], [x + s * 0.85, by + s * 0.16]], c);   // drop
    cv.circle(x + s * 0.9, by + s * 0.17, s * 0.05, c);
}

/** TPMS horseshoe; inside: '!' (pressure) or a small thermometer (temperature). */
function tyreIcon(cv, x, y, s, c, inner) {
    const cx = x + s * 0.5, cy = y + s * 0.5, r = s * 0.42;
    cv.arc(cx, cy, r - s * 0.08, r, 40, 320, c);                         // open at the top, as the car's symbol
    for (let i = 0; i < 7; i++) {                                         // tread bumps around it
        const a = (60 + i * 40) * Math.PI / 180;
        cv.circle(cx + Math.sin(a) * r, cy - Math.cos(a) * r, s * 0.035, c);
    }
    cv.line(cx - r * 0.9, cy + r * 0.95, cx + r * 0.9, cy + r * 0.95, s * 0.05, c);        // the flat ground line
    if (inner === 'temp') thermometer(cv, cx - s * 0.2, cy - s * 0.26, s * 0.4, c, 0.85);
    else {
        cv.roundRect(cx - s * 0.035, cy - s * 0.22, s * 0.07, s * 0.27, s * 0.03, c);
        cv.circle(cx, cy + s * 0.14, s * 0.045, c);
    }
}

const ICONS = {
    cold: coldIcon, coolant: coolantIcon, oil: oilIcon,
    tyreHot: (cv, x, y, s, c) => tyreIcon(cv, x, y, s, c, 'temp'),
    tyrePress: (cv, x, y, s, c) => tyreIcon(cv, x, y, s, c, 'press'),
};

/**
 * Draw the overlay. cv: the page (1600 x 520, or wider: span from gauges), t: theme. Returns the box
 * rect; a tap anywhere on the screen closes it (alerts.js sets the target).
 */
function drawOverlay(cv, t, a, page) {
    const P = page || { x0: 0, x1: 1600, top: 46, bottom: 512 };
    const C = COLORS[a.color] || COLORS.red, fg = C.text;
    // dim the page behind, so the box reads as on top
    cv.fillRect(P.x0, P.top, P.x1 - P.x0, P.bottom - P.top, '#0000008c');
    const W = Math.min(BOX_W, (P.x1 - P.x0) - 40), x = Math.round((P.x0 + P.x1 - W) / 2);
    const y = Math.round((P.top + P.bottom - BOX_H) / 2), R = 18;
    cv.roundRect(x - 4, y - 4, W + 8, BOX_H + 8, R + 4, alpha('#000000', 0.5));             // edge
    cv.roundRect(x, y, W, BOX_H, R, C.bg);
    // title band
    const bandH = 62;
    cv.roundRect(x, y, W, bandH, R, C.band);
    cv.fillRect(x, y + bandH - R, W, R, C.band);
    cv.text(String(a.title || '').toUpperCase(), x + 30, y + 45, 40, fg, { font: 'bold', spacing: 2, literal: true });
    if (a.sub) cv.text(String(a.sub), x + W - 30, y + 45, 34, fg, { font: 'bold', align: 'right', literal: true });
    // symbol
    const iconS = 128, iy = y + bandH + 6;
    (ICONS[a.kind] || oilIcon)(cv, x + 40, iy, iconS, fg);
    // value, right aligned, unit after it
    const unitW = a.unit ? cv.textWidth(a.unit, 46, { font: 'bold' }) + 14 : 0;
    cv.text(String(a.value == null ? '--' : a.value), x + W - 36 - unitW, y + bandH + 142, 150, fg, { font: 'num', align: 'right', literal: true });
    if (a.unit) cv.text(a.unit, x + W - 36, y + bandH + 142, 46, fg, { font: 'bold', align: 'right', literal: true });
    // footer: a thin line, the limit left, how it goes away right
    const fy = y + BOX_H - 44;
    cv.fillRect(x + 24, fy - 18, W - 48, 2, alpha(fg, 0.45));
    if (a.limit) cv.text(String(a.limit), x + 30, fy + 14, 26, fg, { font: 'bold', spacing: 1, literal: true });
    const how = (a.auto ? 'CLOSES IN ' + Math.max(0, Math.ceil((a.left == null ? a.auto : a.left) / 1000)) + ' s' : 'TAP TO CLOSE') +
        '  -  AGAIN AFTER ' + (a.repeatS || 60) + ' s';
    cv.text(how, x + W - 30, fy + 14, 26, fg, { font: 'bold', spacing: 1, align: 'right', literal: true });
    // auto-closing: a bar along the bottom edge runs out
    if (a.auto) {
        const f = Math.max(0, Math.min(1, (a.left == null ? a.auto : a.left) / a.auto));
        cv.fillRect(x + R, y + BOX_H - 8, (W - 2 * R) * f, 5, alpha(fg, 0.8));
    }
    return { x, y, w: W, h: BOX_H };
}

module.exports = { drawOverlay, COLORS, BOX_W, BOX_H };
