#!/usr/bin/env python3
"""Draws hat_v2_max_schematic.svg and hat_v2_neo_schematic.svg from parts.py (net-label style: pins with the same
net name are connected). Run: python3 make_schematic.py"""
W, H = 1880, 1060
out = []
def a(s): out.append(s)

def text(x, y, s, size=14, anchor='start', weight='normal', fill='#111'):
    s = s.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')
    a(f'<text x="{x}" y="{y}" font-size="{size}" text-anchor="{anchor}" font-weight="{weight}" fill="{fill}">{s}</text>')

def line(x1, y1, x2, y2, w=2, col='#111'):
    a(f'<line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}" stroke="{col}" stroke-width="{w}"/>')

def dot(x, y):
    a(f'<circle cx="{x}" cy="{y}" r="4" fill="#111"/>')

NETCOL = {'+5V': '#c0392b', '3V3_GPS': '#d35400', 'GND': '#555', 'GPS_TX': '#1f6fb2', 'GPS_RX': '#16a085',
          'TIMEPULSE': '#8e44ad', 'D0_RX': '#1f6fb2', 'D1_TX': '#16a085', 'D2_PPS': '#8e44ad', 'RF': '#b8860b',
          'VCC_RF': '#d35400', 'V_BCKP': '#7f8c8d', 'LED_PPS': '#8e44ad', 'A0': '#333', 'A1': '#333', 'A2': '#333'}

def net(x, y, name, side='right'):
    """Net label flag at (x, y), pointing away from the stub."""
    col = NETCOL.get(name, '#333')
    w = 9 * len(name) + 14
    if side == 'right':
        a(f'<path d="M{x} {y} l8 -11 h{w} v22 h-{w} z" fill="#fff" stroke="{col}" stroke-width="1.5"/>')
        text(x + 13, y + 5, name, 13, fill=col, weight='bold')
    else:
        a(f'<path d="M{x} {y} l-8 -11 h-{w} v22 h{w} z" fill="#fff" stroke="{col}" stroke-width="1.5"/>')
        text(x - 13, y + 5, name, 13, 'end', fill=col, weight='bold')

def box(x, y, w, h, ref, title, sub=None):
    a(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="6" fill="#f7f7f2" stroke="#111" stroke-width="2"/>')
    text(x + w / 2, y - 26 if sub else y - 10, ref + '  ' + title, 15, 'middle', 'bold')
    if sub: text(x + w / 2, y - 9, sub, 12, 'middle', fill='#555')

def pin(x, y, label, netname, side, stub=46, num=None):
    """Pin on a box edge at (x, y); stub goes out to side; label inside the box."""
    dx = stub if side == 'right' else -stub
    line(x, y, x + dx, y)
    net(x + dx, y, netname, side)
    if side == 'right': text(x - 8, y + 5, label, 13, 'end')
    else: text(x + 8, y + 5, label, 13)
    if num is not None:
        text(x + (6 if side == 'right' else -6), y - 5, str(num), 10, 'start' if side == 'right' else 'end', fill='#777')

def resistor(x, y, ref, val, vertical=True):
    if vertical:
        a(f'<rect x="{x-7}" y="{y}" width="14" height="40" fill="#fff" stroke="#111" stroke-width="2"/>')
        text(x + 13, y + 17, ref, 12, weight='bold'); text(x + 13, y + 32, val, 12)
    else:
        a(f'<rect x="{x}" y="{y-7}" width="40" height="14" fill="#fff" stroke="#111" stroke-width="2"/>')
        text(x + 20, y - 12, ref + ' ' + val, 12, 'middle')

def cap(x, y, ref, val, polar=False):
    """Vertical capacitor, top lead at y, plates at y+18 / y+26, bottom lead to y+44."""
    line(x, y, x, y + 18); line(x - 14, y + 18, x + 14, y + 18, 3)
    if polar:
        a(f'<path d="M{x-14} {y+30} q14 -8 28 0" fill="none" stroke="#111" stroke-width="3"/>')
        text(x - 22, y + 16, '+', 13)
    else:
        line(x - 14, y + 26, x + 14, y + 26, 3)
    line(x, y + 26, x, y + 44)
    text(x + 18, y + 20, ref, 12, weight='bold'); text(x + 18, y + 34, val, 12)

def gnd(x, y):
    line(x, y, x, y + 8); line(x - 12, y + 8, x + 12, y + 8); line(x - 7, y + 13, x + 7, y + 13); line(x - 3, y + 18, x + 3, y + 18)


import os, sys
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import parts as PARTS

PINS = {
 'max': [(1, 'GND'), (2, 'TXD'), (3, 'RXD'), (4, 'TIMEPULSE'), (5, 'EXTINT'), (6, 'V_BCKP'), (7, 'V_IO'), (8, 'VCC'),
         (9, 'RESET_N'), (10, 'GND'), (11, 'RF_IN'), (12, 'GND'), (13, 'LNA_EN'), (14, 'VCC_RF'), (15, 'reserved'),
         (16, 'SDA'), (17, 'SCL'), (18, 'SAFEBOOT_N')],
 'neo': [(1, 'SAFEBOOT_N'), (2, 'D_SEL'), (3, 'TIMEPULSE'), (4, 'EXTINT'), (5, 'USB_DM'), (6, 'USB_DP'), (7, 'V_USB'),
         (8, 'RESET_N'), (9, 'VCC_RF'), (10, 'GND'), (11, 'RF_IN'), (12, 'GND'), (13, 'GND'), (14, 'LNA_EN'),
         (15, 'reserved'), (16, 'reserved'), (17, 'reserved'), (18, 'SDA'), (19, 'SCL'), (20, 'TXD'), (21, 'RXD'),
         (22, 'V_BCKP'), (23, 'VCC'), (24, 'GND')],
}

def draw(V):
    global out
    out = []
    P = {p['ref']: p for p in PARTS.parts(V)}
    MOD = 'MAX-M10S' if V == 'max' else 'NEO-M9N'
    a(f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}" '
      f'font-family="Helvetica, Arial, sans-serif">')
    a(f'<rect width="{W}" height="{H}" fill="#ffffff"/>')
    text(30, 40, 'MDEV GPS HAT V2 (%s) for Arduino Uno R4 WiFi  -  2026-12-06' % MOD, 22, weight='bold')
    text(30, 64, 'Pins with the same net name are connected. SMD parts soldered by the board house; headers + optional '
         'supercap by hand. Firmware: gps_bridge.ino 0.1.14 (finds the module\'s speed by itself).', 13, fill='#444')

    # R4 headers
    bx, by = 50, 130
    box(bx, by, 160, 340, 'A1', 'Arduino Uno R4 WiFi', 'shield headers (stacking)')
    for i, (lab, n) in enumerate([('5V', '+5V'), ('GND', 'GND'), ('D0 / RX', 'D0_RX'), ('D1 / TX', 'D1_TX'),
                                  ('D2', 'D2_PPS'), ('A0', 'A0'), ('A1', 'A1'), ('A2', 'A2')]):
        pin(bx + 160, by + 30 + i * 40, lab, n, 'right')

    # GPS module
    pins = PINS[V]; nets = P['U3']['nets']
    mx, my = 990, 130
    hgt = 30 + 26 * len(pins)
    box(mx, my, 210, hgt, 'U3', MOD, 'u-blox GNSS module (board house solders it)')
    left = [p for p in pins if p[1] in ('RF_IN', 'VCC_RF', 'LNA_EN', 'SAFEBOOT_N', 'RESET_N', 'EXTINT', 'D_SEL',
                                         'USB_DM', 'USB_DP', 'SDA', 'SCL', 'reserved')]
    right = [p for p in pins if p not in left]
    for side, lst in (('left', left), ('right', right)):
        for i, (n, lab) in enumerate(lst):
            y = my + 30 + i * (hgt - 40) / max(1, len(lst) - 1) if len(lst) > 1 else my + hgt / 2
            y = round(y)
            nn = nets.get(str(n))
            x = mx if side == 'left' else mx + 210
            if nn: pin(x, y, lab, nn, side, 46, n)
            else:
                line(x, y, x + (-22 if side == 'left' else 22), y, 2, '#bbb')
                text(x + (8 if side == 'left' else -8), y + 5, lab, 13, 'start' if side == 'left' else 'end', fill='#999')
                text(x + (-28 if side == 'left' else 28), y + 5, 'open', 11, 'end' if side == 'left' else 'start', fill='#999')
                text(x + (6 if side == 'right' else -6), y - 5, str(n), 10, 'start' if side == 'right' else 'end', fill='#bbb')

    # antenna + bias-T
    ax, ay = 330, 600
    text(ax, ay - 46, 'Antenna in: SMA edge jack J2', 14, weight='bold')
    text(ax, ay - 28, '50 ohm line to RF_IN (DC-blocked inside the module)', 12, fill='#555')
    a(f'<circle cx="{ax+20}" cy="{ay+20}" r="16" fill="#fff" stroke="#111" stroke-width="2"/>')
    a(f'<circle cx="{ax+20}" cy="{ay+20}" r="5" fill="#111"/>')
    text(ax - 6, ay + 24, 'J2', 12, 'end', 'bold'); line(ax + 20, ay + 36, ax + 20, ay + 44); gnd(ax + 20, ay + 44)
    line(ax + 36, ay + 20, ax + 200, ay + 20, 4, NETCOL['RF']); dot(ax + 120, ay + 20)
    text(ax + 206, ay + 25, 'RF', 13, weight='bold', fill=NETCOL['RF'])
    text(ax + 140, ay + 12, '1.4 mm CPWG, 0.25 gap, via fence', 10, fill='#777')
    line(ax + 120, ay + 20, ax + 120, ay + 40)
    # inductor (bumps)
    a(f'<path d="M{ax+120} {ay+40} q10 6 0 12 q10 6 0 12 q10 6 0 12 q10 6 0 12" fill="none" stroke="#111" stroke-width="2"/>')
    text(ax + 132, ay + 64, 'L1 27nH', 12, weight='bold')
    line(ax + 120, ay + 88, ax + 120, ay + 100); resistor(ax + 120, ay + 100, 'R13', '10R')
    line(ax + 120, ay + 140, ax + 120, ay + 150)
    a(f'<path d="M{ax+108} {ay+150} h24 M{ax+108} {ay+162} h24" stroke="#111" stroke-width="2"/>')
    text(ax + 140, ay + 162, 'JP2 solder jumper, OPEN', 12, weight='bold')
    line(ax + 120, ay + 162, ax + 120, ay + 180); dot(ax + 120, ay + 180)
    line(ax + 120, ay + 180, ax + 200, ay + 180)
    text(ax + 206, ay + 185, 'VCC_RF', 13, weight='bold', fill=NETCOL['VCC_RF'])
    line(ax + 120, ay + 180, ax + 60, ay + 180); cap(ax + 60, ay + 180, 'C9', '10nF'); gnd(ax + 60, ay + 224)
    text(ax, ay + 268, 'Passive antenna: leave JP2 open (nothing on the coax).', 12, fill='#222')
    text(ax, ay + 284, 'Active antenna (3.0-3.6 V, e.g. ANN-MB2 ~15 mA): bridge JP2 -> ~3.2 V on the coax.', 12, fill='#222')

    # power
    px, py = 1500, 130
    box(px, py, 150, 80, 'U1', 'AMS1117-3.3', '3.3 V LDO, SOT-223')
    pin(px, py + 40, 'IN', '+5V', 'left', 50); pin(px + 150, py + 40, 'OUT', '3V3_GPS', 'right', 50)
    line(px + 75, py + 80, px + 75, py + 96); gnd(px + 75, py + 96)
    cy = 270
    for i, (ref, val, n) in enumerate([('C1', '10uF', '+5V'), ('C2', '10uF', '3V3_GPS'), ('C3', '100nF', '3V3_GPS'),
                                       ('C5', '100nF', '+5V')]):
        x = px - 40 + i * 85
        text(x, cy - 6, n, 11, 'middle', 'bold', NETCOL[n]); line(x, cy, x, cy + 4); cap(x, cy + 4, ref, val); gnd(x, cy + 48)
    text(px + 85, cy + 92, 'C3 at the module VCC pin, C5 at U2 pin 14', 11, 'middle', fill='#555')

    # backup
    kx, ky = 1440, 420
    text(kx, ky - 12, 'Backup (hot start after a short stop)', 14, weight='bold')
    text(kx, ky + 15, '3V3_GPS', 13, weight='bold', fill=NETCOL['3V3_GPS']); line(kx + 64, ky + 10, kx + 80, ky + 10)
    resistor(kx + 80, ky + 10, 'R12', '47R', vertical=False); line(kx + 120, ky + 10, kx + 140, ky + 10)
    a(f'<path d="M{kx+140} {ky} v20 l16 -10 z" fill="#fff" stroke="#111" stroke-width="2"/>')
    line(kx + 156, ky, kx + 156, ky + 20); text(kx + 148, ky + 40, 'D3 1N5819W', 11, 'middle', 'bold')
    line(kx + 156, ky + 10, kx + 230, ky + 10); dot(kx + 190, ky + 10); dot(kx + 220, ky + 10)
    text(kx + 236, ky + 15, 'V_BCKP', 13, weight='bold', fill=NETCOL['V_BCKP'])
    line(kx + 190, ky + 10, kx + 190, ky + 50); cap(kx + 190, ky + 50, 'C7', '1uF'); gnd(kx + 190, ky + 94)
    line(kx + 220, ky + 10, kx + 220, ky + 24)
    text(kx + 284, ky + 66, 'BT1 0.22F supercap', 12, weight='bold'); text(kx + 284, ky + 82, '(optional, hand-solder)', 11, fill='#555')
    line(kx + 220, ky + 24, kx + 260, ky + 24); line(kx + 260, ky + 24, kx + 260, ky + 40)
    cap(kx + 260, ky + 40, '', '', True); gnd(kx + 260, ky + 84)
    text(kx, ky + 130, 'Supercap ~2 h of orbits + time (u-blox: ephemeris valid ~4 h).', 11, fill='#555')
    text(kx, ky + 145, 'The diode stops V_BCKP feeding 3V3 when the R4 is off.', 11, fill='#555')

    # U2
    ux, uy = 470, 130
    box(ux, uy, 160, 300, 'U2', '74AHCT125', 'quad buffer at 5 V, SOIC-14')
    for i, (n, lab, nn) in enumerate([(2, '1A', 'GPS_TX'), (1, '1OE', 'GND'), (5, '2A', 'TIMEPULSE'), (4, '2OE', 'GND'),
                                      (9, '3A', 'TIMEPULSE'), (10, '3OE', 'GND'), (12, '4A', 'GND'), (13, '4OE', '+5V')]):
        pin(ux + 160, uy + 30 + i * 34, lab, nn, 'right', 40, n)
    for i, (n, lab, nn) in enumerate([(3, '1Y', 'D0_RX'), (6, '2Y', 'D2_PPS'), (8, '3Y', 'LED_PPS'), (14, 'VCC', '+5V'),
                                      (7, 'GND', 'GND')]):
        pin(ux, uy + 40 + i * 52, lab, nn, 'left', 40, n)
    text(ux + 80, uy + 318, '4Y (11): open (gate 4 unused)', 11, 'middle', fill='#555')

    # small circuits
    sx, sy = 50, 580
    text(sx, sy - 30, 'R4 TX -> GPS RX', 14, weight='bold')
    text(sx, sy + 5, 'D1_TX', 13, weight='bold', fill=NETCOL['D1_TX']); line(sx + 52, sy, sx + 70, sy)
    resistor(sx + 70, sy, 'R1', '1k', vertical=False); line(sx + 110, sy, sx + 150, sy); dot(sx + 130, sy)
    text(sx + 156, sy + 5, 'GPS_RX', 13, weight='bold', fill=NETCOL['GPS_RX'])
    line(sx + 130, sy, sx + 130, sy + 14); resistor(sx + 130, sy + 14, 'R2', '2k'); gnd(sx + 130, sy + 54)
    yy = sy + 120
    text(sx, yy - 10, 'LEDs', 14, weight='bold')
    for i, (src, r, d, col, lab) in enumerate([('3V3_GPS', 'R10', 'D1', '#2ecc71', 'PWR green'),
                                               ('LED_PPS', 'R11', 'D2', '#3498db', 'PPS blue')]):
        x = sx + 30 + i * 110
        text(x, yy + 14, src, 11, 'middle', 'bold', NETCOL[src]); line(x, yy + 20, x, yy + 28); resistor(x, yy + 28, r, '1k')
        line(x, yy + 68, x, yy + 76)
        a(f'<path d="M{x-10} {yy+76} h20 l-10 16 z" fill="{col}" stroke="#111" stroke-width="2"/>')
        line(x - 10, yy + 92, x + 10, yy + 92); line(x, yy + 92, x, yy + 98); gnd(x, yy + 98)
        text(x, yy + 134, d + ' ' + lab, 11, 'middle', 'bold')
    text(sx, yy + 152, 'PPS blinks 1/s once the GPS has a fix.', 11, fill='#555')

    vx, vy = 990, 880 if V == 'neo' else 760
    text(vx, vy - 10, 'Voltage check (gps_bridge.ino reads A0 / A1 / A2)', 14, weight='bold')
    for i, (src, ref, dst) in enumerate([('3V3_GPS', 'R5', 'A0'), ('GPS_TX', 'R6', 'A1')]):
        y = vy + 20 + i * 36
        text(vx, y + 5, src, 13, weight='bold', fill=NETCOL[src]); line(vx + 70, y, vx + 90, y)
        resistor(vx + 90, y, ref, '1k', vertical=False); line(vx + 130, y, vx + 150, y); text(vx + 156, y + 5, dst, 13, weight='bold')
    y = vy + 100
    text(vx, y + 5, '+5V', 13, weight='bold', fill=NETCOL['+5V']); line(vx + 36, y, vx + 60, y)
    resistor(vx + 60, y, 'R7', '10k', vertical=False); line(vx + 100, y, vx + 150, y); dot(vx + 125, y)
    text(vx + 156, y + 5, 'A2', 13, weight='bold'); line(vx + 125, y, vx + 125, y + 10)
    resistor(vx + 125, y + 10, 'R8', '2.2k'); gnd(vx + 125, y + 50)

    nx, ny = 1430, 640
    a(f'<rect x="{nx}" y="{ny}" width="430" height="380" rx="6" fill="#fbfbfb" stroke="#bbb"/>')
    notes = ['Module notes (u-blox integration manual):',
             'VCC + V_IO from U1 (3.3 V); VCC range 2.7-3.6 V.' if V == 'max' else 'VCC from U1 (3.3 V), 2.7-3.6 V.',
             'pin 15 reserved: open.' if V == 'max' else 'V_USB (7) to GND: USB not used.',
             'D_SEL open = UART + I2C.' if V == 'neo' else 'LNA_EN, EXTINT, SDA, SCL: open.',
             'LNA_EN, EXTINT, SDA, SCL: open.' if V == 'neo' else 'RESET_N / SAFEBOOT_N: test pads.',
             'RESET_N / SAFEBOOT_N: test pads TP1 / TP2.' if V == 'neo' else '',
             'Default UART %s baud; the sketch finds it' % ('9600' if V == 'max' else '38400'),
             '   and switches the module to 230400.',
             'No tracks / vias under the module.',
             '',
             'Antenna: passive patch on a short cable works;',
             '   long cable (2-5 m) = active antenna + JP2.',
             'Same Uno shield outline as rev A.',
             'Level shifter: the R4 at a full 5 V does not',
             '   read 3.3 V highs (bench, 2026-12-06).']
    for i, s in enumerate([n for n in notes if n != '' or True]):
        text(nx + 14, ny + 26 + i * 24, s, 12.5, fill='#222')
    a('</svg>')
    open(os.path.join(HERE, 'hat_v2_%s_schematic.svg' % V), 'w').write('\n'.join(out))
    print('wrote hat_v2_%s_schematic.svg' % V)

for V in ('max', 'neo'): draw(V)
