'use strict';
/**
 * screens.js - the screen gallery in git: every app's screens with demo / made-up data, as PNGs in docs/screens/<app>/
 * plus docs/screens/README.md (the index, one section per app). Run it again after a visual change.
 *
 *   node tools/screens.js
 *
 * What it runs (all on the PC, no car, no SDK):
 *   - kit/tools/build.py <app> --preview-only, then kit/tools/preview.js with demo data, every header page (the HMI's
 *     software path: page buttons are left out there, as on a unit without the Store's renderer)
 *   - the GPU-path previews (buttons drawn, as on the car with mgu-render): tools/preview_dash.js, preview_laps.js,
 *     preview_perf.js, preview_manager.js, preview_settings.js, preview_gps_diag.js, preview_overlay.js
 * No real names, VINs or positions: demo data, "Driver 1" style names, public circuits.
 */
const fs = require('fs'), path = require('path'), os = require('os'), { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'docs', 'screens');
const PY = process.platform === 'win32' ? 'python' : 'python3';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mdev-screens-'));
const APPS_DIR = path.join(TMP, 'shm');                 // the agents' shared folder (the App Manager reads it)
fs.mkdirSync(APPS_DIR);
const ENV = Object.assign({}, process.env, { MDEV_APPS_DIR: APPS_DIR });

const run = (cmd, args, quiet) => {
    try { return execFileSync(cmd, args, { cwd: ROOT, env: ENV, stdio: quiet ? 'pipe' : ['ignore', 'pipe', 'pipe'], timeout: 240000 }).toString(); }
    catch (e) { console.log('  ! ' + cmd + ' ' + args.join(' ') + ': ' + (e.stderr ? String(e.stderr).split('\n').slice(-3).join(' ') : e.message)); return ''; }
};
const spec = (app) => JSON.parse(fs.readFileSync(path.join(ROOT, 'apps', app, 'app.json'), 'utf8'));
const pagesOf = (s) => {
    const b = [];
    (s.screens || []).forEach((x) => (x.buttons || []).forEach((y) => b.push(y)));
    const pg = b.find((x) => x[0] === 'BTN_PAGE');
    return pg ? String(pg[1]).split('/').map((x) => x.trim()) : [s.title || 'Screen'];
};
const slug = (x) => String(x).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

const gallery = {};                                     // app -> [{ file, label }]
function add(app, src, name, label) {
    if (!fs.existsSync(src)) { console.log('  ! missing ' + src); return; }
    const dir = path.join(OUT, app);
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(src, path.join(dir, name));
    (gallery[app] = gallery[app] || []).push({ file: app + '/' + name, label });
}
/** Every PNG of a folder, in name order, with labels from the file name (or a map). */
function addAll(app, dir, prefix, labels) {
    if (!fs.existsSync(dir)) return;
    fs.readdirSync(dir).filter((f) => /\.png$/.test(f)).sort().forEach((f) => {
        const base = f.replace(/\.png$/, '');
        const words = base.replace(/^[a-z]+-(\d+[a-z]?\d*-)?/, '').replace(/^(menu|color)-(\d+-)?/, '').replace(/-/g, ' ') || base;
        const kind = /^settings/.test(base) ? 'Settings: ' : /^overlay/.test(base) ? 'Warning overlay: ' : '';
        add(app, path.join(dir, f), prefix + base + '.png', (labels && labels[base]) || kind + words);
    });
}

/** The kit preview: every header page (software path), demo data. sets: --set key=value. Returns the PNGs. */
function kitPages(app, sets, names) {
    const s = spec(app), pages = names || pagesOf(s), out = path.join(TMP, app + '-kit');
    const steps = ['wait=8', 'render'];
    for (let i = 1; i < pages.length; i++) steps.push('BTN_PAGE', 'wait=2', 'render');
    const args = ['kit/tools/preview.js', path.join('dist', app), out].concat(steps);
    Object.keys(sets || {}).forEach((k) => args.push('--set', k + '=' + sets[k]));
    run('node', args, true);
    const shots = fs.existsSync(out) ? fs.readdirSync(out).filter((f) => /^main_gfx-\d+\.png$/.test(f)).sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0])) : [];
    return shots.map((f, i) => ({ file: path.join(out, f), label: pages[i] || 'Screen ' + (i + 1) }));
}

// ---- clean out the old gallery ---------------------------------------------------------------------------------
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const APPS = fs.readdirSync(path.join(ROOT, 'apps')).filter((a) => fs.existsSync(path.join(ROOT, 'apps', a, 'app.json'))).sort();
APPS.forEach((a) => { console.log('build ' + a); run(PY, ['kit/tools/build.py', a, '--preview-only'], true); });

// ---- Track Dash --------------------------------------------------------------------------------------------------
if (APPS.includes('mdev_trackdash')) {
    const A = 'mdev_trackdash';
    console.log(A);
    // the splash (the first frame, default 4 s)
    const sp = path.join(TMP, 'td-splash');
    run('node', ['kit/tools/preview.js', 'dist/' + A, sp, 'wait=1', 'render'], true);
    add(A, path.join(sp, 'main_gfx-0.png'), '00-splash.png', 'Splash at the app start (Settings: Splash screen at start)');
    // GPU path: the Dash with its REC LOG button
    const pd = path.join(TMP, 'td-dash');
    run('node', ['tools/preview_dash.js', pd], true);
    add(A, path.join(pd, 'dash.png'), '01-dash.png', 'Dash (demo car on the demo circuit, lap timing)');
    add(A, path.join(pd, 'dash-rec.png'), '02-dash-recording.png', 'Dash while REC LOG records (STOP LOG, REC timer in the header)');
    add(A, path.join(pd, 'dash-predict-ahead.png'), '03-dash-predict-ahead.png', 'Dash lap prediction: ahead of the track best (green)');
    add(A, path.join(pd, 'dash-predict-behind.png'), '04-dash-predict-behind.png', "Dash lap prediction: behind the selected driver's best (red)");
    add(A, path.join(pd, 'dash-3d.png'), '05-dash-3d.png', 'Dash map in 3D: the track with its hills (made up here), the car on it');
    add(A, path.join(pd, 'dash-splits.png'), '06-dash-splits.png', 'Dash map with the sector splits (violet)');
    add(A, path.join(pd, 'dash-3d-splits.png'), '07-dash-3d-splits.png', 'Dash map in 3D with the sector splits');
    // every header page from the kit preview (software path)
    kitPages(A, { splashS: 0, alColdOn: false }, ['Dash', 'Laps', 'Analysis', 'Tracks', 'Stats']).forEach((p, i) => add(A, p.file, '1' + i + '-page-' + slug(p.label) + '.png', p.label + ' page (software path: page buttons left out)'));
    const right = path.join(TMP, A + '-tyres');
    run('node', ['kit/tools/preview.js', 'dist/' + A, right, 'wait=8', 'render', '--set', 'splashS=0', '--set', 'alColdOn=false', '--set', 'rightBox=tyres'], true);
    add(A, path.join(right, 'main_gfx-0.png'), '15-dash-tyres.png', 'Dash with the Tyres box on the right (Settings: Dash right box)');
    const hot = path.join(TMP, A + '-hot');
    run('node', ['kit/tools/preview.js', 'dist/' + A, hot, 'wait=8', 'render', '--set', 'splashS=0', '--set', 'alColdOn=false', '--set', 'coolWarn=20', '--set', 'oilWarn=15', '--set', 'alCoolOn=false', '--set', 'alOilOn=false'], true);
    add(A, path.join(hot, 'main_gfx-0.png'), '16-dash-temps-over-limit.png', 'Coolant / oil tiles over their Settings limits (amber; red from +8 / +10 degC)');
    // laps page + lap popups (GPU path)
    const pl = path.join(TMP, 'td-laps');
    run('node', ['tools/preview_laps.js', pl], true);
    addAll(A, pl, '2-', { 'laps-page': 'Laps page: a session of laps, best green, Export overlay / Clear session', 'laps-empty': 'Laps page before the first lap', 'laps-sectors': 'Laps page: Sectors view (thirds), purple = fastest sector', 'laps-sectors-own': 'Laps page: Sectors view with own splits, best sectors together', 'laps-two-tracks': 'Laps page: two tracks in one session (Track column, filters)', 'laps-scrolled': 'Laps page: the list scrolled', 'laps-filter-menu': 'Laps page: Run filter open', 'laps-filtered': 'Laps page: filtered by driver and track (3 of 12 laps)', 'laps-selected-estoril': 'Laps page: a lap selected, its info on the right',
        'popup-best': 'Lap popup: session best', 'popup-slower': 'Lap popup: slower lap', 'popup-track-best': 'Lap popup: new track best',
        'popup-approx': 'Lap popup: car GPS lap (approx)',
        'layout-white': 'Laps page: track layout, white', 'layout-speed': 'Laps page: track layout coloured by speed',
        'layout-g': 'Laps page: track layout coloured by total G',
        'layout-glat': 'Laps page: track layout coloured by lateral G', 'layout-glong': 'Laps page: track layout coloured by longitudinal G', 'layout-menu-open': 'Laps page: track layout colour drop-down',
        'layout-zoom-2x': 'Laps page: track layout zoomed 2x (double tap)', 'layout-zoom-4x': 'Laps page: track layout zoomed 4x',
        'layout-3d-height': 'Laps page: track layout in 3D, coloured by height (Estoril, real heights from Copernicus 30 m)', 'layout-3d-speed': 'Laps page: 3D, coloured by speed',
        'layout-splits-2d': 'Laps page: track layout with the sector splits (violet)', 'layout-splits-3d': 'Laps page: 3D with the sector splits',
        'layout-3d-turned': 'Laps page: 3D turned and tilted by a drag, longitudinal G', 'layout-3d-no-heights': 'Laps page: 3D with no heights yet (asking for terrain data)' });
    // Analysis page (1.0.14): two made-up laps of Estoril
    const pa = path.join(TMP, 'td-analysis');
    run('node', ['tools/preview_analysis.js', pa], true);
    addAll(A, pa, '2-', { 'analysis-compare': 'Analysis: lap A vs lap B by distance (speed, delta, throttle, brake), sectors, the line at the hairpin',
        'analysis-zoom': 'Analysis: zoomed 4x on the hairpin', 'analysis-engine': 'Analysis: rpm, gear, steering, lateral G',
        'analysis-single': 'Analysis: one lap (no lap B)', 'analysis-pick-b': 'Analysis: lap B picker (best ever, session laps)',
        'analysis-graphs': 'Analysis: graphs picker', 'analysis-old-lap': 'Analysis: laps recorded before 1.0.14 (speed / G only, times from speed)',
        'analysis-empty': 'Analysis: no lap yet', 'analysis-splits': 'Analysis: own sector splits (Split here), 6 sectors',
        'analysis-scroll-top': 'Analysis: 8 graphs, 4 shown (scroll bar on the right)', 'analysis-scroll-down': 'Analysis: 8 graphs, scrolled down',
        'analysis-graphs-many': 'Analysis: Graphs picker, any number of graphs' });
    // Tracks page: records under the map (1.0.6)
    const pt = path.join(TMP, 'td-tracks');
    run('node', ['tools/preview_tracks.js', pt], true);
    addAll(A, pt, '2-', { 'tracks-records': 'Tracks page: best lap / top speed with date, driver, weather', 'tracks-records-no-weather': 'Tracks page: a record before its weather is fetched',
        'tracks-no-laps': 'Tracks page: a track with no timed lap yet',
        'tracks-3d': 'Tracks page: Estoril in 3D with its real heights',
        'tracks-3d-nordschleife': 'Tracks page: the Nordschleife in 3D (RLP 1 m LiDAR heights)', 'tracks-3d-jarama': 'Tracks page: Jarama in 3D (IGN 5 m LiDAR heights)',
        'tracks-splits-2d': 'Tracks page: the sector splits (violet) on the map', 'tracks-splits-3d': 'Tracks page: the sector splits in 3D', 'tracks-stage-drawing-2d': 'Tracks page: a new stage being drawn (2D)',
        'tracks-stage-drawing-3d': 'Tracks page: a new stage being drawn in 3D (its USB GPS heights, made up here)' });
    // warning overlays over the Dash
    const po = path.join(TMP, 'td-overlay');
    const dashPng = path.join(right.replace('-tyres', '-kit'), 'main_gfx-0.png');
    if (fs.existsSync(dashPng)) run('node', ['tools/preview_overlay.js', dashPng, po], true);
    addAll(A, po, '3-');
    // GPS diagnostics
    const pg = path.join(TMP, 'td-gps');
    run('node', ['tools/preview_gps_diag.js', pg], true);
    addAll(A, pg, '4-', { 'gps-diag-1-both': 'Settings > GPS diagnostics: car GPS and USB GPS with a fix', 'gps-diag-2-nofix': 'Settings > GPS diagnostics: no fix yet' });
    // settings (GPU path: the kit's list, every group, Driver / Warnings menus, keyboard)
    const ps = path.join(TMP, 'td-settings');
    run('node', ['tools/preview_settings.js', A, ps], true);
    addAll(A, ps, '5-');
}

// ---- Performance -------------------------------------------------------------------------------------------------
if (APPS.includes('mdev_perf')) {
    const A = 'mdev_perf';
    console.log(A);
    const pp = path.join(TMP, 'perf');
    run('node', ['tools/preview_perf.js', pp], true);
    addAll(A, pp, '', {
        'perf-1-run': 'Run page: the newest run, its ranges and graph', 'perf-2-history': 'History: every run, best of each range green',
        'perf-2b-summary': 'Run summary: ranges (time / distance / slope) and drag distances',
        'perf-2b2-summary-graph': 'Run summary with Graph: the whole run instead of the distances',
        'perf-2c-range-0-100': 'Range detail 0-100: 10 km/h blocks and its graph', 'perf-2d-range-100-200': 'Range detail 100-200',
        'perf-2e-range-250-300': 'Range detail 250-300', 'perf-2e2-compare-pick': 'Range Compare: the other runs with this range, fastest first',
        'perf-2e3-compare': 'Range compared with another run (amber): graph and BLOCK / ABSOLUTE side by side', 'perf-2f-summary-rolling': 'Summary of a rolling run (only 100-200 timed)',
        'perf-2g-summary-mixed-slope': 'PARTIAL run: 100-200 downhill, the other ranges valid',
        'perf-2h-range-valid-in-invalid-run': 'A valid range inside a PARTIAL run', 'perf-3-empty': 'Run page before the first run',
        'perf-4-nogps-popup': 'No USB GPS: the popup', 'perf-5-nogps-grayed': 'No USB GPS: pages grayed until it is detected' });
    const ps = path.join(TMP, 'perf-settings');
    run('node', ['tools/preview_settings.js', A, ps], true);
    addAll(A, ps, '6-');
}

// ---- Exhaust Flap ------------------------------------------------------------------------------------------------
if (APPS.includes('mdev_flap')) {
    const A = 'mdev_flap';
    console.log(A);
    kitPages(A, { splashS: 0 }).forEach((p, i) => add(A, p.file, '0' + i + '-page-' + slug(p.label) + '.png', p.label + ' (software path, demo)'));
    const ps = path.join(TMP, 'flap-settings');
    run('node', ['tools/preview_settings.js', A, ps], true);
    addAll(A, ps, '5-');
}

// ---- App Manager (reads what the other apps' agents wrote while their previews ran) -------------------------------
if (APPS.includes('mdev_manager')) {
    const A = 'mdev_manager';
    console.log(A);
    // the other apps run meanwhile (their agents write live status into APPS_DIR, as on the car)
    const { spawn } = require('child_process');
    const kids = APPS.filter((a) => a !== A).map((a) => spawn('node', ['kit/tools/preview.js', 'dist/' + a, path.join(TMP, a + '-live'),
        'wait=40', 'render', '--set', 'splashS=0', '--set', 'alColdOn=false'], { cwd: ROOT, env: ENV, stdio: 'ignore' }));
    const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    sleep(4000);
    // made-up logs in their data folders (the previews start with empty ones), so the Logs page has files to list
    const seed = (a, rel, kb, hoursAgo) => {
        const f = path.join(TMP, a + '-live', rel);
        fs.mkdirSync(path.dirname(f), { recursive: true });
        const line = 'demo,' + '0'.repeat(60) + '\n';
        fs.writeFileSync(f, line.repeat(Math.max(1, Math.round(kb * 1024 / line.length))));
        const t = (Date.now() - hoursAgo * 3600e3) / 1000; fs.utimesSync(f, t, t);
    };
    if (APPS.includes('mdev_trackdash')) {
        seed('mdev_trackdash', 'mdev_trackdash.log', 28, 0.1); seed('mdev_trackdash', 'debug/20261206-101500.log', 122, 20);
        seed('mdev_trackdash', 'logs/20261206-102000.csv', 670, 20); seed('mdev_trackdash', 'logs/can_log_20261206-102000.csv', 630, 20);
        seed('mdev_trackdash', 'logs/gps10_20261206-102000.csv', 210, 20); seed('mdev_trackdash', 'laps/laps_s1.csv', 2, 20); seed('mdev_trackdash', 'overlay/overlay_s1.csv', 380, 20);
    }
    if (APPS.includes('mdev_perf')) { seed('mdev_perf', 'mdev_perf.log', 9, 0.2); seed('mdev_perf', 'runs/runs.csv', 3, 3); seed('mdev_perf', 'runs/run_1.csv', 41, 3); }
    if (APPS.includes('mdev_flap')) seed('mdev_flap', 'mdev_flap.log', 6, 0.3);
    sleep(14000);
    const pm = path.join(TMP, 'manager');
    run('node', ['tools/preview_manager.js', pm], true);
    addAll(A, pm, '1-', { 'manager-1-apps': 'Apps: our apps, state, memory, CPU, Stop / Resume', 'manager-2-logs': 'Logs: apps x kinds, files, Copy to USB / Delete',
        'manager-3-read': 'Read page (no file opened in the preview)', 'manager-4-usb': 'USB: car folders on the stick (made-up VINs), apps, files' });
    kids.forEach((k) => { try { k.kill(); } catch (e) { /* gone */ } });
}

// ---- the index -------------------------------------------------------------------------------------------------
const TITLES = { mdev_trackdash: 'Track Dash', mdev_perf: 'Performance', mdev_flap: 'Exhaust Flap', mdev_manager: 'App Manager' };
const L = ['# Screens', '', 'Every app\'s screens with demo / made-up data (no car, no SDK), made by `node tools/screens.js`.',
    'GPU path = as on the car with the MGU Store\'s renderer (page buttons drawn); software path = the kit\'s preview, which leaves',
    'page buttons out. PC renderer: close to the car, not pixel-exact. No real names, VINs or positions.', ''];
['mdev_trackdash', 'mdev_perf', 'mdev_manager', 'mdev_flap'].concat(APPS).filter((a, i, all) => gallery[a] && all.indexOf(a) === i).forEach((a) => {
    L.push('## ' + (TITLES[a] || a) + ' ' + spec(a).version + ' (`apps/' + a + '`)', '');
    gallery[a].forEach((g) => L.push('**' + g.label + '**  ', '![' + g.label + '](' + g.file + ')', ''));
});
fs.writeFileSync(path.join(OUT, 'README.md'), L.join('\n'));
fs.rmSync(TMP, { recursive: true, force: true });
console.log('screens: ' + Object.keys(gallery).map((a) => a + ' ' + gallery[a].length).join(', ') + ' -> ' + path.relative(ROOT, OUT));
