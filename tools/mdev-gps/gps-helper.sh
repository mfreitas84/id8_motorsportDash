#!/bin/sh
# mdev-gps helper (root): hands a USB GPS's NMEA lines to Track Dash.
#
# Apps run as their own uid and cannot open /dev/ttyACM* / /dev/ttyUSB* (root only on the head unit). Every
# EVERY seconds this script:
#   - looks for the first USB serial port (/dev/ttyACM* first: the gps_bridge Arduino and native-USB u-blox GPS
#     use cdc_acm; then /dev/ttyUSB*);
#   - when one is there and nothing reads it yet: sets it raw at BAUD (stty) and starts `cat port >> nmea.txt`
#     in the background. cat ends by itself when the port goes (unplugged): the next pass starts again;
#   - keeps nmea.txt small: once it is over MAX bytes it is emptied (the app reads only the newest lines and
#     notices the file got shorter);
#   - writes status (JSON: time, port, reading or not, stty result, file size).
# Read-only towards the device: stty sets the port's own settings, cat only reads. Never 1200 baud (that
# would put an Arduino into its bootloader). Writes only inside D. BusyBox sh: stty, cat, wc, kill, date.

D=${MDEV_GPS_DIR:-/dev/shm/mdev-gps}
OUT=$D/nmea.txt
ST=$D/status
BAUD=${MDEV_GPS_BAUD:-115200}
EVERY=${MDEV_GPS_EVERY:-1}
MAX=${MDEV_GPS_MAX:-1048576}         # 1 MB (0.1.1: was 256 KB; with gps_bridge 0.1.10's extra sentences it is emptied less often than before)
DEV=${MDEV_GPS_DEV:-/dev}             # (tests point these at a folder of fake ports)
STTY=${MDEV_GPS_STTY:-stty}

mkdir -p "$D" && chmod 755 "$D"
[ -f "$OUT" ] || : > "$OUT"
chmod 644 "$OUT"
PID=""; PORT=""; STTY_OK=null

stop_reader() {
    if [ -n "$PID" ]; then kill "$PID" 2>/dev/null; wait "$PID" 2>/dev/null; fi
    PID=""; PORT=""
}
trap 'stop_reader; exit 0' TERM INT HUP

# the first USB serial port: sets P (empty if none)
find_port() {
    P=""
    for p in "$DEV"/ttyACM[0-9]* "$DEV"/ttyUSB[0-9]*; do
        [ -e "$p" ] && { P=$p; return; }
    done
}

while :; do
    NOW=$(date +%s)
    find_port
    # the reader ended (port gone), or the port changed: forget it
    if [ -n "$PID" ] && ! kill -0 "$PID" 2>/dev/null; then wait "$PID" 2>/dev/null; PID=""; PORT=""; fi
    if [ -n "$PID" ] && [ "$P" != "$PORT" ]; then stop_reader; fi
    if [ -n "$P" ] && [ -z "$PID" ]; then
        # BusyBox and coreutils stty both take the port on stdin
        if $STTY "$BAUD" raw -echo -hupcl < "$P" 2>/dev/null || $STTY "$BAUD" raw -echo < "$P" 2>/dev/null; then STTY_OK=true; else STTY_OK=false; fi
        cat "$P" >> "$OUT" 2>/dev/null &
        PID=$!; PORT=$P
    fi
    [ -z "$P" ] && STTY_OK=null
    SIZE=$(wc -c < "$OUT" 2>/dev/null | tr -d ' ')
    [ -n "$SIZE" ] || SIZE=0
    if [ "$SIZE" -gt "$MAX" ]; then : > "$OUT"; SIZE=0; fi
    reading=false; [ -n "$PID" ] && reading=true
    if [ -n "$P" ]; then pj="\"$P\""; else pj=null; fi
    printf '{"t":%s,"port":%s,"reading":%s,"stty":%s,"bytes":%s,"baud":%s}\n' "$NOW" "$pj" "$reading" "$STTY_OK" "$SIZE" "$BAUD" > "$ST.tmp"
    chmod 644 "$ST.tmp"; mv -f "$ST.tmp" "$ST"
    if [ -n "$MDEV_GPS_ONCE" ]; then [ -n "$MDEV_GPS_KEEP" ] && wait; stop_reader; exit 0; fi
    sleep "$EVERY"
done
