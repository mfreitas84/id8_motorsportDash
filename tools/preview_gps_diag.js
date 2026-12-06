'use strict';
/**
 * preview_gps_diag.js - PNGs of Track Dash's Settings > GPS diagnostics page (gps_diag.js) with made-up data:
 *   preview/gps-diag-1-both.png      both GPSs with a fix (car 1 Hz GGA / RMC / GSA / GSV, USB 10 Hz GGA + RMC)
 *   preview/gps-diag-2-nofix.png     car without a fix, USB GPS bridge still finding the GPS's speed
 *   node tools/preview_gps_diag.js [outDir]
 * The position is a made-up point on the Estoril circuit (public), never a real log's.
 */
const path = require('path'), fs = require('fs');
const root = path.join(__dirname, '..');
const outDir = path.resolve(process.argv[2] || path.join(root, 'preview'));
fs.mkdirSync(outDir, { recursive: true });
const K = (m) => require(path.join(root, 'kit/runtime', m));
const kitCanvas = K('canvas'), { Canvas } = kitCanvas, kitSheet = K('sheet'), themes = K('themes');
const gd = require(path.join(root, 'apps/mdev_trackdash/gps_diag'));
const t = (themes.theme || themes.default.theme)('m_tricolour');
const cs = (b) => { let c = 0; for (const ch of b) c ^= ch.charCodeAt(0); return '$' + b + '*' + c.toString(16).toUpperCase().padStart(2, '0'); };

const carFix = [
  'GNGGA,143512.00,3845.0360,N,00923.6520,W,1,14,0.78,95.4,M,51.2,M,,',
  'GNRMC,143512.00,A,3845.0360,N,00923.6520,W,63.20,118.4,061226,,,A,V',
  'GNGSA,A,3,02,05,12,15,18,25,29,,,,,,1.35,0.78,1.10,1',
  'GNGSA,A,3,67,68,78,,,,,,,,,,1.35,0.78,1.10,2',
  'GNGSA,A,3,04,09,11,36,,,,,,,,,1.35,0.78,1.10,3',
  'GPGSV,3,1,11,02,45,120,44,05,62,300,46,12,30,050,41,15,20,210,38,1',
  'GPGSV,3,2,11,18,55,080,45,25,40,250,43,29,15,330,35,10,05,180,,1',
  'GPGSV,3,3,11,20,08,020,22,23,03,100,,26,10,290,28,1',
  'GLGSV,2,1,06,67,50,040,40,68,35,110,39,78,25,280,36,77,05,200,,1',
  'GLGSV,2,2,06,79,12,320,24,85,02,150,,1',
  'GAGSV,2,1,05,04,48,060,42,09,33,170,40,11,22,240,37,36,60,010,44,7',
  'GAGSV,2,2,05,24,04,300,,7',
].map(cs).join('\r\n');
const usbLines = [];
for (let i = 0; i < 20; i++) {          // 2 s at 10 Hz
  const tt = (i < 10 ? '143511.' : '143512.') + String((i % 10) * 10).padStart(2, '0');
  usbLines.push(cs('GNRMC,' + tt + ',A,3845.0356,N,00923.6514,W,63.52,118.9,061226,,,A'));
  usbLines.push(cs('GNGGA,' + tt + ',3845.0356,N,00923.6514,W,1,12,0.84,96.1,M,51.2,M,,'));
}
// gps_bridge 0.1.10: GSA + GST twice a second, GSV once (u-blox 8: NMEA 4.0, no system id in GSA)
const usbExtra = [
  'GNGSA,A,3,02,05,12,15,18,25,,,,,,,1.48,0.84,1.22', 'GNGSA,A,3,67,68,78,77,,,,,,,,,1.48,0.84,1.22',
  'GNGST,143512.90,0.9,,,,1.1,0.8,1.9',
  'GPGSV,3,1,10,02,45,120,41,05,62,300,43,12,30,050,38,15,20,210,33', 'GPGSV,3,2,10,18,55,080,42,25,40,250,39,29,15,330,,10,05,180,',
  'GPGSV,3,3,10,20,08,020,19,26,10,290,24', 'GLGSV,2,1,06,67,50,040,37,68,35,110,35,78,25,280,31,77,40,200,36',
  'GLGSV,2,2,06,79,12,320,,85,02,150,',
].map(cs);
const now = 1e12;
const ExtLike = (o) => { const hz = o.rate; delete o.rate; return Object.assign({ state: () => o.st, rate: () => hz, stats: { lines: 18342, bad: 12 }, status: { port: '/dev/ttyACM0' } }, o); };

function shot(src, name) {
  const sh = gd.sheet(() => gd.model(src, now), kitSheet, kitCanvas);
  const cv = new Canvas(1600, 520); cv.clear(t.bg); sh.draw(cv, t);
  fs.writeFileSync(path.join(outDir, name), cv.png());
  console.log(path.join(outDir, name));
}
shot({
  carNmea: { s: carFix, t: now - 400 }, carNmeaHz: 1, carHz: 1, carNoFix: false, roadKmh: 118.6,
  ext: ExtLike({ st: 'ok', rate: 10, recent: usbLines.map((l, i) => ({ t: now - 1990 + i * 50, l })).concat(usbExtra.map((l, i) => ({ t: now - 80 + i * 3, l }))),
    last: { t: now - 40, utc: Date.UTC(2026, 11, 6, 14, 35, 12, 900), lat: 38.750593, lon: -9.394190, kmh: 117.64, course: 118.9, q: 1, sats: 12, hdop: 0.84, alt: 96.1 },
    bridge: { version: '0.1.10', state: 'OK', baud: 230400, rate: 10, lps: 37, at: now - 300, uptimeS: 754, searches: 1, setups: 2, dropped: 0 } }),
}, 'gps-diag-1-both.png');
shot({
  carNmea: { s: ['GNGGA,143512.00,,,,,0,00,99.99,,,,,,', 'GNRMC,143512.00,V,,,,,,,061226,,,N,V', 'GNGSA,A,1,,,,,,,,,,,,,99.99,99.99,99.99,1',
    'GPGSV,1,1,03,02,45,120,18,05,62,300,,12,30,050,15,1'].map(cs).join('\r\n'), t: now - 600 }, carNmeaHz: 1, carHz: 0, carNoFix: true, roadKmh: 0,
  ext: ExtLike({ st: 'nodata', rate: 0, recent: [], last: null, bridge: { version: '0.1.10', state: 'SEARCH', baud: 9600, rate: 10, lps: 0, at: now - 500, uptimeS: 14, searches: 1, setups: 1, dropped: 0 } }),
}, 'gps-diag-2-nofix.png');
