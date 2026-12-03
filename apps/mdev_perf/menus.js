'use strict';
/**
 * menus.js - two rows at the TOP of Settings (0.1.24), each opening its own settings list, so the main list
 * stays short:
 *   Driver    who drives ("Driver name") + the three names, each with the on-screen keyboard (names.js)
 *   Warnings  "repeat every", then one entry per warning (Coolant, Oil, Tyre temp, Tyre pressure, Engine cold),
 *             each with On / Show for / Priority / Colour (alerts.js)
 *
 * Their settings are "hidden" in app.json (so neither the main list nor the HMI's own settings screen shows
 * them) and shown here through the kit's own listSheet, over a view of the settings that lists only them.
 * The rows go first (after the kit's own, e.g. Stop all) by wrapping ctx.kitFirstRows, as the kit does for
 * its safe-mode row. Only where the kit draws Settings (the GPU renderer); elsewhere the defaults apply.
 */
const names = require('./names');

/** The settings S seen with only `keys` (in app.json order), all shown; reads / writes go to S itself. */
function view(S, keys, relabel) {
    const v = Object.create(S);
    v.schema = S.schema.filter((s) => keys.indexOf(s.key) >= 0).map((s) => Object.assign({}, s, relabel && relabel[s.key] ? { label: relabel[s.key] } : {}));
    v.item = (k) => v.schema.find((s) => s.key === k);
    v.shown = () => true;
    v.set = (k, x, by) => S.set(k, x, by);        // through S itself: one settings file, one history
    // the "Driver name" rows show the typed names: options shared with S's own item (names.labels updates them)
    v.schema.forEach((s) => { const o = S.item(s.key); if (o && o.options) s.options = o.options; });
    return v;
}

/** The sheet's own title at its top left (the kit's listSheet shows it only inside a group or a value list). */
function titled(kit, sh, title) {
    const draw = sh.draw.bind(sh);
    sh.draw = (r, t) => {
        const out = draw(r, t);
        if (!sh.open && !sh.group && !sh.child) r.text(title, 44, kit.TOP + 40, 32, t.text, { font: 'bold' });
        return out;
    };
    return sh;
}

/**
 * Add the rows. ctx: the app's ctx; S: ctx.settings; moving(): true while the car moves (keys off then);
 * kitSheet: the kit's sheet.js (default: the package's ./kit/sheet). The "who is driving" row says what the name is
 * for in the words of the app's own "driverName" label: "(shown on the Dash)", "(saved with each run)".
 * The Warnings row only in an app with warning settings (al...): the same file in Track Dash and Performance.
 * Returns false where the kit draws no Settings sheet (nothing added).
 */
function install(ctx, S, moving, kitSheet) {
    const it = S.item && S.item('driverName'), why = it && /\([^)]*\)\s*$/.exec(it.label || '');
    const who = 'Who is driving' + (why ? ' ' + why[0].trim() : '');
    let kit = kitSheet;                         // (tests / PC previews pass kit/runtime/sheet.js)
    if (!kit) try { kit = require('./kit/sheet'); } catch (e) { return false; }
    if (!kit.listSheet) return false;

    const driverRow = {
        label: 'Driver',
        value: () => names.nameOf(S, S.get('driverName')) || 'none shown',
        open: () => {
            names.labels(S);
            return titled(kit, kit.listSheet(view(S, ['driverName'], { driverName: who }), 'Driver', {
                extra: () => [1, 2, 3].map((n) => ({
                    label: 'Driver ' + n + ' name',
                    value: () => names.nameOf(S, 'Driver ' + n),
                    open: () => names.namesSheet({ S, sheet: kit, moving, only: n }),
                })),
            }), 'Driver');
        },
    };
    const warnKeys = S.schema.filter((s) => s.key === 'alRepeat' || /^al(Cool|Oil|TyreT|TyreP|Cold)/.test(s.key)).map((s) => s.key);
    const warningsRow = {
        label: 'Warnings',
        value: () => {
            const on = ['Cool', 'Oil', 'TyreT', 'TyreP', 'Cold'].filter((k) => S.get('al' + k + 'On') !== false).length;
            return on + ' of 5 on';
        },
        open: () => titled(kit, kit.listSheet(view(S, warnKeys), 'Warnings'), 'Warnings'),
    };

    const before = ctx.kitFirstRows;
    const rows = warnKeys.length ? [driverRow, warningsRow] : [driverRow];
    ctx.kitFirstRows = () => (typeof before === 'function' ? before() : []).concat(rows);
    return true;
}

module.exports = { install, view, titled };
