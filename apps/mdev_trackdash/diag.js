'use strict';
/**
 * diag.js - Settings > Diagnostics: a fixed, READ-ONLY report, saved to the USB stick (or to the log).
 *
 * Replaces SSH for the questions we keep asking the car. It runs nothing from outside the app (never a
 * script from a stick): it only reads
 *   - the SOME/IP interface catalog: every name with GPS / latitude / longitude / position in it, plus a
 *     short excerpt around each latitude / longitude name (where to look for a GPS position);
 *     /etc/oap/... directly, or the copy the mdev USB helper puts in /dev/shm when the app may not read it;
 *   - the last raw value of every car record the app reads;
 *   - versions, how the stick is mounted, the USB helper's status.
 */
const fs = require('fs');

const CATALOGS = ['/etc/oap/someip/someip-interfaces.json', '/dev/shm/mdev-usb/someip-interfaces.json'];
const MAX_NAMES = 300, MAX_SNIPPETS = 40, SNIP = 160;

const uniq = (a) => Array.from(new Set(a)).sort();
const flat = (s) => s.replace(/\s+/g, ' ');

/** Lines about the catalog: where it was read, the names found, excerpts. */
function catalogReport(paths) {
    const out = [];
    let text = null;
    for (const p of paths || CATALOGS) {
        try { text = fs.readFileSync(p, 'utf8'); out.push('catalog: ' + p + ' (' + Math.round(text.length / 1024) + ' KB)'); break; } catch (e) { out.push('catalog: ' + p + ': ' + (e.code || e.message)); }
    }
    if (text === null) return out;
    const gps = uniq(text.match(/"[A-Za-z0-9_]*GPS[A-Za-z0-9_]*"/g) || []);
    const pos = uniq(text.match(/"[A-Za-z0-9_]*(latitude|longitude|position)[A-Za-z0-9_]*"/gi) || []);
    out.push('', '== names with GPS (' + gps.length + ')', ...gps.slice(0, MAX_NAMES));
    out.push('', '== names with latitude / longitude / position (' + pos.length + ')', ...pos.slice(0, MAX_NAMES));
    out.push('', '== excerpts around latitude / longitude');
    const re = /"[A-Za-z0-9_]*(latitude|longitude)[A-Za-z0-9_]*"/gi;
    let m, n = 0;
    while ((m = re.exec(text)) && n < MAX_SNIPPETS) {
        out.push('[' + m.index + '] ' + flat(text.slice(Math.max(0, m.index - SNIP), m.index + m[0].length + SNIP)));
        n++;
    }
    if (!n) out.push('(none)');
    return out;
}

function safeJson(v) {
    try { return JSON.stringify(v, (k, x) => (Buffer.isBuffer(x) ? 'hex:' + x.toString('hex') : x)); } catch (e) { return String(v); }
}

/**
 * The whole report as text. info: { app, version, sources, lastRaw: {name: value}, usb, helper }.
 * opts.catalogs / opts.mounts: other paths (tests).
 */
function report(info, opts) {
    const o = opts || {};
    const L = [];
    L.push('mdev diagnostics ' + new Date().toISOString());
    L.push('app: ' + info.app + ' ' + info.version + '   node ' + process.version + '   uid ' + (process.getuid ? process.getuid() : '?'));
    L.push('', '== USB');
    L.push('status: ' + safeJson(info.usb));
    try {
        fs.readFileSync(o.mounts || '/proc/mounts', 'utf8').split('\n').filter((l) => / \/media\//.test(l)).forEach((l) => L.push('mount: ' + l));
    } catch (e) { L.push('mounts: ' + (e.code || e.message)); }
    L.push('', '== car interfaces');
    Object.keys(info.sources || {}).forEach((k) => L.push(k + ': ' + info.sources[k]));
    L.push('', '== last raw value of each record');
    const raw = info.lastRaw || {};
    const names = Object.keys(raw).sort();
    names.forEach((k) => L.push(k + ' ' + safeJson(raw[k])));
    if (!names.length) L.push('(none yet: engine off, or not subscribed)');
    L.push('', '== SOME/IP catalog');
    catalogReport(o.catalogs).forEach((l) => L.push(l));
    return L.join('\n') + '\n';
}

module.exports = { report, catalogReport, CATALOGS };
