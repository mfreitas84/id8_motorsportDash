'use strict';
/**
 * columns.js - the column CSV's columns (REC LOG, "Columns" format) and which Settings > "Log: ..." group each
 * belongs to. Time, position, speed, distance and the track are always logged; a group switched off is left
 * out of the column CSV and goes as null (0 / frame left out) in the Track Analyser one (canlog.js).
 */
const COLUMNS = ['t_iso', 't_ms', 'lat', 'lon', 'gps_lat', 'gps_lon', 'gps_age_ms', 'heading_deg', 'speed_kmh', 'rpm',
    'coolant_c', 'oil_c', 'throttle_pct', 'brake_on', 'brake_pct', 'steer_deg', 'g_long', 'g_lat', 'yaw_dps', 'track_id', 'demo',
    'gps_speed_raw', 'gps_quality_raw', 'gps_lat_raw', 'gps_lon_raw',       // GPSData's ground speed and fix quality, unscaled (scales unknown)
    'throttle_raw', 'throttle_virtual_raw', 'throttle_gradient_raw', 'steer_raw', 'steer_raw_nocrc',   // unscaled, until their scalings are confirmed (inputs.js CALIBRATED)
    'gear', 'boost_bar', 'iat_c', 'gearbox_c', 'distance_m',      // 0.1.18
    'tyre_p_fl_raw', 'tyre_p_fr_raw', 'tyre_p_rl_raw', 'tyre_p_rr_raw',   // 0.1.21, TPMS, unscaled (scales unknown)
    'tyre_t_fl_raw', 'tyre_t_fr_raw', 'tyre_t_rl_raw', 'tyre_t_rr_raw',
    'gps_src', 'gps_hz', 'gps_sats',                                        // 0.1.39: GPS in use (usb / car / demo), its fix rate and satellites
    'ext_lat', 'ext_lon', 'ext_kmh', 'ext_sats', 'ext_hdop',               // 0.1.39: the USB GPS's newest fix
    'lap_run', 'lap_n', 'lap_ms',                                           // 0.1.39: the lap running (laps.js)
    // 1.0.7: weather - the car's outside air (OBD 01 46, every 30 s) and the internet's conditions for the hour (weather.js:
    // asked at REC LOG and when the hour or the area (0.1 deg) changes; empty offline). wx_code = WMO weather code
    'outside_c', 'wx_air_c', 'wx_rh_pct', 'wx_rain_mm', 'wx_wind_kmh', 'wx_cloud_pct', 'wx_code', 'wx_text'];
// Settings > "Log: ..." (on / off per group); the rest (time, position, speed, distance, track) is always logged
const LOG_GROUPS = {
    logEngine: ['rpm', 'coolant_c', 'oil_c', 'boost_bar', 'iat_c', 'gearbox_c'],
    logDriver: ['throttle_pct', 'brake_on', 'brake_pct', 'steer_deg', 'gear'],
    logDynamics: ['g_long', 'g_lat', 'yaw_dps'],
    logRaw: ['gps_speed_raw', 'gps_quality_raw', 'gps_lat_raw', 'gps_lon_raw', 'throttle_raw', 'throttle_virtual_raw', 'throttle_gradient_raw', 'steer_raw', 'steer_raw_nocrc',
        'tyre_p_fl_raw', 'tyre_p_fr_raw', 'tyre_p_rl_raw', 'tyre_p_rr_raw', 'tyre_t_fl_raw', 'tyre_t_fr_raw', 'tyre_t_rl_raw', 'tyre_t_rr_raw'],
    logWeather: ['outside_c', 'wx_air_c', 'wx_rh_pct', 'wx_rain_mm', 'wx_wind_kmh', 'wx_cloud_pct', 'wx_code', 'wx_text'],
};
/** The columns logged with these settings (get(key) -> on / off), in COLUMNS order. */
function logColumns(get) {
    const off = {};
    Object.keys(LOG_GROUPS).forEach((k) => { if (get(k) === false) LOG_GROUPS[k].forEach((c) => { off[c] = true; }); });
    return COLUMNS.filter((c) => !off[c]);
}

module.exports = { COLUMNS, LOG_GROUPS, logColumns };
