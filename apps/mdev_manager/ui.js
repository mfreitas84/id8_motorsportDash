'use strict';
/**
 * ui.js - the App Manager's two pages (drawing only; main.js holds the state and does the work).
 *
 *   Apps   a card per app: running / stopped / no answer, memory, CPU (with the last minute as bars), logs,
 *          Stop / Resume (Stop = the app goes idle: agent.js; never for the App Manager itself)
 *   Logs   pick apps and log kinds, see what they hold (rows: app x kind, files, size), the files of the row
 *          picked: tap a file to tick it, READ to open it. Copy to USB / Delete (pressed twice) act on the ticked
 *          files, or, with none ticked, on every file of the rows. Results come back from each app.
 *   Read   a log's text (the newest 64 KB), wrapped to the width, newest at the bottom; Older / Newer / Close.
 *   USB    what the stick holds: car folders (<VIN>_logs; this car marked; M2_logs = the old name), the apps in the one
 *          picked and their files; Delete an app's folder or the whole car folder (pressed twice). 0.1.2.
 *
 * m = { apps: [status + { state, cpuHist }], now, sel: { apps: Set, kinds: Set, row, files: Set of fileKey() },
 *       usb: UsbBridge status,
 *       results: [{ title, ok, msg }], self: this app's id }
 *       view: { title, name, cut (bytes left out at the start), text (null while the app reads it), scroll }
 * act = { stop(id), resume(id), toggleApp(id), allApps(), toggleKind(cat), pickRow(id, cat), copy(), del(),
 *         read(id, cat, name), toggleFile(id, cat, name), clearFiles(), scroll(lines), closeView() }
 */
const G = require('./kit/gauges');

const GREEN = '#2fd27a', AMBER = '#ffb31a', GREY = '#8a8f98';
const STATE = { running: ['RUNNING', GREEN], stopped: ['STOPPED', AMBER], gone: ['NO ANSWER', GREY] };
const KINDS = [['app', 'App log'], ['debug', 'Debug'], ['session', 'Sessions'], ['laps', 'Laps'], ['runs', 'Runs'], ['overlay', 'Overlay']];

const kb = (b) => (b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : b >= 1024 ? Math.round(b / 1024) + ' KB' : b + ' B');
const ago = (ms) => { const s = Math.round(ms / 1000); return s < 90 ? s + ' s' : s < 5400 ? Math.round(s / 60) + ' min' : (s / 3600).toFixed(1) + ' h'; };
const fit = (cv, s, size, w, opt) => { s = String(s); while (s.length > 1 && cv.textWidth(s, size, opt) > w) s = s.slice(0, -2) + '.'; return s; };
/** A ticked file's key in sel.files. */
const fileKey = (id, cat, name) => id + '|' + cat + '|' + name;
/** The ticked files that still exist: [{ id, cat, name, b }] (a file deleted or rotated meanwhile drops out). */
/**
 * A list that scrolls (0.1.3, owner: long folders did not scroll): draws the rows of items that fit in (x, y, w, h)
 * from m.scrolls[key] px on, a row at a time, and a scroll bar at the right edge when they don't all fit. Each list
 * says where it is (m.areas): main.js scrolls the one a drag starts on (else the page's main list, for the controller).
 * drawRow(item, rowY, index). Returns { first, shown, fitN }.
 */
function scrollList(cv, t, m, key, items, x, y, w, h, rowH, drawRow) {
    const fitN = Math.max(1, Math.floor(h / rowH));
    const maxIdx = Math.max(0, items.length - fitN);
    const first = Math.min(maxIdx, Math.floor(((m.scrolls && m.scrolls[key]) || 0) / rowH));
    const part = items.slice(first, first + fitN);
    part.forEach((it, j) => drawRow(it, y + j * rowH, first + j));
    if (m.areas) m.areas.push({ key, x, y, w, h, max: maxIdx * rowH });
    if (items.length > fitN) {
        const bh0 = fitN * rowH - 6, bh = Math.max(24, bh0 * fitN / items.length), by = y + (bh0 - bh) * (first / maxIdx);
        cv.roundRect(x + w - 6, y, 4, bh0, 2, G.withAlpha(t.text, 0.08));
        cv.roundRect(x + w - 6, by, 4, bh, 2, G.withAlpha(t.text, 0.45));
        if (cv.own && (!cv.scroll || key === m.mainList)) cv.scroll = { y, bar: { x: x + w - 10, y, w: 12, h: bh0 } };
    }
    return { first, shown: part.length, fitN };
}

function ticked(m) {
    const out = [];
    if (!m.sel.files || !m.sel.files.size) return out;
    m.apps.forEach((a) => (a.logs || []).forEach((k) => (k.list || []).forEach((f) => {
        if (!f.busy && m.sel.files.has(fileKey(a.id, k.cat, f.n))) out.push({ id: a.id, cat: k.cat, name: f.n, b: f.b });
    })));
    return out;
}
const sumLogs = (a) => (a.logs || []).reduce((acc, k) => ({ files: acc.files + k.files, bytes: acc.bytes + k.bytes }), { files: 0, bytes: 0 });

/** Full width, as the other apps' pages (draw.span in Track Dash). */
function span(cv) {
    const p = cv.place;
    if (p && p.full && p.scale > 0 && p.w >= 2400) {
        const x0 = Math.max(-400, Math.ceil(-p.ox / p.scale) + 16), x1 = Math.min(2000, Math.floor((p.w - p.ox) / p.scale) - 16);
        if (x1 - x0 > 1600) return { x0, x1 };
    }
    return { x0: 16, x1: 1584 };
}

/** Only the first box of a page keeps the theme's tricolour stripe (as Track Dash and Exhaust Flap). */
function plain(cv, t, x, y) {
    x = Math.round(x); y = Math.round(y);
    cv.fillRect(x, y, 81, 6, t.bg);
    cv.fillRect(x, y, 81, 6, G.withAlpha('#b4bccc', 0.07));
    cv.fillRect(x, y + 2, 82, 1.5, G.withAlpha('#ffffff', 0.9));
}

/* ---------------- Apps ---------------- */

function apps(cv, t, m, act) {
    const top = G.TOP + 8, bottom = G.BOTTOM - 6, sp = span(cv), gap = 16;
    if (!m.apps.length) {
        const P = G.panel(cv, t, sp.x0, top, sp.x1 - sp.x0, bottom - top, 'Apps');
        cv.text('No mdev app has reported yet.', P.x + 24, P.y + 90, 26, t.dim);
        cv.text('Apps report once they run a version with the App Manager agent (Track Dash 0.1.27, Exhaust Flap 0.1.1).', P.x + 24, P.y + 130, 22, t.dim);
        return;
    }
    // one row, a column per app (at least 3): a card needs the full height (0.1.5: two rows of four overlapped)
    const n = m.apps.length, cols = Math.max(3, n), rows = 1;
    const cw = (sp.x1 - sp.x0 - gap * (cols - 1)) / cols, ch = (bottom - top - gap * (rows - 1)) / rows;
    m.apps.forEach((a, i) => {
        const x = sp.x0 + (i % cols) * (cw + gap), y = top + Math.floor(i / cols) * (ch + gap);
        card(cv, t, x, y, cw, ch, a, m, act);
        if (i) plain(cv, t, x, y);
    });
}

function card(cv, t, x, y, w, h, a, m, act) {
    const P = G.panel(cv, t, x, y, w, h, fit(cv, a.title, 26, w - 180, { font: 'bold' }));
    const st = STATE[a.state] || STATE.gone, live = a.state !== 'gone';
    // state pill, top right
    const pw = cv.textWidth(st[0], 16, { font: 'bold', spacing: 1.5 }) + 28, px = P.x + P.w - 18 - pw;
    cv.roundRect(px, P.y + 20, pw, 30, 15, G.withAlpha(st[1], 0.18));
    cv.text(st[0], px + pw / 2, P.y + 41, 16, st[1], { align: 'center', font: 'bold', spacing: 1.5 });
    cv.text('v' + (a.version || '?') + (live ? '   up ' + ago(m.now - a.started) : '   last seen ' + ago(m.now - a.t) + ' ago'), P.x + 18, P.y + 76, 20, t.dim, { literal: true });
    // memory and CPU
    const ry = P.y + 100, half = (P.w - 54) / 2;
    G.readout(cv, t, P.x + 18, ry, { label: 'Memory', text: live && a.mem ? String(Math.round(a.mem.rssMb)) : '--', unit: 'MB', size: 46, labelSize: 15 });
    G.readout(cv, t, P.x + 36 + half, ry, { label: 'CPU', text: live ? (a.cpu || 0).toFixed(1) : '--', unit: '%', size: 46, labelSize: 15 });
    // the last minute of CPU, one bar per 2 s
    const hist = a.cpuHist || [], hx = P.x + 18, hy = ry + 92, hw = P.w - 36, hh = 34;
    cv.roundRect(hx, hy, hw, hh, 6, G.withAlpha('#ffffff', 0.05));
    const peak = Math.max(10, ...hist), barW = hw / 30;
    hist.slice(-30).forEach((v, i) => { const bh = Math.max(1, (hh - 4) * v / peak); cv.fillRect(hx + i * barW + 1, hy + hh - 2 - bh, Math.max(1, barW - 2), bh, G.withAlpha(t.sel || t.accent, 0.75)); });
    cv.text('CPU, last minute (top ' + Math.round(peak) + ' %)', hx, hy + hh + 20, 16, t.dim);
    // logs
    const L = sumLogs(a);
    cv.text('LOGS', P.x + 18, hy + hh + 54, 15, t.dim, { font: 'bold', spacing: 2 });
    cv.text(L.files + ' file' + (L.files === 1 ? '' : 's') + '   ' + kb(L.bytes), P.x + 80, hy + hh + 55, 22, t.text, { literal: true });
    // Stop / Resume, and the app's answer to the last request
    const by = P.y + P.h - 70, bw = P.w - 36;
    const last = (a.done || [])[0];
    if (last && m.now - last.at < 60000) cv.text(fit(cv, (last.ok ? '' : 'failed: ') + last.msg, 18, bw), P.x + 18, by - 12, 18, last.ok ? t.dim : t.crit, { literal: true });
    if (a.id === m.self) { cv.text('This app', P.x + P.w / 2, by + 36, 22, t.dim, { align: 'center' }); return; }
    if (a.stopped) G.button(cv, t, P.x + 18, by, bw, 54, 'Resume', () => act.resume(a.id), { primary: true, busy: !live, key: 'res_' + a.id });
    else G.button(cv, t, P.x + 18, by, bw, 54, 'Stop', () => act.stop(a.id), { color: AMBER, confirm: true, busy: !live, key: 'stop_' + a.id });
}

/* ---------------- Logs ---------------- */

function logs(cv, t, m, act) {
    const top = G.TOP + 8, bottom = G.BOTTOM - 6, sp = span(cv), gap = 16, W = sp.x1 - sp.x0;
    const lw = Math.round(W * 0.2), rw = Math.round(W * 0.3), mw = W - lw - rw - 2 * gap;
    // left: which apps, which kinds
    const L = G.panel(cv, t, sp.x0, top, lw, bottom - top, 'Show');
    let y = L.y + 54;
    const allOn = m.apps.length && m.apps.every((a) => m.sel.apps.has(a.id));
    // (0.1.5: rows 40 high, 46 apart: four apps and three rows of kinds fit the panel)
    G.chip(cv, t, L.x + 14, y, L.w - 28, 40, 'All apps', allOn ? true : null, act.allApps, { key: 'all' }); y += 46;
    m.apps.forEach((a) => { G.chip(cv, t, L.x + 14, y, L.w - 28, 40, a.title, m.sel.apps.has(a.id) ? true : null, () => act.toggleApp(a.id), { key: 'app_' + a.id }); y += 46; });
    y += 8;
    cv.text('KINDS', L.x + 18, y + 14, 15, t.dim, { font: 'bold', spacing: 2 }); y += 26;
    // two a row (0.1.4: four kinds with Laps; one a row ran off the panel with three apps)
    const kw = (L.w - 28 - 8) / 2;
    KINDS.forEach(([cat, label], i) => {
        G.chip(cv, t, L.x + 14 + (i % 2) * (kw + 8), y + Math.floor(i / 2) * 46, kw, 40, label, m.sel.kinds.has(cat) ? true : null, () => act.toggleKind(cat), { key: 'kind_' + cat });
    });

    // middle: rows = picked apps x picked kinds
    const mx = sp.x0 + lw + gap;
    const M = G.panel(cv, t, mx, top, mw, bottom - top, 'Logs');
    plain(cv, t, mx, top);
    // rows with files only; apps picked that have none of the kinds picked are named on one line under them
    const rows = [], none = [];
    m.apps.filter((a) => m.sel.apps.has(a.id)).forEach((a) => {
        const ks = (a.logs || []).filter((k) => m.sel.kinds.has(k.cat) && k.files);
        if (ks.length) ks.forEach((k) => rows.push({ a, k })); else none.push(a.title);
    });
    const cx = [M.x + 18, M.x + M.w * 0.34, M.x + M.w * 0.58, M.x + M.w - 18];
    const hy = M.y + 68;
    ['APP', 'KIND', 'FILES', 'SIZE'].forEach((h, i) => cv.text(h, cx[i], hy, 15, t.dim, { font: 'bold', spacing: 2, align: i === 3 ? 'right' : 'left' }));
    let ry = hy + 14, tf = 0, tb = 0;
    const by = M.y + M.h - 72, rh = 40, more = false;
    const L1 = scrollList(cv, t, m, 'rows', rows, M.x, ry, M.w - 2, by - 52 - ry, rh + 2, (r, rowY) => {
        ry = rowY;
        const on = m.sel.row && m.sel.row.id === r.a.id && m.sel.row.cat === r.k.cat;
        if (on) cv.roundRect(M.x + 8, ry, M.w - 16, rh, 8, G.withAlpha(t.sel || t.accent, 0.22));
        cv.text(fit(cv, r.a.title, 22, cx[1] - cx[0] - 12), cx[0], ry + 28, 22, t.text, { literal: true });
        cv.text(r.k.label, cx[1], ry + 28, 22, t.text, { literal: true });
        const nt = (r.k.list || []).filter((f) => m.sel.files && m.sel.files.has(fileKey(r.a.id, r.k.cat, f.n))).length;
        cv.text(nt ? nt + ' of ' + r.k.files : String(r.k.files), cx[2], ry + 28, 22, nt ? t.sel || t.accent : r.k.files ? t.text : t.dim);
        cv.text(kb(r.k.bytes), cx[3], ry + 28, 22, r.k.files ? t.text : t.dim, { align: 'right' });
        if (cv.own && cv.target) cv.target(M.x + 8, ry, M.w - 16, rh, () => act.pickRow(r.a.id, r.k.cat), 'row_' + r.a.id + '_' + r.k.cat, 8);
    });
    ry = hy + 14 + L1.shown * (rh + 2);
    rows.forEach((r) => { tf += r.k.files; tb += r.k.bytes; });
    if (!rows.length && !none.length) cv.text(m.apps.length ? 'Pick an app and a kind on the left.' : 'No mdev app has reported yet.', cx[0], ry + 34, 22, t.dim);
    if (none.length && !more) cv.text(fit(cv, 'No logs: ' + none.join(', '), 18, M.w - 36), cx[0], ry + 26, 18, t.dim, { literal: true });
    // totals + actions (the totals count every row, shown or not)
    const bw = (M.w - 36 - 14) / 2;
    // ticked files win: then Copy / Delete act on just those
    const tk = ticked(m), nf = tk.length ? tk.length : tf, nb = tk.length ? tk.reduce((a, f) => a + f.b, 0) : tb;
    const what = nf + ' file' + (nf === 1 ? '' : 's');
    cv.text((tk.length ? 'Ticked: ' : 'Selected: ') + what + ', ' + kb(nb), M.x + 18, by - 16, 20, tk.length ? t.text : t.dim);
    const u = m.usb || {};
    const usbWhy = !u.present ? (u.why || 'no USB stick') : u.why || null;
    G.button(cv, t, M.x + 18, by, bw, 54, tk.length ? 'Copy ' + what + ' to USB' : usbWhy ? 'Copy to USB' : 'Copy to USB (' + (u.label || 'stick') + ')', act.copy, { primary: true, busy: !nf || !!usbWhy, key: 'copy' });
    G.button(cv, t, M.x + 18 + bw + 14, by, bw, 54, tk.length ? 'Delete ' + what : 'Delete', act.del, { color: t.crit, confirm: true, busy: !nf, key: 'del' });
    if (usbWhy) cv.text('USB: ' + usbWhy, M.x + M.w - 18, by - 14, 18, t.dim, { align: 'right' });

    // right: the files of the picked row, or the results of the last request
    const rx = mx + mw + gap;
    const R = G.panel(cv, t, rx, top, rw, bottom - top, m.results && m.results.length ? 'Last request' : 'Files');
    plain(cv, t, rx, top);
    if (m.results && m.results.length) {
        let yy = R.y + 70;
        m.results.slice(0, 6).forEach((r) => {
            cv.text(fit(cv, r.title, 20, R.w - 36, { font: 'bold' }), R.x + 18, yy, 20, r.ok === null ? t.dim : r.ok ? GREEN : t.crit, { font: 'bold', literal: true });
            cv.text(fit(cv, r.msg, 20, R.w - 36), R.x + 18, yy + 26, 20, t.text, { literal: true });
            yy += 62;
        });
        return;
    }
    const pick = m.sel.row && rows.find((r) => r.a.id === m.sel.row.id && r.k.cat === m.sel.row.cat);
    if (!pick) { cv.text('Tap a row to see its files.', R.x + 18, R.y + 74, 20, t.dim); return; }
    cv.text(fit(cv, pick.a.title + ' - ' + pick.k.label, 20, R.w - 36 - (m.sel.files && m.sel.files.size ? 150 : 0)), R.x + 18, R.y + 70, 20, t.dim, { literal: true });
    // a row per file: tick box, name, size, READ. A tap on the row ticks / unticks it (not one being written)
    let yy = R.y + 92;
    const rowH = 40, pillW = 76, S2 = t.sel || t.accent;
    const FL = scrollList(cv, t, m, 'files', pick.k.list || [], R.x, R.y + 92, R.w - 2, R.h - 92 - 40, rowH, (f, rowY) => {
        yy = rowY;
        const on = m.sel.files && m.sel.files.has(fileKey(pick.a.id, pick.k.cat, f.n));
        if (on) cv.roundRect(R.x + 8, yy, R.w - 16, rowH - 4, 6, G.withAlpha(S2, 0.18));
        const bx = R.x + 18, byy = yy + (rowH - 4) / 2 - 11;
        cv.roundRect(bx, byy, 22, 22, 5, on ? S2 : G.withAlpha('#ffffff', f.busy ? 0.05 : 0.12));
        if (on) { cv.line(bx + 5, byy + 11, bx + 10, byy + 16, 3, '#ffffff'); cv.line(bx + 10, byy + 16, bx + 18, byy + 6, 3, '#ffffff'); }
        cv.text(fit(cv, f.n, 19, R.w - 36 - 36 - 90 - pillW), bx + 34, yy + 26, 19, f.busy ? AMBER : t.text, { literal: true });
        cv.text(kb(f.b), R.x + R.w - 26 - pillW, yy + 26, 18, t.dim, { align: 'right' });
        const px = R.x + R.w - 14 - pillW;
        cv.roundRect(px, yy + 4, pillW, rowH - 12, (rowH - 12) / 2, G.withAlpha('#ffffff', 0.1));
        cv.text('READ', px + pillW / 2, yy + 26, 15, t.text, { align: 'center', font: 'bold', spacing: 1.5 });
        if (cv.own && cv.target) {
            // READ first: the kit takes the first target a tap falls in
            cv.target(px - 6, yy, pillW + 12, rowH - 4, () => act.read(pick.a.id, pick.k.cat, f.n), 'read_' + f.n, 6);
            if (!f.busy) cv.target(R.x + 8, yy, R.w - 16 - pillW - 16, rowH - 4, () => act.toggleFile(pick.a.id, pick.k.cat, f.n), 'tick_' + f.n, 6);
        }
    });
    yy = R.y + 92 + FL.shown * rowH;
    if (!pick.k.files) cv.text('none', R.x + 18, yy + 20, 19, t.dim);
    else if (pick.k.files > (pick.k.list || []).length && FL.first + FL.shown >= (pick.k.list || []).length) cv.text('+ ' + (pick.k.files - pick.k.list.length) + ' older (not listed)', R.x + 18, yy + 16, 18, t.dim);
    const nTick = m.sel.files ? m.sel.files.size : 0;
    if (nTick && cv.own && cv.target) {
        cv.text('Clear ticks', R.x + R.w - 18, R.y + 70, 18, S2, { align: 'right', font: 'bold' });
        cv.target(R.x + R.w - 140, R.y + 48, 130, 34, act.clearFiles, 'clear_ticks', 6);
    }
    cv.text((pick.k.list || []).some((f) => f.busy) ? 'Tap = tick for Copy / Delete.  Amber = being written.' : 'Tap = tick for Copy / Delete.', R.x + 18, R.y + R.h - 20, 16, t.dim);
}

/* ---------------- USB ---------------- */

/**
 * m.stick = usb.listStick() (null: no stick), m.usbSel = { car, app } (app: a folder name, '' = loose files),
 * m.folder = this car's folder name, m.usb = status. act: pickCar(name), pickStickApp(name), delApp(), delCar(), refresh()
 */
function stick(cv, t, m, act) {
    const top = G.TOP + 8, bottom = G.BOTTOM - 6, sp = span(cv), gap = 16, W = sp.x1 - sp.x0;
    const lw = Math.round(W * 0.28), rw = Math.round(W * 0.34), mw = W - lw - rw - 2 * gap;
    const st = m.stick, S2 = t.sel || t.accent, u = m.usb || {};
    const L = G.panel(cv, t, sp.x0, top, lw, bottom - top, 'USB stick');
    if (!st) {
        cv.text(u.why || 'No USB stick', L.x + 18, L.y + 76, 22, t.dim, { literal: true });
        cv.text('Insert a stick: its <VIN>_logs folders show here.', L.x + 18, L.y + 108, 18, t.dim);
        return;
    }
    cv.text(fit(cv, (st.label || 'stick') + (u.freeMb != null ? '   ' + u.freeMb + ' MB free' : ''), 18, L.w - 150), L.x + 18, L.y + 70, 18, t.dim, { literal: true });
    if (cv.own && cv.target) {
        cv.text('Refresh', L.x + L.w - 18, L.y + 70, 18, S2, { align: 'right', font: 'bold' });
        cv.target(L.x + L.w - 110, L.y + 48, 100, 34, act.refresh, 'stick_refresh', 6);
    }
    if (!st.cars.length) cv.text('No car folders on this stick.', L.x + 18, L.y + 112, 20, t.dim);
    scrollList(cv, t, m, 'cars', st.cars, L.x, L.y + 90, L.w - 2, L.h - 96, 52, (c, y) => {
        const tag = c.name === m.folder ? '  (this car)' : c.name === 'M2_logs' ? '  (old name)' : '';
        const label = c.name.replace(/_logs$/, '') + tag;
        G.chip(cv, t, L.x + 14, y, L.w - 32, 44, fit(cv, label, 15, L.w - 110), m.usbSel.car === c.name ? true : null, () => act.pickCar(c.name), { key: 'car_' + c.name });
    });

    // middle: the apps of the car picked
    const mx = sp.x0 + lw + gap;
    const car = st.cars.find((c) => c.name === m.usbSel.car);
    const M = G.panel(cv, t, mx, top, mw, bottom - top, car ? fit(cv, car.name, 26, mw - 60, { font: 'bold' }) : 'Apps');
    plain(cv, t, mx, top);
    if (!car) { cv.text('Pick a car folder on the left.', M.x + 18, M.y + 76, 20, t.dim); return; }
    cv.text(car.files + ' file' + (car.files === 1 ? '' : 's') + '   ' + kb(car.bytes), M.x + 18, M.y + 70, 18, t.dim);
    const rows = car.apps.map((a) => ({ name: a.name, label: a.name, files: a.files, bytes: a.bytes }));
    if (car.loose.length) rows.push({ name: '', label: 'Loose files (old Save USB, reports)', files: car.loose.length, bytes: car.loose.reduce((a, f) => a + f.b, 0) });
    let ry = M.y + 86;
    const byA = M.y + M.h - 72;
    const AL = scrollList(cv, t, m, 'apps', rows, M.x, M.y + 86, M.w - 2, byA - 30 - (M.y + 86), 44, (r, rowY) => {
        ry = rowY;
        const on = m.usbSel.app === r.name;
        if (on) cv.roundRect(M.x + 8, ry, M.w - 16, 40, 8, G.withAlpha(S2, 0.22));
        cv.text(fit(cv, r.label, 21, M.w * 0.6), M.x + 18, ry + 27, 21, t.text, { literal: true });
        cv.text(r.files + '   ' + kb(r.bytes), M.x + M.w - 20, ry + 27, 19, t.dim, { align: 'right' });
        if (cv.own && cv.target) cv.target(M.x + 8, ry, M.w - 16, 40, () => act.pickStickApp(r.name), 'sapp_' + (r.name || 'loose'), 8);
    });
    ry = M.y + 86 + AL.shown * 44;
    if (!rows.length) cv.text('Empty folder.', M.x + 18, ry + 26, 20, t.dim);
    const by = M.y + M.h - 72, bw = (M.w - 36 - 14) / 2;
    const picked = m.usbSel.app != null && rows.find((r) => r.name === m.usbSel.app);
    G.button(cv, t, M.x + 18, by, bw, 54, picked ? 'Delete ' + (picked.name || 'loose files') : 'Delete app', act.delApp, { color: t.crit, confirm: true, busy: !picked || !!u.why, key: 'del_sapp' });
    G.button(cv, t, M.x + 18 + bw + 14, by, bw, 54, 'Delete car folder', act.delCar, { color: t.crit, confirm: true, busy: !!u.why, key: 'del_car' });
    if (m.stickMsg) cv.text(fit(cv, m.stickMsg, 18, M.w - 36), M.x + 18, by - 14, 18, t.dim, { literal: true });

    // right: the files of the app picked (newest first)
    const rx = mx + mw + gap;
    const R = G.panel(cv, t, rx, top, sp.x1 - rx, bottom - top, 'Files');
    plain(cv, t, rx, top);
    if (!picked) { cv.text('Tap an app to see its files.', R.x + 18, R.y + 74, 20, t.dim); return; }
    const list = picked.name === '' ? car.loose.map((f) => Object.assign({ sub: '' }, f)) : (car.apps.find((a) => a.name === picked.name) || { list: [] }).list;
    scrollList(cv, t, m, 'sfiles', list, R.x, R.y + 52, R.w - 2, R.h - 60, 34, (f, rowY) => {
        const yy = rowY + 24;
        cv.text(fit(cv, (f.sub ? f.sub + '/' : '') + f.n, 19, R.w - 130), R.x + 18, yy, 19, t.text, { literal: true });
        cv.text(kb(f.b), R.x + R.w - 20, yy, 18, t.dim, { align: 'right' });
    });
}

/* ---------------- Read ---------------- */

/** Lines of text wrapped to w px at size (cached on the view: the same text and width each frame). */
function wrap(cv, view, size, w) {
    if (view._wrapW === w && view._wrapText === view.text) return view._lines;
    const out = [];
    String(view.text || '').replace(/\r/g, '').split('\n').forEach((line) => {
        if (!line) { out.push(''); return; }
        let rest = line.replace(/\t/g, '    ');
        while (rest.length) {
            let n = rest.length;
            if (cv.textWidth(rest, size) > w) {               // the most characters that fit, then back to a space
                let lo = 1, hi = rest.length;
                while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (cv.textWidth(rest.slice(0, mid), size) <= w) lo = mid; else hi = mid - 1; }
                n = lo;
                const sp = rest.lastIndexOf(' ', n);
                if (sp > n * 0.6) n = sp + 1;
            }
            out.push(rest.slice(0, n)); rest = rest.slice(n);
        }
    });
    view._wrapW = w; view._wrapText = view.text; view._lines = out;
    return out;
}

function reader(cv, t, m, act) {
    const top = G.TOP + 8, bottom = G.BOTTOM - 6, sp = span(cv), v = m.view;
    const P = G.panel(cv, t, sp.x0, top, sp.x1 - sp.x0, bottom - top, fit(cv, v.title + '  -  ' + v.name, 26, sp.x1 - sp.x0 - 600, { font: 'bold' }));
    const bw = 150, bh = 46, bx = P.x + P.w - 18 - bw, byy = P.y + 14;
    G.button(cv, t, bx, byy, bw, bh, 'Close', act.closeView, { key: 'close' });
    if (v.text === null) { cv.text(v.failed || 'Asking ' + v.title + ' for the file...', P.x + 24, P.y + 110, 24, v.failed ? t.crit : t.dim, { literal: true }); return; }
    const size = 20, lh = 27, tx = P.x + 24, tw = P.w - 48 - 70, ty = P.y + 76, rows = Math.floor((P.y + P.h - 16 - ty) / lh);
    const lines = wrap(cv, v, size, tw);
    const maxTop = Math.max(0, lines.length - rows);
    if (v.scroll === null || v.scroll > maxTop) v.scroll = maxTop;            // newest at the bottom, as a log grows
    if (v.scroll < 0) v.scroll = 0;
    lines.slice(v.scroll, v.scroll + rows).forEach((l, i) => cv.text(l, tx, ty + (i + 1) * lh - 7, size, /error|fatal|failed/i.test(l) ? t.crit : /warn/i.test(l) ? AMBER : t.text, { literal: true }));
    // where we are, and paging
    const sx = P.x + P.w - 18 - 44, sh = rows * lh;
    cv.roundRect(sx + 16, ty, 12, sh, 6, G.withAlpha('#ffffff', 0.06));
    if (lines.length > rows) { const hh = Math.max(30, sh * rows / lines.length), hy = ty + (sh - hh) * (v.scroll / maxTop); cv.roundRect(sx + 16, hy, 12, hh, 6, G.withAlpha(t.sel || t.accent, 0.8)); }
    const ox = bx - 2 * (bw + 12);
    G.button(cv, t, ox, byy, bw, bh, 'Older', () => act.scroll(-(rows - 2)), { busy: v.scroll <= 0, key: 'older' });
    G.button(cv, t, ox + bw + 12, byy, bw, bh, 'Newer', () => act.scroll(rows - 2), { busy: v.scroll >= maxTop, key: 'newer' });
    const info = (v.cut ? 'newest ' + kb(v.bytes - v.cut) + ' of ' + kb(v.bytes) + '   ' : kb(v.bytes) + '   ') + 'lines ' + (lines.length ? v.scroll + 1 : 0) + '-' + Math.min(lines.length, v.scroll + rows) + ' of ' + lines.length;
    cv.text(info, ox - 18, byy + 30, 18, t.dim, { align: 'right' });
}

/** The header's summary badge: how many of our apps report, how many run. */
function summary(list) {
    const run = list.filter((a) => a.state === 'running').length, stop = list.filter((a) => a.state === 'stopped').length;
    return list.length + ' APP' + (list.length === 1 ? '' : 'S') + '  ' + run + ' RUNNING' + (stop ? '  ' + stop + ' STOPPED' : '');
}

module.exports = { scrollList, apps, logs, reader, stick, summary, span, kb, wrap, ticked, fileKey, STATE, KINDS };
