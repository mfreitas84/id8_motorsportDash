#!/usr/bin/env python3
"""Draws hat_schematic.svg (GPS hat for the Arduino Uno R4 WiFi). Net-label style: every pin ends in a short stub
with the name of its net; pins with the same name are connected. Run: python3 make_schematic.py"""
import os

W, H = 1620, 1000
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
          'PPS': '#8e44ad', 'D0_RX': '#1f6fb2', 'D1_TX': '#16a085', 'D2_PPS': '#8e44ad', '5V_ANT': '#c0392b'}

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

a(f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}" '
  f'font-family="Helvetica, Arial, sans-serif">')
a(f'<rect width="{W}" height="{H}" fill="#ffffff"/>')
text(30, 40, 'MDEV GPS HAT for Arduino Uno R4 WiFi  -  rev A (2026-12-06)', 22, weight='bold')
text(30, 64, 'Pins with the same net name are connected. Through-hole parts, built on an Uno proto shield. '
     'Firmware: gps_bridge.ino 0.1.14, unchanged (D0 / D1; PPS on D2 for later).', 13, fill='#444')

# ---- R4 headers (left) -------------------------------------------------------------------------------------------
bx, by = 60, 140
box(bx, by, 170, 420, 'A1', 'Arduino Uno R4 WiFi', 'shield headers (stacking)')
for i, (lab, n) in enumerate([('5V', '+5V'), ('GND', 'GND'), ('3.3V', None), ('VIN', None), ('D0 / RX', 'D0_RX'),
                              ('D1 / TX', 'D1_TX'), ('D2', 'D2_PPS'), ('A0', 'A0'), ('A1', 'A1'), ('A2', 'A2')]):
    y = by + 30 + i * 40
    if n: pin(bx + 170, y, lab, n, 'right')
    else:
        text(bx + 162, y + 5, lab, 13, 'end', fill='#999'); line(bx + 170, y, bx + 190, y, 2, '#bbb')
        text(bx + 196, y + 5, 'not used', 12, fill='#999')

# ---- power: U1 LD1117V33 + bulk caps -------------------------------------------------------------------------------
px, py = 470, 140
box(px, py, 150, 90, 'U1', 'LD1117V33', '3.3 V LDO, 800 mA, TO-220')
pin(px, py + 45, 'IN', '+5V', 'left', 60)
pin(px + 150, py + 45, 'OUT', '3V3_GPS', 'right', 60)
line(px + 75, py + 90, px + 75, py + 110); gnd(px + 75, py + 110); text(px + 82, py + 85, 'GND', 12)
# caps row under the regulator
cy = 300
for i, (ref, val, n, pol) in enumerate([('C1', '100uF', '+5V', True), ('C2', '10uF', '+5V', False),
                                        ('C3', '10uF', '3V3_GPS', False), ('C4', '100nF', '3V3_GPS', False)]):
    x = px - 40 + i * 85
    line(x, cy - 16, x, cy); net(x, cy - 16, n, 'right') if False else None
    text(x, cy - 22, n, 11, 'middle', 'bold', NETCOL[n])
    cap(x, cy, ref, val, pol); gnd(x, cy + 44)
text(px + 75, cy + 92, 'C1/C2 at U1 input, C3/C4 at U1 output', 11, 'middle', fill='#555')
text(px + 75, cy + 107, '(LD1117 needs >= 10uF on OUT to be stable)', 11, 'middle', fill='#555')

# power LED
lx = px + 290
text(lx, cy - 22, '3V3_GPS', 11, 'middle', 'bold', NETCOL['3V3_GPS'])
line(lx, cy - 16, lx, cy); resistor(lx, cy, 'R10', '1k')
line(lx, cy + 40, lx, cy + 52)
a(f'<path d="M{lx-10} {cy+52} h20 l-10 16 z" fill="#2ecc71" stroke="#111" stroke-width="2"/>')
line(lx - 10, cy + 68, lx + 10, cy + 68, 2); line(lx, cy + 68, lx, cy + 76); gnd(lx, cy + 76)
text(lx + 16, cy + 64, 'D1 green', 12, weight='bold')
text(lx + 16, cy + 78, '(GPS power)', 11, fill='#555')

# ---- level shifter U2 74AHCT125 -------------------------------------------------------------------------------------
ux, uy = 470, 520
box(ux, uy, 190, 300, 'U2', '74AHCT125N', 'quad buffer, DIP-14, at 5 V (input high >= 2.0 V)')
left = [(2, '1A', 'GPS_TX'), (1, '1OE', 'GND'), (5, '2A', 'PPS'), (4, '2OE', 'GND'), (9, '3A', 'GND'),
        (10, '3OE', '+5V'), (12, '4A', 'GND'), (13, '4OE', '+5V')]
for i, (n, lab, nn) in enumerate(left):
    pin(ux, uy + 30 + i * 34, lab, nn, 'left', 50, n)
right = [(14, 'VCC', '+5V'), (3, '1Y', 'D0_RX'), (6, '2Y', 'D2_PPS'), (7, 'GND', 'GND')]
for i, (n, lab, nn) in enumerate(right):
    pin(ux + 190, uy + 40 + i * 60, lab, nn, 'right', 50, n)
text(ux + 95, uy + 290, '3Y (8), 4Y (11): no connection', 11, 'middle', fill='#555')
# decoupling at U2
x = ux + 330
text(x, uy + 18, '+5V', 11, 'middle', 'bold', NETCOL['+5V']); line(x, uy + 24, x, uy + 40)
cap(x, uy + 40, 'C5', '100nF'); gnd(x, uy + 84)
text(x, uy + 122, 'C5 right at', 11, 'middle', fill='#555'); text(x, uy + 136, 'U2 pin 14 / 7', 11, 'middle', fill='#555')

# ---- signal passives (middle bottom-left) ------------------------------------------------------------------------
sx, sy = 70, 640
text(sx, sy - 30, 'R4 TX -> GPS RX (5 V -> ~3.3 V divider)', 14, weight='bold')
net(sx + 10, sy, 'D1_TX', 'left') if False else None
text(sx, sy + 5, 'D1_TX', 13, weight='bold', fill=NETCOL['D1_TX']); line(sx + 52, sy, sx + 80, sy)
resistor(sx + 80, sy, 'R1', '1k', vertical=False); line(sx + 120, sy, sx + 170, sy); dot(sx + 150, sy)
text(sx + 176, sy + 5, 'GPS_RX', 13, weight='bold', fill=NETCOL['GPS_RX'])
line(sx + 150, sy, sx + 150, sy + 16); resistor(sx + 150, sy + 16, 'R2', '2k'); gnd(sx + 150, sy + 56)
text(sx, sy + 110, 'Pull resistors', 14, weight='bold')
text(sx, sy + 126, '(defined level with the GPS unplugged)', 11, fill='#555')
for i, (ref, val, top, bot) in enumerate([('R3', '100k', '3V3_GPS', 'GPS_TX'), ('R4', '100k', 'PPS', 'GND')]):
    x = sx + 40 + i * 150; y = sy + 150
    text(x, y, top, 11, 'middle', 'bold', NETCOL[top]); line(x, y + 6, x, y + 16); resistor(x, y + 16, ref, val)
    line(x, y + 56, x, y + 66)
    if bot == 'GND': gnd(x, y + 66)
    else: text(x, y + 82, bot, 11, 'middle', 'bold', NETCOL[bot])
text(sx, sy + 285, 'GPS TX idles high = no data; PPS idles low.', 11, fill='#555')

# ---- measurement (A0 / A1 / A2) ------------------------------------------------------------------------------------
mx, my = 900, 140
text(mx, my - 10, 'Voltage check (as now, read by gps_bridge.ino)', 14, weight='bold')
for i, (src, ref, dst, note) in enumerate([('3V3_GPS', 'R5', 'A0', 'GPS supply'),
                                           ('GPS_TX', 'R6', 'A1', 'GPS TX level')]):
    y = my + 30 + i * 50
    text(mx, y + 5, src, 13, weight='bold', fill=NETCOL[src]); line(mx + 80, y, mx + 100, y)
    resistor(mx + 100, y, ref, '1k', vertical=False); line(mx + 140, y, mx + 170, y)
    text(mx + 176, y + 5, dst + '   (' + note + ')', 13, weight='bold')
y = my + 150
text(mx, y + 5, '+5V', 13, weight='bold', fill=NETCOL['+5V']); line(mx + 36, y, mx + 60, y)
resistor(mx + 60, y, 'R7', '10k', vertical=False); line(mx + 100, y, mx + 170, y); dot(mx + 140, y)
text(mx + 176, y + 5, 'A2   (5 V rail, 1.5 V reference)', 13, weight='bold')
line(mx + 140, y, mx + 140, y + 14); resistor(mx + 140, y + 14, 'R8', '2.2k'); gnd(mx + 140, y + 54)
text(mx, y + 108, 'R5 / R6 only protect the pins; values match R_TOP / R_BOTTOM in the sketch.', 11, fill='#555')

# ---- connector J1 Micro-Fit 2x3 ---------------------------------------------------------------------------------------
jx, jy = 1400, 440
box(jx, jy, 120, 250, 'J1', 'Molex Micro-Fit 3.0', '2 x 3, vertical header, to the GPS unit')
for i, (n, lab, nn) in enumerate([(1, 'GND', 'GND'), (2, '3V3', '3V3_GPS'), (3, 'TX in', 'GPS_TX'),
                                  (4, 'RX out', 'GPS_RX'), (5, 'PPS', 'PPS'), (6, '5V opt', '5V_ANT')]):
    pin(jx, jy + 30 + i * 38, lab, nn, 'left', 50, n)

# 5 V option: JP1 + F1
fx, fy = 900, 520
text(fx, fy - 10, '5 V for a 5 V GPS board / antenna (default OFF)', 14, weight='bold')
text(fx, fy + 30, '+5V', 13, weight='bold', fill=NETCOL['+5V']); line(fx + 36, fy + 25, fx + 60, fy + 25)
a(f'<rect x="{fx+60}" y="{fy+15}" width="44" height="20" fill="#fff" stroke="#111" stroke-width="2"/>')
line(fx + 66, fy + 25, fx + 98, fy + 25, 1)
text(fx + 82, fy + 52, 'F1', 12, 'middle', weight='bold'); text(fx + 82, fy + 66, '500mA PTC', 11, 'middle')
line(fx + 104, fy + 25, fx + 140, fy + 25)
a(f'<circle cx="{fx+146}" cy="{fy+25}" r="5" fill="#fff" stroke="#111" stroke-width="2"/>')
a(f'<circle cx="{fx+170}" cy="{fy+25}" r="5" fill="#fff" stroke="#111" stroke-width="2"/>')
text(fx + 158, fy + 52, 'JP1', 12, 'middle', weight='bold'); text(fx + 158, fy + 66, 'open', 11, 'middle')
line(fx + 175, fy + 25, fx + 200, fy + 25)
text(fx + 206, fy + 30, '5V_ANT', 13, weight='bold', fill=NETCOL['5V_ANT'])
text(fx, fy + 96, 'Never close JP1 with the Freematics puck: it runs on 3.3 V.', 11, fill='#a00')

# notes box
nx, ny = 900, 720
a(f'<rect x="{nx}" y="{ny}" width="690" height="260" rx="6" fill="#fbfbfb" stroke="#bbb"/>')
notes = [
    'Puck now (Freematics / u-blox 8):  red -> 2 (3V3),  black -> 1 (GND),',
    '   its TX -> 3,  its RX -> 4.  5 and 6 empty.',
    'UM980 later: 3V3 + GND + TX/RX the same; its PPS -> 5. The antenna screws',
    '   onto the UM980 board (SMA); the UM980 feeds the antenna bias itself.',
    'Replaces the 1N4148 + 10k test fix: U2 drives D0 with a clean 5 V high',
    '   and puts no current back into the GPS TX.',
    'Mating cable: housing 43025-0600 + 6 x crimp 43030-0001 (Micro-Fit 3.0).',
    'U2 in a DIP-14 socket. Keep C3/C4 and C5 close to U1 / U2.',
    'Unused 74AHCT125 gates: inputs to GND, OE to +5V (outputs off).',
    'Check before plugging the GPS: 3V3_GPS = 3.2-3.4 V, J1 pin 6 = 0 V.',
]
for i, s in enumerate(notes):
    text(nx + 14, ny + 26 + i * 24, s, 12.5, fill='#222')

a('</svg>')
here = os.path.dirname(os.path.abspath(__file__))
open(os.path.join(here, 'hat_schematic.svg'), 'w').write('\n'.join(out))
print('wrote hat_schematic.svg')
