'use strict';
/**
 * draw.js - the two pages, drawn on the kit's 1600 x 520 page canvas (content between G.TOP and
 * G.BOTTOM). main.js gathers everything into one model `m` per frame and calls these.
 *
 * Buttons: G.button() draws AND makes the button tappable where the kit runs the screen (the Store's
 * mgu-render with touch routing). Without it the HMI's own bar buttons do the same jobs (app.json).
 */
const G = require('./kit/gauges');
const geo = require('./geo');
const { lapText, deltaText } = require('./laps');
const { clipPolyline, MAX_Z } = require('./zoom');
const view3d = require('./view3d');
const elevMod = require('./elev');

const GREEN = '#2ecc40', RED = '#ff3b30';

// what the map says while there is no position (inputs.gpsState)
const GPS_TEXT = {
    none: ['No GPS on this unit', 'the GPSData service is missing'],
    nodata: ['Waiting for GPS', 'no fix yet'],
    nofix: ['No GPS fix', "the car's GPS sees no satellites (roof, tunnel)"],
    nofields: ["The car's GPS record has no position", 'heading and speed only: the map needs another source'],
    calibrating: ['GPS: learning its units', 'drive a few hundred metres'],
};
const MAX_TRAIL_SEG = 600;
const AMBER_TXT = '#ffb020';              // the map corner's "no fix" (0.1.42)
const SPLIT_COL = '#b48cff';              // the track's own sector splits (1.0.15 Analysis page; 1.0.16 on the maps)

/* ---------------- the map ---------------- */

/** Fit local points into rect r (north up): returns a function local [x, y] -> screen [x, y]. */
function fitter(pts, r, pad) {
    const b = geo.bbox(pts);
    const w = Math.max(1, b.x1 - b.x0), h = Math.max(1, b.y1 - b.y0);
    const s = Math.min((r.w - 2 * pad) / w, (r.h - 2 * pad) / h);
    const cx = r.x + r.w / 2, cy = r.y + r.h / 2, mx = (b.x0 + b.x1) / 2, my = (b.y0 + b.y1) / 2;
    return (p) => [cx + (p[0] - mx) * s, cy - (p[1] - my) * s];
}

const planes = new Map();          // track id -> { pl, xy: local line }
function trackPlane(track) {
    let c = planes.get(track.id);
    if (!c || c.n !== track.line.length) {
        const pl = geo.plane(track.line[0]);
        c = { pl, xy: track.line.map((p) => pl.xy(p)), n: track.line.length };
        planes.set(track.id, c);
    }
    return c;
}

/**
 * A track's own sector splits (track.sectors, [[lat, lon]], set on the Analysis page) as short lines across its line
 * (1.0.16, owner): xy = the line in local m (pl = its plane), toScreen = local -> screen. Each split at the line's
 * nearest point (> 40 m off = not on this line: none), across the line's direction there. -> [[a, b]] screen segments.
 */
function splitSegs(track, xy, pl, toScreen, half) {
    const sp = track && Array.isArray(track.sectors) ? track.sectors : [];
    if (!sp.length || !xy || xy.length < 3) return [];
    const out = [];
    sp.forEach((ll) => {
        if (!ll || typeof ll[0] !== 'number' || typeof ll[1] !== 'number') return;
        const q = pl.xy(ll);
        let bi = -1, bd = Infinity;
        for (let i = 0; i < xy.length; i++) { const d = Math.hypot(xy[i][0] - q[0], xy[i][1] - q[1]); if (d < bd) { bd = d; bi = i; } }
        if (bi < 0 || bd > 40) return;
        const a = toScreen(xy[Math.max(0, bi - 2)]), b = toScreen(xy[Math.min(xy.length - 1, bi + 2)]), c = toScreen(xy[bi]);
        const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1, nx = -dy / L * half, ny = dx / L * half;
        out.push([[c[0] - nx, c[1] - ny], [c[0] + nx, c[1] + ny]]);
    });
    return out;
}

function drawMap(cv, t, r, m) {
    const box = G.panel(cv, t, r.x, r.y, r.w, r.h, m.mapTitle);
    // the GPS's fix rate and satellites, top right (owner, 0.1.39 / 0.1.40): the source in use, USB GPS or the car's
    // (the car's satellites come from its NMEA: Settings "GPS test" on)
    // the Dash's 2D / 3D button (1.0.13, owner) on a saved track's line; the GPS text moves left of it
    const has3d = !m.clean && m.act3d && m.track && m.track.line && m.track.line.length > 2;
    const tx = box.x + box.w - 14 - (has3d ? 116 : 0);
    if (m.gpsNoFix) cv.text('no fix', tx, box.y + 30, 20, AMBER_TXT, { align: 'right', literal: true });
    else if (typeof m.gpsHz === 'number') {
        const hz = m.gpsHz >= 2 ? Math.round(m.gpsHz) : Math.round(m.gpsHz * 10) / 10;
        cv.text(hz + ' Hz' + (typeof m.gpsSats === 'number' ? '  ' + m.gpsSats + ' sat' : ''), tx, box.y + 30, 20, t.dim, { align: 'right', literal: true });
    }
    const area = { x: box.x + 14, y: box.y + 44, w: box.w - 28, h: box.h - 58 };
    // REC LOG at the bottom of the map box (0.1.48, owner: out of the header, under the track)
    if (m.logBtns) { area.h -= LOG_BTN_H + 10; logButtons(cv, t, { x: area.x, y: area.y + area.h + 10, w: area.w, h: LOG_BTN_H }, m.logBtns); }
    // a timed track (laps.js): the running lap and the previous one under the map (owner: that is enough on the Dash)
    if (m.lap) { area.h -= LAP_STRIP_H + 8; lapStrip(cv, t, { x: area.x, y: area.y + area.h + 8, w: area.w, h: LAP_STRIP_H }, m.lap); }
    const dot = m.pos;
    if (has3d) G.button(cv, t, r.x + r.w - 116, r.y + 8, 100, 42, m.dash3d ? '2D' : '3D', m.act3d, { key: 'dash_3d' });
    if (has3d && m.dash3d && m.elevOf) {
        // 3D (1.0.13, owner): a fixed view (no drag while driving), the car's dot on the ribbon at its height
        const E = m.elevOf(m.track);
        if (E.ref) {
            const prof = E.prof, h = prof ? prof.h : null;
            let colours;
            if (h) { const rng = Math.max(0.5, prof.hi - prof.lo); colours = h.map((x) => ramp((x - prof.lo) / rng)); } else colours = E.ref.bins.map(() => '#e8ecf2');
            view3d.render(cv, t, area, { bins: E.ref.bins, h, closed: E.ref.closed, colours, yaw: view3d.YAW0, pitch: view3d.PITCH0,
                sf: E.sfBin, dot: dot ? E.dotBin(dot) : null, splits: E.splitBins, split: SPLIT_COL, accent: t.accent, text: '#e8ecf2', bg: t.bg });
            if (!h) cv.text('No heights yet', area.x + 6, area.y + area.h - 6, 18, t.dim);
            return;
        }
    }
    if (m.track && m.track.line && m.track.line.length > 2) {
        // a saved track: its line as a cached layer, the car as a dot
        const c = trackPlane(m.track);
        const map = fitter(c.xy, area, 18);
        const sf = m.track.start_finish ? m.track.start_finish.a.join(',') : '';      // a moved start / finish redraws
        const stage = m.track.type === 'stage';                                        // open road: not closed, 2 gates
        const splits = Array.isArray(m.track.sectors) && m.track.sectors.length ? m.track.sectors : null;    // Tracks page (1.0.16), Dash (1.0.17)
        const key = ['trk', m.track.id, c.n, sf, area.w, area.h, t.name, splits ? JSON.stringify(splits) : ''].join('|');
        const L = G.layer(key, area.w, area.h, (lc) => {
            const loc = (p) => { const s = map(p); return [s[0] - area.x, s[1] - area.y]; };
            const pts = c.xy.map(loc); if (!stage) pts.push(pts[0]);
            lc.polyline(pts, 9, G.withAlpha(t.text, 0.18));
            lc.polyline(pts, 3, G.withAlpha(t.text, 0.75));
            const gate = (g, col) => { const a = loc(c.pl.xy(g.a)), b = loc(c.pl.xy(g.b)); lc.line(a[0], a[1], b[0], b[1], 5, col); };
            if (stage) { if (m.track.start) gate(m.track.start, GREEN); if (m.track.finish) gate(m.track.finish, RED); }
            else if (m.track.start_finish) gate(m.track.start_finish, t.accent);
            if (splits) splitSegs(m.track, c.xy, c.pl, loc, 13).forEach((g) => { lc.line(g[0][0], g[0][1], g[1][0], g[1][1], 9, t.bg); lc.line(g[0][0], g[0][1], g[1][0], g[1][1], 5, SPLIT_COL); });
        }, cv.textScale);
        cv.blit(L, area.x, area.y);
        if (dot) carDot(cv, t, map(c.pl.xy(dot)));
        return;
    }
    const trail = m.trail.points();
    if (trail.length > 1 && m.trail.pl) {
        // no saved line here: the live trail
        const map = fitter(trail, area, 18);
        const every = Math.max(1, Math.ceil(trail.length / MAX_TRAIL_SEG));
        const pts = [];
        for (let i = 0; i < trail.length; i += every) pts.push(map(trail[i]));
        pts.push(map(trail[trail.length - 1]));
        cv.polyline(pts, 3, G.withAlpha(t.accent, 0.8));
        const s = map(trail[0]);
        cv.circle(s[0], s[1], 6, t.dim);
        if (dot) carDot(cv, t, map(m.trail.pl.xy(dot)));
        cv.text('Live trail ' + (m.trail.lengthM() / 1000).toFixed(2) + ' km', area.x + 6, area.y + area.h - 6, 22, t.dim);
        return;
    }
    // the Tracks page (1.0.9, owner): the line only, no GPS status
    if (m.clean) { cv.text('No track line yet', area.x + area.w / 2, area.y + area.h / 2, 26, t.dim, { align: 'center' }); return; }
    const msg = GPS_TEXT[m.gpsState] || GPS_TEXT.nodata;
    cv.text(msg[0], area.x + area.w / 2, area.y + area.h / 2, 32, t.dim, { align: 'center', font: 'bold' });
    if (msg[1]) cv.text(msg[1], area.x + area.w / 2, area.y + area.h / 2 + 40, 22, t.dim, { align: 'center' });
}

/**
 * Dash, the map box's bottom row: REC LOG, the whole width (0.1.48, owner; Save USB moved to Settings). STOP LOG, solid
 * red, while recording. b = { rec, toggleRec }.
 */
const LOG_BTN_H = 46;
function logButtons(cv, t, r, b) {
    G.button(cv, t, r.x, r.y, r.w, r.h, b.rec ? 'Stop log' : 'Rec log', b.toggleRec, b.rec ? { primary: true, color: t.crit, key: 'dash_rec' } : { color: t.crit, key: 'dash_rec' });
}

/** Dash, under the map: the running lap (big) and the best to compare with (owner, 0.1.39: not the previous one). lap = laps.js view(). */
const LAP_STRIP_H = 74;
function lapStrip(cv, t, r, lap) {
    cv.roundRect(r.x, r.y, r.w, r.h, 10, G.withAlpha('#ffffff', 0.06));
    const stage = lap.kind === 'stage', half = r.w * 0.55;
    // prediction (1.0.4, owner): LAP | PREDICTED | the difference to the reference lap (green ahead, red behind)
    if (lap.predictOn && lap.running && lap.pred) {
        const p = lap.pred, c2 = r.x + r.w * 0.36, c3 = r.x + r.w * 0.70;
        let refLabel = lap.refMode === 'driver' ? 'VS ' + String(p.refDriver || 'DRIVER').toUpperCase() : 'VS TRACK BEST';
        while (refLabel.length > 4 && cv.textWidth(refLabel, 16) * 1.12 > r.x + r.w - 12 - c3) refLabel = refLabel.slice(0, -2) + '.';
        cv.text(stage ? 'RUN' : 'LAP', r.x + 16, r.y + 22, 16, t.dim, { font: 'bold', spacing: 1.5 });
        cv.text(lapText(lap.curMs, 1), r.x + 16, r.y + r.h - 10, 40, t.text, { font: 'num' });
        cv.text('PREDICTED', c2, r.y + 22, 16, t.dim, { font: 'bold', spacing: 1.5 });
        cv.text(lapText(p.predMs), c2, r.y + r.h - 10, 40, t.text, { font: 'num' });
        cv.text(refLabel, c3, r.y + 22, 16, t.dim, { font: 'bold', spacing: 1.5, literal: true });
        const dc = Math.abs(p.deltaMs) < 5 ? t.text : p.deltaMs < 0 ? GREEN : RED;
        cv.text(deltaText(p.deltaMs), c3, r.y + r.h - 10, 44, dc, { font: 'num' });
        return;
    }
    // best: this session's on this track; before the session's first lap, the track's best ever
    const curLabel = stage ? 'RUN' : 'LAP', prevLabel = lap.bestEver ? 'BEST EVER' : 'BEST';
    cv.text(curLabel, r.x + 16, r.y + 22, 16, t.dim, { font: 'bold', spacing: 1.5 });
    if (lap.running) cv.text(lapText(lap.curMs, 1), r.x + 16, r.y + r.h - 10, 44, t.text, { font: 'num' });
    else cv.text(stage && lap.done ? 'Finished' : stage ? 'Cross the start' : 'Cross the line', r.x + 16, r.y + r.h - 16, 26, t.dim, { font: 'bold' });
    cv.text(prevLabel, r.x + half, r.y + 22, 16, t.dim, { font: 'bold', spacing: 1.5 });
    cv.text(lap.bestMs !== null ? lapText(lap.bestMs) : '--', r.x + half, r.y + r.h - 10, 44, lap.bestMs !== null ? GREEN : t.dim, { font: 'num' });
}

/**
 * Press-and-hold feedback on the map (0.1.29): a ring filling over HOLD_MS, "Hold to clear the trail", then
 * "Trail cleared". hold = { frac (0..1), done }.
 */
function holdRing(cv, t, r, hold) {
    const cx = r.x + r.w / 2, cy = r.y + r.h / 2 + 10, R = 54;
    cv.roundRect(cx - 190, cy - R - 24, 380, 2 * R + 92, 18, G.withAlpha('#000000', 0.72));
    cv.arc(cx, cy, R - 8, R, 0, 360, G.withAlpha('#ffffff', 0.15));
    if (hold.frac > 0) cv.arc(cx, cy, R - 8, R, 0, Math.min(360, 360 * hold.frac), hold.done ? GREEN : t.sel || t.accent);
    cv.text(hold.done ? 'Trail cleared' : 'Hold to clear the trail', cx, cy + R + 48, 24, t.text, { align: 'center', font: 'bold' });
}

function carDot(cv, t, p) {
    cv.circle(p[0], p[1], 15, G.withAlpha(t.accent, 0.3));
    cv.circle(p[0], p[1], 10, '#ffffff');
    cv.circle(p[0], p[1], 7, t.accent);
}

/* ---------------- driver inputs ---------------- */

/** A horizontal bar, 0..100 %, filled in colour c. */
function pctBar(cv, t, x, y, w, h, label, pct, c, note, raw) {
    const ls = labelSize(h), vs = valueSize(h);
    cv.text(label, x, y - 12, ls, t.dim, { font: 'bold', spacing: 1.5 });
    if (note) cv.text(note, x + w, y - 12, Math.round(ls * 0.82), t.dim, { align: 'right' });
    cv.roundRect(x, y, w, h, 6, G.withAlpha('#ffffff', 0.08));
    if (isRaw(raw)) { rawText(cv, t, x, y, w, h, raw); return; }
    if (G.isNum(pct) && pct > 0) cv.roundRect(x, y, Math.max(h, (w * Math.min(100, pct)) / 100), h, 6, c);
    // black only when the fill runs past the number's right end, else white (black half on / half off the fill was unreadable)
    const txt = G.isNum(pct) ? Math.round(pct) + '%' : '--', tr = x + w - 10;
    const under = G.isNum(pct) && x + (w * Math.min(100, pct)) / 100 >= tr + 4;
    cv.text(txt, tr, y + h / 2 + vs * 0.36, vs, under ? '#000000' : t.text, { align: 'right', font: 'num' });
}

/** Not calibrated yet (inputs.js CALIBRATED): the car's own number, plainly marked, in place of a wrong % / angle. */
const isRaw = (raw) => raw !== undefined && raw !== null;
function rawText(cv, t, x, y, w, h, raw) {
    const vs = valueSize(h);
    cv.text('raw', x + 12, y + h / 2 + 7, 20, t.dim);
    cv.text(String(raw), x + w - 10, y + h / 2 + vs * 0.36, vs, t.text, { align: 'right', font: 'num' });
}
/**
 * Text sizes of the Driver bars. 0.1.21 halved the bars (31 px): the label over a bar keeps its 0.1.20 size and the
 * number inside fills the thinner bar, so they stay readable at a glance.
 */
const labelSize = (h) => Math.max(21, Math.round(h * 0.34));
const valueSize = (h) => Math.round(Math.min(h * 0.95, Math.max(h * 0.62, 28)));
/** Height of a bar's label + gap over the bar (the label sits 12 px over it). */
const barHead = (h) => labelSize(h) + 12;

/** Steering: a centred bar, left of centre = left; full scale = range degrees. */
function steerBar(cv, t, x, y, w, h, deg, range, raw) {
    const ls = labelSize(h);
    cv.text('STEERING', x, y - 12, ls, t.dim, { font: 'bold', spacing: 1.5 });
    cv.roundRect(x, y, w, h, 6, G.withAlpha('#ffffff', 0.08));
    if (isRaw(raw)) { rawText(cv, t, x, y, w, h, raw); return; }
    const mid = x + w / 2;
    if (G.isNum(deg)) {
        const f = Math.max(-1, Math.min(1, deg / range)), dx = (-f * w) / 2;   // + (left) draws to the left
        cv.fillRect(Math.min(mid, mid + dx), y + 4, Math.abs(dx), h - 8, t.accent);
    }
    cv.fillRect(mid - 1.5, y - 6, 3, h + 12, t.text);
    const txt = G.isNum(deg) ? Math.abs(Math.round(deg)) + '°' + (Math.round(deg) > 0 ? ' L' : Math.round(deg) < 0 ? ' R' : '') : '--';
    cv.text(txt, x + w, y - 12, ls, t.text, { align: 'right', font: 'bold' });
}

/**
 * The page's usable width in its own units. iDrive 8's screen (2880 px) is wider than the kit's 1600 x 520 page
 * scaled to fill the height, so the page stands in the middle with empty sides. The renderer doesn't cut drawing at
 * the page's edge, and the recorder knows where the page lands (cv.place), so the dash uses those sides too.
 * Anywhere else (iDrive 7, the HMI's software path, the PC preview): the page as it is. cv.span overrides (tests).
 */
function span(cv) {
    if (cv.span) return cv.span;
    const p = cv.place;
    if (p && p.full && p.scale > 0 && p.w >= 2400) {
        const x0 = Math.max(-400, Math.ceil(-p.ox / p.scale) + 16), x1 = Math.min(2000, Math.floor((p.w - p.ox) / p.scale) - 16);
        if (x1 - x0 > 1600) return { x0, x1 };
    }
    return { x0: 16, x1: 1584 };
}

/* ---------------- pages ---------------- */

/**
 * Only the first box of a page keeps the theme's tricolour stripe (Miguel, 0.1.18): on the others the kit's panel
 * (G.panel / G.stat, drawn by kit/runtime/gauges.js drawPanel) gets the stripe painted over with the page
 * background + the panel's own tint, and the thin white line carried on to the left edge. Done here, not in the
 * kit, so a kit sync can't undo it.
 */
function plain(cv, t, x, y) {
    x = Math.round(x); y = Math.round(y);
    cv.fillRect(x, y, 81, 6, t.bg);
    cv.fillRect(x, y, 81, 6, G.withAlpha('#b4bccc', 0.07));
    cv.fillRect(x, y + 2, 82, 1.5, G.withAlpha('#ffffff', 0.9));
}

function dash(cv, t, m) {
    const top = G.TOP + 8, bottom = G.BOTTOM - 6, sp = span(cv), W = sp.x1 - sp.x0, gap = 16;
    const mapW = Math.round(W * 0.42);
    m.mapRect = { x: sp.x0, y: top, w: mapW, h: bottom - top };
    // where press and hold clears the trail (main.js): the map box above the REC LOG button, so a tap on the button
    // reaches it (0.1.49: the hold took every touch that began in the box, the button's too)
    m.holdRect = m.logBtns ? { x: m.mapRect.x, y: m.mapRect.y, w: m.mapRect.w, h: m.mapRect.h - LOG_BTN_H - 20 } : m.mapRect;
    drawMap(cv, t, m.mapRect, m);
    if (m.hold) holdRing(cv, t, m.mapRect, m.hold);

    // coolant / oil / speed, then the G meter (a square-ish box of the tiles' height) at the right
    // the Driver panel is only as tall as its bars need (DRIVER_H); the tiles above get the rest
    const DRIVER_H = 172;
    const x0 = sp.x0 + mapW + gap, rw = sp.x1 - x0, h = Math.round(bottom - top - 14 - DRIVER_H), gw = 240, w = (rw - 3 * gap - gw) / 3;
    const size = Math.round(Math.max(80, Math.min(124, w * 0.33)));
    const d = m.d, s = m.settings, raw = m.raw || {};
    const z = tempZones(s), cz = z.coolant, oz = z.oil;
    const mx = m.max || {};
    // over a limit the whole tile turns amber / red (0.1.21), the number stays white: seen out of the corner of the eye
    const coolAlert = alertFill(cv, t, x0, top, w, h, d.coolant, cz);
    const oilAlert = alertFill(cv, t, x0 + w + gap, top, w, h, d.oil, oz);
    // on a coloured tile the grey unit / max line would vanish: a theme copy with a light "dim"
    const onAlert = (a) => (a ? Object.assign({}, t, { dim: '#ffffffd0' }) : t);
    G.stat(cv, onAlert(coolAlert), x0, top, w, h, { label: 'Coolant', value: d.coolant, unit: '°C', size });
    G.stat(cv, onAlert(oilAlert), x0 + w + gap, top, w, h, { label: 'Oil', value: d.oil, unit: '°C', size });
    const sx = x0 + 2 * (w + gap);
    G.stat(cv, t, sx, top, w, h, { label: 'Speed', value: d.speed, unit: 'km/h', size });
    [x0, x0 + w + gap, sx].forEach((x) => plain(cv, t, x, top));
    maxLine(cv, onAlert(coolAlert), x0, top + h, mx.coolant, '°C');
    maxLine(cv, onAlert(oilAlert), x0 + w + gap, top + h, mx.oil, '°C');
    maxLine(cv, t, sx, top + h, mx.speed, 'km/h');
    gearBadge(cv, t, sx + w - 16, top + 12, m.gear);
    // the right box: G meter or Tyres (Settings > Dash right box); a tap on it switches, where the kit runs the screen
    const gx = x0 + 3 * (w + gap);
    if (s.rightBox === 'tyres') tyreBox(cv, t, gx, top, gw, h, m.tyres || {}, s);
    else gMeter(cv, t, gx, top, gw, h, d.gLat, d.gLong, mx.g);
    if (cv.own && cv.target && m.act && m.act.rightBox) cv.target(gx, top, gw, h, m.act.rightBox, 'rightBox', 8);

    const py = top + h + 14, ph = bottom - py;
    const p = G.panel(cv, t, x0, py, rw, ph, 'Driver');
    plain(cv, t, x0, py);
    driverTag(cv, t, p, s.driverName);
    // bars half their 0.1.20 height (36 / 31 px), label + bar centred in the room under the title
    const bh = W > 1700 ? 36 : 31, bx = p.x + 24, bw = (p.w - 24 * 4) / 3;
    const roomTop = p.y + 56, roomBottom = p.y + p.h - 16;
    const by = Math.round(roomTop + (roomBottom - roomTop - barHead(bh) - bh) / 2 + barHead(bh));
    const thrNote = m.src.throttle === 'ok' || m.demo ? '' : m.src.throttle;
    pctBar(cv, t, bx, by, bw, bh, 'THROTTLE', d.throttle, GREEN, thrNote, raw.throttle);
    pctBar(cv, t, bx + bw + 24, by, bw, bh, 'BRAKE', m.brakePct, RED, m.brakeNote);
    steerBar(cv, t, bx + 2 * (bw + 24), by, bw, bh, d.steer, s.steerRange, raw.steer);
}

/**
 * Tile alert: the zone v is in (the last one that matches: crit after warn), as a fill of the whole tile drawn
 * before the tile. Returns the fill colour, or null (no zone: nothing drawn). Dark enough for the white number.
 */
/** Warning zones from Settings: amber from the limit, red from +8 (coolant) / +10 (oil). Dash tiles and Stats rows. */
function tempZones(s) {
    return {
        coolant: [{ from: s.coolWarn, to: 999, color: 'warn' }, { from: s.coolWarn + 8, to: 999, color: 'crit' }],
        oil: [{ from: s.oilWarn, to: 999, color: 'warn' }, { from: s.oilWarn + 10, to: 999, color: 'crit' }],
    };
}
const ALERT_ALPHA = { warn: 0.62, crit: 0.7 };
function alertLevel(v, zones) {
    let lvl = null;
    for (const z of zones || []) if (G.isNum(v) && v >= z.from && v <= z.to) lvl = z.color;
    return lvl;
}
function alertFill(cv, t, x, y, w, h, v, zones) {
    const lvl = alertLevel(v, zones);
    if (!lvl) return null;
    const c = G.withAlpha(t[lvl] || lvl, ALERT_ALPHA[lvl] || 0.65);
    cv.fillRect(x, y + 6, w, h - 6, c);           // under the white top line (y + 2) and plain()'s 6 px corner: one straight edge
    return c;
}

/** "(name)" in grey after the Driver panel's title (Settings > Driver name; empty = nothing). */
function driverTag(cv, t, p, name) {
    if (!name) return;
    const x = p.x + 18 + cv.textWidth('Driver', 26, { font: 'bold' }) + 12;
    cv.text('(' + name + ')', x, p.y + 42, 26, t.dim, { literal: true });
}

/* ---------------- tyres ---------------- */

/**
 * Tyre level, three steps: 'cold' (under the cold limit), 'hot' (over the hot one), else 'normal'; null = no value.
 * By temperature, pressure or both (Settings > Tyres: tyreBy, tyreColdT / tyreHotT in degC, tyreColdP / tyreHotP in bar).
 * Both: hot if either is hot (hot wins over cold: it is the one to act on), cold if either is cold, else normal;
 * a missing value leaves it to the other.
 */
function tyreLevel(temp, press, s) {
    const one = (v, cold, hot) => (!G.isNum(v) ? null : G.isNum(cold) && v < cold ? 'cold' : G.isNum(hot) && v > hot ? 'hot' : 'normal');
    const lt = one(temp, s && s.tyreColdT, s && s.tyreHotT), lp = one(press, s && s.tyreColdP, s && s.tyreHotP);
    const by = s && s.tyreBy;
    if (by === 'pressure') return lp;
    if (by !== 'both') return lt;
    const ls = [lt, lp].filter(Boolean);
    return !ls.length ? null : ls.includes('hot') ? 'hot' : ls.includes('cold') ? 'cold' : 'normal';
}
const TYRE_COLOUR = { cold: (t) => t.cold, normal: () => GREEN, hot: (t) => t.crit };

/**
 * Tyres box: a top view of the car (front up) with its four tyres, each tyre's pressure large beside it and its
 * temperature small under that. ty = { p, t, target } ({ fl, fr, rl, rr } each), raw = unscaled numbers.
 * Tyre colour: blue cold / green normal / red hot (tyreLevel, set = Settings); grey while the values are raw
 * (the limits are in degC / bar) or missing.
 */
function tyreBox(cv, t, x, y, w, h, ty, set) {
    const P = G.panel(cv, t, x, y, w, h, 'Tyres');
    plain(cv, t, x, y);
    cv.text(ty.raw ? 'raw' : 'bar  °C', P.x + P.w - 18, P.y + 40, 18, t.dim, { align: 'right', literal: true });
    const top = P.y + 58, bot = P.y + P.h - 22, len = Math.min(bot - top, 180), cy0 = top + (bot - top - len) / 2;
    const cx = P.x + P.w / 2, bw = 40, tw = 13, th = Math.round(len * 0.24);
    // the car: body, windscreen, rear window
    cv.strokeRoundRect(cx - bw / 2, cy0, bw, len, 14, 2, t.tick);
    cv.fillRect(cx - bw / 2 + 6, cy0 + len * 0.3, bw - 12, 2, G.withAlpha(t.tick, 0.8));
    cv.fillRect(cx - bw / 2 + 8, cy0 + len * 0.78, bw - 16, 2, G.withAlpha(t.tick, 0.6));
    const P0 = ty.p || {}, T0 = ty.t || {};
    const pf = (v) => (!G.isNum(v) ? '--' : ty.raw ? String(Math.round(v)) : v.toFixed(1));      // the sensor sends 0.1 bar steps
    [['fl', -1, 0.1], ['fr', 1, 0.1], ['rl', -1, 0.66], ['rr', 1, 0.66]].forEach(([k, side, fy]) => {
        const lvl = ty.raw ? null : tyreLevel(T0[k], P0[k], set);
        const c = lvl ? TYRE_COLOUR[lvl](t) : G.isNum(P0[k]) || G.isNum(T0[k]) ? G.withAlpha(t.text, 0.5) : t.track;
        const tx = side < 0 ? cx - bw / 2 - tw - 3 : cx + bw / 2 + 3, tyy = cy0 + len * fy;
        cv.roundRect(tx, tyy, tw, th, 4, c);
        const lx = side < 0 ? tx - 8 : tx + tw + 8, al = side < 0 ? 'right' : 'left';
        cv.text(pf(P0[k]), lx, tyy + th * 0.45, ty.raw ? 24 : 30, G.isNum(P0[k]) ? t.text : t.dim, { align: al, font: 'num', literal: true });
        const tv = G.isNum(T0[k]) ? Math.round(T0[k]) + (ty.raw ? '' : '°') : '--';
        cv.text(tv, lx, tyy + th * 0.45 + 26, 20, t.dim, { align: al, literal: true });
    });
}

/** MAX <value> <unit> along a tile's bottom (yb = the tile's bottom): the highest since the screen was opened. */
function maxLine(cv, t, x, yb, v, unit) {
    const has = G.isNum(v);
    cv.text('max ' + (has ? Math.round(v) + ' ' + unit : '--'), x + 18, yb - 18, 22, t.dim);
}

/** The gear, small, in the Speed tile's upper right corner (no label): '4' / 'N' / 'R' / 'P', '--' while unknown. */
function gearBadge(cv, t, xr, y, g) {
    const s = g || '--', bw = 58, bh = 46, x = xr - bw;
    cv.roundRect(x, y, bw, bh, 8, G.withAlpha(t.text, 0.08));
    cv.text(s, x + bw / 2, y + 36, 34, g ? t.accent : t.dim, { align: 'center', font: 'num' });
}

/**
 * G meter: the dot is the reading of this frame (10 Hz, as polled; no smoothing), a short fading trail
 * behind it (the last second). Rings at 0.5 / 1.0 / 1.5 g. The dot shows the force the driver feels:
 * braking up, accelerating down (gLong + = accelerating), lateral as gLat comes (sign to confirm on a drive).
 */
const G_MAX = 1.5, TRAIL = 10;
const gTrail = [];
function gMeter(cv, t, x, y, w, h, gLat, gLong, gMax) {
    const p = G.panel(cv, t, x, y, w, h, 'G');
    plain(cv, t, x, y);
    // the rings sit between the title (top 48) and the max line (bottom 44)
    const r = Math.min(p.w - 60, p.h - 48 - 52) / 2, cx = p.x + p.w / 2, cy = p.y + 48 + (p.h - 48 - 44) / 2, k = r / G_MAX;
    const faint = G.withAlpha(t.dim, 0.35);
    [0.5, 1.0, 1.5].forEach((g) => cv.arc(cx, cy, g * k - 1, g * k + 1, 0, 360, g === 1.0 ? G.withAlpha(t.dim, 0.6) : faint));
    cv.line(cx - r, cy, cx + r, cy, 1, faint);
    cv.line(cx, cy - r, cx, cy + r, 1, faint);
    const ok = G.isNum(gLat) && G.isNum(gLong);
    if (ok) gTrail.push([gLat, gLong]); else gTrail.length = 0;
    while (gTrail.length > TRAIL) gTrail.shift();
    const pt = (v) => [cx + clampG(v[0]) * k, cy + clampG(v[1]) * k];
    gTrail.slice(0, -1).forEach((v, i) => { const q = pt(v); cv.circle(q[0], q[1], 4, G.withAlpha(t.accent, 0.15 + 0.5 * i / TRAIL)); });
    if (ok) {
        const q = pt([gLat, gLong]);
        cv.circle(q[0], q[1], 11, t.accent);
        cv.text(Math.hypot(gLat, gLong).toFixed(2), p.x + p.w - 14, p.y + 30, 22, t.text, { align: 'right' });
    } else cv.text('--', cx, cy + 8, 24, t.dim, { align: 'center' });
    if (gMax !== undefined) cv.text('max ' + (G.isNum(gMax) ? gMax.toFixed(2) : '--'), p.x + 18, p.y + p.h - 18, 22, t.dim);
}
const clampG = (v) => Math.max(-G_MAX, Math.min(G_MAX, v));

/**
 * The Tracks page's 2D / 3D button (1.0.12, owner) at a map box's top right: the saved track's map and the drawing of a
 * new circuit / stage. m.trk3d = on; m.orbitSkip = the button (main.js leaves taps there to the kit).
 */
function btn3d(cv, t, r, m, act) {
    const b = { x: r.x + r.w - 116, y: r.y + 8, w: 100, h: 42 };
    G.button(cv, t, b.x, b.y, b.w, b.h, m.trk3d ? '2D' : '3D', (act && act.track3d) || (() => {}), { key: 'trk_3d' });
    m.orbitSkip = [b];
}

/**
 * A track in 3D in `area` (view3d.js), coloured by height, with its legend, where the heights come from and the drag
 * hint. o = { bins (local m), h (or null = flat), closed, sfBin, src }. Sets m.orbitRect (main.js: a drag there turns it).
 */
function box3d(cv, t, area, m, o) {
    const or = m.orbit || { yaw: view3d.YAW0, pitch: view3d.PITCH0 };
    let colours, lo = 0, hi = 0;
    if (o.h) { lo = Math.min.apply(null, o.h); hi = Math.max.apply(null, o.h); const rng = Math.max(0.5, hi - lo); colours = o.h.map((x) => ramp((x - lo) / rng)); }
    else colours = o.bins.map(() => '#e8ecf2');
    const r = view3d.render(cv, t, { x: area.x, y: area.y + 36, w: area.w, h: area.h - 36 - (o.h ? 38 : 0) },
        { bins: o.bins, h: o.h, closed: o.closed, colours, yaw: or.yaw, pitch: or.pitch, sf: o.sfBin, splits: o.splits, split: SPLIT_COL, accent: t.accent, text: '#e8ecf2', bg: t.bg });
    if (o.h) rampLegend(cv, t, area.x, area.y + area.h - 30, Math.min(220, area.w * 0.45), { lo, hi }, (x) => (x === lo ? 'low' : '+' + Math.round(hi - lo) + ' m'));
    cv.text(o.src + (o.h ? '   x' + r.exag + ' height' : ''), area.x, area.y + 6, 17, t.dim, { literal: true });
    cv.text(or.turned ? 'Double tap: back to the start view' : 'Drag to turn and tilt', area.x, area.y + 28, 15, t.dim, { literal: true });
    m.orbitRect = area;
}

/** The Tracks page's saved track in 3D (1.0.12): its heights from elev.js (m.elevOf(track) = { ref, prof, state, net }). */
function trackMap3d(cv, t, r, tr, m) {
    const box = G.panel(cv, t, r.x, r.y, r.w, r.h, tr.name);
    const area = { x: box.x + 14, y: box.y + 62, w: box.w - 28, h: box.h - 72 };
    const E = (m.elevOf && m.elevOf(tr)) || {};
    if (!E.ref) { cv.text('3D needs the track\'s saved line', area.x + area.w / 2, area.y + area.h / 2, 22, t.dim, { align: 'center' }); return; }
    const prof = E.prof;
    const src = prof ? (prof.src === 'survey' ? 'Heights: ' + prof.label : prof.src === 'gps' ? 'Heights: USB GPS, ' + prof.laps + (prof.laps === 1 ? ' lap' : ' laps') : prof.src === 'demo' ? 'Heights: made up (demo)' : 'Heights: terrain data (Open-Meteo)')
        : E.state === 'asking' ? 'Heights: asking for terrain data...' : 'No heights yet: drive a lap with the USB GPS' + (E.net === false ? '' : ' (or wait for terrain data)');
    box3d(cv, t, area, m, { bins: E.ref.bins, h: prof ? prof.h : null, closed: E.ref.closed, sfBin: E.sfBin === undefined ? null : E.sfBin, splits: E.splitBins, src });
}

/**
 * The line of a track being made (0.1.33, maker.js): m.make = { kind: 'circuit' | 'stage', state: 'rec' | 'review',
 * line: [[lat, lon], ...], start: { a, b }, finish: { a, b } | null, lengthM, ms, name } - drawn in rect r, with the
 * start gate green and the finish gate red, and the car's dot while recording.
 */
function drawMake(cv, t, r, m) {
    const mk = m.make;
    const box = G.panel(cv, t, r.x, r.y, r.w, r.h, mk.state === 'rec' ? (mk.kind === 'stage' ? 'New stage' : 'New circuit') + ' - recording' : mk.name);
    const area = { x: box.x + 14, y: box.y + 44, w: box.w - 28, h: box.h - 58 };
    if (!mk.line || mk.line.length < 2) {
        cv.text('Drive: the line draws from here.', area.x + 10, area.y + 40, 22, t.dim);
        return;
    }
    const pl = geo.plane(mk.line[0]);
    const xy = mk.line.map((p) => pl.xy(p));
    m.orbitRect = null;
    if (m.trk3d) {
        btn3d(cv, t, r, m, m.act);
        // 3D (1.0.12, owner): the line so far with this drive's USB GPS heights (smoothed over ~30 m)
        const known = (mk.alt || []).filter((a) => typeof a === 'number').length;
        const h = known >= 2 ? elevMod.smooth1(elevMod.fill(mk.alt.slice(0, xy.length).concat(new Array(Math.max(0, xy.length - mk.alt.length)).fill(null)), false), 8, false) : null;
        box3d(cv, t, { x: area.x, y: box.y + 62, w: area.w, h: box.h - 72 }, m, { bins: xy, h, closed: mk.kind === 'circuit' && mk.state === 'review', sfBin: 0,
            src: h ? 'Heights: USB GPS, this drive' : 'No heights: they come from the USB GPS' });
        return;
    }
    const gates = [mk.start, mk.finish].filter(Boolean);
    const all = xy.concat(...gates.map((g) => [pl.xy(g.a), pl.xy(g.b)]));
    const map = fitter(all, area, 24);
    const pts = xy.map(map);
    if (mk.kind === 'circuit' && mk.state === 'review') pts.push(pts[0]);
    cv.polyline(pts, 9, G.withAlpha(t.text, 0.14));
    cv.polyline(pts, 3, mk.state === 'rec' ? G.withAlpha(t.accent, 0.9) : G.withAlpha(t.text, 0.85));
    const gate = (g, c) => { const a = map(pl.xy(g.a)), b = map(pl.xy(g.b)); cv.line(a[0], a[1], b[0], b[1], 6, c); };
    if (mk.start) gate(mk.start, GREEN);
    if (mk.finish) gate(mk.finish, RED);
    if (mk.state === 'rec' && m.pos) carDot(cv, t, map(pl.xy(m.pos)));
    const legend = (mk.start ? 'green = start' : '') + (mk.finish ? '   red = finish' : mk.kind === 'circuit' && mk.state === 'rec' ? '   closes back at the start' : '');
    cv.text(legend, area.x + 10, area.y + area.h - 8, 18, t.dim);
    btn3d(cv, t, r, m, m.act);
}

function tracks(cv, t, m, act) {
    // full width (span, as the Dash): track list | details + buttons | the outline
    // 0.1.33: New circuit / New stage are made here (maker.js): start, drive, Finish here (a circuit also closes by
    // itself back at its start), review, Save. Start and finish can be set while moving (a passenger presses).
    const top = G.TOP + 8, bottom = G.BOTTOM - 6, sp = span(cv), W = sp.x1 - sp.x0, gap = 16;
    const listW = Math.round(W * 0.31), infoW = Math.round(W * 0.31);
    const mk = m.make || null;
    const L = G.panel(cv, t, sp.x0, top, listW, bottom - top, 'Saved tracks');
    const list = m.store.tracks;
    const cut = (s, size, w) => { s = String(s); while (s.length > 1 && cv.textWidth(s, size) > w) s = s.slice(0, -2) + '.'; return s; };
    if (!list.length) cv.text('None yet: New circuit or New stage.', L.x + 24, L.y + 90, 22, t.dim);
    // the list scrolls past 7 (0.1.35): a finger dragged on the page or the controller turned moves it a row at a time
    // (ctx.onScroll in main.js, m.listScroll px); a tap still selects
    const ROW = 58, fit = Math.max(1, Math.floor((L.h - 56 - 6) / ROW));
    const first = Math.max(0, Math.min(Math.max(0, list.length - fit), Math.floor((m.listScroll || 0) / ROW)));
    m.listMaxPx = Math.max(0, list.length - fit) * ROW;        // (main.js clamps the scroll with it)
    list.slice(first, first + fit).forEach((tr, j) => {
        const here = m.track && m.track.id === tr.id;
        const label = tr.name + (tr.type === 'stage' ? '  (stage)' : '') + (tr.line ? '' : '  (no line)') + (here ? '  - here' : '');
        if (cv.own) G.chip(cv, t, L.x + 18, L.y + 56 + j * ROW, L.w - 36 - (list.length > fit ? 14 : 0), 50, label, m.selId === tr.id ? true : null, () => act.select(tr.id), { busy: !!mk });
        else cv.text(cut(label, 24, L.w - 48), L.x + 24, L.y + 90 + j * 40, 24, here ? t.text : t.dim);   // no GPU renderer: no chips, just the list
    });
    if (list.length > fit) {
        // the scroll bar: where the visible rows sit in the whole list
        const bx = L.x + L.w - 22, by0 = L.y + 56, bh0 = fit * ROW - 8;
        const bh = Math.max(30, bh0 * fit / list.length), byy = by0 + (bh0 - bh) * (first / (list.length - fit));
        cv.roundRect(bx, by0, 6, bh0, 3, G.withAlpha(t.text, 0.08));
        cv.roundRect(bx, byy, 6, bh, 3, G.withAlpha(t.text, 0.45));
        if (cv.own) cv.scroll = { y: by0, bar: { x: bx - 4, y: by0, w: 14, h: bh0 } };
    }

    const ix = sp.x0 + listW + gap;
    const R = G.panel(cv, t, ix, top, infoW, bottom - top, !mk ? 'Track' : mk.state === 'rec' ? 'Recording' : 'Save it?');
    plain(cv, t, ix, top);
    const tw = R.w - 48;
    const line = (i, s, c, size) => cv.text(cut(s, size || 24, tw), R.x + 24, R.y + 84 + i * 32, size || 24, c || t.text, { literal: true });
    const by = R.y + R.h - 140, bw = Math.floor((R.w - 48 - 12) / 2), bh = 54;
    const mmss = (ms) => { const s = Math.floor(ms / 1000); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };

    if (mk && mk.state === 'rec') {
        // recording: what, how far, how long; Finish here / Cancel
        cv.text((mk.kind === 'stage' ? 'RECORDING STAGE' : 'RECORDING CIRCUIT'), R.x + 24, R.y + 88, 26, t.crit, { font: 'bold', spacing: 1.5 });
        G.readout(cv, t, R.x + 24, R.y + 110, { label: 'Distance', text: (mk.lengthM / 1000).toFixed(2), unit: 'km', size: 52, labelSize: 15 });
        G.readout(cv, t, R.x + 24 + R.w / 2, R.y + 110, { label: 'Time', text: mmss(mk.ms), size: 52, labelSize: 15 });
        cv.text(mk.kind === 'stage' ? 'At the end: Finish here.' : 'Closes by itself back at the start, or Finish here.', R.x + 24, by - 16, 19, t.dim);
        if (!cv.own) return;
        G.button(cv, t, R.x + 24, by, bw, bh, 'Finish here', act.makeFinish, { primary: true, busy: m.gpsState !== 'ok' || mk.lengthM < 50, key: 'mk_finish' });
        G.button(cv, t, R.x + 24 + bw + 12, by, bw, bh, 'Cancel', act.makeCancel, { color: t.crit, confirm: true, key: 'mk_cancel' });
    } else if (mk && mk.state === 'review') {
        // review: name (tap = keyboard), length, kind; Save / Discard
        cv.text('NAME', R.x + 24, R.y + 80, 15, t.dim, { font: 'bold', spacing: 2 });
        cv.roundRect(R.x + 18, R.y + 90, R.w - 36, 50, 10, G.withAlpha('#ffffff', 0.07));
        cv.text(cut(mk.name, 26, R.w - 150), R.x + 32, R.y + 124, 26, t.text, { font: 'bold', literal: true });
        if (cv.own && cv.target) {
            cv.text('RENAME', R.x + R.w - 30, R.y + 121, 15, t.sel || t.accent, { align: 'right', font: 'bold', spacing: 1.5 });
            cv.target(R.x + 18, R.y + 90, R.w - 36, 50, act.makeRename, 'mk_rename', 10);
        }
        line(2.4, (mk.kind === 'stage' ? 'Stage' : 'Circuit') + '   ' + (mk.lengthM / 1000).toFixed(2) + ' km   ' + mmss(mk.ms), t.text);
        line(3.4, mk.kind === 'stage' ? 'Start and finish where you pressed.' : 'Start / finish where the lap began.', t.dim, 20);
        if (!cv.own) return;
        G.button(cv, t, R.x + 24, by, bw, bh, 'Save', act.makeSave, { primary: true, key: 'mk_save' });
        G.button(cv, t, R.x + 24 + bw + 12, by, bw, bh, 'Discard', act.makeDiscard, { color: t.crit, confirm: true, key: 'mk_discard' });
    } else {
        const sel = m.store.get(m.selId) || m.track;
        line(0, 'GPS: ' + (m.gpsState === 'ok' ? 'fix ' + (m.fixAge / 1000).toFixed(1) + ' s ago' : (GPS_TEXT[m.gpsState] || GPS_TEXT.nodata)[0]), m.gpsState === 'ok' ? t.text : t.dim);
        line(1, 'Detected: ' + (m.track ? m.track.name : 'none'), t.dim);
        if (sel) {
            line(2, sel.name + (sel.type === 'stage' ? '  (stage)' : ''));
            const origin = sel.recorded ? 'recorded ' + sel.recorded.slice(0, 10) : sel.builtin ? 'built-in' : sel.from_builtin ? 'built-in, changed' : 'imported';
            line(3, (sel.length_m ? (sel.length_m / 1000).toFixed(2) + ' km   ' : '') + origin, t.dim);
            if (sel.type !== 'stage') line(4, !sel.start_finish ? 'no start/finish' : sel.sf_verified !== false ? 'start/finish set' : /AiM/.test(sel.sf_source || '') ? 'start/finish from AiM (not surveyed)' : 'start/finish not surveyed', t.dim);
            const ns = Array.isArray(sel.sectors) ? sel.sectors.length : 0;      // 1.0.16: violet on the map
            line(5, ns ? ns + (ns === 1 ? ' sector split' : ' sector splits') + ' (violet; set on Analysis)' : 'Sector splits: set on the Analysis page', ns ? SPLIT_COL : t.dim, 20);
            // (its best lap: under the map since 1.0.6)
        }
        if (!cv.own) {
            // software path (no mgu-render running the screen): page buttons can't be tapped here
            cv.text('Buttons need the GPU renderer (mgu-render).', R.x + 24, by + 40, 20, t.dim);
        } else {
            const noFix = m.gpsState !== 'ok';
            G.button(cv, t, R.x + 24, by, bw, bh, 'New circuit', () => act.makeStart('circuit'), { primary: true, busy: noFix, key: 'mk_circuit' });
            G.button(cv, t, R.x + 24 + bw + 12, by, bw, bh, 'New stage', () => act.makeStart('stage'), { primary: true, busy: noFix, key: 'mk_stage' });
            G.button(cv, t, R.x + 24, by + bh + 12, bw, bh, 'Start/finish here', act.startFinish, { busy: !(sel && sel.type !== 'stage' && m.gpsState === 'ok' && m.heading !== null), key: 'sf' });
            G.button(cv, t, R.x + 24 + bw + 12, by + bh + 12, bw, bh, 'Delete', act.remove, { color: t.crit, confirm: true, busy: !sel, key: 'del' });
            cv.text('New: press at the start; a passenger can do it on the move.', R.x + 24, by - 16, 18, t.dim);
        }
    }

    // the outline on the right: the track being made; else the selected track (1.0.9, owner: the line only, no car dot
    // and no GPS status); else the track the car is on; else what the Dash shows (the live trail) - 0.1.33: no
    // more "the first saved track" there, the Dash and this page show the same thing
    const mx = ix + infoW + gap, rect = { x: mx, y: top, w: sp.x1 - mx, h: bottom - top };
    if (mk) { m.act = act; drawMake(cv, t, rect, m); }
    else {
        const shown = m.store.get(m.selId) || m.track || null;
        // under the map (1.0.6, owner): the track's records over all sessions - best lap, top speed, each with its date,
        // driver and weather (the car's outside air + the internet's conditions at that hour)
        const recH = shown ? 150 : 0;
        const mapRect = recH ? { x: rect.x, y: rect.y, w: rect.w, h: rect.h - recH - 12 } : rect;
        m.orbitRect = null;
        if (m.trk3d && shown) trackMap3d(cv, t, mapRect, shown, m);
        else drawMap(cv, t, mapRect, Object.assign({}, m, { lap: null, track: shown, pos: null, mapTitle: shown ? shown.name : 'Live trail', gpsHz: null, gpsNoFix: false, logBtns: null, clean: true }));
        if (shown && shown.line && shown.line.length > 2) btn3d(cv, t, mapRect, m, act);
        if (recH) trackRecords(cv, t, { x: rect.x, y: rect.y + rect.h - recH, w: rect.w, h: recH }, shown, m, cut);
    }
    plain(cv, t, mx, top);                        // the tricolour stripe only on the page's first box
}

/**
 * Tracks page, under the map (1.0.6): the track's best lap and top speed over all sessions (laps.js bestOf / topOf),
 * each with date, driver and weather: the car's outside air when it was set (OBD 01 46) and Open-Meteo's conditions
 * at that hour (weather.js; '--' until fetched / offline).
 */
function trackRecords(cv, t, r, tr, m, cut) {
    const P = G.panel(cv, t, r.x, r.y, r.w, r.h, '');
    plain(cv, t, r.x, r.y);                       // (tricolour stripe only on the page's first box)
    const best = m.bestOf ? m.bestOf(tr.id) : null, top = m.topOf ? m.topOf(tr.id) : null;
    if (!best && !top) {
        cv.text('No timed laps on this track yet.', P.x + P.w / 2, P.y + P.h / 2 + 7, 20, t.dim, { align: 'center' });
        return;
    }
    const cw = (P.w - 48 - 20) / 2;
    const col = (i, label, rec, value) => {
        const x = P.x + 24 + i * (cw + 20), y = P.y;
        cv.text(label, x, y + 30, 14, t.dim, { font: 'bold', spacing: 1.5 });
        if (!rec) { cv.text('--', x, y + 70, 34, t.dim, { font: 'num' }); return; }
        cv.text(value, x, y + 70, 34, label === 'BEST LAP' ? GREEN : t.text, { font: 'num' });
        cv.text(cut(rec.date.slice(0, 10) + (rec.driver ? '   ' + rec.driver : ''), 17, cw), x, y + 96, 17, t.text, { literal: true });
        const air = rec.wx && typeof rec.wx.t === 'number' ? 'air ' + Math.round(rec.wx.t) + ' C' : '';
        const car = typeof rec.ambient === 'number' ? 'car ' + Math.round(rec.ambient) + ' C' : '';
        const sky = rec.wx ? [wxText.codeText(rec.wx.code), typeof rec.wx.rain === 'number' && rec.wx.rain > 0 ? rec.wx.rain.toFixed(1) + ' mm' : '',
            typeof rec.wx.wind === 'number' ? 'wind ' + Math.round(rec.wx.wind) + ' km/h' : ''].filter(Boolean).join('  ') : '';
        cv.text(cut([air, car].filter(Boolean).join('   ') || 'weather --', 16, cw), x, y + 118, 16, t.dim, { literal: true });
        if (sky) cv.text(cut(sky, 16, cw), x, y + 138, 16, t.dim, { literal: true });
    };
    col(0, 'BEST LAP', best, best ? lapText(best.ms) : '');
    col(1, 'TOP SPEED', top, top ? top.kmh + ' km/h' : '');
}

/**
 * Laps page (0.1.39, owner): the lap session (laps.js sessionView) - every timed lap of every run, newest first, the
 * best of each track highlighted and the others' difference to it; on the right each track's best (the session's and
 * the best ever, kept after Clear session), the lap running, Clear session.
 * v = { session, lap (view), track (detected), listScroll, gps: 'usb' | 'car' | 'demo' }
 */
function laps(cv, t, v, act) {
    const top = G.TOP + 8, bottom = G.BOTTOM - 6, sp = span(cv), W = sp.x1 - sp.x0, gap = 16;
    const S = v.session, listW = Math.round(W * 0.6);
    const L = G.panel(cv, t, sp.x0, top, listW, bottom - top, 'Lap session');
    // columns: run, lap, time, diff, top speed, driver, track (always: 1.0.5, owner: a session can hold several tracks)
    const cx = { run: L.x + 24, lap: L.x + 88, time: L.x + 290, diff: L.x + 405, top: L.x + 520, driver: L.x + 548, track: L.x + L.w * 0.72 };
    const hy = L.y + 74;
    const head = (s, x, align) => cv.text(s, x, hy, 15, t.dim, { font: 'bold', spacing: 1.5, align: align || 'left' });
    // Sectors view (1.0.18, owner): run, lap, time, then each sector's time with its difference to the fastest of that
    // sector on that track in the session (purple = the fastest)
    const SV = !!v.sectorView, sec = SV ? sectorTable(S.laps, v.sectorsOf || (() => null)) : null;
    const sx0 = L.x + 250, sxw = (L.x + L.w - 24 - 14 - sx0) / Math.max(1, sec ? sec.n : 3), sxr = (k) => sx0 + (k + 1) * sxw - 6;
    if (SV) {
        head('RUN', cx.run); head('LAP', cx.lap); head('TIME', L.x + 225, 'right');
        for (let k = 0; k < sec.n; k++) head('S' + (k + 1), sxr(k), 'right');
    } else {
        head('RUN', cx.run); head('LAP', cx.lap); head('TIME', cx.time, 'right'); head('DIFF', cx.diff, 'right'); head('TOP KM/H', cx.top, 'right'); head('DRIVER', cx.driver);
        head('TRACK', cx.track);
    }
    // the session's buttons sit under the list (1.0.5, owner: they act on the whole session, every track)
    const FOOT = 62, ROW = 46, y0 = L.y + 86, fit = Math.max(1, Math.floor((L.y + L.h - 10 - FOOT - y0) / ROW));
    // filters (1.0.5, owner): driver and / or run and / or track; v.filter = { driver, run, track } (null = all)
    const F = v.filter || {}, opts = lapFilterOptions(S.laps);
    const list = S.laps.filter((l) => lapMatches(l, F));
    const filtered = list.length !== S.laps.length;
    const first = Math.max(0, Math.min(Math.max(0, list.length - fit), Math.floor((v.listScroll || 0) / ROW)));
    v.listMaxPx = Math.max(0, list.length - fit) * ROW;
    const cut = (s, size, w) => { s = String(s || ''); while (s.length > 1 && cv.textWidth(s, size) > w) s = s.slice(0, -2) + '.'; return s; };
    if (!list.length && S.laps.length) {
        cv.text('No laps match the filter', L.x + L.w / 2, L.y + L.h / 2 - 10, 32, t.dim, { align: 'center', font: 'bold' });
        cv.text(S.laps.length + ' lap' + (S.laps.length === 1 ? '' : 's') + ' in the session.', L.x + L.w / 2, L.y + L.h / 2 + 30, 22, t.dim, { align: 'center', literal: true });
    } else if (!list.length) {
        cv.text('No laps yet', L.x + L.w / 2, L.y + L.h / 2 - 10, 32, t.dim, { align: 'center', font: 'bold' });
        cv.text(v.track ? 'Cross the start / finish of ' + v.track.name + ' to start timing.' : 'Laps are timed on a saved circuit or stage (Tracks page).',
            L.x + L.w / 2, L.y + L.h / 2 + 30, 22, t.dim, { align: 'center' });
    }
    list.slice(first, first + fit).forEach((l, j) => {
        const y = y0 + j * ROW, mid = y + ROW / 2 + 9;
        if (l.best) cv.roundRect(L.x + 12, y + 3, L.w - 24 - (list.length > fit ? 14 : 0), ROW - 6, 8, G.withAlpha(GREEN, 0.28));
        else if (j % 2) cv.roundRect(L.x + 12, y + 3, L.w - 24 - (list.length > fit ? 14 : 0), ROW - 6, 8, G.withAlpha('#ffffff', 0.035));
        // the selected lap (1.0.5, owner: the right box shows it): an outline; a tap on a row selects it (not while a
        // filter's drop-down is open: the first target wins, and the drop-down lies over the rows)
        const rw = L.w - 24 - (list.length > fit ? 14 : 0);
        if (v.sel && v.sel.run === l.run && v.sel.lap === l.lap) cv.strokeRoundRect(L.x + 12, y + 3, rw, ROW - 6, 8, 2.5, t.sel || t.accent);
        if (cv.own && cv.target && !v.filterOpen && act.selectLap) cv.target(L.x + 12, y + 3, rw, ROW - 6, () => act.selectLap(l.run, l.lap), 'lap_' + l.run + '_' + l.lap, 8);
        cv.text(String(l.run), cx.run, mid, 24, t.dim, { font: 'num' });
        cv.text(String(l.lap), cx.lap, mid, 24, t.dim, { font: 'num' });
        if (SV) {
            cv.text(lapText(l.ms), L.x + 225, mid, 26, l.best ? GREEN : t.text, { font: 'num', align: 'right' });
            const r = sec.rows.get(l), b = sec.best[sec.key(l, r)] || [];
            if (r === undefined) { cv.text('...', sx0 + 10, mid, 20, t.dim); return; }
            if (!r) { cv.text('No path recorded for this lap', sx0 + 10, mid, 18, t.dim, { literal: true }); return; }
            for (let k = 0; k < sec.n; k++) {
                const ms = r.ms[k];
                if (typeof ms !== 'number') { if (k < r.ms.length) cv.text('--', sxr(k), mid, 20, t.dim, { align: 'right' }); continue; }
                const fast = typeof b[k] === 'number' && ms <= b[k];
                cv.text(secText(ms), sxr(k), y + 25, sec.n > 6 ? 18 : 21, fast ? PURPLE : t.text, { font: 'num', align: 'right', literal: true });
                if (fast) cv.text('FASTEST', sxr(k), y + 40, 11, PURPLE, { font: 'bold', align: 'right', spacing: 1 });
                else if (typeof b[k] === 'number') cv.text(deltaText(ms - b[k]), sxr(k), y + 40, 13, t.dim, { font: 'num', align: 'right', literal: true });
            }
            return;
        }
        cv.text(lapText(l.ms), cx.time, mid, 28, t.text, { font: 'num', align: 'right' });
        if (l.best) cv.text('BEST', cx.diff, mid, 18, GREEN, { font: 'bold', align: 'right', spacing: 1.5 });
        else cv.text(deltaText(l.diff), cx.diff, mid, 24, l.diff > 0 ? t.dim : GREEN, { font: 'num', align: 'right' });
        cv.text(typeof l.vmax === 'number' ? String(l.vmax) : '--', cx.top, mid, 24, typeof l.vmax === 'number' ? t.text : t.dim, { font: 'num', align: 'right' });
        cv.text(cut(l.driver || '-', 20, cx.track - cx.driver - 12), cx.driver, mid, 20, t.text, { literal: true });
        cv.text(cut(l.name || l.track, 20, L.x + L.w - 40 - cx.track), cx.track, mid, 20, t.dim, { literal: true });
    });
    if (list.length > fit) {
        const bx = L.x + L.w - 22, bh0 = fit * ROW - 8;
        const bh = Math.max(30, bh0 * fit / list.length), byy = y0 + (bh0 - bh) * (first / (list.length - fit));
        cv.roundRect(bx, y0, 6, bh0, 3, G.withAlpha(t.text, 0.08));
        cv.roundRect(bx, byy, 6, bh, 3, G.withAlpha(t.text, 0.45));
        if (cv.own) cv.scroll = { y: y0, bar: { x: bx - 4, y: y0, w: 14, h: bh0 } };
    }

    // the filter buttons in the panel's title row; their drop-down is drawn last (over everything)
    const fw = 170, fh = 44, fy = L.y + 8, fx0 = L.x + L.w - 16 - 3 * fw - 2 * 10;
    // Lap times <-> Sectors (1.0.18, owner): one button, beside the panel's title
    G.button(cv, t, L.x + 160, fy, 130, fh, SV ? 'Lap times' : 'Sectors', act.lapSectors || (() => {}), SV ? { primary: true, key: 'laps_sectors' } : { key: 'laps_sectors', busy: !S.laps.length });
    const FILTERS = [['driver', 'Driver'], ['run', 'Run'], ['track', 'Track']];
    const valueText = (k, val) => (val === null || val === undefined ? 'All' : k === 'track' ? (opts.trackNames[val] || val) : String(val));
    FILTERS.forEach(([k, label], i) => {
        const on = F[k] !== null && F[k] !== undefined, open = v.filterOpen === k;
        G.button(cv, t, fx0 + i * (fw + 10), fy, fw, fh, cut(label + ': ' + valueText(k, F[k]), 15, fw - 46) + (open ? '  ^' : '  v'),
            () => (act.filterMenu || (() => {}))(k), on ? { primary: true, key: 'laps_f_' + k } : { key: 'laps_f_' + k, busy: !S.laps.length });
    });
    if (filtered) cv.text(list.length + ' of ' + S.laps.length + ' laps', fx0 - 10, fy + 30, 15, t.dim, { align: 'right', literal: true });
    const menu = () => {
        const k = v.filterOpen;
        if (!k) return;
        const i = FILTERS.findIndex((f) => f[0] === k), vals = [null].concat(opts[k]);
        const bw = fw, bh = 40, per = Math.max(1, Math.floor((L.y + L.h - 12 - (fy + fh + 8)) / (bh + 4)));
        const cols = Math.ceil(vals.length / per), mw = cols * (bw + 6) + 6;
        const mx = Math.max(L.x + 8, Math.min(fx0 + i * (fw + 10), L.x + L.w - 8 - mw)), my = fy + fh + 4;
        cv.roundRect(mx - 4, my - 2, mw + 8, Math.min(vals.length, per) * (bh + 4) + 8, 10, '#0c0d10');      // solid: the rows under it must not show through
        vals.forEach((val, j) => {
            const c = Math.floor(j / per), r = j % per, cur = (F[k] === undefined ? null : F[k]) === val;
            G.button(cv, t, mx + 2 + c * (bw + 6), my + 4 + r * (bh + 4), bw, bh, cut(valueText(k, val), 15, bw - 20), () => (act.filter || (() => {}))(k, val),
                cur ? { primary: true, key: 'laps_fv_' + k + '_' + j } : { key: 'laps_fv_' + k + '_' + j });
        });
    };

    // Sectors view: the best sectors put together, for the selected lap's track (else the newest lap's)
    v.idealText = null;
    if (SV) {
        const ref = v.sel || S.laps[0], tn = ref ? (S.laps.find((l) => l.track === ref.track) || ref) : null;
        const id = ref ? sec.ideal(ref.track) : null;
        v.idealText = id ? 'Best sectors together: ' + lapText(id.ms) + (sec.tracks > 1 ? '  (' + (tn.name || tn.track) + ')' : '') + (id.custom ? '' : '  thirds') : 'Purple = the fastest sector';
    }
    sessionFoot(cv, t, L, v, act);
    // right: the selected lap's information, or its track layout (1.0.5, owner: the box follows the lap selected on the left;
    // one button switches Layout <-> Lap info)
    const rx = sp.x0 + listW + gap, R = G.panel(cv, t, rx, top, sp.x1 - rx, bottom - top, v.layout ? 'Track layout' : 'Lap info');
    plain(cv, t, rx, top);
    if (v.layout) { layoutBox(cv, t, R, v, act); menu(); return; }       // (draws its Lap info button over the map)
    G.button(cv, t, R.x + R.w - 214, R.y + 8, 194, 46, 'Layout', act.layout || (() => {}), { key: 'laps_layout' });
    // the selected lap on the Analysis page (1.0.14)
    if (v.sel && act.analyse) G.button(cv, t, R.x + R.w - 214 - 12 - 170, R.y + 8, 170, 46, 'Analyse', () => act.analyse(v.sel.run, v.sel.lap), { key: 'laps_analyse' });
    lapInfo(cv, t, R, v, S, cut);
    menu();
}

const PURPLE = '#c45cff';                   // the fastest sector (1.0.18; as timing screens show it)
/** "28.86" / "1:02.34": a sector time */
const secText = (ms) => lapText(ms);

/**
 * The Sectors view's table (1.0.18): rows = each lap's { ms: [sector ms], custom } (v.sectorsOf: undefined = not worked
 * out yet, null = no path), the fastest of each sector per track (laps with the same splits only: key = track + count +
 * own / thirds), n = most sectors, ideal(track) = the fastest sectors added up.
 */
function sectorTable(laps, sectorsOf) {
    const rows = new Map(), best = {}, key = (l, r) => l.track + '|' + (r ? r.ms.length + (r.custom ? 'c' : 't') : '');
    let n = 3;
    const tracks = new Set();
    laps.forEach((l) => {
        const r = sectorsOf(l); rows.set(l, r); tracks.add(l.track);
        if (!r) return;
        n = Math.max(n, r.ms.length);
        const b = best[key(l, r)] || (best[key(l, r)] = []);
        r.ms.forEach((ms, k) => { if (typeof ms === 'number' && (typeof b[k] !== 'number' || ms < b[k])) b[k] = ms; });
    });
    const ideal = (track) => {
        // the splits most laps of that track have now
        const ks = Object.keys(best).filter((k) => k.split('|')[0] === track);
        let out = null;
        ks.forEach((k) => {
            const b = best[k], cnt = parseInt(k.split('|')[1], 10);
            if (b.length !== cnt || b.some((x) => typeof x !== 'number')) return;
            const ms = b.reduce((a, x) => a + x, 0);
            if (!out || /c$/.test(k)) out = { ms, custom: /c$/.test(k) };
        });
        return out;
    };
    return { rows, best, key, n: Math.min(10, n), ideal, tracks: tracks.size };
}

/** Under the Laps list (1.0.5): the session's size, Export overlay (1.0.4: the overlay CSVs for video tools to the USB
 *  stick, grey until one is recorded) and Clear session (every lap of every track, pressed twice). */
function sessionFoot(cv, t, L, v, act) {
    const S = v.session, bh = 50, by = L.y + L.h - 12 - bh, bw = 232;
    cv.roundRect(L.x + 12, by - 10, L.w - 24, 1.5, 0, G.withAlpha(t.text, 0.12));
    // (no "car GPS" / "approx" labels: owner, 0.1.39; the GPS source of each lap is in its CSV)
    if (v.idealText) cv.text(v.idealText, L.x + 24, by + bh / 2 + 7, 18, PURPLE, { literal: true });     // Sectors view (1.0.18)
    else cv.text(S.count + ' lap' + (S.count === 1 ? '' : 's') + ', ' + S.runs + ' run' + (S.runs === 1 ? '' : 's') + ' since ' + S.started.slice(0, 10),
        L.x + 24, by + bh / 2 + 7, 18, t.dim, { literal: true });
    G.button(cv, t, L.x + L.w - 16 - 2 * bw - 12, by, bw, bh, 'Export overlay', act.exportOverlay || (() => {}), { busy: !v.overlayFiles, key: 'laps_overlay' });
    G.button(cv, t, L.x + L.w - 16 - bw, by, bw, bh, 'Clear session', act.clearSession, { color: t.crit, confirm: true, busy: !S.count, key: 'laps_clear' });
}

/**
 * Laps page, right box (1.0.5): the selected lap (v.sel) and its session on that track: this lap (and its difference to the
 * session best), session best, best ever, session laps, session top speed, this lap's top speed.
 */
function lapStats(S, sel) {
    const same = S.laps.filter((l) => l.track === sel.track), tr = (S.tracks || []).find((x) => x.id === sel.track);
    const best = same.reduce((b, l) => (b === null || l.ms < b ? l.ms : b), null);
    const tops = same.map((l) => l.vmax).filter((x) => typeof x === 'number');
    return { best, count: same.length, top: tops.length ? Math.max(...tops) : null, ever: tr && tr.ever ? tr.ever : null };
}

function lapInfo(cv, t, R, v, S, cut) {
    const sel = v.sel, x0 = R.x + 24, tw = R.w - 48;
    if (!sel) {
        cv.text('No lap selected', R.x + R.w / 2, R.y + R.h / 2 - 30, 28, t.dim, { align: 'center', font: 'bold' });
        cv.text(S.laps.length ? 'Tap a lap on the left.' : 'Laps show here once timed.', R.x + R.w / 2, R.y + R.h / 2 + 6, 19, t.dim, { align: 'center' });
        return;
    }
    const st = lapStats(S, sel);
    cv.text(cut(sel.name || sel.track, 24, tw), x0, R.y + 78, 24, t.text, { font: 'bold', literal: true });
    cv.text(cut('Run ' + sel.run + '  lap ' + sel.lap + (sel.driver ? '   ' + sel.driver : '') + (sel.date ? '   ' + sel.date.slice(0, 10) : ''), 17, tw),
        x0, R.y + 104, 17, t.dim, { literal: true });
    const cell = (c, r, label, value, colour, note) => {
        const x = x0 + c * (tw / 2), y = R.y + 128 + r * 104;
        cv.text(label, x, y + 16, 15, t.dim, { font: 'bold', spacing: 1.5 });
        cv.text(value, x, y + 58, 38, colour || t.text, { font: 'num' });
        if (note) cv.text(cut(note, 17, tw / 2 - 10), x, y + 82, 17, t.dim, { literal: true });
    };
    const isBest = st.best !== null && sel.ms === st.best;
    cell(0, 0, 'THIS LAP', lapText(sel.ms), isBest ? GREEN : t.text, isBest ? 'session best' : st.best !== null ? deltaText(sel.ms - st.best) + ' to the session best' : '');
    cell(1, 0, 'SESSION BEST', st.best !== null ? lapText(st.best) : '--', GREEN);
    cell(0, 1, 'BEST EVER', st.ever ? lapText(st.ever.ms) : '--', t.text, st.ever ? st.ever.date.slice(0, 10) + (st.ever.driver ? '  ' + st.ever.driver : '') : '');
    cell(1, 1, 'SESSION LAPS', String(st.count), t.text, 'on this track');
    cell(0, 2, 'LAP TOP SPEED', typeof sel.vmax === 'number' ? sel.vmax + ' km/h' : '--', t.text);
    cell(1, 2, 'SESSION TOP SPEED', st.top !== null ? st.top + ' km/h' : '--', t.text);
}

/** Laps page filters (1.0.5): the values the session's laps hold. { driver: [...], run: [...], track: [ids], trackNames }. */
function lapFilterOptions(laps) {
    const d = new Set(), r = new Set(), tr = new Set(), names = {};
    laps.forEach((l) => { d.add(l.driver || '-'); r.add(l.run); tr.add(l.track); names[l.track] = l.name || l.track; });
    return { driver: Array.from(d).sort(), run: Array.from(r).sort((a, b) => b - a), track: Array.from(tr).sort((a, b) => String(names[a]).localeCompare(names[b])), trackNames: names };
}

/** A lap passes the filters (null / undefined = any). */
function lapMatches(l, F) {
    return (F.driver === null || F.driver === undefined || (l.driver || '-') === F.driver) && (F.run === null || F.run === undefined || l.run === F.run)
        && (F.track === null || F.track === undefined || l.track === F.track);
}

/* ---------------- Laps page: the track layout (1.0.1, owner) ---------------- */

const wxText = require('./weather');
const LAYOUT_COLOURS = [['white', 'White'], ['speed', 'Speed'], ['g', 'Total G'], ['glat', 'Lat G'], ['glong', 'Long G']];
/** Long G: braking red (f -1) .. grey (0) .. accelerating green (f +1). */
function longRamp(f) {
    f = Math.max(-1, Math.min(1, f));
    const z = [70, 74, 82], e = f < 0 ? [255, 50, 40] : [40, 215, 90], k = Math.abs(f);
    return '#' + z.map((x, j) => Math.round(x + (e[j] - x) * k).toString(16).padStart(2, '0')).join('');
}
/** Slow / low (0) to fast / high (1): blue, cyan, green, yellow, red. */
const RAMP = [[0, [40, 110, 255]], [0.25, [0, 200, 230]], [0.5, [50, 205, 80]], [0.75, [255, 214, 10]], [1, [255, 60, 50]]];
function ramp(f) {
    f = Math.max(0, Math.min(1, f));
    for (let i = 1; i < RAMP.length; i++) {
        if (f <= RAMP[i][0]) {
            const a = RAMP[i - 1], b = RAMP[i], k = (f - a[0]) / (b[0] - a[0]);
            const c = a[1].map((x, j) => Math.round(x + (b[1][j] - x) * k));
            return '#' + c.map((x) => x.toString(16).padStart(2, '0')).join('');
        }
    }
    return '#ff3c32';
}
const BUCKETS = 16;
/** a over b at k (hex colours): what a translucent fill looks like on its background. */
function mixHex(a, b, k) {
    const h = (s) => [1, 3, 5].map((i) => parseInt(String(s).slice(i, i + 2), 16) || 0);
    const A = h(a), B = h(b);
    return '#' + A.map((x, i) => Math.round(x + (B[i] - x) * k).toString(16).padStart(2, '0')).join('');
}               // colours drawn: the path is cut where its colour bucket changes (few polylines)

/**
 * Colour scale of a lap value (layout modes Speed / Total G / Lat G / Long G), as the 2D layout: { val(p), colour(x),
 * lo, hi, long } over the lap's own samples; null when the lap has fewer than 2.
 */
function lapScale(mode, pts) {
    const IDX = { speed: 2, g: 3, glat: 4, glong: 5 };
    if (!IDX[mode]) return null;
    const val = (p) => { const x = p[IDX[mode]]; return typeof x !== 'number' ? null : mode === 'glat' ? Math.abs(x) : x; };
    const vals = pts.map(val).filter((x) => typeof x === 'number');
    if (vals.length < 2) return null;
    const lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals), rng = Math.max(1e-6, hi - lo), LONG = mode === 'glong';
    const bneg = Math.max(1e-6, -Math.min(0, lo)), bpos = Math.max(1e-6, Math.max(0, hi)), H2 = BUCKETS / 2;
    const colour = (x) => {
        if (LONG) { const f = x < 0 ? x / bneg : x / bpos; return longRamp(Math.round(Math.max(-1, Math.min(1, f)) * H2) / H2); }
        return ramp((Math.min(BUCKETS - 1, Math.floor((x - lo) / rng * BUCKETS)) + 0.5) / BUCKETS);
    };
    return { val, colour, lo, hi, long: LONG };
}

/** The legend under a layout: the ramp with its low / high (or braking .. accelerating for Long G). */
function rampLegend(cv, t, lx, ly, lw, sc, fmt) {
    for (let i = 0; i < 26; i++) cv.fillRect(lx + i * lw / 26, ly, lw / 26 + 1, 10, sc.long ? longRamp(i / 12.5 - 1) : ramp(i / 25));
    if (sc.long) {
        cv.text('braking ' + (sc.lo < 0 ? sc.lo.toFixed(2) : '0.00') + ' g', lx, ly + 30, 16, t.dim, { literal: true });
        cv.text('0', lx + lw / 2, ly + 30, 16, t.dim, { align: 'center', literal: true });
        cv.text('+' + Math.max(0, sc.hi).toFixed(2) + ' g accel', lx + lw, ly + 30, 16, t.dim, { align: 'right', literal: true });
    } else {
        cv.text(fmt(sc.lo), lx, ly + 30, 16, t.dim, { literal: true });
        cv.text(fmt(sc.hi), lx + lw, ly + 30, 16, t.dim, { align: 'right', literal: true });
    }
}

/**
 * The layout in 3D (1.0.11, owner; view3d.js): the track's line with its heights (elev.js: the USB GPS laps' average,
 * else terrain data), coloured by height in White, else by the selected lap's values (Speed / G) along the line.
 * v.elev = { ref (bins), prof (heights or null), state ('asking' | 'offline' | ...), lapBins (bin per lap point) },
 * v.orbit = view3d.Orbit (drag turns / tilts, double tap resets).
 */
function layout3d(cv, t, R, area, v, pts, mode) {
    const E = v.elev || {}, ref = E.ref, prof = E.prof, o = v.orbit || { yaw: view3d.YAW0, pitch: view3d.PITCH0 };
    const mid = (y, a, b) => { cv.text(a, area.x + area.w / 2, y, 26, t.dim, { align: 'center', font: 'bold' }); if (b) cv.text(b, area.x + area.w / 2, y + 32, 18, t.dim, { align: 'center', literal: true }); };
    if (!ref) { mid(area.y + area.h / 2 - 10, 'No 3D view', '3D needs the track\'s saved line (a built-in track, or New circuit / New stage).'); return; }
    const n = ref.bins.length, h = prof ? prof.h : null;
    // colours per bin: height (White), else the lap's own values averaged per bin, gaps from the nearest bin before
    let colours, sc = null;
    if (mode !== 'white') sc = lapScale(mode, pts);
    if (sc && E.lapBins) {
        const sum = new Array(n).fill(0), cnt = new Array(n).fill(0);
        E.lapBins.forEach((b, k) => { const x = b === null ? null : sc.val(pts[k]); if (typeof x === 'number') { sum[b] += x; cnt[b]++; } });
        let last = null; const vals = sum.map((s, i) => (cnt[i] ? (last = s / cnt[i]) : last));
        const first = vals.find((x) => x !== null);
        colours = vals.map((x) => sc.colour(x === null ? first : x));
    } else if (h) {
        const lo = prof.lo, rng = Math.max(0.5, prof.hi - prof.lo);
        colours = h.map((x) => ramp((x - lo) / rng));
    } else colours = ref.bins.map(() => t.text);
    const sfBin = E.sfBin === undefined ? null : E.sfBin;
    const r = view3d.render(cv, t, area, { bins: ref.bins, h, closed: ref.closed, colours, yaw: o.yaw, pitch: o.pitch, sf: sfBin, splits: E.splitBins, split: SPLIT_COL, accent: t.accent, text: '#e8ecf2', bg: t.bg });
    // legend + where the heights come from
    const ly = R.y + R.h - 46, lw = Math.min(260, area.w * 0.42);
    if (sc && E.lapBins) rampLegend(cv, t, area.x, ly, lw, sc, (x) => (mode === 'speed' ? Math.round(x) + ' km/h' : x.toFixed(2) + ' g'));
    else if (h) rampLegend(cv, t, area.x, ly, lw, { lo: prof.lo, hi: prof.hi }, (x) => (x === prof.lo ? 'low' : '+' + Math.round(prof.hi - prof.lo) + ' m'));
    const src = !prof ? (E.state === 'asking' ? 'Heights: asking for terrain data...' : 'No heights yet: drive a lap with the USB GPS' + (E.net === false ? '' : ' (or wait for terrain data)'))
        : (prof.src === 'survey' ? 'Heights: ' + prof.label : prof.src === 'gps' ? 'Heights: USB GPS, ' + prof.laps + (prof.laps === 1 ? ' lap' : ' laps') : prof.src === 'demo' ? 'Heights: made up (demo)' : 'Heights: terrain data (Open-Meteo)') + '   x' + r.exag + ' height';
    cv.text(src, area.x, R.y + 84, 17, t.dim, { literal: true });
    cv.text((o.turned ? 'Double tap: back to the start view' : 'Drag to turn and tilt'), area.x, R.y + 106, 15, t.dim, { literal: true });
    if (!sc && mode !== 'white') cv.text('No ' + (LAYOUT_COLOURS.find((c) => c[0] === mode) || ['', mode])[1] + ' samples in this lap', area.x + area.w / 2, area.y + area.h - 4, 17, t.dim, { align: 'center' });
}

/**
 * The Laps page's right box in layout mode: the session's track drawn white (its saved line, else the best lap's path),
 * or the best lap's path coloured by speed, total G or lateral G (size, left and right alike) (low blue .. high red,
 * scaled to that lap's own range), or longitudinal G (braking red .. 0 grey .. accelerating green, each side to its own
 * peak), with a legend; colour picked in a small drop-down under the button (v.colour, v.colourOpen; act.colourMenu(),
 * act.colour(key)). v.layoutTrack = the track (with its line, if any), v.trace = laps.traceOf(id).
 */
function layoutBox(cv, t, R, v, act) {
    const tr = v.layoutTrack, T = v.trace, mode = v.colour || 'white', Z = v.zoom || null;
    const area = { x: R.x + 20, y: R.y + 64, w: R.w - 40, h: R.h - 64 - 58 };
    const line = tr && tr.line && tr.line.length > 2 ? tr.line : null;
    const pts = T && T.pts ? T.pts.filter((p) => typeof p[0] === 'number' && typeof p[1] === 'number') : [];
    const base = line || (pts.length > 1 ? pts.map((p) => [p[0], p[1]]) : null);
    // every line is cut to the box (zoomed, the map runs past it): software path too, where the kit's clip does nothing
    const box = { x: R.x + 2, y: R.y + 58, w: R.w - 4, h: R.h - 58 - 52 };
    const poly = (p, w, c) => clipPolyline(p, box).forEach((run) => cv.polyline(run, w, c));
    if (cv.clip) cv.clip(box.x, box.y, box.w, box.h);
    if (v.view3d) layout3d(cv, t, R, area, v, pts, mode);
    else if (!base) {
        cv.text('No layout yet', area.x + area.w / 2, area.y + area.h / 2 - 6, 28, t.dim, { align: 'center', font: 'bold' });
        cv.text(tr ? 'Drive a lap of ' + tr.name + ': its path shows here.' : 'Laps are timed on a saved circuit or stage.', area.x + area.w / 2, area.y + area.h / 2 + 30, 19, t.dim, { align: 'center', literal: true });
    } else {
        const pl = geo.plane(base[0]);
        const xy = base.map((p) => pl.xy(p)), map1 = fitter(xy.concat(pts.map((p) => pl.xy([p[0], p[1]]))), area, 16);
        const map = Z ? Z.wrap(map1, area) : map1;
        const closed = !(tr && tr.type === 'stage');
        const IDX = { speed: 2, g: 3, glat: 4, glong: 5 }, LONG = mode === 'glong';
        const val = (p) => { const x = p[IDX[mode]]; return typeof x !== 'number' ? null : mode === 'glat' ? Math.abs(x) : x; };
        const vals = mode === 'white' ? [] : pts.map(val).filter((x) => typeof x === 'number');
        const wz = Z && Z.zoomed ? Math.min(2, 1 + (Z.z - 1) * 0.25) : 1;             // lines a little thicker zoomed in
        if (mode === 'white' || vals.length < 2) {
            const sp2 = xy.map(map); if (closed && line) sp2.push(sp2[0]);
            poly(sp2, 9 * wz, G.withAlpha(t.text, 0.16));
            poly(sp2, 3 * wz, G.withAlpha(t.text, 0.85));
            if (mode !== 'white') cv.text('No ' + (LAYOUT_COLOURS.find((c) => c[0] === mode) || ['', mode])[1] + ' samples in this lap', area.x + area.w / 2, area.y + area.h - 4, 17, t.dim, { align: 'center' });
        } else {
            // the best lap's own path, cut into runs of one colour bucket
            if (line) { const ghost = xy.map(map); if (closed) ghost.push(ghost[0]); poly(ghost, 9 * wz, G.withAlpha(t.text, 0.10)); }
            const lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals), rng = Math.max(1e-6, hi - lo);
            // Long G: each side scaled to its own peak (braking and accelerating differ a lot), 0 = the middle bucket
            const H2 = BUCKETS / 2, bneg = Math.max(1e-6, -Math.min(0, lo)), bpos = Math.max(1e-6, Math.max(0, hi));
            const bucket = (p) => {
                const x = val(p); if (typeof x !== 'number') return null;
                if (LONG) { const f = x < 0 ? x / bneg : x / bpos; return Math.max(-H2, Math.min(H2, Math.round(f * H2))); }
                return Math.min(BUCKETS - 1, Math.floor((x - lo) / rng * BUCKETS));
            };
            const colourOf = (b) => (LONG ? longRamp(b / H2) : ramp((b + 0.5) / BUCKETS));
            let run = [], b0 = null;
            const flush = () => { if (run.length > 1 && b0 !== null) poly(run, 4 * wz, colourOf(b0)); };
            pts.forEach((p) => {
                const q = map(pl.xy([p[0], p[1]])), b = bucket(p);
                if (b !== b0 && run.length) { const last = run[run.length - 1]; flush(); run = [last]; }
                b0 = b === null ? b0 : b; run.push(q);
            });
            flush();
            if (cv.noclip) cv.noclip();
            // legend: the ramp with the lap's low / high
            const lx = area.x, ly = R.y + R.h - 46, lw = Math.min(260, area.w * 0.5);
            for (let i = 0; i < 26; i++) cv.fillRect(lx + i * lw / 26, ly, lw / 26 + 1, 10, LONG ? longRamp(i / 12.5 - 1) : ramp(i / 25));
            if (LONG) {
                cv.text('braking ' + (lo < 0 ? lo.toFixed(2) : '0.00') + ' g', lx, ly + 30, 16, t.dim, { literal: true });
                cv.text('0', lx + lw / 2, ly + 30, 16, t.dim, { align: 'center', literal: true });
                cv.text('+' + Math.max(0, hi).toFixed(2) + ' g accel', lx + lw, ly + 30, 16, t.dim, { align: 'right', literal: true });
            } else {
                const fmt = (x) => (mode === 'speed' ? Math.round(x) + ' km/h' : x.toFixed(2) + ' g');
                cv.text(fmt(lo), lx, ly + 30, 16, t.dim, { literal: true });
                cv.text(fmt(hi), lx + lw, ly + 30, 16, t.dim, { align: 'right', literal: true });
            }
            if (cv.clip) cv.clip(box.x, box.y, box.w, box.h);
        }
        if (tr && tr.start_finish && closed) poly([map(pl.xy(tr.start_finish.a)), map(pl.xy(tr.start_finish.b))], 4, t.accent);
        // the track's own sector splits (1.0.16, owner): violet lines across the line
        splitSegs(tr, xy, pl, map, 12 * wz).forEach((g) => { poly(g, 9 * wz, t.bg); poly(g, 5 * wz, SPLIT_COL); });
    }
    if (cv.noclip) cv.noclip();
    // the lap shown, bottom right
    const info = T ? 'Run ' + T.run + '  lap ' + T.lap + '   ' + lapText(T.ms) + (T.driver ? '   ' + T.driver : '')
        : v.sel ? 'No path recorded for run ' + v.sel.run + ' lap ' + v.sel.lap : tr ? tr.name : '';
    cv.text(info, R.x + R.w - 20, R.y + R.h - 16, 17, t.dim, { align: 'right', literal: true });
    // colour: a small drop-down under the button (the list over the map while open)
    const cur = (LAYOUT_COLOURS.find((c) => c[0] === mode) || LAYOUT_COLOURS[0])[1];
    const dx = R.x + R.w - 214, dy = R.y + 60, dw = 194, dh = 38;
    v.zoomRect = base || v.view3d ? box : null;            // main.js: where a drag / double tap is the zoom's (3D: turns it)
    const b3x = R.x + R.w - 214 - 12 - 96;                 // 2D / 3D (1.0.11, owner)
    v.zoomSkip = [{ x: R.x + R.w - 214, y: R.y + 8, w: 194, h: 46 }, { x: dx, y: dy, w: dw, h: dh }, { x: b3x, y: R.y + 8, w: 96, h: 46 }];
    // buttons over the map: a backing in the panel's own colour, so a zoomed line doesn't show through them
    const back = mixHex(t.bg, '#b4bccc', 0.07);
    const backing = (x, y, w, h) => { const y0 = Math.max(R.y + 5, y - 6); cv.roundRect(x - 6, y0, w + 12, y + h + 6 - y0, 12, back); };   // never over the header line (y + 2)
    backing(dx, R.y + 8, dw, dy + dh - R.y - 8);
    backing(b3x, R.y + 8, 96, 46);
    G.button(cv, t, R.x + R.w - 214, R.y + 8, 194, 46, 'Lap info', act.layout || (() => {}), { key: 'laps_layout' });
    G.button(cv, t, b3x, R.y + 8, 96, 46, v.view3d ? '2D' : '3D', act.view3d || (() => {}), { key: 'laps_3d' });
    // zoom (1.0.2): + / - / Fit at the box's right edge, above the info line; a double tap on the map, a drag moves it
    if (base && Z && !v.colourOpen && !v.view3d) {
        const zw = 64, zh = 46, zx = R.x + R.w - 20 - zw, zy = area.y + area.h - 3 * (zh + 6) + 6;
        backing(zx, zy, zw, 3 * zh + 12);
        G.button(cv, t, zx, zy, zw, zh, '+', act.zoomIn || (() => {}), { key: 'laps_zoom_in', busy: Z.z >= MAX_Z });
        G.button(cv, t, zx, zy + zh + 6, zw, zh, '-', act.zoomOut || (() => {}), { key: 'laps_zoom_out', busy: !Z.zoomed });
        G.button(cv, t, zx, zy + 2 * (zh + 6), zw, zh, 'Fit', act.zoomFit || (() => {}), { key: 'laps_zoom_fit', busy: !Z.zoomed });
        v.zoomSkip.push({ x: zx, y: zy, w: zw, h: 3 * zh + 12 });
        cv.text(Z.zoomed ? (Z.z + 'x  drag to move') : 'Double tap to zoom', zx - 12, zy + 3 * zh + 4, 15, t.dim, { align: 'right', literal: true });
    }
    if (v.colourOpen) {
        cv.roundRect(dx - 4, dy + dh + 2, dw + 8, LAYOUT_COLOURS.length * (dh + 4) + 6, 10, G.withAlpha('#000000', 0.88));
        LAYOUT_COLOURS.forEach((c, i) => {
            G.button(cv, t, dx, dy + dh + 6 + i * (dh + 4), dw, dh, c[1], () => (act.colour || (() => {}))(c[0]),
                c[0] === mode ? { primary: true, key: 'laps_colour_' + c[0] } : { key: 'laps_colour_' + c[0] });
        });
    }
    G.button(cv, t, dx, dy, dw, dh, 'Colour: ' + cur + (v.colourOpen ? '  ^' : '  v'), act.colourMenu || (() => {}), { key: 'laps_colour' });
}

/* ---------------- Analysis page (1.0.14, owner): lap A vs lap B by distance ---------------- */

const anaMod = require('./analysis');
const A_COL = '#3dd5ff', B_COL = '#ffb020';      // lap A, lap B

/** "1.25 km" / "800 m" */
const distText = (m) => (m >= 1000 ? (m / 1000).toFixed(m % 1000 === 0 ? 0 : 2).replace(/0$/, '') + ' km' : Math.round(m) + ' m');

function chanValue(c, x) {
    if (typeof x !== 'number' || !isFinite(x)) return '--';
    if (c.key === 'delta') return deltaText(x * 1000);
    if (c.key === 'gear') return x <= -1 ? 'R' : x === 0 ? 'N' : String(Math.round(x));
    return x.toFixed(c.dec) + (c.unit ? ' ' + c.unit : '');
}

/**
 * v = { A (lap), B (choice or null), P (analysis.prepare), cur (Cursor), graphs: [keys], pick: null | 'A' | 'B' | 'graphs',
 * pickPage, choicesA, choicesB, aKey, bKey, track }. Sets v.graphRect (where a drag moves the line) and v.graphSkip.
 */
function analysis(cv, t, v, act) {
    const top = G.TOP + 8, bottom = G.BOTTOM - 6, sp = span(cv), gap = 16, LW = 372;
    const cut = (s, size, w) => { s = String(s || ''); while (s.length > 1 && cv.textWidth(s, size) > w) s = s.slice(0, -2) + '.'; return s; };
    const L = G.panel(cv, t, sp.x0, top, LW, bottom - top, 'Analysis');
    const rx = sp.x0 + LW + gap, R = G.panel(cv, t, rx, top, sp.x1 - rx, bottom - top, 'Graphs');
    plain(cv, t, rx, top);
    const P = v.P, C = v.cur, none = () => {};
    v.graphRect = null; v.graphSkip = []; v.mapTouch = null;
    // lap A / lap B: each a button opening its picker
    const pickBtn = (y, col, letter, text, k) => {
        cv.roundRect(L.x + 16, y + 6, 8, 30, 3, col);
        G.button(cv, t, L.x + 32, y, L.w - 48, 42, cut(letter + '   ' + text, 17, L.w - 90) + (v.pick === k ? '  ^' : '  v'), () => (act.anaPick || none)(k),
            v.pick === k ? { primary: true, key: 'ana_pick_' + k } : { key: 'ana_pick_' + k });
    };
    pickBtn(L.y + 60, A_COL, 'A', v.A ? 'R' + v.A.run + ' L' + v.A.lap + '  ' + lapText(v.A.ms) + (v.A.driver ? '  ' + v.A.driver : '') : 'no lap', 'A');
    pickBtn(L.y + 108, B_COL, 'B', v.B ? v.B.label : 'none', 'B');

    if (!v.A || !P) {
        const msg = !v.A ? ['No lap to analyse yet', 'Laps are timed on a saved circuit or stage (Tracks page).']
            : ['No path recorded for this lap', 'Laps keep their path from Track Dash 1.0.5; their channels from 1.0.14.'];
        cv.text(msg[0], R.x + R.w / 2, R.y + R.h / 2 - 10, 30, t.dim, { align: 'center', font: 'bold' });
        cv.text(msg[1], R.x + R.w / 2, R.y + R.h / 2 + 28, 19, t.dim, { align: 'center', literal: true });
        anaPicker(cv, t, R, v, act, cut);
        return;
    }
    const i = Math.max(0, Math.min(P.n - 1, C.i));
    // more graphs than fit (1.0.16, owner): VISIBLE at a time, each as tall as with 4; they scroll a graph at a time (a
    // drag on the names or the scroll bar, or the controller: kit page scroll, v.graphScroll px). A drag over the graphs
    // still moves the line (ctx.onTouch takes it first), so the line and zoom work as before.
    const gAll = v.graphs, VIS = anaMod.VISIBLE, more = gAll.length > VIS;
    const gx = R.x + 84, gw = R.x + R.w - 16 - (more ? 24 : 0) - gx, gy = R.y + 62, gh = R.y + R.h - 30 - gy;
    const GAP = 8, nv = Math.min(gAll.length, VIS), h1 = (gh - (nv - 1) * GAP) / nv, rowPx = h1 + GAP;
    const first = more ? Math.max(0, Math.min(gAll.length - VIS, Math.round((v.graphScroll || 0) / rowPx))) : 0;
    const keys = gAll.slice(first, first + nv);
    v.graphMaxPx = more ? (gAll.length - VIS) * rowPx : 0;
    v.graphFirst = first;
    if (more) {
        const bx = R.x + R.w - 16 - 10, bh = Math.max(36, gh * VIS / gAll.length), byy = gy + (gh - bh) * (first / (gAll.length - VIS));
        cv.roundRect(bx, gy, 6, gh, 3, G.withAlpha(t.text, 0.08));
        cv.roundRect(bx, byy, 6, bh, 3, G.withAlpha(t.text, 0.45));
        cv.text((first + 1) + '-' + (first + nv) + ' of ' + gAll.length, R.x + 112, R.y + 37, 16, t.dim, { literal: true });   // beside the title
        if (cv.own && !v.pick) cv.scroll = { y: gy, bar: { x: bx - 8, y: gy, w: 22, h: gh } };
    }

    // mini map: A's path, the sector ends, A's and B's dots at the line
    const mr = { x: L.x + 16, y: L.y + 158, w: L.w - 32, h: 88 };
    const map = fitter(P.xy, mr, 6), all = P.xy.map(map), mxy = all.filter((q, k) => k % 3 === 0 || k === P.n - 1);
    cv.polyline(mxy, 6, G.withAlpha(t.text, 0.12));
    cv.polyline(mxy, 2, G.withAlpha(t.text, 0.6));
    // sector ends: the track's own splits (1.0.15) in violet, the default thirds as grey dots
    P.sectors.bounds.slice(1, -1).forEach((b) => { const q = all[b]; cv.circle(q[0], q[1], P.sectors.custom ? 5 : 4, P.sectors.custom ? SPLIT_COL : t.dim); });
    // a tap / drag on the map puts the line at the nearest point of lap A's path (1.0.15)
    v.mapTouch = { rect: { x: L.x + 8, y: mr.y - 6, w: L.w - 16, h: mr.h + 12 }, pick: (x, y, near) => anaMod.nearestStep(all, x, y, near, 40) };
    const sq = map(P.xy[0]); cv.fillRect(sq[0] - 2, sq[1] - 7, 4, 14, t.accent);
    if (P.bxy && P.bxy[i]) { const q = map(P.bxy[i]); cv.circle(q[0], q[1], 7, B_COL); }
    { const q = map(P.xy[i]); cv.circle(q[0], q[1], 7, A_COL); cv.circle(q[0], q[1], 3, t.bg); }

    // at the line: distance, delta, each graph's A / B values
    const ry = L.y + 272;
    cv.text('at ' + distText(C.s), L.x + 18, ry, 18, t.text, { font: 'bold', literal: true });
    const dl = anaMod.at(P, 'A', 'delta', i);
    if (dl !== null) cv.text(deltaText(dl * 1000) + ' s', L.x + L.w - 18, ry, 22, dl <= 0 ? GREEN : RED, { font: 'num', align: 'right', literal: true });
    // sectors at the bottom (as many rows as there are sectors); the values above get the room that is left
    const SA = P.sectors.A || [], SB = P.sectors.B || [], NS = SA.length, SR = NS > 3 ? 15 : 18, SF = NS > 3 ? 14 : 16;
    const sy = L.y + L.h - 16 - NS * SR, colX = [L.x + 18, L.x + 150, L.x + 250, L.x + L.w - 18];
    const fit = Math.max(0, Math.min(4, Math.floor((sy - 22 - (ry + 23)) / 20) + 1));
    // (the graphs in view first, then the others)
    const inView = v.graphs.slice(v.graphFirst || 0, (v.graphFirst || 0) + anaMod.VISIBLE);
    const rows = inView.concat(v.graphs.filter((k) => inView.indexOf(k) < 0)).filter((k) => k !== 'delta').map((k) => anaMod.CHANNELS.find((c) => c.key === k)).filter(Boolean).slice(0, fit);
    rows.forEach((c, r) => {
        const y = ry + 23 + r * 20;
        cv.text(c.label, L.x + 18, y, 16, t.dim, { literal: true });
        cv.text(chanValue(c, anaMod.at(P, 'A', c.key, i)), L.x + 250, y, 17, A_COL, { font: 'num', align: 'right', literal: true });
        if (P.B) cv.text(chanValue(c, anaMod.at(P, 'B', c.key, i)), L.x + L.w - 18, y, 17, B_COL, { font: 'num', align: 'right', literal: true });
    });

    // sectors: the track's own splits, else the lap in thirds; A, B and the difference
    cv.roundRect(L.x + 12, sy - 16, L.w - 24, 1.5, 0, G.withAlpha(t.text, 0.12));
    [P.sectors.custom ? 'SECTOR' : 'THIRDS', 'A', 'B', 'A - B'].forEach((h, k) => cv.text(h, colX[k], sy, 13, t.dim, { font: 'bold', spacing: 1.2, align: k ? 'right' : 'left' }));
    for (let k = 0; k < NS; k++) {
        const y = sy + SR + 1 + k * SR, a = SA[k], b = SB[k];
        cv.text('S' + (k + 1), colX[0], y, SF, t.text, { font: 'bold' });
        cv.text(typeof a === 'number' ? lapText(a) : '--', colX[1], y, SF, A_COL, { font: 'num', align: 'right', literal: true });
        cv.text(typeof b === 'number' ? lapText(b) : '--', colX[2], y, SF, B_COL, { font: 'num', align: 'right', literal: true });
        if (typeof a === 'number' && typeof b === 'number') cv.text(deltaText(a - b), colX[3], y, SF, a <= b ? GREEN : RED, { font: 'num', align: 'right', literal: true });
    }

    // right: the graphs, stacked, distance across
    const zw = 56, zh = 44, zy = R.y + 8, zx = R.x + R.w - 16 - 3 * zw - 2 * 6;
    G.button(cv, t, zx, zy, zw, zh, '-', act.anaZoomOut || none, { key: 'ana_zoom_out', busy: !C.zoomed });
    G.button(cv, t, zx + zw + 6, zy, zw, zh, '+', act.anaZoomIn || none, { key: 'ana_zoom_in', busy: C.z >= 8 });
    G.button(cv, t, zx + 2 * (zw + 6), zy, zw, zh, 'Fit', act.anaZoomFit || none, { key: 'ana_zoom_fit', busy: !C.zoomed });
    const gbx = zx - 12 - 170;
    G.button(cv, t, gbx, zy, 170, zh, 'Graphs' + (v.pick === 'graphs' ? '  ^' : '  v'), () => (act.anaPick || none)('graphs'),
        v.pick === 'graphs' ? { primary: true, key: 'ana_graphs' } : { key: 'ana_graphs' });
    // own sector splits (1.0.15): at the line; Remove = the split nearest the line
    const rmx = gbx - 12 - 170, spx = rmx - 12 - 150, splits = P.sectors.custom ? P.sectors.splitI.length : 0;
    G.button(cv, t, rmx, zy, 170, zh, 'Remove split', act.anaUnsplit || none, { key: 'ana_unsplit', busy: !splits || !v.track, confirm: false });
    G.button(cv, t, spx, zy, 150, zh, 'Split here', act.anaSplit || none, { key: 'ana_split', busy: !v.track || splits >= 9 });
    // (a lap recorded before 1.0.14 has no times of its own: worked out from distance / speed)
    const hint = !P.measured ? 'Times from speed (lap before 1.0.14)' : C.zoomed ? C.z + 'x  drag to the edge to move' : 'Drag the graphs or the map';
    cv.text(hint, spx - 14, zy + 29, 15, t.dim, { align: 'right', literal: true });

    const [s0, s1] = C.win, xOf = (s) => gx + (s - s0) / (s1 - s0) * gw;
    const k0 = Math.max(0, Math.floor(s0 / P.step)), k1 = Math.min(P.n - 1, Math.ceil(s1 / P.step));
    const stride = Math.max(1, Math.floor((k1 - k0) / (gw / 2)));
    keys.forEach((key, gi) => {
        const c = anaMod.CHANNELS.find((x) => x.key === key), y0 = gy + gi * (h1 + GAP);
        cv.roundRect(gx, y0, gw, h1, 6, G.withAlpha('#ffffff', 0.03));
        cv.text(c.label + (c.unit ? '  ' + c.unit : ''), gx - 8, y0 + 16, 14, t.dim, { align: 'right', font: 'bold', literal: true });
        const rg = P.range[key];
        if (!P.has[key] || !rg) {
            cv.text(key === 'delta' ? 'Pick lap B to compare' : 'Not recorded in ' + (P.B ? 'these laps' : 'this lap'), gx + gw / 2, y0 + h1 / 2 + 6, 16, t.dim, { align: 'center', literal: true });
            return;
        }
        const yOf = (x) => y0 + 4 + (1 - (x - rg.lo) / (rg.hi - rg.lo)) * (h1 - 8);
        const fmt = (x) => (key === 'delta' ? (x > 0 ? '+' : '') + x.toFixed(x && Math.abs(x) < 1 ? 2 : 1) : c.dec ? x.toFixed(c.dec > 1 ? 1 : c.dec) : String(Math.round(x)));
        cv.text(fmt(rg.hi), gx - 8, y0 + 34, 13, t.dim, { align: 'right', font: 'num', literal: true });
        cv.text(fmt(rg.lo), gx - 8, y0 + h1 - 4, 13, t.dim, { align: 'right', font: 'num', literal: true });
        if (rg.lo < 0 && rg.hi > 0) cv.fillRect(gx, yOf(0), gw, 1, G.withAlpha(t.text, 0.25));
        P.sectors.bounds.slice(1, -1).forEach((b) => { const s = b * P.step; if (s > s0 && s < s1) cv.fillRect(xOf(s), y0, 1, h1, P.sectors.custom ? G.withAlpha(SPLIT_COL, 0.7) : G.withAlpha(t.text, 0.18)); });
        const line = (side, col, w) => {
            let run = [];
            const flush = () => { if (run.length > 1) cv.polyline(run, w, col); run = []; };
            for (let k = k0; k <= k1; k += stride) {
                const x = anaMod.at(P, side, key, k);
                if (x === null) { flush(); continue; }
                run.push([xOf(k * P.step), yOf(x)]);
            }
            flush();
        };
        if (key === 'delta') {
            // A vs B: green where A is ahead (below 0), red where behind
            let run = [], neg = null;
            const flush = () => { if (run.length > 1) cv.polyline(run, 2.5, neg ? GREEN : RED); };
            for (let k = k0; k <= k1; k += stride) {
                const x = anaMod.at(P, 'A', 'delta', k);
                if (x === null) { flush(); run = []; continue; }
                const q = [xOf(k * P.step), yOf(x)], ng = x <= 0;
                if (neg !== null && ng !== neg && run.length) { const last = run[run.length - 1]; flush(); run = [last]; }
                neg = ng; run.push(q);
            }
            flush();
        } else {
            if (P.B) line('B', B_COL, 2);
            line('A', A_COL, 2.5);
        }
    });
    // the line, through every graph
    if (C.s >= s0 && C.s <= s1) cv.fillRect(xOf(C.s) - 1, gy, 2, gh, G.withAlpha('#ffffff', 0.75));
    // distance along the bottom
    const span1 = s1 - s0, steps = [10, 20, 50, 100, 200, 250, 500, 1000, 2000, 5000];
    const st = steps.find((x) => span1 / x <= 8) || 10000;
    for (let s = Math.ceil(s0 / st) * st; s <= s1; s += st) {
        const x = xOf(s);
        cv.fillRect(x, gy + gh, 1, 6, t.dim);
        cv.text(distText(s), x, gy + gh + 22, 14, t.dim, { align: 'center', literal: true });
    }
    // (a drag over the graphs and the distance labels moves the line)
    v.graphRect = { x: gx, y: gy, w: gw, h: gh + 26 };
    anaPicker(cv, t, R, v, act, cut);
}

/** The open picker over the graphs: lap A, lap B (compare) or the graphs shown. */
function anaPicker(cv, t, R, v, act, cut) {
    if (!v.pick) return;
    const none = () => {};
    const box = { x: R.x + 2, y: R.y + 58, w: R.w - 4, h: R.h - 62 };
    cv.roundRect(box.x, box.y, box.w, box.h, 10, '#0c0d10');
    if (v.pick === 'graphs') {
        cv.text('Graphs shown (tap to add or remove; past ' + anaMod.VISIBLE + ' they scroll: drag the names or the bar)', box.x + 16, box.y + 30, 18, t.dim, { literal: true });
        const bw = 200, bh = 44, cols = Math.max(1, Math.floor((box.w - 20) / (bw + 10)));
        anaMod.CHANNELS.forEach((c, k) => {
            const x = box.x + 16 + (k % cols) * (bw + 10), y = box.y + 48 + Math.floor(k / cols) * (bh + 10), on = v.graphs.indexOf(c.key) >= 0;
            G.button(cv, t, x, y, bw, bh, c.label, () => (act.anaGraph || none)(c.key), on ? { primary: true, key: 'ana_g_' + c.key } : { key: 'ana_g_' + c.key });
        });
        return;
    }
    const isA = v.pick === 'A', list = isA ? v.choicesA : v.choicesB, cur = isA ? v.aKey : v.bKey;
    cv.text(isA ? 'Lap A: the lap to analyse' : 'Lap B: compare with (laps on the same track)', box.x + 16, box.y + 30, 18, t.dim, { literal: true });
    const bw = 360, bh = 40, cols = Math.max(1, Math.floor((box.w - 20) / (bw + 8))), rowsN = Math.max(1, Math.floor((box.h - 56) / (bh + 6)));
    const per = cols * rowsN, pages = list.length > per ? Math.ceil(list.length / (per - 1)) : 1, size = pages > 1 ? per - 1 : per;
    const pg = Math.min(v.pickPage || 0, pages - 1), shown = list.slice(pg * size, pg * size + size);
    if (!list.length) cv.text('No lap with a recorded path yet', box.x + box.w / 2, box.y + box.h / 2, 22, t.dim, { align: 'center' });
    shown.forEach((c, k) => {
        const x = box.x + 16 + Math.floor(k / rowsN) * (bw + 8), y = box.y + 46 + (k % rowsN) * (bh + 6);
        const fn = isA ? () => (act.anaSetA || none)(c.run, c.lap) : () => (act.anaSetB || none)(c.key);
        G.button(cv, t, x, y, bw, bh, cut(c.label, 15, bw - 90), fn, c.key === cur ? { primary: true, key: 'ana_c_' + k } : c.best ? { color: GREEN, key: 'ana_c_' + k } : { key: 'ana_c_' + k });
    });
    if (pages > 1) {
        const k = size, x = box.x + 16 + Math.floor(k / rowsN) * (bw + 8), y = box.y + 46 + (k % rowsN) * (bh + 6);
        G.button(cv, t, x, y, bw, bh, 'More (' + (pg + 1) + ' of ' + pages + ')', () => (act.anaMore || none)(pages), { key: 'ana_more' });
    }
}

/**
 * The lap just finished, 4 s over any page (owner, 0.1.39). pop = { lap (laps.js lap), kind: 'lap' | 'finish' };
 * session = sessionView() (the session best of its track). Green when it is the session's best, else blue.
 */
function lapPopup(cv, t, pop, session, area) {
    const l = pop.lap, tr = session.tracks.find((x) => x.id === l.track) || {};
    const best = tr.sessionBest !== null && tr.sessionBest !== undefined && l.ms <= tr.sessionBest;
    const W = Math.min(1100, area.x1 - area.x0 - 80), H = 250, x = (area.x0 + area.x1 - W) / 2, y = (area.top + area.bottom - H) / 2;
    const bg = best ? '#1f9d55' : '#1c69d4', band = best ? '#14703b' : '#114a9c';
    cv.roundRect(x - 6, y - 6, W + 12, H + 12, 26, G.withAlpha('#000000', 0.55));
    cv.roundRect(x, y, W, H, 22, bg);
    cv.roundRect(x, y, W, 58, 22, band);
    cv.fillRect(x, y + 36, W, 22, band);
    const title = (pop.kind === 'finish' ? 'STAGE FINISHED' : 'LAP ' + l.lap) + '   ·   ' + (l.name || '');
    cv.text(title, x + 30, y + 40, 26, '#ffffff', { font: 'bold', spacing: 1.5, literal: true });
    if (l.driver) cv.text(l.driver, x + W - 30, y + 40, 22, '#ffffffc0', { align: 'right', literal: true });
    cv.text(lapText(l.ms), x + W / 2, y + 168, 104, '#ffffff', { align: 'center', font: 'num' });
    const sub = l.trackBest ? 'NEW TRACK BEST' : best ? 'SESSION BEST' : deltaText(l.ms - tr.sessionBest) + ' to the session best';
    cv.text(sub, x + W / 2, y + H - 22, 26, '#ffffffe0', { align: 'center', font: 'bold' });
}

/**
 * Stats page: the session's min / max (stats.js), two panels of rows, and the time and distance on top.
 * m = { stats, now, from: 'app' | 'rec', rec (recording now), shown: STATS entries to draw, src: { iat, gearbox } }
 */
function stats(cv, t, m) {
    const top = G.TOP + 8, bottom = G.BOTTOM - 6, sp = span(cv), W = sp.x1 - sp.x0, gap = 16;
    const S = m.stats, hh = 96;
    // the header: session state, time, distance
    const H = G.panel(cv, t, sp.x0, top, W, hh, null);
    const state = m.rec ? 'RECORDING' : S.held ? 'LAST SESSION' : m.from === 'app' ? 'SINCE REC LOG' : 'SESSION';
    const note = m.rec ? 'reset at REC LOG' : S.held ? 'held since STOP LOG; REC LOG starts a new one' : m.from === 'app' ? 'REC LOG resets and starts a session' : '';
    cv.text(state, H.x + 24, H.y + 40, 26, m.rec ? t.crit : t.text, { font: 'bold', spacing: 1.5 });
    if (note) cv.text(note, H.x + 24, H.y + 72, 20, t.dim);
    const ms = Math.max(0, S.durationMs(m.now)), sec = Math.floor(ms / 1000);
    const hms = (sec >= 3600 ? Math.floor(sec / 3600) + ':' + String(Math.floor(sec / 60) % 60).padStart(2, '0') : Math.floor(sec / 60)) + ':' + String(sec % 60).padStart(2, '0');
    G.readout(cv, t, H.x + H.w - 24, H.y + 10, { label: 'Distance', text: (S.distanceM / 1000).toFixed(2), unit: 'km', size: 44, align: 'right', labelSize: 16 });
    G.readout(cv, t, H.x + H.w - 330, H.y + 10, { label: 'Time', text: hms, size: 44, align: 'right', labelSize: 16 });

    // the rows: max-only values left, min / max values right
    const left = m.shown.filter((x) => !x.min), right = m.shown.filter((x) => x.min);
    const py = top + hh + 14, ph = bottom - py, pw = (W - gap) / 2;
    const fmt = (v, dec) => (G.isNum(v) ? v.toFixed(dec) : '--');
    const zones = m.settings ? tempZones(m.settings) : {};
    const light = Object.assign({}, t, { dim: '#ffffffd0' });
    const table = (x, list, title, both) => {
        const P = G.panel(cv, t, x, py, pw, ph, title);
        plain(cv, t, x, py);
        if (!list.length) { cv.text('None chosen (Settings > Stats values)', P.x + 24, P.y + 90, 22, t.dim); return; }
        const rh = Math.min(56, (P.h - 70) / list.length), cMax = P.x + P.w - 24, cMin = cMax - 210;
        cv.text('MAX', cMax, P.y + 40, 16, t.dim, { align: 'right', font: 'bold', spacing: 1.5 });
        if (both) cv.text('MIN', cMin, P.y + 40, 16, t.dim, { align: 'right', font: 'bold', spacing: 1.5 });
        list.forEach((s, i) => {
            const y = P.y + 56 + i * rh, base = y + rh * 0.68, v = S.get(s.key) || {};
            // oil / coolant whose session max reached the Settings limit: the whole row amber / red, like the Dash tiles
            const lvl = alertLevel(v.max, zones[s.key]);
            if (lvl) cv.roundRect(P.x + 10, y, P.w - 20, rh - 4, 6, G.withAlpha(t[lvl], ALERT_ALPHA[lvl]));
            else if (i % 2 === 0) cv.roundRect(P.x + 10, y, P.w - 20, rh - 4, 6, G.withAlpha(t.text, 0.04));
            const r = lvl ? light : t;            // this row's colours
            const why = s.key === 'iat' || s.key === 'gearbox' ? m.src[s.key] : 'ok';
            cv.text(s.label, P.x + 24, base, 24, r.text);
            if (why !== 'ok' && !G.isNum(v.max)) cv.text(why === 'off' ? 'off in Settings' : why === 'none' ? 'no diag link' : 'waiting', P.x + 260, base, 18, r.dim);
            const unitW = cv.textWidth(' ' + s.unit, 18);
            cv.text(fmt(v.max, s.dec), cMax - unitW, base, 32, G.isNum(v.max) ? r.text : r.dim, { align: 'right', font: 'num' });
            cv.text(' ' + s.unit, cMax, base, 18, r.dim, { align: 'right' });
            if (both) {
                cv.text(fmt(v.min, s.dec), cMin - unitW, base, 32, G.isNum(v.min) ? r.text : r.dim, { align: 'right', font: 'num' });
                cv.text(' ' + s.unit, cMin, base, 18, r.dim, { align: 'right' });
            }
        });
    };
    table(sp.x0, left, 'Peaks', false);
    table(sp.x0 + pw + gap, right, 'Temperatures & boost', true);
}

/** A short message over the bottom of the page (2.5 s). */
function toast(cv, t, msg) {
    if (!msg) return;
    const w = Math.min(1200, cv.textWidth(msg, 26) + 60), x = (1600 - w) / 2, y = G.BOTTOM - 70;
    cv.roundRect(x, y, w, 52, 10, G.withAlpha('#000000', 0.85));
    cv.strokeRoundRect(x, y, w, 52, 10, 1.5, t.accent);
    cv.text(msg, 800, y + 35, 26, t.text, { align: 'center' });
}

module.exports = {
    analysis, splitSegs, sectorTable, lapFilterOptions, lapMatches, lapStats, ramp, longRamp, LAYOUT_COLOURS, laps, lapPopup, lapStrip, dash, tracks, stats, toast, span, holdRing, drawMake, driverTag, alertLevel, tyreLevel, tyreBox, GREEN, RED };
