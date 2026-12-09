'use strict';
/** Track Dash weather.js (1.0.6): Open-Meteo request, hour picked, texts, failures counted. No network: a fake get. */
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const APP = path.join(__dirname, '..', 'apps', 'mdev_trackdash');
const Module = require('module'), resolve = Module._resolveFilename;      // the app's ./kit/ = kit/runtime
Module._resolveFilename = function (req, parent, ...rest) {
    if (req.indexOf('./kit/') === 0) req = path.join(__dirname, '..', 'kit', 'runtime', req.slice(6));
    return resolve.call(this, req, parent, ...rest);
};
const { Weather, weatherText, codeText, url, pick } = require(path.join(APP, 'weather'));

let passed = 0;
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('url: the last 90 days from the forecast API at the hour, older from the archive; position to 2 decimals', () => {
    const now = Date.parse('2026-12-09T12:00:00Z');
    const u = url(38.750818, -9.394223, '2026-12-08T10:41:00Z', now);
    assert.ok(u.indexOf('https://api.open-meteo.com/v1/forecast?latitude=38.75&longitude=-9.39&') === 0, u);
    assert.ok(/start_hour=2026-12-08T10:00&end_hour=2026-12-08T10:00/.test(u) && /timezone=GMT/.test(u) && /weather_code/.test(u));
    const o = url(38.75, -9.39, '2025-06-01T15:02:00Z', now);
    assert.ok(o.indexOf('https://archive-api.open-meteo.com/v1/archive?') === 0 && /start_date=2025-06-01&end_date=2025-06-01/.test(o), o);
});

test('pick: the record\'s hour; none / all null = null', () => {
    const j = { hourly: { time: ['2025-06-01T14:00', '2025-06-01T15:00'], temperature_2m: [21, 22.5], relative_humidity_2m: [40, 38],
        precipitation: [0, 0.2], weather_code: [1, 61], wind_speed_10m: [10, 14.4], cloud_cover: [20, 90] } };
    assert.deepStrictEqual(pick(j, '2025-06-01T15:02:00Z'), { t: 22.5, rh: 38, rain: 0.2, code: 61, wind: 14.4, cloud: 90, src: 'open-meteo' });
    assert.strictEqual(pick(j, '2025-06-01T16:02:00Z'), null);
    assert.strictEqual(pick({ hourly: { time: ['2025-06-01T15:00'], temperature_2m: [null], weather_code: [null] } }, '2025-06-01T15:00:00Z'), null);
    assert.strictEqual(pick({}, '2025-06-01T15:00:00Z'), null);
});

test('texts', () => {
    assert.strictEqual(codeText(0), 'Clear'); assert.strictEqual(codeText(63), 'Rain'); assert.strictEqual(codeText(96), 'Thunderstorm'); assert.strictEqual(codeText(null), '');
    assert.strictEqual(weatherText({ t: 17.4, rain: 0.4, code: 2, wind: 12.3 }), 'Partly cloudy  17 C  0.4 mm  wind 12 km/h');
    assert.strictEqual(weatherText(null), '');
});

test('Weather.at: ok, offline (counted, no throw)', async () => {
    const asked = [];
    const ok = new Weather(null, { get: async (u) => { asked.push(u); return { hourly: { time: ['2026-12-08T10:00'], temperature_2m: [17], weather_code: [2] } }; } });
    const wx = await ok.at(38.75, -9.39, '2026-12-08T10:41:00Z');
    assert.ok(wx && wx.t === 17 && ok.state === 'ok' && ok.ok === 1 && asked.length === 1);
    assert.ok(!/Driver|vin/i.test(asked[0]), 'only position + date go out');
    const off = new Weather({ info() {}, warn() {} }, { get: async () => { throw new Error('getaddrinfo ENOTFOUND'); } });
    assert.strictEqual(await off.at(38.75, -9.39, '2026-12-08T10:41:00Z'), null);
    assert.ok(off.state === 'offline' && off.fail === 1 && /ENOTFOUND/.test(off.note) && !off.busy);
    assert.strictEqual(await off.at(null, 1, 'x'), null);
});

test('wired: setting, engine OBD 01 46, Tracks page records', () => {
    const app = JSON.parse(fs.readFileSync(path.join(APP, 'app.json'), 'utf8'));
    assert.ok(app.settings.find((s) => s.key === 'weatherNet' && s.default === true));
    const { AMBIENT } = require(path.join(APP, 'engine_reads'));
    assert.deepStrictEqual([AMBIENT[0].ecu, AMBIENT[0].obd, AMBIENT[0].offset], [0x12, '46', -40]);
    const { classify } = require(path.join(APP, 'uds_guard'));
    assert.strictEqual(classify(0x01, [0x46]), 'read', 'OBD 01 46 is a read');
    const main = fs.readFileSync(path.join(APP, 'main.js'), 'utf8');
    assert.ok(/wxTick\(now\)/.test(main) && /S\.get\('weatherNet'\) === false/.test(main) && /m\.topOf = /.test(main));
    // asked only when a record is saved (a lap ends) or once at start; the same track + hour reuses the answer
    assert.ok(/let wxDue = true/.test(main) && /if \(!dm\) wxDue = true/.test(main) && /wxSeen\.has\(key\)/.test(main));
    assert.ok(!/setInterval\([^)]*wx/i.test(main), 'no weather polling timer');
});

test('session info file (1.0.7): header values beside the session, weather there and not in the rows', () => {
    const os = require('os');
    const { COLUMNS, LOG_GROUPS } = require(path.join(APP, 'columns'));
    assert.ok(!COLUMNS.some((c) => /^wx_|^outside_c$/.test(c)) && !LOG_GROUPS.logWeather, 'no weather columns in the rows');
    const { SessionInfo } = require(path.join(APP, 'session_info'));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'info-'));
    const si = new SessionInfo(null);
    si.start(dir, '20261209-101500', { app: 'mdev_trackdash', version: '1.0.7', format: 'both', weather: true });
    assert.deepStrictEqual(si.current(), ['info_20261209-101500.csv']);
    assert.ok(fs.existsSync(path.join(dir, 'info_20261209-101500.csv')), 'written at the start');
    const wx1 = { t: 17.4, rh: 60, rain: 0, code: 2, wind: 12.3, cloud: 40 }, wx2 = { t: 19.1, rh: 55, rain: 0.4, code: 61, wind: 20, cloud: 90 };
    si.note({ driver: 'Driver 1', track: 'Estoril', gps: 'usb', rows: 10, outside: 16, wx: wx1, wxHour: '2026-12-09T10', pos: [40.12345, -20.98765] });
    si.note({ driver: 'Driver 2', track: 'Estoril', gps: 'car', rows: 20, outside: 18.5, wx: wx2, wxHour: '2026-12-09T11', pos: [40.20555, -21.0049] });
    si.note({ outside: 15 });
    si.stop(1234);
    assert.deepStrictEqual(si.current(), []);
    const kv = {}; fs.readFileSync(path.join(dir, 'info_20261209-101500.csv'), 'utf8').trim().split('\n').forEach((l) => { const k = l.split(',')[0]; kv[k] = l.slice(k.length + 1); });
    assert.strictEqual(kv.key, 'value');
    assert.strictEqual(kv.rows, '1234'); assert.strictEqual(kv.driver, 'Driver 1 / Driver 2'); assert.strictEqual(kv.gps, 'usb / car'); assert.strictEqual(kv.track, 'Estoril');
    assert.ok(kv.started && kv.ended && Number(kv.duration_s) >= 0);
    assert.deepStrictEqual([kv.outside_c_start, kv.outside_c_end, kv.outside_c_min, kv.outside_c_max], ['16', '15', '15', '18.5']);
    assert.deepStrictEqual([kv.wx_start_text, kv.wx_start_air_c, kv.wx_end_text, kv.wx_end_rain_mm, kv.wx_end_code], ['Partly cloudy', '17.4', 'Rain', '0.4', '61']);
    assert.strictEqual(kv.wx_hours_utc, '10h Partly cloudy 17 C | 11h Rain 19 C');
    assert.deepStrictEqual([kv.lat_start_approx, kv.lon_start_approx, kv.lat_end_approx, kv.lon_end_approx], ['40.12', '-20.99', '40.21', '-21.00'], 'approximate location, 2 decimals');
    assert.ok(!/vin/i.test(Object.keys(kv).join(' ')), 'no VIN');
    const off = new SessionInfo(null); off.start(dir, '20261209-120000', { weather: false }); off.stop(0);
    assert.ok(!/outside_c|wx_/.test(fs.readFileSync(path.join(dir, 'info_20261209-120000.csv'), 'utf8')), 'Weather off: no weather keys');
    const app = JSON.parse(fs.readFileSync(path.join(APP, 'app.json'), 'utf8'));
    const st = app.settings.find((x) => x.key === 'logWeather');
    assert.ok(st && st.group === 'Log values' && st.default === true && /session info/.test(st.label));
    const main = fs.readFileSync(path.join(APP, 'main.js'), 'utf8');
    assert.ok(/info\.start\(logger\.dir, stamp/.test(main) && /info\.stop\(st\.rows\)/.test(main) && /info\.current\(\)\) \}/.test(main) && /gps10\.current\(\), info\.current\(\)\);/.test(main));
    assert.ok(/key = 'here\|' \+ iso\.slice\(0, 13\)/.test(main) && /if \(key === wxRecKey \|\| now < wxRecRetry\) return;/.test(main), 'asked per hour / area only');
});

(async () => {
    for (const [name, fn] of tests) { await fn(); passed++; console.log('ok   ' + name); }
    console.log(passed + ' passed');
})().catch((e) => { console.error(e); process.exit(1); });
