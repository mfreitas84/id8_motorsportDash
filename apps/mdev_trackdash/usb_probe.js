'use strict';
/**
 * usb_probe.js - Settings > Diagnostics "USB devices" (0.1.37): can this head unit talk to a USB GPS?
 *
 * Read-only, no root, nothing opened or sent: it only reads world-readable files.
 *   /sys/bus/usb/devices/*        what is plugged in (vendor:product, maker, name) and which driver took it
 *   /dev/ttyUSB* /dev/ttyACM*     serial ports the kernel made (and whether this app could open one)
 *   /sys/bus/usb/drivers/*        drivers loaded now
 *   /lib/modules/<kernel>/        modules.builtin / modules.dep: drivers the kernel has, loaded or not
 *   /dev/bus/usb, sig_enforce, modules_disabled, lockdown, /proc/config.gz, a module's vermagic (0.1.38, report only):
 *                                 could a root helper read the chip directly (usbfs), or could a built driver be loaded
 *
 * Serial drivers a USB GPS needs (one of them):
 *   cdc_acm    u-blox GPS boards, Arduino Uno / Leonardo, most "native USB" boards   -> /dev/ttyACM0
 *   cp210x     Silicon Labs chip: Adafruit Ultimate GPS USB, many ESP32 boards        -> /dev/ttyUSB0
 *   ch341      CH340 chip: cheap Arduino Nano clones, many ESP boards                 -> /dev/ttyUSB0
 *   ftdi_sio   FTDI chip: USB-TTL adapters, older Arduinos                            -> /dev/ttyUSB0
 *   pl2303     Prolific chip: older USB serial cables / GPS mice                      -> /dev/ttyUSB0
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const DRIVERS = [
    ['cdc_acm', 'cdc-acm', 'u-blox GPS, Arduino Uno'],
    ['cp210x', 'cp210x', 'Adafruit GPS USB, ESP32'],
    ['ch341', 'ch341', 'CH340: Nano clones'],
    ['ftdi_sio', 'ftdi_sio', 'FTDI adapters'],
    ['pl2303', 'pl2303', 'Prolific cables'],
];
const CACHE_MS = 2000;

const rd = (f) => { try { return fs.readFileSync(f, 'utf8').trim(); } catch (e) { return null; } };
const ls = (d) => { try { return fs.readdirSync(d); } catch (e) { return null; } };
// the "vermagic" a driver built for this kernel must carry: read from any module the kernel has (its .modinfo text)
function S_vermagic(kdir, dep) {
    const first = (dep.split('\n').find((l) => l.includes('.ko')) || '').split(':')[0];
    if (!first) return 'unknown';
    try {
        const b = fs.readFileSync(path.join(kdir, first));
        const i = b.indexOf('vermagic=');
        if (i < 0) return 'unknown (compressed module?)';
        return b.slice(i + 9, b.indexOf(0, i)).toString('latin1');
    } catch (e) { return 'unknown'; }
}
const link = (f) => { try { return path.basename(fs.readlinkSync(f)); } catch (e) { return null; } };

class UsbProbe {
    /** root: '' on the car; a folder that mimics / in tests. */
    constructor(root) { this.root = root || ''; this.cached = null; this.at = 0; }
    p(f) { return this.root + f; }

    scan(now) {
        const t = now || Date.now();
        if (this.cached && t - this.at < CACHE_MS) return this.cached;
        const R = (f) => this.p(f);
        const devDir = R('/sys/bus/usb/devices');
        const names = ls(devDir);
        const devices = [];
        (names || []).filter((n) => !n.includes(':') && !n.startsWith('usb')).sort().forEach((n) => {
            const d = path.join(devDir, n);
            if (rd(path.join(d, 'bDeviceClass')) === '09') return;                         // hubs
            const vid = rd(path.join(d, 'idVendor')), pid = rd(path.join(d, 'idProduct'));
            if (!vid) return;
            const ifs = (names || []).filter((x) => x.startsWith(n + ':'));
            const drv = [...new Set(ifs.map((x) => link(path.join(devDir, x, 'driver'))).filter(Boolean))];
            devices.push({ port: n, id: vid + ':' + pid, maker: rd(path.join(d, 'manufacturer')) || '', name: rd(path.join(d, 'product')) || '', drivers: drv });
        });
        const ttys = (ls(R('/dev')) || []).filter((n) => /^tty(USB|ACM)\d+$/.test(n)).sort().map((n) => {
            let open = false;
            try { fs.accessSync(R('/dev/' + n), fs.constants.R_OK | fs.constants.W_OK); open = true; } catch (e) { /* root only */ }
            return { name: n, open };
        });
        const loaded = new Set(ls(R('/sys/bus/usb/drivers')) || []);
        const kdir = R('/lib/modules/' + os.release());
        const builtin = rd(path.join(kdir, 'modules.builtin')) || '';
        const dep = rd(path.join(kdir, 'modules.dep')) || '';
        const known = !!(builtin || dep);
        const drivers = DRIVERS.map(([name, file, use]) => {
            const re = new RegExp('(^|/)' + file.replace(/[-_]/g, '[-_]') + '\\.ko', 'm');
            const state = loaded.has(name) ? 'loaded' : re.test(builtin) ? 'built in' : re.test(dep) ? 'module' : known ? 'missing' : 'unknown';
            return { name, use, state };
        });
        // (0.1.38) the two other routes: talk to the chip from user space (usbfs) / load a driver (insmod)
        const bus = ls(R('/dev/bus/usb'));
        const usbfs = bus === null ? 'missing' : bus.length ? 'present (' + bus.length + ' bus' + (bus.length > 1 ? 'es' : '') + ')' : 'present, empty';
        const sigEnforce = rd(R('/sys/module/module/parameters/sig_enforce'));
        const disabled = rd(R('/proc/sys/kernel/modules_disabled'));
        const lockdown = rd(R('/sys/kernel/security/lockdown'));
        const lock = lockdown ? (lockdown.match(/\[(\w+)\]/) || [])[1] || lockdown : null;
        const modules = {
            sigEnforce: sigEnforce === null ? 'unknown' : /^[Y1]/.test(sigEnforce) ? 'yes' : 'no',
            disabled: disabled === null ? 'unknown' : disabled === '1' ? 'yes' : 'no',
            lockdown: lock || 'unknown',
            config: fs.existsSync(R('/proc/config.gz')) ? 'present' : 'missing',
            vermagic: S_vermagic(kdir, dep),
        };
        this.cached = { ok: names !== null, devices, ttys, drivers, kernel: os.release(), known, usbfs, modules };
        this.at = t;
        return this.cached;
    }

    /** Can a USB serial GPS work here? 'yes' / 'no' / 'unknown', and why. */
    verdict(s) {
        const S = s || this.scan();
        const have = S.drivers.filter((d) => d.state !== 'missing' && d.state !== 'unknown').map((d) => d.name);
        if (S.ttys.length) return { v: 'yes', why: 'serial port ' + S.ttys.map((x) => '/dev/' + x.name).join(', ') + ' (a root helper reads it)' };
        if (!S.known && !have.length) return { v: 'unknown', why: 'kernel module list not readable; plug a USB serial device in' };
        if (!have.length) return { v: 'no', why: 'no USB serial driver in this kernel' };
        return { v: 'maybe', why: 'drivers ' + have.join(', ') + '; plug a device in to see a port' };
    }

    /** Short rows for the Diagnostics sheet. */
    rows(now) {
        const S = this.scan(now), V = this.verdict(S);
        const rows = [['USB serial (GPS)', V.v + ': ' + V.why]];
        rows.push(['USB drivers', S.drivers.map((d) => d.name + ' ' + (d.state === 'built in' ? 'in' : d.state)).join(', ')]);
        if (!S.ok) rows.push(['USB devices', 'not readable here']);
        else if (!S.devices.length) rows.push(['USB devices', 'none plugged in']);
        else S.devices.slice(0, 3).forEach((d) => rows.push(['USB ' + d.id, ((d.maker + ' ' + d.name).trim() || 'no name') + ' -> ' + (d.drivers.join(', ') || 'no driver')]));
        if (S.devices.length > 3) rows.push(['USB', '+ ' + (S.devices.length - 3) + ' more (report)']);
        return rows;
    }

    /** Two short tiles for the Diagnostics card (the card's tiles are narrow): USB GPS yes / maybe / no / ?, serial driver. */
    tiles(now) {
        const S = this.scan(now), V = this.verdict(S);
        const ser = DRIVERS.map((d) => d[0]);
        const dev = S.devices.find((d) => d.drivers.some((x) => ser.includes(x)));
        const other = S.devices.find((d) => !d.drivers.includes('usb-storage'));
        return [['USB GPS', V.v === 'unknown' ? '?' : V.v],
            ['USB serial', dev ? dev.drivers.find((x) => ser.includes(x)) : other ? (other.drivers[0] || 'no driver') : 'none']];
    }

    /** One sentence for the card's note line. */
    line(now) {
        const S = this.scan(now), V = this.verdict(S);
        const dev = S.devices.find((d) => !d.drivers.includes('usb-storage'));
        return 'USB GPS ' + V.v + ': ' + V.why + (dev ? '. Plugged: ' + ((dev.maker + ' ' + dev.name).trim() || dev.id) + ' -> ' + (dev.drivers.join(', ') || 'no driver') : '') + '.';
    }

    /** Lines for the Diagnostics report. */
    report(now) {
        const S = this.scan(now), V = this.verdict(S), L = [];
        L.push('kernel ' + S.kernel + ', module list ' + (S.known ? 'read' : 'not readable'));
        L.push('USB serial GPS: ' + V.v + ' (' + V.why + ')');
        S.drivers.forEach((d) => L.push('driver ' + d.name + ': ' + d.state + '   (' + d.use + ')'));
        if (!S.devices.length) L.push('devices: ' + (S.ok ? 'none (hubs not listed)' : '/sys/bus/usb/devices not readable'));
        S.devices.forEach((d) => L.push('device ' + d.port + ' ' + d.id + ' "' + d.maker + '" "' + d.name + '" driver: ' + (d.drivers.join(', ') || 'none')));
        if (!S.ttys.length) L.push('serial ports: none (/dev/ttyUSB*, /dev/ttyACM*)');
        S.ttys.forEach((x) => L.push('serial port /dev/' + x.name + (x.open ? ' (this app can open it)' : ' (root only: needs a helper)')));
        L.push('usbfs /dev/bus/usb: ' + S.usbfs + '   (route 2: a root helper talks to the USB chip directly, no driver)');
        const M = S.modules;
        L.push('driver loading (route 1): signed modules enforced ' + M.sigEnforce + ', loading disabled ' + M.disabled + ', lockdown ' + M.lockdown
            + ', /proc/config.gz ' + M.config);
        L.push('  vermagic: ' + M.vermagic);
        return L;
    }
}

module.exports = { UsbProbe, DRIVERS };
