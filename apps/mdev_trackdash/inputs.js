'use strict';
/**
 * inputs.js - every live vehicle value the dashboard and the log use, in real units, in one object.
 *
 *   const inp = new Inputs(ctx);  await inp.init();
 *   inp.run(true / false)        // poll while the screen is shown OR a log is recording
 *   inp.v                        // { rpm, speed, coolant, oil, gLong, gLat, yaw, throttle, steer, braking, fix, fixT,
 *                                //   boost, gear, stage, gearboxBds }
 *   inp.at                       // same keys -> ms the value last arrived (0 = never)
 *   inp.status()                 // per source: 'ok' / 'waiting' / 'none', for the screen and the log
 *
 * Two ways in (see poller.js for why polling):
 *   POLLED getters ("r" in app.json), 10 Hz:   CDS rpm + temperatures, Vehicle2 speed,
 *                                              CDS2 longitudinal / lateral g and yaw rate
 *   SUBSCRIBED ("s", the kit's Live Data reads them that way; no getter known yet):
 *                                              AcceleratorPedal (throttle), SteeringAngle,
 *                                              DSC StabilizationManagement.statusBrakingDriver (brake on/off)
 *   If a subscribed one stays silent on the car, the catalog tells whether it has a getter to poll.
 *   Added in 0.1.18 (from the kit's Live Data / Car Vitals / Redline, MIT; not yet seen on the G87):
 *     POLLED   FES statusSwitchDriveDynamicSport2.displayBoostPressure: the sport display's boost, 0.01 bar a step
 *     SUBSCRIBED VehicleInformation DataPowerTrain2 (selector + gear in one) and statusGearboxDrive (gear, stage)
 *              BasicDataSet.valueTemperatureTransmissionOil (gearbox oil, raw - 48; 255 = none). Some cars fill it
 *              with one constant: gearboxMoved says whether it has changed since start (engine_reads.js asks the
 *              gearbox unit otherwise).
 *
 * GPS: de.bmw.infotainment.GPSData . GPSPositionExtendedCAN, polled at 1 Hz by its own poller (the
 * head unit's GPS updates about once a second). gps.js finds latitude / longitude in the record and its
 * unit; position.js then moves the dot at 10 Hz between fixes. speedGPSCAN and
 * statusQualityPositionGPSCAN are kept raw (their scales are unknown) for the log.
 *
 * Brake: the car gives "driver is braking" (on / off), not pedal travel or pressure. The bar shows
 * how hard from the deceleration while that flag is on; without the flag it estimates from
 * deceleration alone and says so. A real pressure source is another catalog question.
 */
const { Poller } = require('./poller');
const { GpsDecoder, find } = require('./gps');

const CDS = 'de.bmw.infotainment.vehicle.CDS';
const CDS2 = 'de.bmw.infotainment.vehicle.CDS2';
const V2 = 'de.bmw.infotainment.vehicle.Vehicle2';
const PEDAL = 'de.bmw.powertrain.AcceleratorPedal';
const STEER = 'de.bmw.chassis.SteeringAngle';
const DSC = 'de.bmw.chassis.VehicleStabilizationManagement';
const FES = 'de.bmw.infotainment.drivingexcitement.FES';
const VI = 'de.bmw.infrastructure.VehicleInformation';
const BDS = 'de.bmw.infrastructure.analytics.BasicDataSet';
// Active Sound Design's copy of the drive data (0.1.20 test): the brakes' summed torque and the crankshaft torque,
// kept raw until their scales are known from a drive (65535 / 4095 = no value).
const ASD = 'de.bmw.infrastructure.Legacy2SoundDesign';

// Gear (as the kit's car.js): enums arrive as names or wire numbers.
//   statusGearboxDrive.statusActualGearDrive: G1 = 3 ... G10 = 12, R = 1, N_OR_P = 2; statusActualStageDrive: P 1, R 2, N 3, D 4
//   DataPowerTrain2.statusGearSelectionDrive: N 1, R 2, P 3, NP 4, _1 = 5 ... _9 = 13
const GEARS = { G1: 1, G2: 2, G3: 3, G4: 4, G5: 5, G6: 6, G7: 7, G8: 8, G9: 9, G10: 10, R: -1, N_OR_P: 0 };
const gearOf = (x) => (typeof x === 'number' ? (x >= 3 && x <= 12 ? x - 2 : x === 1 ? -1 : x === 2 ? 0 : undefined) : GEARS[x]);
const STAGES = { P: 'P', R: 'R', N: 'N', D: 'D', 1: 'P', 2: 'R', 3: 'N', 4: 'D' };
function selectionOf(x) {
    const n = typeof x === 'number' ? x : { N: 1, R: 2, P: 3, NP: 4 }[x] || (/^_\d$/.test(String(x)) ? 4 + Number(String(x).slice(1)) : undefined);
    if (n === 1) return { stage: 'N', gear: 0 };
    if (n === 2) return { stage: 'R', gear: -1 };
    if (n === 3) return { stage: 'P', gear: 0 };
    if (n === 4) return { stage: undefined, gear: 0 };
    if (n >= 5 && n <= 13) return { stage: 'D', gear: n - 4 };
    return undefined;
}
/** What the screen / log shows: '4' (a gear), 'N', 'R', 'P', or null. */
function gearText(gear, stage) {
    if (stage === 'P' || stage === 'R' || stage === 'N') return stage;
    if (gear === -1) return 'R';
    if (typeof gear === 'number' && gear >= 1) return String(gear);
    if (gear === 0) return 'N';
    return null;
}

const GPS = 'de.bmw.infotainment.GPSData';
// Tyres (0.1.21): TPMS getters, polled once a second. Each record = four UInt16, one per wheel
// (actualValuePressureTyreFLH / FRH / RLH / RRH, actualValueTemperatureTyre..., targetPressureTyre...), 65535 = none.
// Their scales aren't in the catalog; found on the car (TYRE_SCALE). The CSV still logs them raw (tyre_*_raw).
// The temperature is the air inside the tyre from the valve sensor (sent every ~30-60 s driving), not the tread.
const TPMS = 'de.bmw.infotainment.vehicle.TPMS';
const WHEELS = { fl: 'FLH', fr: 'FRH', rl: 'RLH', rr: 'RRH' };
/**
 * Raw -> bar / degC. Checked on the car (G87, 2026-12-01, owner's reading, cold tyres): pressure raw 22 = 2.2 bar
 * (0.1 bar a count), temperature raw 66 = 26 degC (offset -40, as BMW's other temperatures).
 */
const TYRE_SCALE = { p: (r) => r / 10, t: (r) => r - 40 };
const GPS_FIELD = 'GPSPositionExtendedCAN';
// The position itself: GPSData's GPSPositionCAN = { statusGPSLongitudeCAN, statusGPSLatitudeCAN }, UInt32 each.
// Checked on the car (G87, 2026-11-28, parked outside with a fix): offset binary in milliarcseconds:
// degrees = (raw - 2^31) / 3 600 000. Of every unit / sign / byte order tried, only this put the car where it
// was. 2147483647 (the catalog's default) = no fix. Given to gps.js already in degrees (a fraction), so it
// takes them at once; no learning drive needed.
const GPS_POS = 'GPSPositionCAN';
const MAS = 3600000, OFF31 = 2147483648;
const gpsDeg = (x) => { const r = num(x); return r === null || r === 2147483647 || r < 0 || r > 4294967295 ? null : (r - OFF31) / MAS; };
const GPS_MS = 1000;

// Raw -> real units: BMW's scalings, as the kit's car.js and Live Data use them (README section 7).
const num = (x) => (typeof x === 'number' && isFinite(x) ? x : null);
const lin = (raw, k, o, bad) => { const r = num(raw); return r === null || r === bad ? null : r * k + (o || 0); };
const G0 = 9.80665;
// Checked on the car (G87 M2, 2026-11-27, debug log of a parked lock-to-lock test):
//  - steering: centre 32768, + = left, 0.04395 deg a count (full lock about +-8800 counts = +-387 deg). The NoCRC
//    message has it as is; the CRC message ("ActualSteeringAngleDriver") has the same number with its two bytes
//    swapped (0x7FE8 -> 0xE87F), which is what made the bar jump side to side.
//  - brake: statusBrakingDriver 16 = released, 23 = pressed (low three bits set).
//  - throttle: a 12-bit value that the getter hands over with its nibbles in the wrong order: real =
//    (raw & 0xFF) << 4 | raw >> 8 (CSV logs 2026-11-28: raw 250 = 0x0FA -> 0xFA0 = 4000 = floored; raw 1307 /
//    289 / 3617 = 437 / 529 / 542, a smooth blip that follows the rpm). 0.025 % a count: 4000 = 100 %.
//    Read as is, the bar jumped up and down while the pedal moved slowly ("like y = sin").
const CALIBRATED = { throttle: true, steer: true, tyres: true };          // tyres: 0.1.24
const swap16 = (r) => ((r & 0xff) << 8) | ((r >> 8) & 0xff);
const nib12 = (r) => (r === null || r < 0 || r > 0xfff ? null : ((r & 0xff) << 4) | (r >> 8));
const steerDeg = (r) => {
    if (r === null || r === 65535) return null;
    const d = (r - 32768) * 0.04395;
    return Math.abs(d) > 900 ? null : d;
};

const SC = {
    rpm: (v) => lin(v && v.actualValueRPMEngineCrankshaft, 0.25, 0, 65535),
    speed: (v) => lin(v && v.speedVehicleCentreOfGravity, 0.015625, 0, 65535),
    coolant: (v) => lin(v && v.temperatureEngineDrive, 1, -48, 255),
    oil: (v) => lin(v && v.temperatureEngineOilDrive, 1, -48, 255),
    gLong: (v) => { const a = lin(v && v.longitudinalAccelerationCentreOfGravity, 0.002, -65, 65535); return a === null ? null : a / G0; },
    gLat: (v) => { const a = lin(v && v.lateralAccelerationCentreOfGravity, 0.002, -65, 65535); return a === null ? null : a / G0; },
    yaw: (v) => lin(v && v.yawVelocityVehicle, 0.005, -163.84, 65535),
    throttle: (v) => { const r = nib12(num(v && v.actualValueAngleAcceleratorPedal)); return r === null ? null : Math.max(0, Math.min(100, r / 40)); },   // 0.025 % a count
    // steering, the NoCRC message: offset binary, + = left
    steer: (v) => steerDeg(num(v && v.actualValueSteeringAngleDriver)),
    // the CRC message: the same, bytes swapped
    /** One TPMS record -> { fl, fr, rl, rr } raw numbers (null: no record / 65535 / missing); prefix = the member name before FLH. */
    wheels: (v, prefix) => {
        const out = {};
        Object.keys(WHEELS).forEach((k) => { const r = num(v && v[prefix + WHEELS[k]]); out[k] = r === null || r >= 65534 ? null : r; });
        return out;
    },
    steerCrc: (v) => { const r = num(v && v.actualValueSteeringAngleDriver); return r === null || r === 65535 ? null : steerDeg(swap16(r)); },
    // statusBrakingDriver: the G87 sends 16 released / 23 pressed (the kit's demo 0 / 1): pressed = any of the low 3 bits
    // the sport display's boost: 0.01 bar a step (the car set to bar; a psi car would show psi x 0.1 here)
    boost: (v) => { const r = num(v && v.displayBoostPressure); return r === null || r === 255 || r === 65535 ? null : r * 0.01; },
    gearbox: (v) => lin(v && v.valueTemperatureTransmissionOil, 1, -48, 255),
    brakeTorqueRaw: (v) => lin(v && v.actualValueBrakeTorqueSum, 1, 0, 65535),
    torqueCrankRaw: (v) => lin(v && v.actualValueTorqueCrankshaft, 1, 0, 4095),
    braking: (v) => {
        const r = v && v.statusBrakingDriver;
        if (r === undefined || r === null) return null;
        if (typeof r === 'number') return (r & 7) !== 0;
        return /BETAETIGT|ACTIVE|BRAK/i.test(String(r)) && !/NICHT|NOT|INAKTIV/i.test(String(r));
    },
};

class Inputs {
    constructor(ctx) {
        this.ctx = ctx;
        this.log = ctx.log;
        this.v = { rpm: null, speed: null, coolant: null, oil: null, gLong: null, gLat: null, yaw: null,
            throttle: null, steer: null, braking: null, fix: null, fixT: 0, gpsSpeedRaw: null, gpsQualityRaw: null, gpsLatRaw: null, gpsLonRaw: null,
            throttleRaw: null, throttleVirtRaw: null, throttleGradRaw: null, steerRaw: null, steerRawNc: null,   // unscaled, while CALIBRATED says no
            boost: null, gear: null, stage: null, gearboxBds: null, brakeTorqueRaw: null, torqueCrankRaw: null,
            tyreP: null, tyreT: null, tyreTarget: null };      // { fl, fr, rl, rr } raw (TPMS)
        this.gearboxFirst = null; this.gearboxMoved = false;
        this.at = {};
        Object.keys(this.v).forEach((k) => { this.at[k] = 0; });
        this.raw = { braking: [], brakeTorque: null }; // first few raw brake values seen; brake torque min / max / count
        this.poller = new Poller(ctx.signals, ctx.log, 100);
        this.gpsPoller = new Poller(ctx.signals, ctx.log, GPS_MS);
        this.tyrePoller = new Poller(ctx.signals, ctx.log, 1000);
        this.gps = new GpsDecoder(ctx.log);
        this.odoM = 0;                  // metres driven since start, from road speed
        this.subs = {};
        this.onRaw = null;              // fn(name, rawValue) for every value that arrives (debug.js)
    }

    /** Wrap a handler so the raw value is also handed to onRaw (the debug log) under `name`. */
    _tap(name, fn) { return (v) => { if (this.onRaw) this.onRaw(name, v); fn(v); }; }

    _put(k, x) { if (x !== null && x !== undefined) { this.v[k] = x; this.at[k] = Date.now(); } }

    async init() {
        const P = this.poller, put = (k, f) => (v) => this._put(k, f(v));
        const add = (iface, field, fn) => P.add(iface, field, this._tap(iface.split('.').pop() + '.' + field, fn));
        add(CDS, 'statusEngineSpeed2', put('rpm', SC.rpm));
        add(CDS, 'statusEngineTemperature', (v) => { this._put('coolant', SC.coolant(v)); this._put('oil', SC.oil(v)); });
        add(V2, 'statusCarSpeed2', (v) => {
            const kmh = SC.speed(v), t = Date.now();
            // odometer from road speed (trapezoid, gaps over 1 s skipped): gps.js checks GPS units against it
            if (kmh !== null && this.at.speed && t - this.at.speed < 1000 && this.v.speed !== null) this.odoM += ((kmh + this.v.speed) / 2 / 3.6) * ((t - this.at.speed) / 1000);
            this._put('speed', kmh);
        });
        add(CDS2, 'statusLongitudinalAccelerationMassCenter', put('gLong', SC.gLong));
        add(CDS2, 'statusLateralAccelerationMassCenter', put('gLat', SC.gLat));
        add(CDS2, 'statusYawVelocityVehicle', put('yaw', SC.yaw));
        add(FES, 'statusSwitchDriveDynamicSport2', put('boost', SC.boost));
        await P.init();

        // subscriptions: kept for the app's whole life (no traffic unless the value changes)
        const watch = async (iface, handlers) => {
            Object.keys(handlers).forEach((f) => { handlers[f] = this._tap(iface.split('.').pop() + '.' + f, handlers[f]); });
            try {
                const s = await this.ctx.signals.watch(iface, '1', handlers, this.log);
                this.subs[iface] = s;
                this.log.info('inputs: ' + iface.split('.').pop() + (s.error ? ' error: ' + s.error : ' subscribed'));
            } catch (e) { this.log.warn('inputs: ' + iface + ': ' + e); }
        };
        // the named member, else (a record shaped otherwise, e.g. the NoCRC one) its first angle / pedal number
        const rawOf = (v, k) => {
            if (!v || typeof v !== 'object') return num(v);
            if (k in v) return num(v[k]);
            const alt = Object.keys(v).find((n) => /angle|pedal/i.test(n) && !/crc|alive|qualifier/i.test(n) && num(v[n]) !== null);
            return alt ? num(v[alt]) : null;
        };
        await watch(PEDAL, { AngleAcceleratorPedal: (v) => {
            this._put('throttleRaw', rawOf(v, 'actualValueAngleAcceleratorPedal'));
            // the record's other two pedal numbers, logged while the pedal signal is being checked
            this._put('throttleVirtRaw', num(v && v.actualValueAngleAcceleratorPedalVirtual));
            this._put('throttleGradRaw', num(v && v.gradientActualValueAngleAcceleratorPedal));
            this._put('throttle', SC.throttle(v));
        } });
        // the two steering messages are kept apart (raw), to see whether they agree
        await watch(STEER, {
            // NoCRC first (no byte swap); the CRC one fills in when the NoCRC one goes quiet
            actualSteeringAngleDriverNoCRC: (v) => { this._put('steerRawNc', rawOf(v, 'actualValueSteeringAngleDriver')); this._put('steer', SC.steer(v)); this.at.steerNc = Date.now(); },
            ActualSteeringAngleDriver: (v) => {
                this._put('steerRaw', rawOf(v, 'actualValueSteeringAngleDriver'));
                if (!this.at.steerNc || Date.now() - this.at.steerNc > 500) this._put('steer', SC.steerCrc(v));
            },
        });
        await watch(DSC, {
            StabilizationManagement: (v) => {
                const r = v && v.statusBrakingDriver;
                if (this.raw.braking.length < 6 && this.raw.braking.indexOf(String(r)) < 0) {
                    this.raw.braking.push(String(r));
                    this.log.info('inputs: statusBrakingDriver raw value ' + JSON.stringify(r));
                }
                this._put('braking', SC.braking(v));
            },
        });
        // gear: statusGearboxDrive when it comes, else DataPowerTrain2's selection
        this.gearSeen = [];
        await watch(VI, {
            statusGearboxDrive: (v) => {
                const g = gearOf(v && v.statusActualGearDrive), s = STAGES[v && v.statusActualStageDrive];
                if (s !== undefined) this._put('stage', s);
                if (g !== undefined) { this._put('gear', g); this.at.gearbox2 = Date.now(); }
            },
            DataPowerTrain2: (v) => {
                const raw = v && v.statusGearSelectionDrive, sel = selectionOf(raw);
                if (this.gearSeen.length < 12 && this.gearSeen.indexOf(String(raw)) < 0) { this.gearSeen.push(String(raw)); this.log.info('inputs: gear selection raw ' + JSON.stringify(raw)); }
                if (!sel || (this.at.gearbox2 && Date.now() - this.at.gearbox2 < 1000)) return;
                if (sel.stage !== undefined) this._put('stage', sel.stage);
                this._put('gear', sel.gear);
            },
        });
        await watch(BDS, {
            basicDataSet: (v) => {
                const c = SC.gearbox(v);
                if (c === null) return;
                if (this.gearboxFirst === null) this.gearboxFirst = c; else if (c !== this.gearboxFirst) this.gearboxMoved = true;
                this._put('gearboxBds', c);
            },
        });
        // brake torque test (0.1.20): raw, its range shown in Diagnostics
        await watch(ASD, {
            statusDriveFunctions: (v) => {
                const b = SC.brakeTorqueRaw(v);
                this._put('brakeTorqueRaw', b);
                this._put('torqueCrankRaw', SC.torqueCrankRaw(v));
                if (b === null) return;
                const r = this.raw.brakeTorque || (this.raw.brakeTorque = { min: b, max: b, n: 0 });
                r.min = Math.min(r.min, b); r.max = Math.max(r.max, b); r.n++;
            },
        });
        // GPS position: GPSPositionCAN, once a second; kept for the next ExtendedCAN record (which feeds gps.js)
        this.posRec = null;
        this.gpsPoller.add(GPS, GPS_POS, this._tap('GPSData.' + GPS_POS, (rec) => {
            this.v.gpsLatRaw = num(find(rec, 'statusGPSLatitudeCAN'));
            this.v.gpsLonRaw = num(find(rec, 'statusGPSLongitudeCAN'));
            const la = gpsDeg(this.v.gpsLatRaw), lo = gpsDeg(this.v.gpsLonRaw);
            this.posRec = la === null || lo === null || Math.abs(la) > 90 || Math.abs(lo) > 180 ? null
                : { statusGPSLatitudeCAN: la, statusGPSLongitudeCAN: lo };
            this.at.gpsPos = Date.now();
        }));
        // GPS: one record a second; the whole record goes to the debug log (field discovery)
        this.gpsPoller.add(GPS, GPS_FIELD, this._tap('GPSData.' + GPS_FIELD, (ext) => {
            const t = Date.now();
            const rec = this.posRec && t - this.at.gpsPos < 2500 ? Object.assign({}, ext, this.posRec) : ext;
            this.v.gpsSpeedRaw = num(find(rec, 'speedGPSCAN'));
            const q = find(rec, 'statusQualityPositionGPSCAN');
            this.v.gpsQualityRaw = q === undefined ? null : q;
            this.at.gpsRecord = t;
            const fix = this.gps.feed(rec, t, this.odoM);
            if (fix) { this.v.fix = fix; this.v.fixT = t; this.at.fix = t; }
        }));
        await this.gpsPoller.init();
        // tyres: once a second (the sensors themselves send far less often)
        const tyre = (field, k, prefix) => this.tyrePoller.add(TPMS, field, this._tap('TPMS.' + field, (v) => {
            const w = SC.wheels(v, prefix);
            if (Object.keys(w).some((x) => w[x] !== null)) this._put(k, w);
        }));
        tyre('statusTyrePressure', 'tyreP', 'actualValuePressureTyre');
        tyre('statusTyreTemperature', 'tyreT', 'actualValueTemperatureTyre');
        tyre('statusTargetTyrePressure', 'tyreTarget', 'targetPressureTyre');
        await this.tyrePoller.init();
    }

    /**
     * The Tyres box's values: { p, t, target } per wheel and raw (true: unscaled numbers, CALIBRATED.tyres says no).
     * Stale after 3 minutes (the sensors go quiet when the car stands).
     */
    tyres(t) {
        const fresh = (k) => (this.at[k] && t - this.at[k] < 180000 ? this.v[k] : null);
        const sc = (w, f) => { if (!w || !f) return w; const o = {}; Object.keys(w).forEach((k) => { o[k] = w[k] === null ? null : f(w[k]); }); return o; };
        const raw = !CALIBRATED.tyres;
        return { p: sc(fresh('tyreP'), raw ? null : TYRE_SCALE.p), t: sc(fresh('tyreT'), raw ? null : TYRE_SCALE.t),
            target: sc(fresh('tyreTarget'), raw ? null : TYRE_SCALE.p), raw };
    }

    run(on) {
        if (on) { this.poller.start(); this.gpsPoller.start(); this.tyrePoller.start(); } else { this.poller.stop(); this.gpsPoller.stop(); this.tyrePoller.stop(); }
    }

    /**
     * GPS for the screen: 'ok' (a fix within 3 s), 'none' (no GPSData service on this unit),
     * 'nodata' (no record yet, or no fix), 'nofields' (no lat / lon in the record), 'calibrating'.
     */
    gpsState(t) {
        if (this.v.fixT && t - this.v.fixT < 3000) return 'ok';
        const e = this.gpsPoller.proxies[GPS];
        if (this.gpsPoller.mode === 'car' && (!e || !e.proxy)) return 'none';
        if (!this.at.gpsRecord || t - this.at.gpsRecord > 3000) return this.gpsPoller.mode === 'car' ? 'nodata' : 'none';
        const ph = this.gps.state().phase;
        if (ph === 'nofields' && this.at.gpsPos && t - this.at.gpsPos < 3000) return 'nodata';   // GPSPositionCAN there, no fix yet
        return ph === 'ok' ? 'nodata' : ph;
    }

    /** 'ok' (value within 2 s), 'waiting' (source there, nothing recent), 'none' (no source). */
    status(t) {
        const age = (k) => (this.at[k] ? t - this.at[k] : Infinity);
        const st = (k, has) => (age(k) < 2000 ? 'ok' : has ? 'waiting' : 'none');
        return {
            polled: st('speed', true),
            throttle: st('throttle', !!this.subs[PEDAL] && !this.subs[PEDAL].error),
            steer: st('steer', !!this.subs[STEER] && !this.subs[STEER].error),
            braking: st('braking', !!this.subs[DSC] && !this.subs[DSC].error),
            boost: st('boost', true),
            gear: age('gear') < 10000 ? 'ok' : this.subs[VI] && !this.subs[VI].error ? 'waiting' : 'none',
            gps: this.gpsState(t),
        };
    }

    anyLive() { return Object.keys(this.at).some((k) => this.at[k] > 0); }

    /** How each source started, for the debug log's start line. */
    sources() {
        const g = this.gpsPoller.proxies[GPS];
        const out = { poller: this.poller.mode, GPSData: this.gpsPoller.mode !== 'car' ? 'bench' : g && g.proxy ? 'proxy built' : 'no proxy (service missing?)' };
        Object.keys(this.subs).forEach((i) => { out[i.split('.').pop()] = this.subs[i].error ? 'error: ' + this.subs[i].error : 'subscribed'; });
        Object.keys(this.poller.proxies).forEach((i) => { out[i.split('.').pop()] = this.poller.proxies[i].proxy ? (this.poller.proxies[i].available ? 'available' : 'proxy, not available yet') : 'no proxy'; });
        const tp = this.tyrePoller.proxies[TPMS];
        out.TPMS = this.tyrePoller.mode !== 'car' ? 'bench' : tp && tp.proxy ? (tp.available ? 'available' : 'proxy, not available yet') : 'no proxy (service missing?)';
        const bt = this.raw.brakeTorque;
        if (this.subs[ASD]) out['brake torque raw'] = bt ? 'min ' + bt.min + '  max ' + bt.max + '  (' + bt.n + ' values)' : 'no value yet';
        return out;
    }
}

module.exports = { Inputs, SC, CALIBRATED, gpsDeg, gearOf, selectionOf, gearText };
