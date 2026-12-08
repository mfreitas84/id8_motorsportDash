'use strict';
/**
 * preview_settings.js - PNGs of an app's Settings as the car's GPU renderer draws them (the kit's listSheet),
 * for the "preview before visual changes" rule: the main list (top and bottom) and every settings "group".
 *
 *   node tools/preview_settings.js [appId] [outDir]      (defaults: mdev_trackdash, preview/settings)
 *
 * PC canvas stand-ins for the GPU recorder's clip / noclip are below. App rows (ctx.settingsRow) are not
 * known here: for mdev_trackdash a "Diagnostics" row stands in for them.
 */
const path = require('path'), fs = require('fs');
const root = path.join(__dirname, '..');
const appId = process.argv[2] || 'mdev_trackdash', outDir = path.resolve(process.argv[3] || path.join(root, 'preview', 'settings'));
fs.mkdirSync(outDir, { recursive: true });
const K = (m) => require(path.join(root, 'kit/runtime', m));
const { Canvas } = K('canvas'), { listSheet } = K('sheet'), themes = K('themes');
const app = JSON.parse(fs.readFileSync(path.join(root, 'apps', appId, 'app.json'), 'utf8'));
const vals = {}; app.settings.forEach((s) => { vals[s.key] = s.default; });
const settings = {
  schema: app.settings, get: (k) => vals[k], set: (k, v) => { vals[k] = v; }, shown: (s) => !s.hidden,
  item: (k) => app.settings.find((x) => x.key === k),
  display: (k) => { const s = app.settings.find((x) => x.key === k); if (s.type === 'choice') return s.options.find((o) => o[0] === vals[k])[1]; return vals[k] + (s.unit ? ' ' + s.unit : ''); },
};
const t = (themes.theme || themes.default.theme)('m_tricolour');
// the app's own rows (ctx.settingsRow) aren't in app.json: Track Dash's Diagnostics row stands in for them
const extra = () => (appId === 'mdev_trackdash' ? [{ label: 'Diagnostics', value: 'no USB stick', open: () => null }] : []);
// the app's top rows (Track Dash: Driver, Warnings, menus.js) through the same hook the car uses
const fakeCtx = {};
const hasMenus = fs.existsSync(path.join(root, 'apps', appId, 'menus.js'));     // Track Dash, Performance
if (hasMenus) require(path.join(root, 'apps', appId, 'menus')).install(fakeCtx, settings, () => false, K('sheet'));
// Track Dash's / Performance's "Save to USB" row (main.js, TD 0.1.48 / Perf 1.0.4) after Driver / Warnings: a stand-in, like Diagnostics
const usbStandIn = appId === 'mdev_trackdash' || appId === 'mdev_perf' ? [{ label: 'Save to USB', value: 'no USB stick', open: () => null }] : [];
const first = () => (fakeCtx.kitFirstRows ? fakeCtx.kitFirstRows() : []).concat(usbStandIn);
// the GPU recorder's clip / noclip, on the PC canvas: keep what was outside the clip rows as it was
Canvas.prototype.clip = function (x, y, w, h) { this._clip = { y: Math.round(y), h: Math.round(h), snap: Uint8Array.from(this.d) }; };
Canvas.prototype.noclip = function () {
  const c = this._clip; if (!c) return; const row = this.w * 4;
  this.d.set(c.snap.subarray(0, c.y * row), 0);
  const y1 = Math.min(this.h, c.y + c.h); this.d.set(c.snap.subarray(y1 * row), y1 * row);
  this._clip = null;
};
const shot = (sh, name, focus) => {
  for (let i = 0; i < 40; i++) { const cv = new Canvas(1600, 520); cv.clear(t.bg); sh.draw(cv, t); if (i === 39) fs.writeFileSync(path.join(outDir, name), cv.png()); }
};
const sh = listSheet(settings, 'Settings', { version: app.version, extra, first });
shot(sh, 'settings-1-main.png');
// scroll to the bottom half of the main list
sh.focus = sh.rows().length - 1; shot(sh, 'settings-2-main-bottom.png');
// every group: its list, top and (when longer than a screen) bottom
const groups = Array.from(new Set(app.settings.filter((x) => x.group && !x.hidden).map((x) => x.group)));
groups.forEach((g, i) => {
  const s = listSheet(settings, 'Settings', { version: app.version, extra, first }); s.group = g; s.focus = 0;
  const slug = g.toLowerCase().replace(/[^a-z0-9]+/g, '-'), n = s.rows().length;
  shot(s, 'settings-' + (3 + 2 * i) + '-' + slug + '.png');
  if (n > 5) { s.focus = n - 1; shot(s, 'settings-' + (4 + 2 * i) + '-' + slug + '-bottom.png'); }
});
// the Driver menu (menus.js) and the keyboard (names.js); Track Dash also the Warnings menu
if (hasMenus) {
  const rows = first();
  vals.driver2Name = 'Alex';
  const drv = rows.find((r) => r.label === 'Driver').open();
  shot(drv, 'settings-menu-1-driver.png');
  const names = require(path.join(root, 'apps', appId, 'names'));
  const kb = names.namesSheet({ S: settings, sheet: K('sheet'), moving: () => false, only: 1 });
  'Sam R'.split('').forEach((c) => kb.key(c === ' ' ? 'SPACE' : c.toUpperCase()));
  shot(kb, 'settings-menu-2-keyboard.png');
  const w = rows.find((r) => r.label === 'Warnings');
  if (w) {
    const wr = w.open();
    shot(wr, 'settings-menu-3-warnings.png');
    wr.focus = 1; wr.choose(); shot(wr, 'settings-menu-4-warning-coolant.png');
  }
}
console.log('settings previews in ' + outDir);
