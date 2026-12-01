'use strict';
/**
 * alerts.js - which warning overlay shows, and when (drawing: overlay.js).
 *
 * Five warnings, each set up in Settings (group "Warning: <name>"): On / Off, Show for (2 / 5 / 10 s or until
 * the condition clears), Priority 1-5 (1 wins), Colour. Limits:
 *   coolant   coolant >= Settings "Coolant warning from" (coolWarn)
 *   oil       oil >= "Oil warning from" (oilWarn)
 *   cold      engine running (rpm >= 400) and oil < "Engine cold below" (alColdT)
 *   tyreHot   hottest tyre >= Tyres "hot from" (tyreHotT)       } only once the TPMS scales are known
 *   tyrePress highest pressure >= Tyres "hot from" (tyreHotP)  } (tyres.raw false); never on raw numbers
 * A condition clears a little under its limit (HYST) so a value sitting on the limit doesn't flicker.
 *
 * Rules (decided 2026-11-30):
 *   - Of the active warnings, the one with the best priority shows (ties: the order above). A better one
 *     takes the screen at once; the one it replaced comes back as soon as it may.
 *   - "Until cleared": stays until the condition is false, or a tap closes it.
 *     Timed (2 / 5 / 10 s): closes by itself after that time, or on a tap.
 *   - Once closed (tap or time) and still true: back after Settings "Warnings repeat every" (alRepeat, 60 s),
 *     counted from the close. A condition that clears starts afresh: the next time shows at once.
 */

const KINDS = ['coolant', 'oil', 'tyreHot', 'tyrePress', 'cold'];
const PREFIX = { coolant: 'alCool', oil: 'alOil', cold: 'alCold', tyreHot: 'alTyreT', tyrePress: 'alTyreP' };
const TITLE = { coolant: 'Coolant temperature high', oil: 'Oil temperature high', cold: 'Engine cold',
    tyreHot: 'Tyre too hot', tyrePress: 'Tyre pressure high' };
const HYST = { coolant: 2, oil: 2, cold: 2, tyreHot: 2, tyrePress: 0.05 };
const WHEEL = { fl: 'FRONT LEFT', fr: 'FRONT RIGHT', rl: 'REAR LEFT', rr: 'REAR RIGHT' };
const RUNNING_RPM = 400;
const num = (v) => typeof v === 'number' && isFinite(v);

/** The highest of a { fl, fr, rl, rr } record: { v, k } or null. */
function highest(rec) {
    let best = null;
    if (!rec) return null;
    Object.keys(WHEEL).forEach((k) => { if (num(rec[k]) && (!best || rec[k] > best.v)) best = { v: rec[k], k }; });
    return best;
}

/**
 * The reading of one warning now: { value, unit, sub, limit, over (true / false), clear (under the clear level) }
 * or null (no value to judge by). d: the Dash's values; tyres: inputs.tyres(); S: settings.get.
 */
function reading(kind, d, tyres, get) {
    if (kind === 'coolant' || kind === 'oil') {
        const v = d[kind], lim = get(kind === 'coolant' ? 'coolWarn' : 'oilWarn');
        if (!num(v) || !num(lim)) return null;
        return { value: Math.round(v), unit: '°C', limit: 'LIMIT ' + lim + ' °C', over: v >= lim, clear: v < lim - HYST[kind] };
    }
    if (kind === 'cold') {
        const v = d.oil, lim = get('alColdT');
        if (!num(v) || !num(lim)) return null;
        const running = num(d.rpm) && d.rpm >= RUNNING_RPM;
        return { value: Math.round(v), unit: '°C', limit: 'OIL UNDER ' + lim + ' °C', over: running && v < lim, clear: !running || v >= lim + HYST.cold };
    }
    if (!tyres || tyres.raw) return null;                          // scales unknown: no tyre warnings on raw numbers
    const hot = kind === 'tyreHot', h = highest(hot ? tyres.t : tyres.p), lim = get(hot ? 'tyreHotT' : 'tyreHotP');
    if (!h || !num(lim)) return null;
    return { value: hot ? Math.round(h.v) : h.v.toFixed(1), unit: hot ? '°C' : 'bar', sub: WHEEL[h.k],
        limit: 'LIMIT ' + lim + (hot ? ' °C' : ' bar'), over: h.v >= lim, clear: h.v < lim - HYST[kind] };
}

class Alerts {
    /** get(key): the settings' value. */
    constructor(get) {
        this.get = get;
        this.st = {};                 // kind -> { active, closedAt (ms or null), reading }
        KINDS.forEach((k) => { this.st[k] = { active: false, closedAt: null, reading: null }; });
        this.cur = null;              // { kind, shownAt }
    }

    cfg(kind) {
        const p = PREFIX[kind], show = this.get(p + 'Show');
        return { on: this.get(p + 'On') !== false, autoMs: show === 'until' || show == null ? 0 : Number(show) * 1000,
            prio: Number(this.get(p + 'Prio')) || 5, color: this.get(p + 'Color') || 'red' };
    }

    /** Feed the values every frame (10 Hz is plenty). d: { coolant, oil, rpm }, tyres: inputs.tyres() shape. */
    update(d, tyres, now) {
        const repeatMs = (Number(this.get('alRepeat')) || 60) * 1000;
        KINDS.forEach((k) => {
            const s = this.st[k], r = reading(k, d, tyres, this.get), on = this.cfg(k).on;
            s.reading = r;
            if (!on || !r) { s.active = false; s.closedAt = null; return; }
            if (!s.active && r.over) s.active = true;
            else if (s.active && r.clear) { s.active = false; s.closedAt = null; }      // cleared: next time shows at once
        });
        // the one showing: gone when its condition cleared, its time is up, or it was switched off
        if (this.cur) {
            const s = this.st[this.cur.kind], c = this.cfg(this.cur.kind);
            if (!s.active) this.cur = null;
            else if (c.autoMs && now - this.cur.shownAt >= c.autoMs) this.close(now);
        }
        // the best active one that may show now (never closed, or closed at least repeatMs ago)
        const ready = KINDS.filter((k) => this.st[k].active && (this.st[k].closedAt === null || now - this.st[k].closedAt >= repeatMs))
            .sort((a, b) => (this.cfg(a).prio - this.cfg(b).prio) || (KINDS.indexOf(a) - KINDS.indexOf(b)));
        const best = ready[0];
        if (best && (!this.cur || (best !== this.cur.kind && this.cfg(best).prio < this.cfg(this.cur.kind).prio))) {
            this.cur = { kind: best, shownAt: now };
        }
    }

    /** Close what shows (a tap); it comes back after the repeat time if still true. */
    close(now) {
        if (!this.cur) return;
        this.st[this.cur.kind].closedAt = now;
        this.cur = null;
    }

    /** What to draw (overlay.js's a), or null. */
    overlay() {
        if (!this.cur) return null;
        const k = this.cur.kind, r = this.st[k].reading || {};
        return { kind: k, title: TITLE[k], value: r.value, unit: r.unit, sub: r.sub, limit: r.limit, color: this.cfg(k).color };
    }
}

module.exports = { Alerts, KINDS, PREFIX, reading };
