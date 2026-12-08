'use strict';
/**
 * draw.js - the Performance pages (1600 x 520, drawn on the kit's canvas or its GPU recorder).
 *
 *   run(cv, t, m)       live speed and state | the five ranges | speed-over-time graph with the run's figures
 *   history(cv, t, m)   every run (kept until Clear history), the best of each range in green; tap a run = its detail
 *   summary(cv, t, m)   a run from History: its ranges (time, distance, slope) | drag distances (time, speed)
 *   rangeDetail(...)    one range of it: 10 km/h blocks (BLOCK, ABSOLUTE) | speed over time of that range
 */
const G = require('./kit/gauges');
const { RANGES, rangeKey, validOf, splits, dragTimes, traceOf, runStatus, maxAccelG } = require('./perf');

const GREEN = '#2ecc40';
const AMBER = '#ffb020';
const RED = '#ff4d4d';                 // an invalid time (downhill steeper than Settings "Valid run")
const YELLOW = '#ffd60a';
const FASTER = '#3d9bff';              // Compare: a block where the compared run is faster than this one (1.0.1, owner)              // a PARTIAL run: some ranges valid, some not (0.1.8)
/** A run's status (perf.js runStatus) as [text, colour]: VALID / PARTIAL / INVALID / SLOPE NOT CHECKED. */
function statusTag(r, limit, t) {
    const s = runStatus(r, limit);
    return s.status === 'valid' ? ['VALID', GREEN] : s.status === 'partial' ? ['PARTIAL: ' + s.valid + ' OF ' + s.total + ' VALID', YELLOW]
        : s.status === 'invalid' ? ['INVALID', RED] : ['SLOPE NOT CHECKED', t.dim];
}

function span(cv) {
    if (cv.span) return cv.span;
    const p = cv.place;
    if (p && p.full && p.scale > 0 && p.w >= 2400) {
        const x0 = Math.max(-400, Math.ceil(-p.ox / p.scale) + 16), x1 = Math.min(2000, Math.floor((p.w - p.ox) / p.scale) - 16);
        if (x1 - x0 > 1600) return { x0, x1 };
    }
    return { x0: 16, x1: 1584 };
}

const secs = (ms) => (typeof ms === 'number' ? (ms / 1000).toFixed(2) : '--');
const signed = (x, dec, unit) => (typeof x === 'number' ? (x > 0 ? '+' : x < 0 ? '-' : '') + Math.abs(x).toFixed(dec) + unit : '--');

/** "10 Hz  14 sat" (what the run / the speed comes from, without naming it). */
function gpsLine(hz, sats) {
    if (typeof hz !== 'number') return '';
    return (hz >= 2 ? Math.round(hz) : hz.toFixed(1)) + ' Hz' + (typeof sats === 'number' ? '   ' + sats + ' sat' : '');
}

/**
 * Run page. m = { kmh, phase ('wait' | 'ready' | 'run'), standingOk (stood: 0-xxx armed), live (meter.live()),
 *   shown (the run to show: last or picked in History), best (history.best()), hz, sats, demo, note,
 *   limit (the slope limit %, validOf) }
 */
/**
 * The kit's panel draws the M tricolour on every box; only each page's first keeps it (as Track Dash, owner):
 * the others get a plain top line in its place.
 */
function plain(cv, t, x, y) {
    x = Math.round(x); y = Math.round(y);
    cv.fillRect(x, y, 81, 6, t.bg);
    cv.fillRect(x, y, 81, 6, G.withAlpha('#b4bccc', 0.07));
    cv.fillRect(x, y + 2, 82, 1.5, G.withAlpha('#ffffff', 0.9));
}

function run(cv, t, m) {
    const top = G.TOP + 8, bottom = G.BOTTOM - 6, sp = span(cv), W = sp.x1 - sp.x0, gap = 16, H = bottom - top;
    const lw = 300, mw = 330, gx = sp.x0 + lw + mw + 2 * gap, gw = sp.x1 - gx;

    // left: the speed now and what the meter waits for
    const L = G.panel(cv, t, sp.x0, top, lw, H, 'Speed');
    cv.text(typeof m.kmh === 'number' ? String(Math.round(m.kmh)) : '--', L.x + 24, L.y + 170, 110, t.text, { font: 'num' });
    cv.text('km/h', L.x + 26, L.y + 206, 22, t.dim);
    const st = m.phase === 'run' ? ['RUNNING', AMBER] : m.phase === 'ready' ? ['READY', GREEN] : ['ROLLING', t.dim];
    cv.roundRect(L.x + 20, L.y + 236, L.w - 40, 48, 10, G.withAlpha(st[1], m.phase === 'wait' ? 0.12 : 0.28));
    cv.text(st[0], L.x + L.w / 2, L.y + 268, 24, m.phase === 'wait' ? t.text : st[1], { align: 'center', font: 'bold', spacing: 2 });
    const hint = m.phase === 'ready' ? 'Go: 0-100 armed' : m.phase === 'run' ? (m.live && m.live.standing ? 'From standstill' : 'Rolling') : 'Stop 1 s to arm 0-100';
    cv.text(hint, L.x + L.w / 2, L.y + 314, 19, t.dim, { align: 'center' });
    cv.text(gpsLine(m.hz, m.sats), L.x + L.w / 2, L.y + L.h - 18, 17, t.dim, { align: 'center', literal: true });

    // middle: the five ranges of the run shown (best of the history underneath)
    const M = G.panel(cv, t, sp.x0 + lw + gap, top, mw, H, m.shown ? 'Run ' + timeOf(m.shown.date) : 'Results');
    plain(cv, t, sp.x0 + lw + gap, top);
    const rh = (M.h - 56) / RANGES.length;
    RANGES.forEach((r, i) => {
        const k = rangeKey(r), y = M.y + 52 + i * rh, x = m.shown && m.shown.ranges[k];
        const b = m.best && m.best[k] && m.best[k].ranges[k];
        const ok = !x || validOf(x, m.limit), isBest = x && ok && b && x.ms <= b.ms;
        if (x && !ok) cv.roundRect(M.x + 10, y + 2, M.w - 20, rh - 6, 8, G.withAlpha(RED, 0.16));
        else if (isBest) cv.roundRect(M.x + 10, y + 2, M.w - 20, rh - 6, 8, G.withAlpha(GREEN, 0.22));
        else if (i % 2 === 0) cv.roundRect(M.x + 10, y + 2, M.w - 20, rh - 6, 8, G.withAlpha('#ffffff', 0.035));
        cv.text(k, M.x + 24, y + rh * 0.42, 20, t.dim, { font: 'bold', spacing: 1 });
        cv.text(x ? (x.m + ' m   ' + signed(x.slope, 1, ' %') + (ok ? '' : '   INVALID')) : (b ? 'best ' + secs(b.ms) + ' s' : ''), M.x + 24, y + rh * 0.42 + 24, 15, ok ? t.dim : RED, { literal: true });
        cv.text(x ? secs(x.ms) : '--', M.x + M.w - 54, y + rh * 0.62, 38, x ? (!ok ? RED : isBest ? GREEN : t.text) : t.dim, { font: 'num', align: 'right' });
        cv.text('s', M.x + M.w - 26, y + rh * 0.62, 18, t.dim, { align: 'right' });
    });

    // right: speed over time, the run's figures
    const R = G.panel(cv, t, gx, top, gw, H, m.live ? 'Live' : 'Speed / time');
    plain(cv, t, gx, top);
    const run = m.live ? null : m.shown;
    const figs = run ? [['RUN', secs(run.runMs) + ' s'], ['DISTANCE', (run.distM !== null ? Math.round(run.distM) : '--') + ' m'],
        ['HEIGHT', signed(run.heightM, 1, ' m')], ['SLOPE', signed(run.slope, 1, ' %')], ['PEAK', Math.round(run.peak) + ' km/h']] : [];
    const fy = R.y + R.h - 58, fw = (R.w - 40) / 5;
    figs.forEach((f, i) => {
        cv.text(f[0], R.x + 20 + i * fw, fy, 14, t.dim, { font: 'bold', spacing: 1.5 });
        cv.text(f[1], R.x + 20 + i * fw, fy + 36, 26, t.text, { font: 'num', literal: true });
    });
    // VALID / PARTIAL / INVALID from its ranges' slopes (top right of the graph panel)
    if (run) {
        const tag = statusTag(run, m.limit, t);
        const w = cv.textWidth(tag[0], 17, { font: 'bold' }) + tag[0].length + 32, x = R.x + R.w - w - 26;
        cv.roundRect(x, R.y + 14, w, 34, 8, G.withAlpha(tag[1], 0.22));
        cv.text(tag[0], x + w / 2, R.y + 37, 17, tag[1], { align: 'center', font: 'bold', spacing: 1, literal: true });
    }
    const area = { x: R.x + 70, y: R.y + 56, w: R.w - 96, h: R.h - 56 - (run ? 104 : 46) };
    const tr = m.live ? m.live.trace : run ? run.trace : null;
    graph(cv, t, area, tr, run);
    if (!tr) cv.text(m.note || 'No run yet: accelerate past 100 km/h, or from a stop', area.x + area.w / 2, area.y + area.h / 2, 22, t.dim, { align: 'center' });
}

const lim = (l) => (typeof l === 'number' && isFinite(l) ? l : -1);
const pad = (n) => String(n).padStart(2, '0');
/** Local time of an ISO date: "14:05", or with the date "02/12 14:05". */
const timeOf = (iso, withDate) => {
    const d = new Date(iso);
    if (!iso || isNaN(d)) return '';
    return (withDate ? pad(d.getDate()) + '/' + pad(d.getMonth() + 1) + ' ' : '') + pad(d.getHours()) + ':' + pad(d.getMinutes());
};

/** Speed (y) over time (x): grid at the range speeds, the trace, a dot where each range ended. */
function graph(cv, t, a, tr, run) {
    const faint = G.withAlpha(t.text, 0.12);
    const tMax = tr && tr.length ? Math.max(5000, tr[tr.length - 1][0]) : 30000;
    const vTop = Math.max(150, Math.ceil(((tr && tr.length ? Math.max.apply(null, tr.map((q) => q[1])) : 300) + 5) / 50) * 50);
    const X = (ms) => a.x + (ms / tMax) * a.w, Y = (v) => a.y + a.h - (v / vTop) * a.h;
    cv.line(a.x, a.y + a.h, a.x + a.w, a.y + a.h, 1.5, G.withAlpha(t.text, 0.35));
    cv.line(a.x, a.y, a.x, a.y + a.h, 1.5, G.withAlpha(t.text, 0.35));
    [100, 200, 250, 300].filter((v) => v <= vTop).forEach((v) => {
        cv.line(a.x, Y(v), a.x + a.w, Y(v), 1, faint);
        cv.text(String(v), a.x - 10, Y(v) + 6, 16, t.dim, { align: 'right', font: 'num' });
    });
    const step = tMax > 40000 ? 10000 : tMax > 16000 ? 5000 : tMax > 8000 ? 2000 : 1000;
    for (let s = step; s < tMax; s += step) {
        cv.line(X(s), a.y + a.h, X(s), a.y + a.h + 6, 1, G.withAlpha(t.text, 0.35));
        cv.text(String(s / 1000), X(s), a.y + a.h + 24, 15, t.dim, { align: 'center', font: 'num' });
    }
    cv.text('s', a.x + a.w, a.y + a.h + 24, 15, t.dim, { align: 'right' });
    if (!tr || tr.length < 2) return;
    const pts = tr.map((q) => [X(Math.max(0, q[0])), Y(q[1])]);
    if (cv.fillUnder) cv.fillUnder(pts, a.y + a.h, G.withAlpha(t.accent || '#1c69d4', 0.16));
    cv.polyline(pts, 3, t.accent || '#1c69d4');
    if (run) {
        // the end of each range timed (its upper speed), labelled with its time
        const done = {};
        RANGES.forEach((r) => {
            const x = run.ranges[rangeKey(r)];
            if (!x || done[r[1]]) return;
            const q = tr.find((p) => p[1] >= r[1]);
            if (!q) return;
            done[r[1]] = true;
            cv.circle(X(q[0]), Y(r[1]), 6, '#ffffff');
        });
    }
}

/**
 * History page. m = { runs (newest first), best, scroll (px), pickedId, limit }, act.pick(id), act.clear().
 * Invalid times (slope under the limit) red and never best; the SLOPE column green / red.
 * Sets m.maxScroll (px) for the page's scrolling.
 */
function history(cv, t, m, act) {
    const top = G.TOP + 8, bottom = G.BOTTOM - 6, sp = span(cv), W = sp.x1 - sp.x0;
    const P = G.panel(cv, t, sp.x0, top, W, bottom - top, 'Run history');
    G.button(cv, t, P.x + P.w - 250, P.y + 8, 230, 46, 'Clear history', act.clear, { color: t.crit, confirm: true, busy: !m.runs.length, key: 'clear' });
    cv.text(m.runs.length + ' run' + (m.runs.length === 1 ? '' : 's') + ', kept until cleared.  Valid: slope ' + signed(lim(m.limit), 1, ' %') + ' or more.  Tap a run for its summary.', P.x + P.w - 270, P.y + 38, 17, t.dim, { align: 'right' });
    const cols = [['DATE', 0, 'left'], ['DRIVER', 150, 'left']].concat(RANGES.map((r, i) => [rangeKey(r), 410 + i * 132, 'right']), [['PEAK', 1110, 'right'], ['SLOPE', 1220, 'right'], ['GPS', 1250, 'left']]);
    const sx = (W - 40) / 1430, cx = (o) => P.x + 20 + o * sx;
    const hy = P.y + 84;
    cols.forEach((c) => cv.text(c[0], cx(c[1]), hy, 15, t.dim, { font: 'bold', spacing: 1.5, align: c[2] }));
    const ROW = 46, y0 = P.y + 96, fit = Math.max(1, Math.floor((P.y + P.h - 8 - y0) / ROW));
    const first = Math.max(0, Math.min(Math.max(0, m.runs.length - fit), Math.floor((m.scroll || 0) / ROW)));
    m.maxScroll = Math.max(0, m.runs.length - fit) * ROW;
    if (!m.runs.length) cv.text('No runs yet', P.x + P.w / 2, P.y + P.h / 2 + 20, 30, t.dim, { align: 'center', font: 'bold' });
    const rw = P.w - 24 - (m.runs.length > fit ? 18 : 0);
    m.runs.slice(first, first + fit).forEach((r, j) => {
        const y = y0 + j * ROW, mid = y + ROW / 2 + 8;
        if (r.id === m.pickedId) cv.roundRect(P.x + 12, y + 3, rw, ROW - 6, 8, G.withAlpha(t.accent || '#1c69d4', 0.3));
        else if (j % 2) cv.roundRect(P.x + 12, y + 3, rw, ROW - 6, 8, G.withAlpha('#ffffff', 0.035));
        cv.text(timeOf(r.date, true), cx(0), mid, 21, t.text, { font: 'num', literal: true });
        cv.text(r.driver || '-', cx(150), mid, 21, t.text, { literal: true });
        RANGES.forEach((g, i) => {
            const k = rangeKey(g), x = r.ranges[k], best = m.best[k] === r, ok = !x || validOf(x, m.limit);
            if (best) cv.roundRect(cx(410 + i * 132) - 96, y + 7, 104, ROW - 14, 6, G.withAlpha(GREEN, 0.25));
            cv.text(x ? secs(x.ms) : '--', cx(410 + i * 132), mid, 24, x ? (!ok ? RED : best ? GREEN : t.text) : t.dim, { font: 'num', align: 'right' });
        });
        cv.text(String(Math.round(r.peak)), cx(1110), mid, 22, t.text, { font: 'num', align: 'right' });
        cv.text(signed(r.slope, 1, '%'), cx(1220), mid, 20, statusTag(r, m.limit, t)[1], { font: 'num', align: 'right' });
        cv.text(gpsLine(r.hz, r.sats), cx(1250), mid, 17, t.dim, { literal: true });
        if (cv.own && cv.target) cv.target(P.x + 12, y, rw, ROW, () => act.pick(r.id), 'run_' + r.id, 0);
    });
    if (m.runs.length > fit) {
        const bx = P.x + P.w - 22, bh0 = fit * ROW - 8, bh = Math.max(30, bh0 * fit / m.runs.length), by = y0 + (bh0 - bh) * (first / (m.runs.length - fit));
        cv.roundRect(bx, y0, 6, bh0, 3, G.withAlpha(t.text, 0.08));
        cv.roundRect(bx, by, 6, bh, 3, G.withAlpha(t.text, 0.45));
        if (cv.own) cv.scroll = { y: y0, bar: { x: bx - 4, y: y0, w: 14, h: bh0 } };
    }
}

/* ---------------- a run from History (0.1.8, owner) ---------------- */

/**
 * The run's header: panel with its date / driver, Back and a second button next to it (btn = { label, fn, key, busy }:
 * Graph / Distances on the summary, Compare / Reset on a range), the info line (+ VALID / PARTIAL / INVALID). Returns P.
 * (1.0.1, owner: no "Standing start" / "Rolling start" in it: it read as the page's title.)
 */
function runHeader(cv, t, r, m, title, act, btn, runTag, infoText) {
    const top = G.TOP + 8, bottom = G.BOTTOM - 6, sp = span(cv), W = sp.x1 - sp.x0;
    const P = G.panel(cv, t, sp.x0, top, W, bottom - top, title);
    G.button(cv, t, P.x + P.w - 190, P.y + 8, 170, 46, 'Back', act.back, { key: 'det_back' });
    if (btn) G.button(cv, t, P.x + P.w - 380, P.y + 8, 170, 46, btn.label, btn.fn, { key: btn.key, busy: !!btn.busy });
    const info = infoText !== undefined ? infoText : 'peak ' + Math.round(r.peak) + ' km/h    run ' + secs(r.runMs) + ' s    ' + (r.distM !== null ? Math.round(r.distM) + ' m' : '')
        + '    slope ' + signed(r.slope, 1, ' %') + '    ' + gpsLine(r.hz, r.sats) + (r.rollout ? '    1 ft rollout' : '');
    cv.text(info, P.x + 24, P.y + 86, 19, t.dim, { literal: true });
    // the run's status from its ranges (VALID all / PARTIAL some / INVALID none; each range has its own slope check)
    if (runTag) {
        const tag = statusTag(r, m.limit, t);
        cv.text(tag[0], P.x + 24 + cv.textWidth(info, 19, { literal: true }) + 24, P.y + 86, 17, tag[1], { font: 'bold', spacing: 1, literal: true });
    }
    return P;
}
const runTitle = (r) => 'Run ' + timeOf(r.date, true) + (r.driver ? '   ' + r.driver : '');

/**
 * Run summary: every range it timed (time, distance, slope; green = the history's best, red = invalid by slope; a tap
 * = that range's detail) | the drag distances it covered (standing starts: time and speed there, perf.js dragTimes).
 * The right box switches to the whole run's speed / time graph with Graph (the button then reads Distances).
 * m = { run, limit, best, graph }, act.back(), act.graph() (switch), act.range(key).
 */
function summary(cv, t, m, act) {
    const r = m.run, P = runHeader(cv, t, r, m, runTitle(r), act, { label: m.graph ? 'Distances' : 'Graph', fn: act.graph, key: 'det_graph' }, true);
    const y0 = P.y + 106, gap = 32, lw = Math.round((P.w - 48 - gap) * 0.54), rw = P.w - 48 - gap - lw;
    const lx = P.x + 24, rx = lx + lw + gap, yEnd = P.y + P.h - 10;

    // left: the ranges
    const keys = RANGES.map(rangeKey).filter((k) => r.ranges[k]);
    const lc = { name: lx + 14, time: lx + lw * 0.40, dist: lx + lw * 0.62, slope: lx + lw * 0.84, go: lx + lw - 16 };
    cv.text('RANGE  km/h', lc.name, y0 + 20, 14, t.dim, { font: 'bold', spacing: 1.5 });
    cv.text('TIME  s', lc.time, y0 + 20, 14, t.dim, { font: 'bold', spacing: 1.5, align: 'right' });
    cv.text('DISTANCE  m', lc.dist, y0 + 20, 14, t.dim, { font: 'bold', spacing: 1.5, align: 'right' });
    cv.text('SLOPE', lc.slope, y0 + 20, 14, t.dim, { font: 'bold', spacing: 1.5, align: 'right' });
    const rh = Math.min(62, (yEnd - y0 - 30 - 24) / Math.max(5, keys.length));
    keys.forEach((k, j) => {
        const x = r.ranges[k], y = y0 + 30 + j * rh, mid = y + rh / 2 + 10;
        const ok = validOf(x, m.limit), b = m.best && m.best[k] && m.best[k].ranges[k], isBest = ok && b && x.ms <= b.ms;
        cv.roundRect(lx, y + 3, lw, rh - 6, 8, !ok ? G.withAlpha(RED, 0.14) : isBest ? G.withAlpha(GREEN, 0.18) : G.withAlpha('#ffffff', 0.05));
        cv.text(k, lc.name, mid, 26, t.text, { font: 'num' });
        cv.text(secs(x.ms), lc.time, mid, 32, !ok ? RED : isBest ? GREEN : t.text, { font: 'num', align: 'right' });
        cv.text(typeof x.m === 'number' ? String(Math.round(x.m)) : '--', lc.dist, mid, 26, t.text, { font: 'num', align: 'right' });
        cv.text(signed(x.slope, 1, ' %'), lc.slope, mid, 20, typeof x.slope !== 'number' ? t.dim : ok ? t.text : RED, { font: 'num', align: 'right', literal: true });
        cv.text('>', lc.go, mid - 2, 26, t.dim, { align: 'right', font: 'bold' });
        if (cv.own && cv.target) cv.target(lx, y + 3, lw, rh - 6, () => act.range(k), 'range_' + k, 8);
    });
    if (!keys.length) cv.text('No range timed', lx + lw / 2, y0 + 120, 24, t.dim, { align: 'center', font: 'bold' });
    cv.text('Tap a range for its 10 km/h blocks and graph.', lx + 14, yEnd - 2, 15, t.dim);

    cv.roundRect(rx - gap / 2 - 1, y0, 2, yEnd - y0 - 8, 1, G.withAlpha('#ffffff', 0.08));
    // right: the whole run's speed / time graph (Graph), else the drag distances (Distances switches back)
    if (m.graph) {
        cv.text('SPEED / TIME  0 - ' + Math.round(r.peak) + ' km/h', rx + 14, y0 + 20, 14, t.dim, { font: 'bold', spacing: 1.5, literal: true });
        graph(cv, t, { x: rx + 56, y: y0 + 36, w: rw - 72, h: yEnd - y0 - 72 }, r.trace, r);
        return;
    }
    const dc = { name: rx + 14, time: rx + rw * 0.62, kmh: rx + rw - 14 };
    cv.text('DISTANCE', dc.name, y0 + 20, 14, t.dim, { font: 'bold', spacing: 1.5 });
    cv.text('TIME  s', dc.time, y0 + 20, 14, t.dim, { font: 'bold', spacing: 1.5, align: 'right' });
    cv.text('SPEED  km/h', dc.kmh, y0 + 20, 14, t.dim, { font: 'bold', spacing: 1.5, align: 'right' });
    const dr = dragTimes(r), dh = Math.min(44, (yEnd - y0 - 30) / 8);
    dr.forEach((x, j) => {
        const y = y0 + 30 + j * dh, mid = y + dh / 2 + 8;
        if (j % 2 === 0) cv.roundRect(rx, y + 2, rw, dh - 4, 6, G.withAlpha('#ffffff', 0.04));
        cv.text(x.name, dc.name, mid, 20, t.text, { font: 'bold' });
        cv.text(secs(x.ms), dc.time, mid, 24, t.text, { font: 'num', align: 'right' });
        cv.text(x.kmh.toFixed(1), dc.kmh, mid, 22, t.text, { font: 'num', align: 'right' });
    });
    if (!dr.length) cv.text(r.standing ? 'Under 60 ft' : 'Drag distances need a standing start', rx + rw / 2, y0 + 120, 20, t.dim, { align: 'center' });
    else if (r.rollout) cv.text('From the end of the 1 ft rollout, as a drag strip times it.', rx + 14, yEnd - 2, 15, t.dim);
}

/** Compare: the compared run's block o is faster than this run's q (by 5 ms or more: what the 0.01 s columns can show). */
const fasterBlock = (o, q) => !!(o && q && q.ms - o.ms >= 5);

/** A time difference in s with its sign ("+0.17", "-0.05"; under 5 ms "0.00"). */
const diffS = (d) => (Math.abs(d) < 5 ? '0.00' : (d > 0 ? '+' : '-') + (Math.abs(d) / 1000).toFixed(2));

/** Other History runs that timed range k (not run r), fastest first: what Compare offers. */
function compareList(runs, r, k) {
    return (runs || []).filter((q) => q && q.id !== r.id && q.ranges && q.ranges[k]).sort((a, b) => a.ranges[k].ms - b.ranges[k].ms);
}

/**
 * One range of a run: its 10 km/h blocks (BLOCK = the block's time, ABSOLUTE = from the range's start; perf.js splits)
 * with a bar per block (share of the slowest) | speed over time of that range only, a dot per block's end.
 * Compare (1.0.1, owner): the button next to Back lists the other History runs that timed this range (m.picking); one
 * picked (m.cmp) goes on the graph in amber and beside each BLOCK / ABSOLUTE time; the button then reads Reset.
 * m = { run, key, limit, best, runs, picking, cmp, scroll }, act.back() (to the summary), act.compare() (Compare / Reset),
 * act.cmp(id). Sets m.maxScroll (px) while picking.
 */
function rangeDetail(cv, t, m, act) {
    const r = m.run, k = m.key, x = r.ranges[k], rg = RANGES.find((q) => rangeKey(q) === k);
    const others = compareList(m.runs, r, k), cmp = m.cmp && m.cmp.ranges && m.cmp.ranges[k] ? m.cmp : null;
    const btn = { label: cmp || m.picking ? 'Reset' : 'Compare', fn: act.compare || (() => {}), key: 'det_compare', busy: !others.length && !cmp && !m.picking };
    // the range's own line below has its time, distance, slope and status: the header keeps the GPS and the range's
    // highest acceleration only (owner, 1.0.3; the whole run's peak / time / distance / slope were confusing here)
    const ag = rg ? maxAccelG(r, rg[0], rg[1]) : null;
    const P = runHeader(cv, t, r, m, k + ' km/h      ' + runTitle(r), act, btn, false,
        [gpsLine(r.hz, r.sats), ag !== null ? 'max accel ' + ag.toFixed(2) + ' g' : ''].filter(Boolean).join('    '));
    if (!x || !rg) return;
    const y0 = P.y + 104, yEnd = P.y + P.h - 6;
    if (m.picking) return comparePicker(cv, t, m, act, P, others, x, y0, yEnd);
    const S = splits(r, 10, rg), rows = S.rows;
    const ok = validOf(x, m.limit), b = m.best && m.best[k] && m.best[k].ranges[k], isBest = ok && b && x.ms <= b.ms;
    const C = cmp ? splits(cmp, 10, rg) : null, cx0 = cmp ? cmp.ranges[k] : null;
    const crow = {};
    if (C) C.rows.forEach((q) => { crow[q.v0] = q; });
    // left: the range's figures, then its blocks
    const lw = 560, lx = P.x + 24;
    cv.text(secs(x.ms), lx + 14, y0 + 50, 52, !ok ? RED : isBest ? GREEN : t.text, { font: 'num' });
    const tw = cv.textWidth(secs(x.ms), 52, { font: 'num' });
    cv.text('s', lx + 22 + tw, y0 + 50, 22, t.dim);
    const chk = typeof x.slope !== 'number' ? '    SLOPE NOT CHECKED' : ok ? '    VALID' : '    INVALID';
    cv.text((typeof x.m === 'number' ? Math.round(x.m) + ' m' : '') + '    slope ' + signed(x.slope, 1, ' %') + chk + (isBest ? '    BEST' : ''),
        lx + 60 + tw, y0 + 46, 20, !ok ? RED : typeof x.slope === 'number' ? GREEN : t.dim, { literal: true });
    const ty = y0 + 70, BLUE = t.accent || '#1c69d4';
    // compared: each time column has this run's value and the other run's (amber) beside it; the bars go half height
    const cx = cmp ? { speed: lx + 14, split: lx + lw * 0.53, splitC: lx + lw * 0.67, total: lx + lw * 0.86, totalC: lx + lw - 6 }
        : { speed: lx + 14, split: lx + lw * 0.62, total: lx + lw - 14 };
    cv.text('KM/H', cx.speed, ty + 20, 14, t.dim, { font: 'bold', spacing: 1.5 });
    cv.text('BLOCK  s', cmp ? cx.splitC : cx.split, ty + 20, 14, t.dim, { font: 'bold', spacing: 1.5, align: 'right' });
    cv.text('ABSOLUTE  s', cmp ? cx.totalC : cx.total, ty + 20, 14, t.dim, { font: 'bold', spacing: 1.5, align: 'right' });
    const rh = (yEnd - ty - 30) / 10, all = rows.map((q) => q.ms).concat(C ? C.rows.map((q) => q.ms) : []);
    const slow = all.length ? Math.max.apply(null, all) : 1;
    rows.forEach((q, j) => {
        const y = ty + 30 + j * rh, mid = y + rh / 2 + 7, o = crow[q.v0];
        if (j % 2 === 0) cv.roundRect(lx, y + 2, lw, rh - 4, 6, G.withAlpha('#ffffff', 0.035));
        cv.text(q.v0 + '-' + q.v1, cx.speed, mid, 19, t.text, { font: 'num' });
        const bx0 = lx + (cmp ? lw * 0.21 : lw * 0.26), bx1 = (cmp ? cx.split - 60 : cx.split - 66), full = bx1 - bx0;
        if (cmp) {
            cv.roundRect(bx0, mid - 15, Math.max(4, full * (q.ms / slow)), 5, 2.5, G.withAlpha(BLUE, 0.85));
            const fast = o && fasterBlock(o, q);                 // the compared run faster here: its block in blue
            if (o) cv.roundRect(bx0, mid - 8, Math.max(4, full * (o.ms / slow)), 5, 2.5, G.withAlpha(fast ? FASTER : AMBER, 0.9));
            cv.text(secs(q.ms), cx.split, mid, 20, t.text, { font: 'num', align: 'right' });
            cv.text(o ? secs(o.ms) : '--', cx.splitC, mid, 20, o ? (fast ? FASTER : AMBER) : t.dim, { font: o && fast ? 'bold' : 'num', align: 'right' });
            cv.text(secs(q.totalMs), cx.total, mid, 20, j === rows.length - 1 ? (!ok ? RED : isBest ? GREEN : t.text) : t.text, { font: 'num', align: 'right' });
            // ABSOLUTE blue too where the compared run is ahead at that speed (its time from the range's start lower)
            const ahead = o && q.totalMs - o.totalMs >= 5;
            cv.text(o ? secs(o.totalMs) : '--', cx.totalC, mid, 20, o ? (ahead ? FASTER : AMBER) : t.dim, { font: ahead ? 'bold' : 'num', align: 'right' });
            return;
        }
        cv.roundRect(bx0, mid - 13, full, 9, 4.5, G.withAlpha('#ffffff', 0.05));
        cv.roundRect(bx0, mid - 13, Math.max(4, full * (q.ms / slow)), 9, 4.5, G.withAlpha(BLUE, 0.75));
        cv.text(secs(q.ms), cx.split, mid, 21, t.text, { font: 'num', align: 'right' });
        cv.text(secs(q.totalMs), cx.total, mid, 21, j === rows.length - 1 ? (!ok ? RED : isBest ? GREEN : t.text) : t.text, { font: 'num', align: 'right' });
    });
    // right: speed over time, this range only (+ the compared run, amber, with a legend over the graph)
    const gx = lx + lw + 40, gw = P.x + P.w - 30 - gx;
    let gy = y0 + 10;
    if (cmp) {
        // the legend: this run, then the compared one in yellow with its range's distance, slope and status (1.0.1, owner)
        const d = cx0.ms - x.ms, okC = validOf(cx0, m.limit), lo = { literal: true };
        cv.roundRect(gx + 50, y0 + 4, 22, 6, 3, BLUE);
        cv.text('This run  ' + secs(x.ms) + ' s', gx + 80, y0 + 12, 17, t.text, lo);
        if (rows.some((q) => crow[q.v0] && (fasterBlock(crow[q.v0], q) || q.totalMs - crow[q.v0].totalMs >= 5))) {
            const hx = gx + 80 + cv.textWidth('This run  ' + secs(x.ms) + ' s', 17, lo) + 40;
            cv.roundRect(hx, y0 + 4, 22, 6, 3, FASTER);
            cv.text('compared run faster', hx + 30, y0 + 12, 17, FASTER, lo);
        }
        cv.roundRect(gx + 50, y0 + 30, 22, 6, 3, AMBER);
        const head = runTitle(cmp) + '   ' + secs(cx0.ms) + ' s  (' + diffS(d) + ')   '
            + (typeof cx0.m === 'number' ? Math.round(cx0.m) + ' m   ' : '') + 'slope ' + signed(cx0.slope, 1, ' %') + '   ';
        cv.text(head, gx + 80, y0 + 38, 17, YELLOW, lo);
        const st = typeof cx0.slope !== 'number' ? 'SLOPE NOT CHECKED' : okC ? 'VALID' : 'INVALID';
        cv.text(st, gx + 80 + cv.textWidth(head, 17, lo), y0 + 38, 17, okC ? YELLOW : RED, { literal: true, font: 'bold' });
        gy += 52;
    }
    const area = { x: gx + 50, y: gy, w: gw - 50, h: yEnd - gy - 40 };
    const faster = {};
    rows.forEach((q) => { if (fasterBlock(crow[q.v0], q)) faster[q.v0] = true; });
    rangeGraph(cv, t, area, r, S, rg, cmp ? { run: cmp, S: C, faster } : null);
}

/** Compare: the other History runs with this range (fastest first, scrolls), a tap = compare with it. */
function comparePicker(cv, t, m, act, P, others, x, y0, yEnd) {
    const lx = P.x + 24, w = P.w - 48;
    cv.text('Compare with another run of ' + m.key + ' km/h  (fastest first).  Reset goes back.', lx + 14, y0 + 14, 18, t.dim, { literal: true });
    const c = { date: lx + 14, driver: lx + 260, time: lx + 640, diff: lx + 800, slope: lx + 960, gps: lx + 1000 };
    const hy = y0 + 46;
    cv.text('DATE', c.date, hy, 14, t.dim, { font: 'bold', spacing: 1.5 });
    cv.text('DRIVER', c.driver, hy, 14, t.dim, { font: 'bold', spacing: 1.5 });
    cv.text('TIME  s', c.time, hy, 14, t.dim, { font: 'bold', spacing: 1.5, align: 'right' });
    cv.text('VS THIS', c.diff, hy, 14, t.dim, { font: 'bold', spacing: 1.5, align: 'right' });
    cv.text('SLOPE', c.slope, hy, 14, t.dim, { font: 'bold', spacing: 1.5, align: 'right' });
    const ROW = 46, ly = hy + 10, fit = Math.max(1, Math.floor((yEnd - ly) / ROW));
    const first = Math.max(0, Math.min(Math.max(0, others.length - fit), Math.floor((m.scroll || 0) / ROW)));
    m.maxScroll = Math.max(0, others.length - fit) * ROW;
    const rw = w - (others.length > fit ? 18 : 0);
    others.slice(first, first + fit).forEach((q, j) => {
        const y = ly + j * ROW, mid = y + ROW / 2 + 8, qx = q.ranges[m.key], ok = validOf(qx, m.limit), d = qx.ms - x.ms;
        cv.roundRect(lx, y + 3, rw, ROW - 6, 8, G.withAlpha('#ffffff', (first + j) % 2 ? 0.035 : 0.06));
        cv.text(timeOf(q.date, true), c.date, mid, 21, t.text, { font: 'num', literal: true });
        cv.text(q.driver || '-', c.driver, mid, 21, t.text, { literal: true });
        cv.text(secs(qx.ms), c.time, mid, 24, ok ? t.text : RED, { font: 'num', align: 'right' });
        cv.text(diffS(d), c.diff, mid, 21, d <= -5 ? GREEN : d >= 5 ? RED : t.dim, { font: 'num', align: 'right' });
        cv.text(signed(qx.slope, 1, ' %'), c.slope, mid, 19, typeof qx.slope !== 'number' ? t.dim : ok ? t.text : RED, { font: 'num', align: 'right', literal: true });
        cv.text(gpsLine(q.hz, q.sats), c.gps, mid, 17, t.dim, { literal: true });
        cv.text('>', lx + rw - 16, mid - 2, 26, t.dim, { align: 'right', font: 'bold' });
        if (cv.own && cv.target) cv.target(lx, y + 3, rw, ROW - 6, () => act.cmp(q.id), 'cmp_' + q.id, 8);
    });
    if (others.length > fit) {
        const bx = lx + w - 8, bh0 = fit * ROW - 8, bh = Math.max(30, bh0 * fit / others.length), by = ly + (bh0 - bh) * (first / (others.length - fit));
        cv.roundRect(bx, ly, 6, bh0, 3, G.withAlpha(t.text, 0.08));
        cv.roundRect(bx, by, 6, bh, 3, G.withAlpha(t.text, 0.45));
        if (cv.own) cv.scroll = { y: ly, bar: { x: bx - 4, y: ly, w: 14, h: bh0 } };
    }
}

/** Speed (y, v0 - 5 .. v1 + 5 km/h) over time (x, from the range's start) for one range; a dot at each block's end. */
function rangeGraph(cv, t, a, r, S, rg, cmp) {
    if (S.startT === null || !S.rows.length) return;
    const okC = cmp && cmp.S && cmp.S.startT !== null && cmp.S.rows.length;
    const cEnd = okC ? cmp.S.rows[cmp.S.rows.length - 1].t - cmp.S.startT : 0;
    const t0 = S.startT, tEnd = S.rows[S.rows.length - 1].t, span = Math.max(500, tEnd - t0, cEnd);
    const tMax = span * 1.04, vLo = Math.max(0, rg[0] - 5), vHi = rg[1] + 5;
    const X = (ms) => a.x + (ms / tMax) * a.w, Y = (v) => a.y + a.h - ((v - vLo) / (vHi - vLo)) * a.h;
    const faint = G.withAlpha(t.text, 0.12), axis = G.withAlpha(t.text, 0.35);
    cv.line(a.x, a.y + a.h, a.x + a.w, a.y + a.h, 1.5, axis);
    cv.line(a.x, a.y, a.x, a.y + a.h, 1.5, axis);
    const vStep = rg[1] - rg[0] > 60 ? 20 : 10;
    for (let v = rg[0]; v <= rg[1]; v += vStep) {
        cv.line(a.x, Y(v), a.x + a.w, Y(v), 1, faint);
        cv.text(String(v), a.x - 10, Y(v) + 6, 16, t.dim, { align: 'right', font: 'num' });
    }
    const step = tMax > 16000 ? 5000 : tMax > 8000 ? 2000 : tMax > 3000 ? 1000 : 500;
    for (let s = step; s < tMax; s += step) {
        cv.line(X(s), a.y + a.h, X(s), a.y + a.h + 6, 1, axis);
        cv.text(String(s / 1000), X(s), a.y + a.h + 24, 15, t.dim, { align: 'center', font: 'num' });
    }
    cv.text('s', a.x + a.w, a.y + a.h + 24, 15, t.dim, { align: 'right' });
    const pts = [];
    traceOf(r).forEach((q) => { if (q.t >= t0 && q.t <= tEnd) pts.push([X(q.t - t0), Y(Math.max(vLo, Math.min(vHi, q.kmh)))]); });
    pts.unshift([X(0), Y(rg[0])]); pts.push([X(tEnd - t0), Y(rg[1])]);
    if (cv.fillUnder) cv.fillUnder(pts, a.y + a.h, G.withAlpha(t.accent || '#1c69d4', 0.16));
    cv.polyline(pts, 3, t.accent || '#1c69d4');
    S.rows.forEach((q) => cv.circle(X(q.t - t0), Y(q.v1), 4, '#ffffff'));
    // the compared run (1.0.1): its own range start at 0 too, amber, no fill
    if (okC) {
        // block by block: blue where the compared run is faster than this one in that block (cmp.faster[v0]), else amber
        const c0 = cmp.S.startT, tr = traceOf(cmp.run), V = (v) => Y(Math.max(vLo, Math.min(vHi, v)));
        let from = c0;
        cmp.S.rows.forEach((q) => {
            const seg = [[X(from - c0), V(q.v0)]];
            tr.forEach((p) => { if (p.t > from && p.t < q.t) seg.push([X(p.t - c0), V(p.kmh)]); });
            seg.push([X(q.t - c0), V(q.v1)]);
            cv.polyline(seg, cmp.faster && cmp.faster[q.v0] ? 4 : 3, cmp.faster && cmp.faster[q.v0] ? FASTER : AMBER);
            from = q.t;
        });
        cmp.S.rows.forEach((q) => cv.circle(X(q.t - c0), Y(q.v1), 3.5, cmp.faster && cmp.faster[q.v0] ? FASTER : AMBER));
    }
}

/**
 * No USB GPS (0.1.2): the pages under the header grayed out. why = [what, what to do] once the popup is closed
 * (a line in the middle says what the app waits for), null while the popup shows.
 */
function gray(cv, t, why) {
    const y0 = G.TOP + 2, h = cv.h - y0;
    cv.fillRect(0, y0, cv.w, h, G.withAlpha(t.bg || '#000000', 0.78));
    if (!why) return;
    const cx = cv.w / 2, cy = y0 + h / 2;
    cv.roundRect(cx - 430, cy - 62, 860, 124, 14, G.withAlpha('#000000', 0.7));
    cv.text('WAITING FOR THE USB GPS', cx, cy - 14, 28, t.text, { align: 'center', font: 'bold', spacing: 2 });
    cv.text(why[0] + '  ' + why[1], cx, cy + 30, 19, t.dim, { align: 'center', literal: true });
}

/** The popup: why the app is locked, what to do, Close (the pages then stay grayed until the GPS is detected). */
function noGps(cv, t, why, close) {
    const w = 1000, h = 300, x = (cv.w - w) / 2, y = G.TOP + (cv.h - G.TOP - h) / 2;
    cv.roundRect(x, y, w, h, 18, '#1b1e24');
    cv.strokeRoundRect(x, y, w, h, 18, 2, RED);
    cv.text('USB GPS NOT DETECTED', x + 40, y + 62, 34, RED, { font: 'bold', spacing: 2 });
    cv.text(why[0], x + 40, y + 116, 24, t.text, { literal: true });
    cv.text(why[1], x + 40, y + 152, 22, t.dim, { literal: true });
    cv.text('Performance times runs with the USB GPS only (10 Hz, exact times). It starts by itself once the GPS is detected.',
        x + 40, y + 196, 17, t.dim, { literal: true });
    // (the Close button only where the kit draws the screen's buttons; else the car's button bar: any press closes it)
    if (cv.own) G.button(cv, t, x + w - 220, y + h - 76, 180, 52, 'Close', close, { key: 'close_nogps' });
    else cv.text('Press any button to close', x + w - 40, y + h - 42, 20, t.text, { align: 'right', font: 'bold' });
}

function toast(cv, t, msg) {
    if (!msg) return;
    const w = Math.min(1200, cv.textWidth(msg, 26) + 60), x = (1600 - w) / 2, y = G.BOTTOM - 70;
    cv.roundRect(x, y, w, 52, 10, G.withAlpha('#000000', 0.85));
    cv.strokeRoundRect(x, y, w, 52, 10, 1.5, t.accent);
    cv.text(msg, 800, y + 35, 26, t.text, { align: 'center', literal: true });
}

module.exports = { run, history, summary, rangeDetail, compareList, fasterBlock, graph, toast, gray, noGps, span, gpsLine, timeOf };
