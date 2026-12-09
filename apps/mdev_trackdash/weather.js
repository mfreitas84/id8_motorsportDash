'use strict';
/**
 * weather.js - the weather at a track at a given hour, from Open-Meteo (free, no key; 1.0.6, owner: "weather at that
 * date" under the Tracks page's map). Only the track's own position (2 decimals, ~1 km) and the date go out; nothing
 * about the car or the driver. Settings "Weather from the internet" turns it off.
 *
 *   api.open-meteo.com/v1/forecast         the last 90 days (start_hour = end_hour = the record's hour, UTC)
 *   archive-api.open-meteo.com/v1/archive  older dates (the whole day, then the hour picked)
 * hourly: temperature_2m, relative_humidity_2m, precipitation, weather_code, wind_speed_10m, cloud_cover
 *
 * Asked only when a record is saved and once after the app starts (main.js wxTick), one answer reused for every record of
 * the same track and hour. Whether the head unit's apps can reach the internet at all is not known yet: each failure is
 * counted (laps.js wxTries, at most 3 tries, 15 min apart) and shown in Diagnostics (`state`, `note`).
 *
 *   const w = new Weather(log);
 *   const wx = await w.at(lat, lon, '2026-12-08T10:12:00Z');   // { t, rh, rain, code, wind, cloud, src } or null
 *   weatherText(wx) -> 'Partly cloudy  17 C  wind 12 km/h'
 */
const https = require('https');

const VARS = 'temperature_2m,relative_humidity_2m,precipitation,weather_code,wind_speed_10m,cloud_cover';
const RECENT_DAYS = 90;

/** WMO weather code (Open-Meteo weather_code) -> a short text. */
function codeText(c) {
    if (typeof c !== 'number') return '';
    if (c === 0) return 'Clear';
    if (c === 1) return 'Mostly clear';
    if (c === 2) return 'Partly cloudy';
    if (c === 3) return 'Overcast';
    if (c === 45 || c === 48) return 'Fog';
    if (c >= 51 && c <= 57) return 'Drizzle';
    if (c >= 61 && c <= 67) return 'Rain';
    if (c >= 71 && c <= 77) return 'Snow';
    if (c >= 80 && c <= 82) return 'Showers';
    if (c === 85 || c === 86) return 'Snow showers';
    if (c >= 95) return 'Thunderstorm';
    return '';
}

/** One line for the Tracks page: conditions, air temperature, rain, wind. '' without data. */
function weatherText(wx) {
    if (!wx) return '';
    const p = [];
    const c = codeText(wx.code); if (c) p.push(c);
    if (typeof wx.t === 'number') p.push(Math.round(wx.t) + ' C');
    if (typeof wx.rain === 'number' && wx.rain > 0) p.push(wx.rain.toFixed(1) + ' mm');
    if (typeof wx.wind === 'number') p.push('wind ' + Math.round(wx.wind) + ' km/h');
    return p.join('  ');
}

/** The request for a record at `iso` (UTC). */
function url(lat, lon, iso, nowMs) {
    const la = (Math.round(lat * 100) / 100).toFixed(2), lo = (Math.round(lon * 100) / 100).toFixed(2);
    const d = new Date(iso), hour = iso.slice(0, 13) + ':00', day = iso.slice(0, 10);
    const recent = (nowMs - d.getTime()) < RECENT_DAYS * 86400000;
    return recent
        ? 'https://api.open-meteo.com/v1/forecast?latitude=' + la + '&longitude=' + lo + '&hourly=' + VARS + '&timezone=GMT&start_hour=' + hour + '&end_hour=' + hour
        : 'https://archive-api.open-meteo.com/v1/archive?latitude=' + la + '&longitude=' + lo + '&hourly=' + VARS + '&timezone=GMT&start_date=' + day + '&end_date=' + day;
}

/** Open-Meteo's answer -> the hour of `iso`, or null. */
function pick(json, iso) {
    const H = json && json.hourly;
    if (!H || !Array.isArray(H.time)) return null;
    const i = H.time.indexOf(iso.slice(0, 13) + ':00');
    if (i < 0) return null;
    const g = (k) => (Array.isArray(H[k]) && typeof H[k][i] === 'number' ? H[k][i] : null);
    const wx = { t: g('temperature_2m'), rh: g('relative_humidity_2m'), rain: g('precipitation'), code: g('weather_code'),
        wind: g('wind_speed_10m'), cloud: g('cloud_cover'), src: 'open-meteo' };
    return wx.t === null && wx.code === null ? null : wx;      // (a future hour or a gap: all null)
}

class Weather {
    constructor(log, opts) {
        this.log = log || { info() {}, warn() {} };
        this.get = (opts && opts.get) || getJson;           // tests: a fake
        this.state = 'idle'; this.note = ''; this.ok = 0; this.fail = 0; this.busy = false;
    }

    async at(lat, lon, iso) {
        if (typeof lat !== 'number' || typeof lon !== 'number' || !iso) return null;
        this.busy = true;
        try {
            const wx = pick(await this.get(url(lat, lon, iso, Date.now())), iso);
            if (wx) { this.ok++; this.state = 'ok'; this.note = ''; }
            else { this.fail++; this.state = 'no data'; this.note = 'no weather for ' + iso.slice(0, 13); }
            return wx;
        } catch (e) {
            this.fail++; this.state = 'offline'; this.note = String((e && e.message) || e).slice(0, 80);
            this.log.warn('weather: ' + this.note);
            return null;
        } finally { this.busy = false; }
    }
}

function getJson(u) {
    return new Promise((resolve, reject) => {
        const req = https.get(u, { timeout: 8000, headers: { 'User-Agent': 'track-dash' } }, (res) => {
            if (res.statusCode !== 200) { res.resume(); reject(new Error('HTTP ' + res.statusCode)); return; }
            let b = '';
            res.setEncoding('utf8');
            res.on('data', (c) => { b += c; if (b.length > 200000) req.destroy(new Error('answer too big')); });
            res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(e); } });
        });
        req.on('timeout', () => req.destroy(new Error('timeout')));
        req.on('error', reject);
    });
}

module.exports = { Weather, weatherText, codeText, url, pick };
