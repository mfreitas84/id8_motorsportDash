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
    out.push('', '== interfaces that carry a position');
    interfacesReport(text).forEach((l) => out.push(l));
    return out;
}

// Interfaces worth reading in full: GPSData, and any interface that uses one of these names or types
// (report 2026-11-28: the lat / lon fields and types the catalog has).
const NEEDLES = ['GPSPositionCAN', 'GPSPositionCANWrapper', 'NavigationGPS1Wrapper', 'NavigationGPS2Wrapper',
    'gNSSPositionDegreeOfLatitude', 'RawGNSSPositionData', 'SatellitePositioning', 'PositioningCAN', 'GPSRohdatenWrapper',
    'GPSRawDataWrapper', 'WgsCoordinate', 'Wgs84Coordinate3D', 'MapMatchedPosition', 'statusLatitudeNavigation'];
const MAX_IFACES = 25, LINE = 600;

/** One line per member of an interface: section, name, ids, the names / types of what it carries. */
function describeMember(section, m) {
    const parts = [];
    ['fieldId', 'eventId', 'methodId', 'getterId', 'notifierId', 'setterId', 'eventgroups'].forEach((k) => { if (m[k] !== undefined) parts.push(k + '=' + JSON.stringify(m[k])); });
    Object.keys(m).forEach((k) => {
        if (!Array.isArray(m[k]) || !m[k].length || typeof m[k][0] !== 'object') return;
        parts.push(k + ': ' + m[k].map((x) => (x.name || '?') + (x.dataRef ? ':' + String(x.dataRef).split('.').pop() : '')).join(', '));
    });
    if (m.dataRef) parts.push('type ' + m.dataRef);
    return ('  ' + section + ' ' + (m.name || '?') + '  ' + parts.join('  ')).slice(0, LINE);
}

function interfacesReport(text) {
    let db;
    try { db = JSON.parse(text); } catch (e) { return ['(catalog is not JSON: ' + e.message + ')']; }
    const ifs = db && db.interfaces;
    if (!ifs || typeof ifs !== 'object') return ['(no "interfaces" in the catalog; top keys: ' + Object.keys(db || {}).join(', ') + ')'];
    const out = [];
    const hits = Object.keys(ifs).filter((name) => {
        if (/\.GPSData$/.test(name)) return true;
        const s = JSON.stringify(ifs[name]);
        return NEEDLES.some((nd) => s.indexOf('"' + nd + '"') >= 0 || s.indexOf('.' + nd + '"') >= 0);
    }).sort();
    out.push(hits.length + ' interface(s)' + (hits.length > MAX_IFACES ? ', the first ' + MAX_IFACES + ' shown' : ''));
    hits.slice(0, MAX_IFACES).forEach((name) => {
        const def = ifs[name];
        out.push('', name + (def.version !== undefined ? '  version ' + JSON.stringify(def.version) : ''));
        Object.keys(def).forEach((sec) => {
            const v = def[sec];
            if (Array.isArray(v)) v.forEach((m) => { if (m && typeof m === 'object') out.push(describeMember(sec, m)); });
            else if (v && typeof v === 'object') Object.keys(v).forEach((k) => {
                const m = v[k];
                if (m && typeof m === 'object' && !Array.isArray(m)) out.push(describeMember(sec, Object.assign({ name: k }, m)));
            });
        });
    });
    if (db.instanceIDs) hits.slice(0, MAX_IFACES).forEach((name) => { if (db.instanceIDs[name]) out.push('instances ' + name + ' ' + JSON.stringify(db.instanceIDs[name]).slice(0, 300)); });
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
    (info.sections || []).forEach((s) => { L.push('', '== ' + s.title); (s.lines || []).forEach((l) => L.push(l)); });
    L.push('', '== SOME/IP catalog');
    catalogReport(o.catalogs).forEach((l) => L.push(l));
    return L.join('\n') + '\n';
}

/** The first catalog the app can read (the car's own, else the USB helper's copy), or null. */
function catalogPath(paths) {
    for (const p of paths || CATALOGS) { try { fs.accessSync(p, fs.constants.R_OK); return p; } catch (e) { /* next */ } }
    return null;
}

module.exports = { report, catalogReport, catalogPath, CATALOGS };
