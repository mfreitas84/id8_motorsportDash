'use strict';
/**
 * mdev_flap - Exhaust Flap: OPEN / CLOSE / OEM, and HOLD by re-sending the command (flap.js).
 *
 *   Header menu   OPEN | CLOSE | OEM   (the HMI's bar buttons do the same where the kit doesn't run the screen)
 *   Screen        three mode cards (tap = pick), the position read back from the DME (bar, %), and the status:
 *                 which path holds the flap, the DME's last answer or NRC, the next re-send.
 *   Settings      "Open: re-send every" / "Close: re-send every" (s): the DME takes the flap back after a few
 *                 seconds, so OPEN / CLOSE are sent again on that timer; OEM is sent once.
 *
 * SAFETY: UDS over TASU (no CAN), only 0x2F (the flap commands) and 0x22 (reads), all through uds_guard.js.
 * The flap commands are the ONE exception to "no writes while moving" (uds_guard.js top, CLAUDE.md SAFETY RULE).
 * Startup is read-only: discovery + the position every 2 s while the screen is shown. Nothing is commanded until
 * a press. "Stop all" (any app's settings) hands the flap back and ignores presses until it ends. When the app
 * stops without OEM, the DME takes the flap back on its own within seconds (no more re-sends).
 */
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const { Flap, PATH_NAME } = require('./flap');
const { UdsGuard } = require('./uds_guard');
const { SimDme } = require('./sim');
const { Debug } = require('./debug');
const { Agent } = require('./agent');              // reports to / obeys the App Manager (same file in every app)
const { UsbBridge } = require('./usb');             // the App Manager's "Copy to USB" (mdev-usb root helper)
const { Vin } = require('./vin');                   // the car's VIN: the USB folder <VIN>_logs
const brand = require('./brand');                   // the mini logo badge (same file as Track Dash / Performance)

const SCREEN = 'MAIN';
const MODES = ['open', 'close', 'oem'];
const TITLES = { open: 'Open', close: 'Close', oem: 'OEM' };
const READ_MS = 2000;

mgu.run({
    async start(ctx) {
        const log = ctx.log, S = ctx.settings;
        const dbg = new Debug(ctx);
        log.info('flap: start');

        // the car's diagnostic link, or (PC: no SOME/IP) the pretend DME in sim.js
        const bench = !(ctx.signals.hasNative && ctx.signals.hasNative());
        let link;
        if (bench) { link = new SimDme(); log.info('flap: bench (simulated DME)'); }
        else {
            const { Diag } = require('./kit/diag');
            link = new Diag(ctx.signals, log);
            link.quiet = true;
            await link.init();
        }
        const guard = new UdsGuard({ freshMs: 2000 });
        const flap = new Flap({ link, guard, log, everyMs: (mode) => 1000 * (Number(S.get(mode === 'open' ? 'openEvery' : 'closeEvery')) || 3) });
        flap.onTrace = (what, d) => dbg.event('uds ' + what, d);
        if (!bench && link.error) { flap.state.link = 'down'; flap.state.last = 'no diagnostic link: ' + link.error; }
        else flap.init().catch((e) => log.warn('flap: ' + e));

        const vin = new Vin(ctx); vin.start();
        let paused = false, toastMsg = '', toastT = 0;
        const toast = (s) => { toastMsg = s; toastT = Date.now(); };
        // App Manager: Stop = the flap handed back to the DME and nothing sent or read until Resume (no process exit)
        const agent = new Agent(ctx, {
            usb: new UsbBridge(log, { folder: () => vin.folder() }),
            onStop: () => { flap.panic(); toast('Stopped by App Manager: flap handed back to the DME'); },
            onResume: () => toast('Resumed'),
        });
        const pick = (mode) => {
            dbg.event('action ' + mode);
            if (paused) return toast('Stop all is on: nothing is sent');
            if (agent.stopped) return toast('Stopped by App Manager: nothing is sent');
            if (flap.state.kind === 'none' && flap.state.mhd === false) return toast('No electric flap on this car');
            flap.set(mode);
        };
        if (ctx.onPanic) ctx.onPanic((on) => { paused = !!on; if (on) { flap.panic(); toast('Stop all: flap handed back to the DME'); } });
        if (ctx.onTab) ctx.onTab((i) => pick(MODES[i]));
        ctx.ui.onClick('BTN_OPEN', () => pick('open'));
        ctx.ui.onClick('BTN_CLOSE', () => pick('close'));
        ctx.ui.onClick('BTN_OEM', () => pick('oem'));
        if (ctx.hideButton) ['BTN_OPEN', 'BTN_CLOSE', 'BTN_OEM'].forEach((b) => ctx.hideButton(b));
        ctx.ui.onVisible((name, on) => dbg.event('screen ' + name + (on ? ' shown' : ' hidden')));

        let lastRead = 0;
        ctx.loop(SCREEN, 10, () => {
            const t = ctx.theme(), now = Date.now(), st = flap.state;
            // the position, every READ_MS, only while the screen is shown (this loop runs only then)
            if (now - lastRead > READ_MS && st.link !== 'down' && !agent.stopped) { lastRead = now; flap.readPosition(); }
            const cv = ctx.canvas(1600, 520).clear(t.bg);
            G.frame(cv, t, MODES.map((m) => TITLES[m]), MODES.indexOf(st.mode),
                [brand.miniBadge(), ctx.spec && ctx.spec.version && { text: 'v' + ctx.spec.version, color: 'dim' }, bench && { text: 'SIM' }, paused && { text: 'STOP ALL', color: t.crit }]);
            draw(cv, t, st, now, pick, S);
            agent.banner(cv, t, G.TOP + 6);
            if (now - toastT < 2500 && toastMsg) {
                const w = Math.min(1200, cv.textWidth(toastMsg, 26) + 60), x = (1600 - w) / 2, y = G.BOTTOM - 70;
                cv.roundRect(x, y, w, 52, 10, G.withAlpha('#000000', 0.85));
                cv.text(toastMsg, 800, y + 35, 26, t.text, { align: 'center' });
            }
            return ctx.ui.image('MAIN_GFX', cv);
        });

        dbg.startup({ bench, link: bench ? 'sim' : link.error || 'proxy built' });
        dbg.stats(() => Object.assign({ paused, stopped: agent.stopped }, flap.state));
        dbg.settingsRow();
        log.info('flap: ready');
    },
});

/* ---------------- the screen ---------------- */

/** Only the first box of a page keeps the theme's tricolour stripe (as Track Dash). */
function plain(cv, t, x, y) {
    x = Math.round(x); y = Math.round(y);
    cv.fillRect(x, y, 81, 6, t.bg);
    cv.fillRect(x, y, 81, 6, G.withAlpha('#b4bccc', 0.07));
    cv.fillRect(x, y + 2, 82, 1.5, G.withAlpha('#ffffff', 0.9));
}

function draw(cv, t, st, now, pick, S) {
    const top = G.TOP + 8, bottom = G.BOTTOM - 6, x0 = 16, W = 1568, gap = 16;
    const S2 = t.sel || t.accent;

    // three mode cards
    const ch = 150, cw = (W - 2 * gap) / 3;
    MODES.forEach((m, i) => {
        const x = x0 + i * (cw + gap), on = st.mode === m;
        cv.roundRect(x, top, cw, ch, 14, on ? S2 : G.withAlpha('#ffffff', 0.06));
        if (!on) cv.strokeRoundRect(x, top, cw, ch, 14, 1.5, G.withAlpha('#ffffff', 0.18));
        cv.text(TITLES[m].toUpperCase(), x + cw / 2, top + 78, 52, on ? '#ffffff' : t.text, { align: 'center', font: 'bold', spacing: 3 });
        const sub = m === 'oem' ? 'the DME decides' : 're-sent every ' + (S.get(m === 'open' ? 'openEvery' : 'closeEvery') || 3) + ' s';
        cv.text(sub, x + cw / 2, top + 116, 22, on ? G.withAlpha('#ffffff', 0.85) : t.dim, { align: 'center' });
        if (cv.own && cv.target) cv.target(x, top, cw, ch, () => pick(m), 'mode_' + m, 14);
    });

    // position read back
    const py = top + ch + 16, ph = bottom - py, pw = 760;
    const P = G.panel(cv, t, x0, py, pw, ph, 'Flap position');
    const bx = P.x + 24, bw = P.w - 48, by = P.y + 70, bh = 44;
    cv.roundRect(bx, by, bw, bh, 8, G.withAlpha('#ffffff', 0.08));
    // the bands: <= 20 % open, >= 80 % closed
    cv.roundRect(bx, by, bw * 0.2, bh, 8, G.withAlpha('#2ecc40', 0.18));
    cv.roundRect(bx + bw * 0.8, by, bw * 0.2, bh, 8, G.withAlpha('#ff3b30', 0.18));
    const fresh = typeof st.pct === 'number' && now - st.pctAt < 6000;
    if (fresh) { const px = bx + bw * Math.max(0, Math.min(100, st.pct)) / 100; cv.fillRect(px - 3, by - 6, 6, bh + 12, t.text); }
    cv.text('open', bx + 8, by + bh + 26, 18, t.dim);
    cv.text('closed', bx + bw - 8, by + bh + 26, 18, t.dim, { align: 'right' });
    const lab = fresh ? Flap.label(st.pct) : null;
    cv.text(fresh ? Math.round(st.pct) + ' %' : '--', bx, P.y + P.h - 22, 44, fresh ? t.text : t.dim, { font: 'num' });
    cv.text(lab ? lab : st.kind === 'none' ? 'no electric flap on this car' : st.kind === null ? 'looking for the flap...' : 'no read-back yet',
        bx + 150, P.y + P.h - 26, 26, lab ? t.text : t.dim, { font: lab ? 'bold' : undefined });

    // status
    const sx = x0 + pw + gap, sw = x0 + W - sx;
    const Q = G.panel(cv, t, sx, py, sw, ph, 'Status');
    plain(cv, t, sx, py);
    const line = (i, a, b, c) => { cv.text(a, Q.x + 24, Q.y + 74 + i * 36, 20, t.dim, { font: 'bold', spacing: 1.2 }); cv.text(b, Q.x + 190, Q.y + 74 + i * 36, 24, c || t.text); };
    const path = st.holding ? PATH_NAME[st.holding] : st.kind === 'regulated' || st.kind === 'plain' ? PATH_NAME[st.kind] + ' (found)' : st.kind === 'none' ? 'none found' : 'looking...';
    line(0, 'PATH', path);
    const hold = st.mode === 'oem' ? 'DME controls the flap' : st.nextAt ? 'held, re-send in ' + Math.max(0, (st.nextAt - now) / 1000).toFixed(1) + ' s' : 'not held';
    line(1, 'HOLD', hold, st.mode !== 'oem' && !st.nextAt ? t.crit : t.text);
    line(2, 'DME SAID', st.last || '--', /refused|no reply|no diagnostic/.test(st.last) ? t.crit : t.text);
    line(3, 'LINK', st.link === 'down' ? 'no diagnostic link' : st.link === 'ok' ? 'TASU ok   ' + st.sent + ' sent' + (st.refused ? ', ' + st.refused + ' refused by gate' : '') : 'connecting...', st.link === 'down' ? t.crit : t.dim);
}
