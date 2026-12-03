'use strict';
/**
 * names.js - Settings > "Driver names": give Driver 1-3 a real name with an on-screen keyboard.
 *
 * The HMI's settings have no text entry, so the kit's settings sheet (GPU renderer) gets a row of the
 * app's own (ctx.settingsRow) that opens this sheet: a list of the three slots, and a keyboard for one.
 * Names are stored on the car only (hidden settings driver1Name..driver3Name, in the app's settings
 * file): nothing in the repo. The "Driver name" setting still picks the slot ("Driver 1".."Driver 3",
 * Guest, None); its rows show the typed names (labels() below).
 *
 * Typing is for a parked car: while moving (moving() true) the keys are off, as BMW's own keyboard.
 * Characters: A-Z a-z 0-9 space - . ' only, the glyphs every renderer font has. At most MAX chars.
 *
 * Sheet interface: sheet.js (draw(r, t) -> targets, move(d), press(), back(), top()).
 */
const MAX = 16;
const TEXT_MAX = 24;            // other text (a track's name, 0.1.33)
const SLOTS = [1, 2, 3];
const keyOf = (n) => 'driver' + n + 'Name';
const fallback = (n) => 'Driver ' + n;

/** A name as stored: allowed characters only, spaces tidied, at most MAX. Empty -> ''. */
function clean(s, max) {
    return String(s == null ? '' : s).replace(/[^A-Za-z0-9 .'-]/g, '').replace(/\s+/g, ' ').trim().slice(0, max || MAX);
}

/** The name of slot value v ("Driver 1".."Driver 3", "Guest", ""), with the typed names from settings S. */
function nameOf(S, v) {
    const m = /^Driver ([123])$/.exec(v || '');
    if (!m) return v || '';
    return clean(S.get(keyOf(m[1]))) || v;
}

/** Show the typed names in the "Driver name" setting's rows (the GPU settings sheet reads options live). */
function labels(S) {
    const it = S.item && S.item('driverName');
    if (!it || !it.options) return;
    it.options.forEach((o) => {
        const m = /^Driver ([123])$/.exec(o[0]);
        if (m) { const nm = clean(S.get(keyOf(m[1]))); o[1] = nm && nm !== o[0] ? o[0] + ': ' + nm : o[0]; }
    });
}

const KEYS = [
    '1234567890'.split(''),
    'QWERTYUIOP'.split(''),
    'ASDFGHJKL-'.split(''),
    ['SHIFT'].concat('ZXCVBNM.\''.split('')),
    ['SPACE', 'DEL', 'CLEAR', 'CANCEL', 'SAVE'],
];
const LABEL = { SHIFT: 'Shift', SPACE: 'Space', DEL: 'Delete', CLEAR: 'Clear', CANCEL: 'Cancel', SAVE: 'Save' };
const WIDE = { SHIFT: 1.5, SPACE: 3, DEL: 1.6, CLEAR: 1.6, CANCEL: 1.6, SAVE: 1.6 };

/**
 * The sheet. opts: { S (settings), moving() -> true while the car moves, sheet (kit sheet.js: list, pill, TOP),
 *   only: 1..3 = just the keyboard for that slot (Save / Cancel / Back close the sheet),
 *   text: { label, get() -> text, set(text) } = just the keyboard for any text (0.1.33: a new track's name; with only) }
 */
function namesSheet(opts) {
    const { S, sheet } = opts;
    const tx = opts.text || null;
    const lim = tx ? TEXT_MAX : MAX;
    const getN = (n) => clean(tx ? tx.get() : S.get(keyOf(n)), lim);
    const moving = () => { try { return !!(opts.moving && opts.moving()); } catch (e) { return false; } };
    const flat = [].concat.apply([], KEYS);
    const sh = {
        title: 'Driver names',
        slot: 0,            // 0 = the list; 1..3 = typing that slot's name
        focus: 0,           // list: row (-1 = Back); keyboard: index in flat
        text: '', shift: true, controller: false,

        edit(n) {
            const cur = getN(n);
            this.slot = n; this.text = !tx && cur === fallback(n) ? '' : cur;      // the default name: start empty
            this.shift = !this.text; this.focus = flat.indexOf('SAVE');
        },
        key(k) {
            if (k === 'CANCEL') { this.slot = 0; return opts.only || tx ? 'close' : null; }
            if (k === 'SAVE') {
                if (tx) { if (clean(this.text, lim)) tx.set(clean(this.text, lim)); }
                else { S.set(keyOf(this.slot), clean(this.text) || fallback(this.slot), 'user'); labels(S); }
                this.focus = this.slot - 1; this.slot = 0;
                return opts.only || tx ? 'close' : null;
            }
            if (moving()) return null;                         // keys off while driving (Cancel / Save stay)
            if (k === 'SHIFT') { this.shift = !this.shift; return null; }
            if (k === 'DEL') { this.text = this.text.slice(0, -1); this.shift = !this.text; return null; }
            if (k === 'CLEAR') { this.text = ''; this.shift = true; return null; }
            if (this.text.length >= lim) return null;
            const c = k === 'SPACE' ? ' ' : k.length === 1 && /[A-Z]/.test(k) && !this.shift ? k.toLowerCase() : k;
            if (c === ' ' && (!this.text || this.text.endsWith(' '))) return null;
            this.text += c;
            this.shift = c === ' ';                            // a capital after a space, small letters otherwise
            return null;
        },

        draw(r, t) {
            r.clear(t.bg);
            const targets = [], TOP = sheet.TOP, W = 1600, S0 = t.sel || t.accent;
            if (!this.slot) {
                // the three slots and their names
                r.text('Driver names', 44, TOP + 40, 32, t.text, { font: 'bold' });
                const bw = 150, bx = W - 40 - bw, by = TOP + 8;
                sheet.pill(r, t, bx, by, bw, 46, 'Back', this.controller && this.focus === -1);
                targets.push({ x: bx - 10, y: by - 6, w: bw + 20, h: 58, act: () => 'close' });
                const rows = SLOTS.map((n) => ({ label: fallback(n), value: clean(S.get(keyOf(n))) || fallback(n), kind: 'more' }));
                const rects = sheet.list(r, t, 'driverNames', rows, Math.max(0, this.focus), TOP + 74, this.controller);
                rects.forEach((q) => targets.push(Object.assign(q, { act: () => { this.edit(q.i + 1); return null; } })));
                r.text('Stored on this car only. Pick who drives in Settings > Driver name.', 44, 500, 22, t.dim, { literal: true });
                return targets;
            }
            // the name being typed
            const still = !moving();
            r.text(tx ? tx.label || 'Name' : fallback(this.slot) + ' name', 44, TOP + 40, 28, t.dim, { font: 'bold' });
            const fx = 300, fy = TOP + 6, fw = W - fx - 40, fh = 56;
            r.roundRect(fx, fy, fw, fh, 12, '#ffffff0f');
            r.strokeRoundRect(fx, fy, fw, fh, 12, 1.5, S0);
            r.text(this.text + (still ? '_' : ''), fx + 20, fy + 40, 32, t.text, { font: 'bold', literal: true });
            r.text(this.text.length + ' / ' + lim, fx + fw - 20, fy + 38, 20, t.dim, { align: 'right' });
            if (!still) r.text('Typing only while parked', fx + fw - 120, fy + 38, 22, t.warn || '#ffb31a', { align: 'right' });
            // the keys
            const y0 = TOP + 76, kh = 66, gap = 8, x0 = 40, span = W - 80;
            let i = 0;
            KEYS.forEach((row, ri) => {
                const units = row.reduce((a, k) => a + (WIDE[k] || 1), 0);
                const u = (span - gap * (row.length - 1)) / units;
                let x = x0;
                row.forEach((k) => {
                    const w = u * (WIDE[k] || 1), y = y0 + ri * (kh + gap), idx = i++;
                    const live = still || k === 'SAVE' || k === 'CANCEL';
                    const label = LABEL[k] || (k.length === 1 && /[A-Z]/.test(k) && !this.shift ? k.toLowerCase() : k);
                    const on = (this.controller && this.focus === idx) || (k === 'SHIFT' && this.shift) || (k === 'SAVE' && !this.controller);
                    sheet.pill(r, t, x, y, w, kh, label, on && live, k === 'CANCEL' ? { color: '#ff3b30' } : undefined);
                    if (!live) r.roundRect(x, y, w, kh, kh / 2, '#0000008c');
                    if (live) targets.push({ x, y, w, h: kh, act: () => { this.focus = idx; return this.key(k); } });
                    x += w + gap;
                });
            });
            return targets;
        },
        move(d) {
            this.controller = true;
            if (!this.slot) this.focus = Math.max(-1, Math.min(SLOTS.length - 1, this.focus + d));
            else this.focus = (this.focus + d + flat.length) % flat.length;
        },
        press() {
            this.controller = true;
            if (!this.slot) { if (this.focus === -1) return 'close'; this.edit(this.focus + 1); return null; }
            return this.key(flat[this.focus]);
        },
        back() { if (this.slot && !opts.only && !tx) { this.slot = 0; return null; } return 'close'; },
        top() { return !this.slot && this.focus === -1; },
    };
    if (tx) sh.title = tx.label || 'Name';
    if (opts.only || tx) sh.edit(opts.only || 1);         // the keyboard for one slot, straight away (Settings > Driver)
    return sh;
}

module.exports = { namesSheet, nameOf, labels, clean, MAX };
