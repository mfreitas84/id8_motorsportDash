'use strict';
/**
 * Tests for Track Dash's warning overlay rules (apps/mdev_trackdash/alerts.js):   node tests/test_alerts.js
 */
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const APP = path.join(__dirname, '..', 'apps', 'mdev_trackdash');
const { Alerts, KINDS, PREFIX } = require(path.join(APP, 'alerts'));

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('ok   ' + name); };

const app = JSON.parse(fs.readFileSync(path.join(APP, 'app.json'), 'utf8'));
const defaults = () => { const v = {}; app.settings.forEach((s) => { v[s.key] = s.default; }); return v; };
const make = (over) => { const v = Object.assign(defaults(), over || {}); const a = new Alerts((k) => v[k]); a.v = v; return a; };
const warm = { coolant: 90, oil: 100, rpm: 3000 };
const RAW = { raw: true };
const kind = (a) => (a.overlay() ? a.overlay().kind : null);

test('settings: every warning has On / Show / Prio / Colour in its own group (Settings > Warnings), plus the repeat time', () => {
    for (const k of KINDS) for (const f of ['On', 'Show', 'Prio', 'Color']) {
        const s = app.settings.find((x) => x.key === PREFIX[k] + f);
        assert.ok(s && s.hidden && s.group, PREFIX[k] + f + ': hidden from the main list (Settings > Warnings), in its group');
    }
    const d = defaults();
    assert.strictEqual(d.alRepeat, 60);
    assert.deepStrictEqual([d.alCoolShow, d.alColdShow, d.alOilShow, d.alTyreTShow, d.alTyrePShow], ['until', 'until', '2', '2', '2']);
});

test('nothing while all is fine', () => {
    const a = make(); a.update(warm, RAW, 0);
    assert.strictEqual(a.overlay(), null);
});

test('coolant (until cleared): stays while hot, goes when it cools under the limit minus 2', () => {
    const a = make();
    a.update(Object.assign({}, warm, { coolant: 112 }), RAW, 0);
    assert.strictEqual(kind(a), 'coolant');
    assert.strictEqual(a.overlay().value, 112);
    a.update(Object.assign({}, warm, { coolant: 112 }), RAW, 600000);
    assert.strictEqual(kind(a), 'coolant', 'still there 10 min later');
    a.update(Object.assign({}, warm, { coolant: 109 }), RAW, 600100);
    assert.strictEqual(kind(a), 'coolant', 'within the 2 degC band');
    a.update(Object.assign({}, warm, { coolant: 107 }), RAW, 600200);
    assert.strictEqual(a.overlay(), null);
});

test('oil (2 s): closes by itself, back 60 s after closing while still hot', () => {
    const a = make(), hot = Object.assign({}, warm, { oil: 135 });
    a.update(hot, RAW, 0); assert.strictEqual(kind(a), 'oil');
    a.update(hot, RAW, 1900); assert.strictEqual(kind(a), 'oil');
    a.update(hot, RAW, 2000); assert.strictEqual(a.overlay(), null, 'closed after 2 s');
    a.update(hot, RAW, 61900); assert.strictEqual(a.overlay(), null, 'not yet: 60 s from the close');
    a.update(hot, RAW, 62000); assert.strictEqual(kind(a), 'oil');
});

test('a tap closes it; back after the repeat time; a cleared condition shows at once next time', () => {
    const a = make({ alRepeat: 30 }), hot = Object.assign({}, warm, { coolant: 115 });
    a.update(hot, RAW, 0); a.close(1000);
    a.update(hot, RAW, 30999); assert.strictEqual(a.overlay(), null);
    a.update(hot, RAW, 31000); assert.strictEqual(kind(a), 'coolant');
    a.close(32000);
    a.update(warm, RAW, 33000);                                 // cooled down
    a.update(hot, RAW, 34000); assert.strictEqual(kind(a), 'coolant', 'fresh: no wait');
});

test('priority: the best one shows, takes over at once, the other comes back after it', () => {
    const a = make({ alOilShow: 'until' }), both = Object.assign({}, warm, { coolant: 115, oil: 135 });
    a.update(Object.assign({}, warm, { oil: 135 }), RAW, 0); assert.strictEqual(kind(a), 'oil');
    a.update(both, RAW, 100); assert.strictEqual(kind(a), 'coolant', 'coolant (1) beats oil (2)');
    a.close(200);
    a.update(both, RAW, 300); assert.strictEqual(kind(a), 'oil', 'oil was never closed: shows now');
    a.v.alOilPrio = 1; a.v.alCoolPrio = 2;                     // settings changed
    a.close(400);
    a.update(both, RAW, 60500); assert.strictEqual(kind(a), 'oil', 'both ready: oil now has priority 1');
});

test('switched off: never shows', () => {
    const a = make({ alCoolOn: false });
    a.update(Object.assign({}, warm, { coolant: 120 }), RAW, 0);
    assert.strictEqual(a.overlay(), null);
});

test('engine cold: only with the engine running, until warm', () => {
    const a = make();
    a.update({ coolant: 40, oil: 40, rpm: 0 }, RAW, 0); assert.strictEqual(a.overlay(), null, 'engine off');
    a.update({ coolant: 40, oil: 40, rpm: 900 }, RAW, 100); assert.strictEqual(kind(a), 'cold');
    assert.strictEqual(a.overlay().color, 'blue');
    a.update({ coolant: 70, oil: 71, rpm: 2000 }, RAW, 200); assert.strictEqual(kind(a), 'cold', 'within the band');
    a.update({ coolant: 75, oil: 72, rpm: 2000 }, RAW, 300); assert.strictEqual(a.overlay(), null);
});

test('tyres: never on raw (unscaled) values; with scales, the hottest wheel', () => {
    const a = make(), tyres = { raw: false, t: { fl: 50, fr: 66, rl: 40, rr: 45 }, p: { fl: 2.5, fr: 2.6, rl: 2.9, rr: 2.4 } };
    a.update(warm, Object.assign({}, tyres, { raw: true }), 0); assert.strictEqual(a.overlay(), null);
    a.update(warm, tyres, 100);
    const o = a.overlay();
    assert.strictEqual(o.kind, 'tyreHot'); assert.strictEqual(o.sub, 'FRONT RIGHT'); assert.strictEqual(o.value, 66);
    a.update(warm, tyres, 2100);                               // tyre temp (2 s) closed; pressure next
    assert.strictEqual(kind(a), 'tyrePress'); assert.strictEqual(a.overlay().sub, 'REAR LEFT'); assert.strictEqual(a.overlay().value, '2.9');
});

test('no values (signals missing): nothing', () => {
    const a = make(); a.update({}, null, 0);
    assert.strictEqual(a.overlay(), null);
});

console.log('\n' + passed + ' tests passed');
