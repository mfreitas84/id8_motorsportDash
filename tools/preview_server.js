'use strict';
/**
 * preview_server.js - a live preview page for the app being worked on:  http://localhost:8091/
 *
 *   node tools/preview_server.js [port]
 *
 * WIP       the working tree. fs.watch on apps/: a change in apps/<id>/ makes <id> the current app and re-renders
 *           it ~2 s later (build.py --preview-only, kit preview.js with demo data, every header page, plus
 *           tools/preview_settings.js).
 * Deployed  what the car gets: origin/main, exported with `git archive` into preview/live/_deployed_src and rendered
 *           the same way; re-rendered when origin/main moves (checked every 10 s, local ref only: no fetch).
 * The page polls /api/state every 2 s and swaps the pictures in when a render finishes.
 * Output in preview/live/ (git-ignored). PC preview renderer: close to the car, not pixel-exact.
 * Only listens on 127.0.0.1. No npm packages.
 */
const fs = require('fs'), path = require('path'), http = require('http'), { spawn, execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.argv[2]) || 8091;
const LIVE = path.join(ROOT, 'preview', 'live');
const DEP_SRC = path.join(LIVE, '_deployed_src');
const STATE_FILE = path.join(LIVE, 'state.json');
const PY = process.platform === 'win32' ? 'python' : 'python3';
fs.mkdirSync(LIVE, { recursive: true });

const log = (s) => console.log(new Date().toISOString().slice(11, 19) + ' ' + s);
const git = (...a) => { try { return execFileSync('git', a, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch (e) { return ''; } };
const apps = () => fs.readdirSync(path.join(ROOT, 'apps')).filter((d) => fs.existsSync(path.join(ROOT, 'apps', d, 'app.json'))).sort();
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return d; } };

// ---- state ------------------------------------------------------------------------------------
const saved = readJson(STATE_FILE, {});
const newestApp = () => apps().map((a) => [a, newest(path.join(ROOT, 'apps', a))]).sort((x, y) => y[1] - x[1])[0][0];
function newest(dir) {
    let m = 0;
    for (const f of fs.readdirSync(dir)) { const p = path.join(dir, f), s = fs.statSync(p); m = Math.max(m, s.isDirectory() ? newest(p) : s.mtimeMs); }
    return m;
}
// at start: the app with the newest file (catches edits made while the server was stopped); the saved one on a tie
const startApp = () => { const n = newestApp(); return apps().includes(saved.current) && newest(path.join(ROOT, 'apps', saved.current)) >= newest(path.join(ROOT, 'apps', n)) ? saved.current : n; };
const state = { current: startApp(), status: {} };   // status[view/app] = {busy, error, queued}
const saveState = () => fs.writeFileSync(STATE_FILE, JSON.stringify({ current: state.current }));
const key = (view, app) => view + '/' + app;
const outDir = (view, app) => path.join(LIVE, view, app);

// ---- rendering ---------------------------------------------------------------------------------
function run(cmd, args, cwd, timeoutMs) {
    return new Promise((resolve, reject) => {
        const p = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
        let err = '';
        p.stdout.on('data', () => {});
        p.stderr.on('data', (d) => { err += d; });
        const t = setTimeout(() => { p.kill(); reject(new Error(cmd + ' timed out')); }, timeoutMs || 120000);
        p.on('error', (e) => { clearTimeout(t); reject(e); });
        p.on('close', (code) => { clearTimeout(t); code === 0 ? resolve() : reject(new Error(cmd + ' ' + args[0] + ' failed: ' + err.trim().split('\n').slice(-3).join(' | '))); });
    });
}

/** The header pages: BTN_PAGE's label "Dash / Tracks / Stats" -> 3 pages; no BTN_PAGE -> one screen. */
function pagesOf(spec) {
    const b = [];
    (spec.screens || []).forEach((s) => (s.buttons || []).forEach((x) => b.push(x)));
    const pg = b.find((x) => x[0] === 'BTN_PAGE');
    return pg ? String(pg[1]).split('/').map((s) => s.trim()) : [spec.title || 'Screen'];
}

async function render(view, app) {
    const src = view === 'wip' ? ROOT : DEP_SRC;
    if (view === 'deployed') await exportDeployed();
    const specFile = path.join(src, 'apps', app, 'app.json');
    if (!fs.existsSync(specFile)) throw new Error(app + ' is not in ' + (view === 'wip' ? 'the working tree' : 'origin/main'));
    const spec = readJson(specFile, {});
    const pages = pagesOf(spec);
    const tmp = outDir(view, app) + '.tmp';
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.mkdirSync(tmp, { recursive: true });
    await run(PY, ['kit/tools/build.py', app, '--preview-only'], src);
    const steps = ['wait=20', 'render'];
    for (let i = 1; i < pages.length; i++) steps.push('BTN_PAGE', 'wait=2', 'render');
    await run('node', ['kit/tools/preview.js', path.join('dist', app), path.join(tmp, 'screen')].concat(steps, ['--set', 'demo=on']), src, 180000);
    let settings = [];
    if (fs.existsSync(path.join(src, 'tools', 'preview_settings.js')) && (spec.settings || []).length) {
        try { await run('node', ['tools/preview_settings.js', app, path.join(tmp, 'settings')], src); settings = fs.readdirSync(path.join(tmp, 'settings')).filter((f) => f.endsWith('.png')).sort(); }
        catch (e) { log('settings preview: ' + e.message); }
    }
    const shots = fs.readdirSync(path.join(tmp, 'screen')).filter((f) => /^main_gfx-\d+\.png$/.test(f))
        .sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]));
    const commit = view === 'wip' ? git('rev-parse', '--short', 'HEAD') : git('rev-parse', '--short', 'origin/main');
    const dirty = view === 'wip' ? git('status', '--porcelain', '--', 'apps/' + app, 'kit', 'tools').split('\n').filter(Boolean).length : 0;
    const meta = {
        app, view, title: spec.title || app, version: spec.version || '?', commit, dirty, renderedAt: Date.now(),
        images: shots.map((f, i) => ({ file: 'screen/' + f, label: pages[i] || 'Screen ' + (i + 1) }))
            .concat(settings.map((f) => ({ file: 'settings/' + f, label: 'Settings · ' + f.replace(/^settings-\d+-/, '').replace(/\.png$/, '').replace(/-/g, ' ') }))),
    };
    fs.writeFileSync(path.join(tmp, 'meta.json'), JSON.stringify(meta, null, 1));
    const fin = outDir(view, app);
    fs.rmSync(fin, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(fin), { recursive: true });
    fs.renameSync(tmp, fin);
    return meta;
}

let deployedExportedAt = '';
async function exportDeployed() {
    const rev = git('rev-parse', 'origin/main');
    if (!rev) throw new Error('no origin/main');
    if (rev === deployedExportedAt && fs.existsSync(DEP_SRC)) return;
    fs.rmSync(DEP_SRC, { recursive: true, force: true });
    fs.mkdirSync(DEP_SRC, { recursive: true });
    const tarFile = path.join(LIVE, '_deployed.tar');
    execFileSync('git', ['archive', '--format=tar', '-o', tarFile, 'origin/main', 'apps', 'kit', 'tools'], { cwd: ROOT });
    // relative names: GNU tar (Git Bash) reads "E:\..." as a remote host
    execFileSync('tar', ['-xf', path.basename(tarFile), '-C', path.basename(DEP_SRC)], { cwd: LIVE });
    fs.rmSync(tarFile, { force: true });
    deployedExportedAt = rev;
}

// one job at a time; a request while one runs for the same view/app re-runs it once afterwards
const queue = [];
let running = null;
function request(view, app) {
    const k = key(view, app), st = state.status[k] || (state.status[k] = {});
    if (running === k) { st.queued = true; return; }
    if (!queue.includes(k)) queue.push(k);
    st.queued = true;
    pump();
}
async function pump() {
    if (running || !queue.length) return;
    const k = queue.shift(), [view, app] = k.split('/'), st = state.status[k];
    running = k; st.busy = true; st.queued = false; st.startedAt = Date.now();
    log('render ' + k);
    try { await render(view, app); st.error = ''; log('done ' + k + ' in ' + Math.round((Date.now() - st.startedAt) / 1000) + ' s'); }
    catch (e) { st.error = e.message; log('error ' + k + ': ' + e.message); }
    st.busy = false; running = null;
    if (st.queued) { st.queued = false; queue.push(k); }
    pump();
}

// ---- watching ----------------------------------------------------------------------------------
let debounce = null, pendingApp = null;
fs.watch(path.join(ROOT, 'apps'), { recursive: true }, (ev, file) => {
    if (!file) return;
    const app = String(file).split(/[\\/]/)[0];
    if (!apps().includes(app)) return;
    pendingApp = app;
    clearTimeout(debounce);
    debounce = setTimeout(() => {
        if (state.current !== pendingApp) { state.current = pendingApp; saveState(); log('current app: ' + pendingApp); }
        request('wip', pendingApp);
    }, 2000);
});
let lastOrigin = git('rev-parse', 'origin/main');
setInterval(() => {
    const r = git('rev-parse', 'origin/main');
    if (r && r !== lastOrigin) { lastOrigin = r; log('origin/main moved'); request('deployed', state.current); request('wip', state.current); }
}, 10000);

// ---- http --------------------------------------------------------------------------------------
function apiState(app) {
    const a = apps().includes(app) ? app : state.current;
    const view = (v) => Object.assign({ meta: readJson(path.join(outDir(v, a), 'meta.json'), null) }, state.status[key(v, a)] || {});
    const ahead = git('rev-list', '--count', 'origin/main..HEAD'), dirty = git('status', '--porcelain', '--', 'apps/' + a, 'kit', 'tools').split('\n').filter(Boolean).length;
    return { current: state.current, app: a, apps: apps(), wip: view('wip'), deployed: view('deployed'),
        badge: Number(ahead) > 0 || dirty > 0 ? 'WIP' : 'DEPLOYED', ahead: Number(ahead) || 0, dirty };
}

const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://localhost');
    const send = (code, type, body) => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' }); res.end(body); };
    if (u.pathname === '/') return send(200, 'text/html; charset=utf-8', PAGE);
    if (u.pathname === '/api/state') {
        const s = apiState(u.searchParams.get('app'));
        // nothing rendered yet for what is asked: start it
        ['wip', 'deployed'].forEach((v) => { if (!s[v].meta && !s[v].busy && !s[v].queued && !s[v].error) request(v, s.app); });
        return send(200, 'application/json', JSON.stringify(s));
    }
    if (u.pathname === '/api/render' && req.method === 'POST') {
        const app = apps().includes(u.searchParams.get('app')) ? u.searchParams.get('app') : state.current;
        request(u.searchParams.get('view') === 'deployed' ? 'deployed' : 'wip', app);
        return send(200, 'application/json', '{"ok":true}');
    }
    const m = u.pathname.match(/^\/img\/(wip|deployed)\/([a-z0-9_]+)\/((?:screen|settings)\/[a-z0-9_.-]+\.png)$/i);
    if (m && apps().includes(m[2])) {
        const f = path.join(outDir(m[1], m[2]), m[3]);
        if (fs.existsSync(f)) return send(200, 'image/png', fs.readFileSync(f));
    }
    send(404, 'text/plain', 'not found');
});
server.listen(PORT, '127.0.0.1', () => {
    log('preview server: http://localhost:' + PORT + '/   current app: ' + state.current);
    saveState();
    // render at start only what is out of date: WIP older than the app's newest file or another commit,
    // Deployed rendered from another origin/main
    const a = state.current, meta = (v) => readJson(path.join(outDir(v, a), 'meta.json'), null);
    const w = meta('wip'), d = meta('deployed');
    if (!w || w.renderedAt < newest(path.join(ROOT, 'apps', a)) || w.commit !== git('rev-parse', '--short', 'HEAD')) request('wip', a);
    else log('wip/' + a + ' is current, not re-rendered');
    if (!d || d.commit !== git('rev-parse', '--short', 'origin/main')) request('deployed', a);
    else log('deployed/' + a + ' is current, not re-rendered');
});

// ---- the page ----------------------------------------------------------------------------------
const PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>iDrive 8 Preview</title>
<style>
:root{--bg:#0e1116;--panel:#171b22;--line:#2a313c;--text:#e6e9ee;--dim:#8b94a3;--wip:#f5a524;--dep:#2ecc71;--err:#ff5a52;--acc:#3d8bfd}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.4 system-ui,Segoe UI,sans-serif}
header{position:sticky;top:0;z-index:2;background:var(--panel);border-bottom:1px solid var(--line);padding:10px 16px;display:flex;flex-wrap:wrap;gap:10px 16px;align-items:center}
h1{font-size:17px;margin:0;font-weight:650}.ver{color:var(--dim)}
.badge{font-weight:700;font-size:12px;padding:3px 8px;border-radius:5px;letter-spacing:.5px}
.badge.WIP{background:var(--wip);color:#1a1200}.badge.DEPLOYED{background:var(--dep);color:#00170a}
.seg{display:inline-flex;border:1px solid var(--line);border-radius:7px;overflow:hidden}
.seg button{background:none;border:0;color:var(--dim);padding:6px 12px;font:inherit;cursor:pointer}.seg button.on{background:var(--acc);color:#fff}
select,.btn{background:var(--bg);color:var(--text);border:1px solid var(--line);border-radius:7px;padding:6px 10px;font:inherit}
.btn{cursor:pointer}.status{color:var(--dim);margin-left:auto}.status .busy{color:var(--wip)}.status .err{color:var(--err)}
main{padding:16px;display:grid;gap:18px;max-width:1640px;margin:0 auto}
figure{margin:0;background:var(--panel);border:1px solid var(--line);border-radius:10px;overflow:hidden}
figcaption{padding:8px 12px;color:var(--dim);border-bottom:1px solid var(--line)}
figure img{display:block;width:100%;height:auto;background:#000}
.empty{color:var(--dim);padding:40px;text-align:center}
@media (max-width:700px){.status{margin-left:0;width:100%}}
</style></head><body>
<header>
 <h1 id="title">iDrive 8 Preview</h1><span class="ver" id="ver"></span><span class="badge" id="badge"></span>
 <span class="seg"><button data-v="wip">WIP</button><button data-v="deployed">Deployed</button></span>
 <select id="app"></select><button class="btn" id="again">Render now</button>
 <span class="status" id="status"></span>
</header>
<main id="shots"><div class="empty">Loading…</div></main>
<script>
const qs = new URLSearchParams(location.search);
let view = qs.get('view') === 'deployed' ? 'deployed' : 'wip', pinned = qs.get('app'), shown = '';
const $ = (id) => document.getElementById(id);
document.querySelectorAll('.seg button').forEach((b) => b.onclick = () => { view = b.dataset.v; shown = ''; tick(); });
$('app').onchange = () => { pinned = $('app').value; shown = ''; tick(); };
$('again').onclick = () => fetch('/api/render?view=' + view + '&app=' + encodeURIComponent($('app').value), { method: 'POST' }).then(tick);
const ago = (t) => { const s = Math.round((Date.now() - t) / 1000); return s < 60 ? s + ' s ago' : s < 3600 ? Math.round(s / 60) + ' min ago' : new Date(t).toLocaleString(); };
async function tick() {
  let s; try { s = await (await fetch('/api/state' + (pinned ? '?app=' + encodeURIComponent(pinned) : ''))).json(); } catch (e) { $('status').innerHTML = '<span class="err">server not running</span>'; return; }
  document.querySelectorAll('.seg button').forEach((b) => b.classList.toggle('on', b.dataset.v === view));
  $('app').innerHTML = s.apps.map((a) => '<option' + (a === s.app ? ' selected' : '') + '>' + a + '</option>').join('');
  const v = s[view], m = v.meta;
  $('badge').textContent = s.badge; $('badge').className = 'badge ' + s.badge;
  $('badge').title = s.ahead + ' commit(s) not pushed, ' + s.dirty + ' changed file(s)';
  $('title').textContent = m ? m.title : s.app;
  $('ver').textContent = m ? 'v' + m.version + ' · ' + m.commit + (view === 'wip' && m.dirty ? ' + ' + m.dirty + ' changed' : '') + (pinned ? '' : ' · following the current app') : '';
  let st = m ? 'rendered ' + ago(m.renderedAt) : 'not rendered yet';
  if (v.busy) st = '<span class="busy">rendering… (' + Math.round((Date.now() - v.startedAt) / 1000) + ' s)</span> · ' + st;
  else if (v.queued) st = '<span class="busy">queued</span> · ' + st;
  if (v.error) st += ' · <span class="err">' + v.error.replace(/</g, '&lt;') + '</span>';
  $('status').innerHTML = st;
  const sig = m ? view + m.app + m.renderedAt : view + s.app + 'none';
  if (sig === shown) return;
  shown = sig;
  $('shots').innerHTML = m ? m.images.map((i) => '<figure><figcaption>' + i.label + '</figcaption><img loading="lazy" src="/img/' + view + '/' + m.app + '/' + i.file + '?t=' + m.renderedAt + '" alt="' + i.label + '"></figure>').join('')
    : '<div class="empty">' + (v.busy || v.queued ? 'Rendering the first preview… (about 30 s)' : 'Nothing rendered yet') + '</div>';
}
tick(); setInterval(tick, 2000);
</script></body></html>`;
