'use strict';
/**
 * Tests for Save USB:   node tests/test_usb.js
 *   - tools/mdev-usb/usb-helper.sh (the root helper), run with sh against a fake /proc/mounts and a
 *     fake mount command (skipped where there is no sh);
 *   - apps/mdev_trackdash/usb.js (the app side) against a fake /dev/shm folder and a fake stick.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const HELPER = path.join(ROOT, 'tools', 'mdev-usb', 'usb-helper.sh');
const { UsbBridge, FOLDER } = require(path.join(ROOT, 'apps', 'mdev_trackdash', 'usb.js'));

const fwd = (p) => p.replace(/\\/g, '/');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'usb-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowS = () => Math.floor(Date.now() / 1000);
const log = { info: () => {}, warn: () => {}, error: () => {} };
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

let haveSh = true;
try { execFileSync('sh', ['-c', 'true']); } catch (e) { haveSh = false; }

/** One pass of the helper. mounts: the fake /proc/mounts text. Returns { status, calls, dir }. */
function helperOnce(dir, mounts, request) {
    const mf = path.join(dir, 'mounts'), calls = path.join(dir, 'calls');
    if (mounts !== undefined) fs.writeFileSync(mf, mounts);
    // the fake mount: logs its arguments and flips ro / rw in the fake mounts file, like the real remount
    fs.writeFileSync(path.join(dir, 'mount.sh'),
        'echo "$*" >> "' + fwd(calls) + '"\n' +
        'case "$2" in remount,rw) sed -i "s/ ro,/ rw,/" "' + fwd(mf) + '" ;; remount,ro) sed -i "s/ rw,/ ro,/" "' + fwd(mf) + '" ;; esac\n');
    const shm = path.join(dir, 'shm');
    if (request === null) { try { fs.unlinkSync(path.join(shm, 'request')); } catch (e) { /* */ } }
    else if (request !== undefined) { fs.mkdirSync(shm, { recursive: true }); fs.writeFileSync(path.join(shm, 'request'), String(request)); }
    execFileSync('sh', [fwd(HELPER)], { env: Object.assign({}, process.env, {
        MDEV_USB_DIR: fwd(shm), MDEV_USB_MOUNTS: fwd(mf), MDEV_USB_MOUNT: 'sh ' + fwd(path.join(dir, 'mount.sh')), MDEV_USB_ONCE: '1',
        MDEV_USB_CATALOG: fwd(path.join(dir, 'catalog.json')) }) });
    let c = '';
    try { c = fs.readFileSync(calls, 'utf8'); fs.unlinkSync(calls); } catch (e) { /* none */ }
    return { status: JSON.parse(fs.readFileSync(path.join(shm, 'status'), 'utf8')), calls: c.trim(), opened: fs.existsSync(path.join(shm, '.opened')) };
}
const STICK = '/dev/sda1 /media/3A49-FA6D vfat ro,nosuid,nodev,noexec,relatime,uid=2010 0 0\n';
const OTHER = 'tmpfs /media tmpfs rw,nosuid,nodev 0 0\ntmpfs /var/cache/mediaramdisk tmpfs rw 0 0\n';

if (haveSh) {
    test('helper: a stick, nobody asking -> status read-only, no remount', () => {
        const r = helperOnce(tmp(), OTHER + STICK);
        assert.strictEqual(r.status.mount, '/media/3A49-FA6D');
        assert.strictEqual(r.status.label, '3A49-FA6D');
        assert.strictEqual(r.status.rw, false);
        assert.ok(Math.abs(r.status.t - nowS()) <= 2);
        assert.strictEqual(r.calls, '');
    });

    test('helper: a fresh request -> read-write; a stale one -> sync, read-only again', () => {
        const dir = tmp();
        let r = helperOnce(dir, OTHER + STICK, nowS());
        assert.strictEqual(r.calls, '-o remount,rw /media/3A49-FA6D');
        assert.strictEqual(r.status.rw, true);
        assert.ok(r.opened, 'remembers it opened the stick');
        r = helperOnce(dir, undefined, nowS());                // still wanted: nothing to do
        assert.strictEqual(r.calls, '');
        assert.strictEqual(r.status.rw, true);
        r = helperOnce(dir, undefined, nowS() - 60);           // the app stopped asking
        assert.strictEqual(r.calls, '-o remount,ro /media/3A49-FA6D');
        assert.strictEqual(r.status.rw, false);
        assert.ok(!r.opened);
    });

    test('helper: a request file removed -> read-only again', () => {
        const dir = tmp();
        helperOnce(dir, STICK, nowS());
        const r = helperOnce(dir, undefined, null);
        assert.strictEqual(r.calls, '-o remount,ro /media/3A49-FA6D');
    });

    test('helper: never touches a stick it did not open, junk requests, or non-FAT mounts', () => {
        let r = helperOnce(tmp(), STICK.replace(' ro,', ' rw,'), null);   // someone else made it rw
        assert.strictEqual(r.calls, '');
        assert.strictEqual(r.status.rw, true);
        r = helperOnce(tmp(), STICK, 'rm -rf /');
        assert.strictEqual(r.calls, '');
        r = helperOnce(tmp(), STICK, nowS() + 3600);                       // from the future
        assert.strictEqual(r.calls, '');
        r = helperOnce(tmp(), '/dev/sda1 /media/x ext4 ro 0 0\n/dev/sdb1 /media/a/b vfat ro 0 0\n', nowS());
        assert.strictEqual(r.status.mount, null);
        assert.strictEqual(r.calls, '');
    });

    test('helper: copies the SOME/IP catalog to its folder for Diagnostics', () => {
        const dir = tmp();
        fs.writeFileSync(path.join(dir, 'catalog.json'), '{"x":"GPSPositionExtendedCAN"}');
        helperOnce(dir, STICK);
        assert.strictEqual(fs.readFileSync(path.join(dir, 'shm', 'someip-interfaces.json'), 'utf8'), '{"x":"GPSPositionExtendedCAN"}');
    });

    test('helper: a newer catalog on the car (software update) replaces the copy; an older one does not', () => {
        const dir = tmp(), cat = path.join(dir, 'catalog.json'), copy = path.join(dir, 'shm', 'someip-interfaces.json');
        fs.writeFileSync(cat, 'v1');
        helperOnce(dir, STICK);
        fs.writeFileSync(cat, 'v2');
        const t = Date.now() / 1000;
        fs.utimesSync(copy, t - 100, t - 100); fs.utimesSync(cat, t, t);
        helperOnce(dir, STICK);
        assert.strictEqual(fs.readFileSync(copy, 'utf8'), 'v2');
        fs.writeFileSync(cat, 'v0'); fs.utimesSync(cat, t - 500, t - 500);
        helperOnce(dir, STICK);
        assert.strictEqual(fs.readFileSync(copy, 'utf8'), 'v2', 'an older file is not copied');
    });

    test('helper: no stick -> mount null; a label with a space', () => {
        assert.strictEqual(helperOnce(tmp(), OTHER).status.mount, null);
        const r = helperOnce(tmp(), '/dev/sda1 /media/MY\\040STICK vfat ro,nosuid 0 0\n');
        assert.strictEqual(r.status.mount, '/media/MY STICK');
        assert.strictEqual(r.status.label, 'MY STICK');
    });
} else {
    console.log('(no sh here: helper tests skipped)');
}

// ---- the app side -------------------------------------------------------------------------------
function writeStatus(shm, s) { fs.mkdirSync(shm, { recursive: true }); fs.writeFileSync(path.join(shm, 'status'), JSON.stringify(s)); }

/** A stand-in helper in-process: rw while the request is fresh. */
function fakeHelper(shm, stick) {
    const tick = () => {
        let r = null;
        try { r = Number(fs.readFileSync(path.join(shm, 'request'), 'utf8')); } catch (e) { /* */ }
        writeStatus(shm, { t: nowS(), mount: stick, label: 'STICK', freeMb: 1000, rw: r !== null && nowS() - r <= 10 });
    };
    tick();
    const h = setInterval(tick, 50);
    return () => clearInterval(h);
}

test('usb.js status: tool missing / not running / no stick / ready', () => {
    const shm = path.join(tmp(), 'shm');
    const u = new UsbBridge(log, { shm });
    assert.ok(/install/.test(u.status().why));
    writeStatus(shm, { t: nowS() - 60, mount: '/media/X' });
    assert.ok(/not running/.test(u.status().why));
    writeStatus(shm, { t: nowS(), mount: null });
    assert.strictEqual(u.status().why, 'no USB stick');
    writeStatus(shm, { t: nowS(), mount: '/media/X', label: 'X', freeMb: 500, rw: false });
    const s = u.status();
    assert.deepStrictEqual([s.present, s.label, s.freeMb, s.why], [true, 'X', 500, '']);
});

test('usb.js save: asks, waits for read-write, copies the logs, skips the one recording, lets go', async () => {
    const dir = tmp(), shm = path.join(dir, 'shm'), stick = path.join(dir, 'stick'), logs = path.join(dir, 'logs');
    fs.mkdirSync(stick); fs.mkdirSync(logs);
    fs.writeFileSync(path.join(logs, '20261128-150000.csv'), 'a,b\n1,2\n');
    fs.writeFileSync(path.join(logs, '20261128-160000.csv'), 'a,b\n3,4\n5,6\n');
    fs.writeFileSync(path.join(logs, '20261128-170000.csv'), 'recording');
    const stop = fakeHelper(shm, stick);
    const u = new UsbBridge(log, { shm, tick: 50 });
    const r = await u.save(logs, '20261128-170000.csv');
    assert.strictEqual(r.copied, 2);
    assert.strictEqual(r.dst, 'STICK/' + FOLDER);
    assert.deepStrictEqual(fs.readdirSync(path.join(stick, FOLDER)).sort(), ['20261128-150000.csv', '20261128-160000.csv']);
    assert.strictEqual(fs.readFileSync(path.join(stick, FOLDER, '20261128-160000.csv'), 'utf8'), 'a,b\n3,4\n5,6\n');
    assert.ok(!fs.existsSync(path.join(shm, 'request')), 'request gone: the helper makes it read-only again');
    assert.strictEqual(u.busy, false);
    // again: nothing new
    const r2 = await u.save(logs, '20261128-170000.csv');
    assert.strictEqual(r2.copied, 0);
    assert.strictEqual(r2.total, 2);
    stop();
});

test('usb.js save: Node 8 fs only - no copyFile (EPERM on the car\'s FAT stick), no fs.promises', async () => {
    const dir = tmp(), shm = path.join(dir, 'shm'), stick = path.join(dir, 'stick'), logs = path.join(dir, 'logs');
    fs.mkdirSync(stick); fs.mkdirSync(logs);
    const big = Buffer.alloc(700 * 1024, 7);                       // more than one 256 KB chunk
    fs.writeFileSync(path.join(logs, 'big.csv'), big);
    const eperm = () => { const e = new Error('EPERM: operation not permitted, copyfile'); e.code = 'EPERM'; throw e; };
    const saved = [fs.copyFileSync, fs.copyFile], promises = Object.getOwnPropertyDescriptor(fs, 'promises');
    fs.copyFileSync = eperm; fs.copyFile = eperm;
    Object.defineProperty(fs, 'promises', { value: undefined, configurable: true, enumerable: true });
    const stop = fakeHelper(shm, stick);
    try {
        const r = await new UsbBridge(log, { shm, tick: 50 }).save(logs);
        assert.strictEqual(r.copied, 1);
        assert.ok(fs.readFileSync(path.join(stick, FOLDER, 'big.csv')).equals(big));
    } finally {
        [fs.copyFileSync, fs.copyFile] = saved;
        Object.defineProperty(fs, 'promises', promises);
        stop();
    }
});

test('usb.js save: refuses with no logs, or a full stick', async () => {
    const dir = tmp(), shm = path.join(dir, 'shm'), logs = path.join(dir, 'logs');
    fs.mkdirSync(logs);
    writeStatus(shm, { t: nowS(), mount: dir, label: 'S', freeMb: 0, rw: false });
    const u = new UsbBridge(log, { shm });
    await assert.rejects(u.save(logs), /no log/);
    fs.writeFileSync(path.join(logs, 'a.csv'), 'x');
    await assert.rejects(u.save(logs), /full/);
    assert.ok(!fs.existsSync(path.join(shm, 'request')));
});

test('usb.js saveText: the diagnostics file lands in M2_logs, request let go', async () => {
    const dir = tmp(), shm = path.join(dir, 'shm'), stick = path.join(dir, 'stick');
    fs.mkdirSync(stick);
    const stop = fakeHelper(shm, stick);
    try {
        const r = await new UsbBridge(log, { shm, tick: 50 }).saveText('diag-x.txt', 'hello\nworld\n');
        assert.strictEqual(r.dst, 'STICK/' + FOLDER + '/diag-x.txt');
        assert.strictEqual(fs.readFileSync(path.join(stick, FOLDER, 'diag-x.txt'), 'utf8'), 'hello\nworld\n');
        assert.ok(!fs.existsSync(path.join(shm, 'request')));
    } finally { stop(); }
});

test('usb.js saveFile: the SOME/IP catalog is copied whole to M2_logs, request let go', async () => {
    const dir = tmp(), shm = path.join(dir, 'shm'), stick = path.join(dir, 'stick'), cat = path.join(dir, 'cat.json');
    fs.mkdirSync(stick);
    const big = Buffer.alloc(700 * 1024, 'x');                       // more than one 256 KB copy buffer
    fs.writeFileSync(cat, big);
    const stop = fakeHelper(shm, stick);
    try {
        const r = await new UsbBridge(log, { shm, tick: 50 }).saveFile(cat, 'someip-interfaces.json');
        assert.strictEqual(r.dst, 'STICK/' + FOLDER + '/someip-interfaces.json');
        assert.strictEqual(r.bytes, big.length);
        assert.ok(fs.readFileSync(path.join(stick, FOLDER, 'someip-interfaces.json')).equals(big));
        assert.ok(!fs.existsSync(path.join(shm, 'request')));
        await assert.rejects(new UsbBridge(log, { shm, tick: 50 }).saveFile(path.join(dir, 'nope.json'), 'x.json'), /cannot read/);
    } finally { stop(); }
});

test('diag.js catalogPath: the first readable catalog, else null', () => {
    const diag = require(path.join(ROOT, 'apps', 'mdev_trackdash', 'diag.js'));
    const dir = tmp(), b = path.join(dir, 'b.json');
    fs.writeFileSync(b, '{}');
    assert.strictEqual(diag.catalogPath([path.join(dir, 'a.json'), b]), b);
    assert.strictEqual(diag.catalogPath([path.join(dir, 'a.json')]), null);
});

test('diag.js report: catalog names + excerpts, raw values, mounts; a missing catalog is said', () => {
    const diag = require(path.join(ROOT, 'apps', 'mdev_trackdash', 'diag.js'));
    const dir = tmp(), cat = path.join(dir, 'cat.json'), mounts = path.join(dir, 'mounts');
    fs.writeFileSync(cat, JSON.stringify({ services: [{ name: 'GPSData', events: [{ name: 'GPSPositionExtendedCAN' }] },
        { name: 'Navigation', fields: [{ name: 'currentPositionLatitude' }, { name: 'currentPositionLongitude' }] }],
    interfaces: {
        'de.bmw.infotainment.GPSData': { version: 3, fields: [{ name: 'GPSPositionCAN', getterId: 7, dataRef: 'de.bmw.x.GPSPositionCANWrapper' }] },
        'de.bmw.gnss.Raw': { events: [{ name: 'RawGNSS', eventId: 32769, outputs: [{ name: 'gNSSPositionDegreeOfLatitude', dataRef: 'UInt32' }] }] },
        'de.bmw.other.Seat': { fields: [{ name: 'SeatPosition' }] },
    } }, null, 2));
    fs.writeFileSync(mounts, OTHER + STICK);
    const text = diag.report({ app: 'mdev_trackdash', version: '9.9.9', sources: { poller: 'car' },
        lastRaw: { 'Pedal.x': { actualValueAngleAcceleratorPedal: 250 } }, usb: { present: true } }, { catalogs: [path.join(dir, 'nope.json'), cat], mounts });
    assert.ok(/nope\.json: ENOENT/.test(text), 'missing catalog said');
    assert.ok(/"GPSData"/.test(text) && /"GPSPositionExtendedCAN"/.test(text));
    assert.ok(/"currentPositionLatitude"/.test(text) && /"currentPositionLongitude"/.test(text));
    assert.ok(/excerpts[\s\S]*Navigation/.test(text), 'excerpt shows the service around the name');
    assert.ok(/Pedal\.x \{"actualValueAngleAcceleratorPedal":250\}/.test(text));
    assert.ok(/mount: \/dev\/sda1 \/media\/3A49-FA6D vfat/.test(text));
    assert.ok(/mdev_trackdash 9\.9\.9/.test(text));
    assert.ok(/2 interface\(s\)/.test(text), 'GPSData + the GNSS one, not the seat');
    assert.ok(/de\.bmw\.infotainment\.GPSData  version 3\n  fields GPSPositionCAN  getterId=7  type de\.bmw\.x\.GPSPositionCANWrapper/.test(text), text);
    assert.ok(/events RawGNSS  eventId=32769  outputs: gNSSPositionDegreeOfLatitude:UInt32/.test(text));
    assert.ok(!/de\.bmw\.other\.Seat/.test(text.split('== interfaces that carry a position')[1]));
});

test('component.json: files and unit are in the folder, script mode 0755', () => {
    const dir = path.join(ROOT, 'tools', 'mdev-usb');
    const c = JSON.parse(fs.readFileSync(path.join(dir, 'component.json'), 'utf8'));
    assert.strictEqual(c.id, 'mdev-usb'); assert.strictEqual(c.kind, 'tool'); assert.ok(/^\d+\.\d+\.\d+$/.test(c.version));
    c.files.forEach((f) => { assert.ok(fs.existsSync(path.join(dir, f.from))); assert.strictEqual(f.mode, '0755'); });
    c.units.forEach((u) => assert.ok(fs.existsSync(path.join(dir, u.from))));
    const repo = JSON.parse(fs.readFileSync(path.join(ROOT, 'mgu-repo.json'), 'utf8'));
    assert.ok(repo.components.some((e) => e.id === 'mdev-usb' && e.kind === 'tool' && e.path === 'tools/mdev-usb'));
});

(async () => {
    let n = 0;
    for (const [name, fn] of tests) { await fn(); n++; console.log('ok   ' + name); }
    console.log('\n' + n + ' tests passed');
    process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
