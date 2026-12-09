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

test('REC LOG weather columns (1.0.7): own Log values group, asked at REC LOG and per hour / area only', () => {
    const { COLUMNS, LOG_GROUPS, logColumns } = require(path.join(APP, 'columns'));
    const W = ['outside_c', 'wx_air_c', 'wx_rh_pct', 'wx_rain_mm', 'wx_wind_kmh', 'wx_cloud_pct', 'wx_code', 'wx_text'];
    assert.deepStrictEqual(LOG_GROUPS.logWeather, W);
    assert.deepStrictEqual(COLUMNS.slice(-W.length), W, 'appended: older columns keep their place');
    assert.ok(W.every((c) => logColumns(() => true).indexOf(c) >= 0));
    assert.ok(W.every((c) => logColumns((k) => k !== 'logWeather').indexOf(c) < 0), 'off = left out');
    const app = JSON.parse(fs.readFileSync(path.join(APP, 'app.json'), 'utf8'));
    const st = app.settings.find((x) => x.key === 'logWeather');
    assert.ok(st && st.group === 'Log values' && st.default === true);
    const main = fs.readFileSync(path.join(APP, 'main.js'), 'utf8');
    assert.ok(/key = 'here\|' \+ iso\.slice\(0, 13\)/.test(main) && /if \(key === wxRecKey \|\| now < wxRecRetry\) return;/.test(main));
    assert.ok(/outside_c: dm \? null : amb/.test(main) && /wxRec = null; wxRecKey = ''; wxRecRetry = 0;/.test(main));
});

(async () => {
    for (const [name, fn] of tests) { await fn(); passed++; console.log('ok   ' + name); }
    console.log(passed + ' passed');
})().catch((e) => { console.error(e); process.exit(1); });
