#!/usr/bin/env python3
"""GPS hat V2: one parts + nets list for both variants, used by pcb/build_pcb.py (board), make_schematic.py (drawing)
and pcb/make_outputs.py (BOM / CPL for the board house). Nothing here is drawn; it is the single source of truth.

  variant 'max' = u-blox MAX-M10S (10.1 x 9.7 mm, M10: GPS + Galileo + GLONASS + BeiDou, up to 10 Hz with 4 systems)
  variant 'neo' = u-blox NEO-M9N  (12.2 x 16 mm, M9: 4 systems at up to 25 Hz)

Pin facts checked against the u-blox integration manuals (MAX-M10S UBX-20053088, NEO-M9N UBX-19014286):
  - both: RF_IN has an internal DC block and 50 ohm match: a passive antenna goes straight to RF_IN.
  - active antenna: bias-T from VCC_RF (27 nH, >500 ohm at 1.5 GHz; 10 nF on the supply side) - here behind JP2 (open).
  - MAX-M10S: V_IO (pin 7) tied to VCC; pin 15 reserved, open; V_BCKP may be open; default UART 9600.
  - NEO-M9N: V_USB (pin 7) MUST go to GND when USB is unused; D_SEL open = UART + I2C; default UART 38400.
  - unused: LNA_EN, EXTINT, SDA, SCL open; RESET_N / SAFEBOOT_N open (test pads here)."""

FP = {
    'R': ('Resistor_SMD', 'R_0603_1608Metric'),
    'C': ('Capacitor_SMD', 'C_0603_1608Metric'),
    'C0805': ('Capacitor_SMD', 'C_0805_2012Metric'),
    'L': ('Inductor_SMD', 'L_0402_1005Metric'),
    'LED': ('LED_SMD', 'LED_0603_1608Metric'),
    'SOD123': ('Diode_SMD', 'D_SOD-123'),
    'SOT223': ('Package_TO_SOT_SMD', 'SOT-223-3_TabPin2'),
    'SOIC14': ('Package_SO', 'SOIC-14_3.9x8.7mm_P1.27mm'),
    'SMA': ('Connector_Coaxial', 'SMA_Amphenol_132289_EdgeMount'),
    'JP': ('Jumper', 'SolderJumper-2_P1.3mm_Open_Pad1.0x1.5mm'),
    'TP': ('TestPoint', 'TestPoint_Pad_1.0x1.0mm'),
    'SCAP': ('Capacitor_THT', 'CP_Radial_D12.5mm_P5.00mm'),
    'MAX': ('RF_GPS', 'ublox_MAX'),
    'NEO': ('RF_GPS', 'ublox_NEO'),
}

# (value, manufacturer part, LCSC part or '' = pick an equivalent in the JLCPCB parts search, description)
BOMINFO = {
    '1k': ('1k 1%', 'RC0603FR-071KL', 'C21190', 'resistor 0603'),
    '2k': ('2k 1%', 'RC0603FR-072KL', 'C22975', 'resistor 0603'),
    '2.2k': ('2.2k 1%', 'RC0603FR-072K2L', 'C4190', 'resistor 0603'),
    '10k': ('10k 1%', 'RC0603FR-0710KL', 'C25804', 'resistor 0603'),
    '10R': ('10R 1%', 'RC0603FR-0710RL', 'C22859', 'resistor 0603'),
    '47R': ('47R 1%', 'RC0603FR-0747RL', 'C23182', 'resistor 0603'),
    '100nF': ('100nF 50V X7R', 'CC0603KRX7R9BB104', 'C14663', 'capacitor 0603'),
    '10nF': ('10nF 50V X7R', 'CC0603KRX7R9BB103', 'C57112', 'capacitor 0603'),
    '1uF': ('1uF 25V X5R', 'CL10A105KA8NNNC', 'C15849', 'capacitor 0603'),
    '10uF': ('10uF 25V X5R', 'CL21A106KAYNNNE', 'C15850', 'capacitor 0805'),
    '27nH': ('27nH 5% 0402', 'LQG15HS27NJ02D', '', 'RF inductor (Murata LQG15H, as u-blox lists)'),
    'green': ('green LED 0603', '19-217/GHC-YR1S2/3T', 'C72043', 'LED 0603'),
    'blue': ('blue LED 0603', '19-217/BHC-ZL1M2RY/3T', 'C72041', 'LED 0603'),
    '1N5819W': ('1N5819W', '1N5819W', 'C8598', 'Schottky SOD-123'),
    'AMS1117-3.3': ('AMS1117-3.3', 'AMS1117-3.3', 'C6186', 'LDO 3.3 V 1 A, SOT-223'),
    '74AHCT125': ('SN74AHCT125DR', 'SN74AHCT125DR', '', 'quad buffer, TTL inputs, SOIC-14 (AHCT or HCT, not AHC / HC)'),
    'SMA': ('SMA edge jack', 'Amphenol 132289', '', 'SMA female, edge mount, 1.6 mm board (or any 1.6 mm edge SMA)'),
    'MAX-M10S': ('MAX-M10S-00B', 'MAX-M10S-00B', '', 'u-blox M10 GNSS module'),
    'NEO-M9N': ('NEO-M9N-00B', 'NEO-M9N-00B', '', 'u-blox M9 GNSS module'),
    'JP': ('solder jumper', '-', '-', 'no part: copper only'),
    'TP': ('test pad', '-', '-', 'no part: copper only'),
    '0.22F': ('0.22F 5.5V supercap', 'Kamcap SE-5R5-D224VYV (or any 0.1-0.47 F 5.5 V coin supercap, 5 mm pitch)', '',
              'optional, hand-solder: keeps orbits + time ~2 h for hot starts'),
}

def parts(variant):
    """List of dict(ref, fp, x, y, rot, value, nets{pad: net}, assemble). Board top-left = (100, 100), y down."""
    assert variant in ('max', 'neo')
    P = []
    def add(ref, fp, x, y, rot, value, nets, assemble=True):
        P.append(dict(ref=ref, fp=FP[fp], x=x, y=y, rot=rot, value=value, nets=nets, assemble=assemble))

    # antenna in: SMA at the left edge between the R4's USB-C and its barrel jack, body pointing off the board
    add('J2', 'SMA', 102.54, 125.0, 180, 'SMA', {'1': 'RF', '2': 'GND'})
    if variant == 'max':
        # rotated 180: RF_IN (11) on the left at y 125.0, power / UART on the right
        add('U3', 'MAX', 113.6, 128.3, 180, 'MAX-M10S',
            {'1': 'GND', '2': 'GPS_TX', '3': 'GPS_RX', '4': 'TIMEPULSE', '6': 'V_BCKP', '7': '3V3_GPS', '8': '3V3_GPS',
             '9': 'RESET_N', '10': 'GND', '11': 'RF', '12': 'GND', '14': 'VCC_RF', '18': 'SAFEBOOT_N'})
        s = +1                      # bias-T below the RF line (VCC_RF is below RF_IN)
        add('C3', 'C', 121.4, 125.6, 90, '100nF', {'1': '3V3_GPS', '2': 'GND'})
        add('TP1', 'TP', 121.6, 121.6, 0, 'TP', {'1': 'RESET_N'})
        add('TP2', 'TP', 110.0, 136.6, 0, 'TP', {'1': 'SAFEBOOT_N'})
        add('TP3', 'TP', 113.0, 136.6, 0, 'TP', {'1': 'GND'})
    else:
        add('U3', 'NEO', 114.9, 119.1, 0, 'NEO-M9N',
            {'1': 'SAFEBOOT_N', '3': 'TIMEPULSE', '7': 'GND', '8': 'RESET_N', '9': 'VCC_RF', '10': 'GND', '11': 'RF',
             '12': 'GND', '13': 'GND', '20': 'GPS_TX', '21': 'GPS_RX', '22': 'V_BCKP', '23': '3V3_GPS', '24': 'GND'})
        s = -1                      # bias-T above the RF line
        add('C3', 'C', 123.9, 113.6, 90, '100nF', {'1': '3V3_GPS', '2': 'GND'})
        add('TP1', 'TP', 112.6, 108.3, 0, 'TP', {'1': 'RESET_N'})
        add('TP2', 'TP', 110.0, 108.3, 0, 'TP', {'1': 'SAFEBOOT_N'})
        add('TP3', 'TP', 115.2, 108.3, 0, 'TP', {'1': 'GND'})
    # active-antenna bias-T (JP2 open = passive antenna, nothing on the coax)
    # pad 1 of each towards the RF line (rotation 90 puts pad 1 at +y, 270 at -y)
    r = 270 if s > 0 else 90
    add('L1', 'L', 106.2, 125.0 + s * 2.0, r, '27nH', {'1': 'RF', '2': 'BIAS_L'})
    add('R13', 'R', 106.4, 125.0 + s * 5.2, r, '10R', {'1': 'BIAS_L', '2': 'BIAS_J'})
    add('JP2', 'JP', 106.4, 125.0 + s * 8.6, r, 'JP', {'1': 'BIAS_J', '2': 'VCC_RF'})
    add('C9', 'C', 103.4, 125.0 + s * 9.0, r, '10nF', {'1': 'VCC_RF', '2': 'GND'})

    # 3.3 V for the module: own LDO from the R4's 5 V
    add('U1', 'SOT223', 131.0, 112.0, 0, 'AMS1117-3.3', {'1': 'GND', '2': '3V3_GPS', '3': '+5V'})
    add('C1', 'C0805', 131.0, 118.2, 0, '10uF', {'1': '+5V', '2': 'GND'})
    add('C2', 'C0805', 131.0, 106.4, 0, '10uF', {'1': '3V3_GPS', '2': 'GND'})
    # backup supply: 3V3 -> 47R -> Schottky -> V_BCKP (+ 1 uF, + optional supercap); no back-feed when the R4 is off
    add('R12', 'R', 125.0, 137.0, 0, '47R', {'1': '3V3_GPS', '2': 'BCK_A'})
    add('D3', 'SOD123', 125.0, 140.0, 180, '1N5819W', {'1': 'V_BCKP', '2': 'BCK_A'})
    add('C7', 'C', 125.0, 143.0, 0, '1uF', {'1': 'V_BCKP', '2': 'GND'})
    add('BT1', 'SCAP', 137.5, 140.8, 0, '0.22F', {'1': 'V_BCKP', '2': 'GND'}, assemble=False)

    # 74AHCT125 at 5 V: GPS TX -> D0, TIMEPULSE -> D2 and -> PPS LED; gate 4 unused (input GND, disabled)
    add('U2', 'SOIC14', 152.0, 113.0, 0, '74AHCT125',
        {'1': 'GND', '2': 'GPS_TX', '3': 'D0_RX', '4': 'GND', '5': 'TIMEPULSE', '6': 'D2_PPS', '7': 'GND',
         '8': 'LED_PPS', '9': 'TIMEPULSE', '10': 'GND', '12': 'GND', '13': '+5V', '14': '+5V'})
    add('C5', 'C', 147.0, 109.2, 90, '100nF', {'1': '+5V', '2': 'GND'})
    # R4 TX (5 V) -> GPS RX (3.3 V)
    add('R1', 'R', 160.0, 108.0, 90, '1k', {'1': 'D1_TX', '2': 'GPS_RX'})
    add('R2', 'R', 160.0, 112.4, 90, '2k', {'1': 'GPS_RX', '2': 'GND'})
    # voltage checks (as rev A): A0 = 3V3_GPS, A1 = GPS TX level, A2 = 5 V rail (10k / 2.2k)
    add('R5', 'R', 150.8, 144.4, 90, '1k', {'1': '3V3_GPS', '2': 'A0'})
    add('R6', 'R', 153.4, 144.4, 90, '1k', {'1': 'GPS_TX', '2': 'A1'})
    add('R7', 'R', 156.0, 144.4, 90, '10k', {'1': '+5V', '2': 'A2'})
    add('R8', 'R', 158.6, 144.4, 90, '2.2k', {'1': 'A2', '2': 'GND'})
    # LEDs: PWR (3V3_GPS) and PPS (blinks once a second once the GPS has a fix)
    add('R10', 'R', 155.0, 131.0, 0, '1k', {'1': '3V3_GPS', '2': 'LED_A'})
    add('D1', 'LED', 159.0, 131.0, 180, 'green', {'1': 'GND', '2': 'LED_A'})
    add('R11', 'R', 155.0, 135.0, 0, '1k', {'1': 'LED_PPS', '2': 'LED_B'})
    add('D2', 'LED', 159.0, 135.0, 180, 'blue', {'1': 'GND', '2': 'LED_B'})
    return P

# Uno header pins the hat uses -> net
HNET = {'5V': '+5V', 'GND': 'GND', 'A0': 'A0', 'A1': 'A1', 'A2': 'A2', 'D0': 'D0_RX', 'D1': 'D1_TX', 'D2': 'D2_PPS'}
