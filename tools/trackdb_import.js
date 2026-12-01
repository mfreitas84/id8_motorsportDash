#!/usr/bin/env node
'use strict';
/**
 * trackdb_import.js - turn an "id8-trackdb" JSON file into Track Dash's built-in tracks.
 *
 *   node tools/trackdb_import.js <trackdb.json>
 *
 * Writes apps/mdev_trackdash/trackdb.js: the tracks already in Track Dash's tracks.json format
 * (tracks.js), so the app loads them with a plain require() and converts nothing on the car.
 * (The kit's build copies .js files into the package, not .json, hence a module.)
 *
 * id8-trackdb -> Track Dash:
 *   center + geofence_radius_m   -> detect { lat, lon, radius_m }
 *   start_finish.line [a, b]     -> start_finish { a, b }   (sf_verified: start_finish.verified)
 *   outline (closed, no repeat)  -> line                    (rounded to 6 decimals, ~0.1 m)
 *   length_m                     -> length_m, and min_lap_s = length / 70 m/s (252 km/h average:
 *                                   faster than any real lap, so it only filters GPS jumps)
 *   country, city, layout, direction, notes, source.file are kept for the Tracks page.
 *   Names, cities and notes lose their accents (Autodromo, Nurburgring): the fonts have none.
 *
 * DROP lists tracks left out on purpose, with the reason. Re-run after editing DROP or the DB.
 *
 * Then tools/trackdb_overrides.json (made by tools/aim_tkk.py from the owner's AiM Tracks-DB-PT, 2026-12-01) is
 * applied: "splice" replaces the stretch of the line between the points nearest its first and last point with
 * those points (straight fill, no gap over 4 m: Portimao's car-layout section), "sf_point" sets the start / finish (a gate
 * 30 m wide across the line there, still sf_verified: false), plus layout / notes.
 */
const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, '..', 'apps', 'mdev_trackdash', 'trackdb.js');
const MIN_LAP_SPEED = 70;          // m/s
const geo = require('../apps/mdev_trackdash/geo');
const OVERRIDES = path.join(__dirname, 'trackdb_overrides.json');

const DROP = {
    nurburgring_gp: 'overlaps the Nordschleife (same start area); the Nordschleife is kept (decided 2026-11-30)',
    braga_kart: 'kart track, not for the car (decided 2026-11-30)',
};

// names without accents: the renderer fonts have no accented letters ("Aut?dromo"); decided 2026-11-30
const plain = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ß/g, 'ss').replace(/[^\x20-\x7e]/g, '');
const r6 = (x) => Math.round(x * 1e6) / 1e6;
const ll6 = (p) => [r6(p[0]), r6(p[1])];

/** A closed line whose last point nearly repeats the first (< 2 m, a source DB's closing point): that point dropped,
 *  else the seam is a kink (Portimao's: 84 deg between neighbours). */
function seam(line) {
    while (line.length > 3 && geo.distance(line[line.length - 1], line[0]) < 2) line = line.slice(0, -1);
    return line;
}

function convert(t) {
    const sf = t.start_finish || {};
    const out = {
        id: t.id,
        name: plain(t.name),
        builtin: true,
        detect: { lat: r6(t.center[0]), lon: r6(t.center[1]), radius_m: Math.round(t.geofence_radius_m) },
        start_finish: sf.line && sf.line.length === 2 ? { a: ll6(sf.line[0]), b: ll6(sf.line[1]) } : null,
        sf_verified: !!sf.verified,
        min_lap_s: Math.max(20, Math.round(t.length_m / MIN_LAP_SPEED)),
        length_m: Math.round(t.length_m),
        line: seam(t.outline.map(ll6)),
        country: t.country || '',
        city: plain(t.city),
        layout: t.layout || '',
        direction: t.direction || '',
        source: t.source && t.source.file ? t.source.file : '',
        notes: plain(t.notes),
    };
    if (!out.start_finish) delete out.start_finish;
    return out;
}

/**
 * Every point of pts (local, open), plus straight fill so no gap is over step m. AiM puts its points close in the
 * bends (2-3 m in Portimao's hairpin) and far apart on the straights (up to ~100 m): a Catmull-Rom spline through
 * such uneven spacing overshot at the hairpin entry (a spike), straight fill doesn't.
 */
function densify(pts, step) {
    const out = [];
    for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i], b = pts[i + 1], n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
        for (let k = 0; k < n; k++) out.push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]);
    }
    out.push(pts[pts.length - 1]);
    return out;
}

const nearest = (line, p) => { let bi = 0, bd = Infinity; line.forEach((q, i) => { const d = geo.distance(q, p); if (d < bd) { bd = d; bi = i; } }); return { i: bi, d: bd }; };

function applyOverride(t, o) {
    if (o.splice) {
        const a = nearest(t.line, o.splice[0]), b = nearest(t.line, o.splice[o.splice.length - 1]);
        if (!(a.i < b.i) || a.d > 15 || b.d > 15) throw new Error(t.id + ': splice ends do not meet the line (' + a.i + '/' + a.d.toFixed(1) + ' m, ' + b.i + '/' + b.d.toFixed(1) + ' m)');
        const pl = geo.plane(o.splice[0]);
        const mid = densify(o.splice.map((p) => pl.xy(p)), 4).map((q) => r6ll(pl.ll(q)));
        t.line = t.line.slice(0, a.i).concat(mid, t.line.slice(b.i + 1));
        const pl2 = geo.plane(t.line[0]), xy = t.line.map((p) => pl2.xy(p));
        t.length_m = Math.round(geo.length(xy.concat([xy[0]])));
        t.min_lap_s = Math.max(20, Math.round(t.length_m / MIN_LAP_SPEED));
        t.splice_source = o.splice_source;
        console.log('  ' + t.id + ': spliced ' + mid.length + ' points (' + (b.i - a.i + 1) + ' replaced), now ' + t.length_m + ' m');
    }
    if (o.sf_point) {
        const k = nearest(t.line, o.sf_point).i, n = t.line.length;
        const pl = geo.plane(o.sf_point);
        const hdg = geo.heading(pl.xy(t.line[(k - 2 + n) % n]), pl.xy(t.line[(k + 2) % n]));
        t.start_finish = geo.crossLine(pl, [0, 0], hdg, 15);
        t.sf_verified = false;
        t.sf_source = o.sf_source;
        console.log('  ' + t.id + ': start / finish at ' + o.sf_point.join(', ') + ' (heading ' + Math.round(hdg) + ')');
    }
    if (o.layout) t.layout = o.layout;
    if (o.notes) t.notes = o.notes;
}
const r6ll = (p) => [r6(p[0]), r6(p[1])];

function main() {
    const src = process.argv[2];
    if (!src) { console.error('usage: node tools/trackdb_import.js <trackdb.json>'); process.exit(2); }
    const db = JSON.parse(fs.readFileSync(src, 'utf8'));
    const ov = fs.existsSync(OVERRIDES) ? JSON.parse(fs.readFileSync(OVERRIDES, 'utf8')) : {};
    if (db.schema !== 'id8-trackdb') throw new Error('not an id8-trackdb file (schema ' + db.schema + ')');
    const kept = [];
    for (const t of db.tracks) {
        if (DROP[t.id]) { console.log('  drop ' + t.id + ': ' + DROP[t.id]); continue; }
        if (!t.id || !t.center || !t.outline || t.outline.length < 10) throw new Error('track without id / center / outline: ' + t.id);
        const ct = convert(t);
        if (ov[t.id]) applyOverride(ct, ov[t.id]);
        kept.push(ct);
        console.log('  keep ' + t.id + ' (' + t.outline.length + ' points, ' + Math.round(t.length_m) + ' m)');
    }
    // one track per line block, one line point per array entry, compact: small file, readable diffs
    const body = kept.map((t) => {
        const { line, ...rest } = t;
        const head = JSON.stringify(rest).slice(0, -1);
        const pts = [];
        for (let i = 0; i < line.length; i += 8) pts.push('  ' + line.slice(i, i + 8).map((p) => JSON.stringify(p)).join(','));
        return ' ' + head + ',"line":[\n' + pts.join(',\n') + '\n ]}';
    }).join(',\n');
    const text = "'use strict';\n" +
        '// GENERATED by tools/trackdb_import.js from an id8-trackdb file (version ' + db.version +
        ', generated ' + db.generated + '). Do not edit by hand: edit the DB or DROP and re-run.\n' +
        '// Outlines converted from AiM Smarty Manager .kmb track files. Start / finish lines are the\n' +
        "// outline's first point unless sf_verified: set them at the track (Tracks > Start/finish here).\n" +
        'module.exports = { version: ' + db.version + ", generated: '" + db.generated + "', tracks: [\n" + body + '\n] };\n';
    fs.writeFileSync(OUT, text);
    console.log('wrote ' + path.relative(process.cwd(), OUT) + ': ' + kept.length + ' tracks, ' + (text.length / 1024).toFixed(0) + ' KB');
}

if (require.main === module) main();
module.exports = { convert, DROP };
