'use strict';
/**
 * canlog.js - the REC LOG session in CanBusTrackAnalyser's format ("Track Analyser" in Settings > Log format).
 *
 * The analyser reads raw CAN frames: CSV `ts_utc,can_id,data` (seconds, "0x700", hex bytes), files named
 * can_log_YYYYMMDD_HHMMSS.csv, decoded with cars/<car>/signals.json. Its GPS / laps / track detection
 * come from fixed frames (analyser.py _gps_points_from_df):
 *   0x400  lat, lon            int32 BE each, deg x 1e7
 *   0x401  speed               int16 BE bytes 0-1, cm/s (x 0.036 = km/h); byte 7 low 3 bits = fix (>= 3 valid)
 *   0x403  g long, g lat       int16 BE bytes 2-3 / 4-5, g x 100
 * The car's values go in frames of our own (big-endian; cars/bmw_g87/signals.json in the analyser decodes them):
 *   0x700  rpm (uint16, x1)      speed (uint16, km/h x 100)  coolant (int16, C x 10)  oil (int16, C x 10)
 *   0x701  throttle (uint16, % x 100)  brake (uint16, % x 100)  brake on (uint8, byte 4)
 *   0x702  steering (int16, deg x 10, + = left)  yaw (int16, deg/s x 100)  heading (uint16, deg x 100)
 *   0x703  g long (int16, g x 1000)  g lat (int16, g x 1000)
 *   0x704  boost (int16, bar x 1000)  intake air (int16, C x 10)  gearbox oil (int16, C x 10)
 *          gear (uint8 byte 6: 1-10, 0 = N / P / none)  selector (uint8 byte 7: 0 none, 1 P, 2 R, 3 N, 4 D)   (0.1.18)
 * 10 rows a second, every frame each row; a value the car hasn't given is 0. GPS frames only for a new fix.
 * USB GPS with a fix (0.1.47): EVERY fix is written by gpsFix() at the fix's own time, 0x401 = the GPS's speed
 * (the car GPS path keeps one fix per row, 0x401 = road speed). row() then leaves its GPS frames out.
 * Settings > "Log: ..." turned a group off: its values come as null; 0x701 / 0x703 / 0x704 are then left out
 * when every value in them is null (0x700 and 0x702 always go: speed and heading are always logged).
 */
const { SessionLogger } = require('./logger');

const ID = { car: 0x700, pedals: 0x701, steer: 0x702, g: 0x703, extra: 0x704, gpsPos: 0x400, gpsVel: 0x401, gpsAcc: 0x403 };

const n = (v) => (typeof v === 'number' && isFinite(v) ? v : null);
const clip = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(v)));
function put16(b, at, v, signed) {
    const x = v === null ? 0 : signed ? clip(v, -32768, 32767) : clip(v, 0, 65535);
    b.writeUInt16BE(x & 0xffff, at);
}
function put32s(b, at, v) { b.writeInt32BE(clip(v, -2147483648, 2147483647), at); }
const hex = (b) => b.toString('hex');
const sc = (v, k) => (n(v) === null ? null : v * k);

/** The frames for one sample: [[canId, hexData], ...]. gpsNew: write the GPS frames too. */
function frames(v, gpsNew) {
    const out = [];
    const f = () => Buffer.alloc(8);
    let b = f();
    put16(b, 0, n(v.rpm), false); put16(b, 2, sc(v.speed_kmh, 100), false); put16(b, 4, sc(v.coolant_c, 10), true); put16(b, 6, sc(v.oil_c, 10), true);
    out.push([ID.car, hex(b)]);
    const any = (...xs) => xs.some((x) => x !== null && x !== undefined);
    b = f();
    put16(b, 0, sc(v.throttle_pct, 100), false); put16(b, 2, sc(v.brake_pct, 100), false); b[4] = v.brake_on ? 1 : 0;
    if (any(v.throttle_pct, v.brake_pct, v.brake_on)) out.push([ID.pedals, hex(b)]);
    b = f();
    put16(b, 0, sc(v.steer_deg, 10), true); put16(b, 2, sc(v.yaw_dps, 100), true);
    put16(b, 4, n(v.heading_deg) === null ? null : (((v.heading_deg % 360) + 360) % 360) * 100, false);
    out.push([ID.steer, hex(b)]);
    b = f();
    put16(b, 0, sc(v.g_long, 1000), true); put16(b, 2, sc(v.g_lat, 1000), true);
    if (any(v.g_long, v.g_lat)) out.push([ID.g, hex(b)]);
    if (any(v.boost_bar, v.iat_c, v.gearbox_c, v.gear)) {
        b = f();
        put16(b, 0, sc(v.boost_bar, 1000), true); put16(b, 2, sc(v.iat_c, 10), true); put16(b, 4, sc(v.gearbox_c, 10), true);
        const g = /^\d+$/.test(String(v.gear)) ? Number(v.gear) : 0;
        b[6] = Math.max(0, Math.min(10, g));
        b[7] = { P: 1, R: 2, N: 3 }[v.gear] || (g ? 4 : 0);
        out.push([ID.extra, hex(b)]);
    }
    if (gpsNew && n(v.gps_lat) !== null && n(v.gps_lon) !== null) out.push(...gpsFrames(v.gps_lat, v.gps_lon, v.speed_kmh, v.g_long, v.g_lat));
    return out;
}

/** The 3 GPS frames of one fix: 0x403 g (the analyser takes it with the next fix), 0x400 position, 0x401 speed. */
function gpsFrames(lat, lon, kmh, gLong, gLat) {
    const out = [];
    let b = Buffer.alloc(8);
    put16(b, 2, sc(gLong, 100), true); put16(b, 4, sc(gLat, 100), true);
    out.push([ID.gpsAcc, hex(b)]);
    b = Buffer.alloc(8); put32s(b, 0, lat * 1e7); put32s(b, 4, lon * 1e7);
    out.push([ID.gpsPos, hex(b)]);
    b = Buffer.alloc(8); put16(b, 0, n(kmh) === null ? null : kmh / 0.036, true); b[7] = 3;
    out.push([ID.gpsVel, hex(b)]);
    return out;
}

class FrameLogger extends SessionLogger {
    constructor(dataDir, log) {
        super(dataDir, log, ['ts_utc', 'can_id', 'data']);
        this.lastFix = null;
        this.lastG = { long: null, lat: null };
    }

    _name(d) { return 'can_log_' + d.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '_') + '.csv'; }
    _mine(nm) { return /^can_log_\d{8}_\d{6}\.csv$/.test(nm); }

    start() { this.lastFix = null; this.lastG = { long: null, lat: null }; return super.start(); }

    /** One USB GPS fix ({ t, lat, lon, kmh }): its 3 GPS frames at its own time (t = this clock, ms). */
    gpsFix(fx) {
        if (!this.on || !fx || n(fx.lat) === null || n(fx.lon) === null) return;
        const ts = ((n(fx.t) === null ? Date.now() : fx.t) / 1000).toFixed(6);
        gpsFrames(fx.lat, fx.lon, fx.kmh, this.lastG.long, this.lastG.lat)
            .forEach(([id, data]) => this.buf.push(ts + ',0x' + id.toString(16).toUpperCase() + ',' + data));
    }

    /** One sample (the same object the column log gets): 4 frames, plus 3 GPS frames on a new fix. */
    row(v) {
        if (!this.on) return;
        const t = n(v.t_ms) === null ? Date.now() : v.t_ms;
        const fixT = n(v.gps_age_ms) === null ? null : Math.round((t - v.gps_age_ms) / 100);
        const key = n(v.gps_lat) === null ? null : v.gps_lat + ',' + v.gps_lon + ',' + fixT;
        this.lastG = { long: n(v.g_long), lat: n(v.g_lat) };
        const gpsNew = v.gps_src !== 'usb' && key !== null && key !== this.lastFix;
        if (gpsNew) this.lastFix = key;
        const ts = (t / 1000).toFixed(6);
        frames(v, gpsNew).forEach(([id, data]) => this.buf.push(ts + ',0x' + id.toString(16).toUpperCase() + ',' + data));
        this.rows++;
    }
}

module.exports = { FrameLogger, frames, gpsFrames, ID };
