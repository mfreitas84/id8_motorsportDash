# id8_motorsportDash

Custom apps for the BMW MGU head unit (iDrive 8), built on the
[MGU App Kit](https://github.com/cauliflowermossgrape/idrive7-apps) and installed with
[MGU Store](https://github.com/robertnisipeanu/mgu-store). Target car: G87 M2 (S58), MGU iDrive 8 BDC3.

| App | What | State |
|---|---|---|
| [`mdev_trackdash`](apps/mdev_trackdash) | Track day: track map with the car's position (record a track once, reuse it), coolant / oil / speed / gear, throttle / brake / steering bars, session stats, CSV session log with GPS; lap / stage timing (USB GPS, else the car's), Laps page with the session and best laps; Save USB | v0.1.42, to verify on the car |
| [`mdev_flap`](apps/mdev_flap) | Exhaust flap: Open / Close / OEM, held by re-sending | v0.1.4, to verify on the car |
| [`mdev_perf`](apps/mdev_perf) | Performance (USB GPS only): 0-100, 100-200, 200-250, 200-300, 250-300 km/h; speed / time graph with run time, distance, height, slope, peak; run history until cleared; Save USB | v0.1.4, to verify on the car |
| [`mdev_manager`](apps/mdev_manager) | App Manager: this repo's apps running / stopped, memory, CPU; Stop / Resume (idle, never a kill); read, copy to USB and delete their logs (whole kinds or ticked files; Track Dash lap sessions, Performance runs too); the USB stick's car folders, delete by car or app | v0.1.5, in use on the car |

Quickstart (`mdev_quickstart`, the first plumbing check) was retired on 2026-11-29: Track Dash reads everything it
did. Its gate and poller tests moved to `tests/test_guard.js`.

The project brief (hardware, data paths, safety rule, roadmap) is [CLAUDE.md](CLAUDE.md).

## Layout

```
apps/<id>/          app.json (what the app is) + main.js (what it does) + its helpers
kit/                the MGU App Kit, vendored at one upstream commit (kit/UPSTREAM.md). Don't edit it here.
tests/              node tests/test_*.js
tools/sync_kit.py   re-copies kit/ from an idrive7-apps clone
mgu-repo.json       makes this repository an MGU Store source (the head unit builds apps/* itself)
```

Never in git (see `.gitignore`): `oap-sdk/` (BMW's SDK), `dist/` (every built package contains it),
`reference/` (your unit's SOME/IP catalog), SSH keys, and `kit/emu/` (the emulator, GPL-3.0, local only).

## Requirements

**Python 3.6+** and **Node.js 14+**. Nothing else: no npm packages.

## On the PC: test, preview, emulate

These work without the car and without BMW's SDK. (On macOS use `python3` instead of `python`.)

```sh
node tests/test_guard.js                                         # safety gate, poller
node tests/test_trackdash.js                                     # track recording, position, log, scalings
node tests/test_flap.js                                          # exhaust flap paths, holding, gate exception
python kit/tools/build.py mdev_trackdash --preview-only          # -> dist/mdev_trackdash (not installable)
node kit/tools/preview.js dist/mdev_trackdash preview wait=20 render --set demo=on   # -> preview/*.png (demo data)
```

**Live preview page:** `node tools/preview_server.js` → <http://localhost:8091/> (also in Launchpad as
"iDrive 8 Preview"). It shows every header page plus Settings of the app last changed under `apps/`, and
re-renders about 2 s after a change (~30 s a render; the page updates by itself). **WIP** = the working tree,
**Deployed** = `origin/main` (what the car gets), re-rendered when it moves; the badge says WIP while anything is
uncommitted or unpushed. Output in `preview/live/`. Localhost only.

Live emulator in the browser (the car's own draw engine as WebAssembly, demo drive or manual sliders):

```sh
python tools/sync_kit.py <idrive7-apps clone> --with-emu         # once: copies kit/emu locally (git-ignored)
node kit/tools/emu.js mdev_trackdash                             # -> http://localhost:8077
```

In the emulator the poller runs in **bench** mode. The PC has no SOME/IP, so values come from the
emulator's feed instead of `getValue()`, and the diagnostic reads say `no link`.

## On the car

The head unit already runs MGU Store, which provides the GPU renderer (`mgu-render`) and the custom-app
hook. Install through the Store, not through the kit's `push-to-car` (that installs its own renderer
and hooks next to the Store's).

### Option A: this repository as a Store source (recommended)

The head unit downloads the repository and builds the app itself, against the SDK already on the unit.
No SDK on the PC, and it's the same route other people will use once the repository is public.

1. The repository is private while testing, so give the Store read access. Create a fine-grained GitHub
   token: **Only select repositories** → `id8_motorsportDash`, **Contents: Read-only**. Add it on the
   car (Store → Settings → Accounts → **Add token**). Typing it on the Store's phone page is easier
   (Settings → Phone access).
2. Store → Settings → **Add source** → `mfreitas84/id8_motorsportDash` → follow the `main` branch.
3. Store page → **Track Dash** → Install. The tile appears under **Apps** about 1-2 minutes later.

To update after a push: Store → **Check now** → Update.

### Option B: build here, install from a USB stick

1. Get BMW's SDK from your unit, once (the key and IP come from idrive7-8-ssh-root's
   `data\enrollments\<VIN>\`):
   ```sh
   scp -i <key> root@<unit-ip>:'/usr/lib/oap-mainapp/preinstalled_apps/x_call@*.tgz' .
   mkdir x_call && tar xzf x_call@<version>.tgz -C x_call
   node kit/tools/extract_sdk.js x_call/javascript/app.js        # -> oap-sdk/ (git-ignored)
   ```
2. Build: `python kit/tools/build.py mdev_trackdash` → `dist/mdev_trackdash@<version>.tgz`
3. Put it on a stick with the Store's installer (from an mgu-store checkout):
   `node mgu-install.js usb-repo <stick> dist/mdev_trackdash@<version>.tgz`
4. Car: Store → **USB** → Track Dash → Install.

### Optional: check the signals against your unit's catalog

The installer refuses a field flagged `r` (read) that has no getter on this firmware. To check before
installing, copy the catalog off the unit and run the kit's checker:

```sh
scp -i <key> root@<unit-ip>:/etc/oap/someip/someip-interfaces.json reference/
python kit/tools/check_signals.py
python kit/tools/sigdoc.py de.bmw.infotainment.vehicle.CDS
```

## Track Dash (`mdev_trackdash`)

**Header menu:** DASH · TRACKS · STATS · REC LOG / STOP LOG · SAVE USB (and Settings). Without the Store's
renderer the same actions are the HMI's bar buttons.

**Track line: record once, reuse.** At a saved track (found by GPS) the map shows its recorded line and
the car as a dot. Anywhere else it draws the live trail, which starts afresh when you leave a saved track
or stage.

**New circuit / New stage (0.1.33, Tracks page):** press *New circuit* or *New stage* where it starts (a
passenger can do it on the move): the start line goes across the way the car drives. Drive; the page and a
red *REC STAGE 2.4 km* header badge show the distance. *Finish here* ends it (a circuit also closes by itself
back at its start after 600 m). Then name it (*Rename*: on-screen keyboard, while parked), *Save* or
*Discard*. A **stage** is an open road with a separate start (green) and finish (red) line; once saved it
works like a track (detected within 250 m of its line, shown on the Dash). The draft survives leaving the
app (`data/make.json`). Recording never touches the Dash's live trail. *Delete* removes any track or stage,
built-in ones too (they stay out: `hidden_builtin` in tracks.json). No timing yet (needs faster GPS).

**GPS test (0.1.34, Settings > GPS test, on by default):** listens to the head unit's other GPS sources (raw NMEA,
GNSS raw data, the satellite "pearl chain", its dead-reckoned position) and measures how often each gives a new
position: Settings > Diagnostics shows the fastest, the Diagnostics report lists them all, and REC LOG writes
`gnss_<time>.csv` beside each session. If one is faster than 1 Hz, lap / stage timing can come without an external
antenna. It only listens and reads.
Tracks live in the app's
`data/tracks.json`, in **CanBusTrackAnalyser's format** plus `line`, so the two can share tracks. The dot
moves at 10 Hz between GPS fixes, from speed and yaw rate (`position.js`).
Press and hold the map for 2 s to clear the live trail (a ring fills while you hold).

**Built-in tracks (0.1.22):** Estoril, Portimão, Nürburgring Nordschleife, Jerez and Jarama ship with the app
(`apps/mdev_trackdash/trackdb.js`), so the map shows the real circuit on the first visit, no lap needed. Generated
from an `id8-trackdb` JSON (outlines converted from AiM `.kmb` track files) by
`node tools/trackdb_import.js <trackdb.json>`; its `DROP` list leaves out Nürburgring GP (overlaps the
Nordschleife) and Braga kart. Portimão is the car layout and Estoril / Portimão take their start / finish from the owner's AiM track DB
(0.1.26, `tools/aim_tkk.py`, `tools/trackdb_overrides.json`); the others use the outline's first point. None is
**surveyed**: set it at the track with *Start/finish here*, which stores your copy in `tracks.json` (Delete goes
back to the built-in). Your own tracks come first and replace a built-in of the same id. When several detect
circles hold the car, the track whose line passes nearest wins.

**Driver names (0.1.22, menu 0.1.24):** Settings → *Driver* (top of the list): who is driving, and *Driver 1–3 name*, each opening an on-screen keyboard (parked only;
letters, digits, space, `-` `.` `'`, up to 16). *Driver name* picks who drives; the Dash shows the typed name. Names
stay in the car's settings file, never in the repo. Needs the GPU settings (MGU Store's mgu-render).

**Warning overlay (0.1.23):** a large box over the screen (7/8 of the width, ~5 cm high) for coolant too hot, oil too
hot, engine cold, tyre too hot and tyre pressure high (the tyre ones once the TPMS scales are known). Each one in
Settings → *Warnings* (top of the list) → its own entry: on / off, show for 2 / 5 / 10 s or until cleared, priority 1–5 (the highest active one shows),
background colour (gray, blue, yellow, red, green). A tap closes it; while the condition stays true it comes back
after *Warnings repeat every* (60 s) from the close.

**Splash and menu-bar logo (0.1.24, 0.1.30):** the #UNDER2 motorsport logo for 4 s when the app starts (tap skips;
not again after leaving the app or a car popup), and a small #UNDER2 with the version at the right end of the menu bar. Regenerate both: `python tools/logo_import.py`.

**App Manager link (0.1.27, every app):** each app carries `agent.js` (the same file in every app): it writes its
status to `/dev/shm/mdev-apps/<id>.json` every 2 s and does the App Manager's requests from `manager.json` (Stop /
Resume, Read / Copy to USB / Delete its logs). Stop = the app goes idle and shows a "Stopped by App Manager" strip;
the process is never ended (an unexpected exit makes the platform wipe the app's data). Only logs are listed, read,
copied (to `<VIN>_logs/<app>/<kind>/`) or deleted; settings and tracks are not touched. Preview the manager's pages
from live app previews: `MDEV_APPS_DIR=<folder> node tools/preview_manager.js`.

**USB stick: one folder per car (0.1.32, every app):** everything goes to `<stick>/<VIN>_logs/`, then one folder per
app (`Track Dash/session`, `Track Dash/diag`, `Exhaust Flap/app`, ...), so one stick serves several cars. The VIN comes
from the head unit (`LogisticInternalVIN.readInternalVIN`), else Track Dash asks the engine unit (OBD 09 02 / UDS
22 F190, read-only); until one is known the folder is `CAR_logs`. Older sticks keep their `M2_logs`. The App
Manager's **USB** page lists the car folders, their apps and files, and deletes an app folder or a car folder.

**Tracks page (0.1.23):** full width; the right panel shows the selected track's outline (the car's dot when you are
on it).

**Dash (0.1.18):** a small `max` line under Coolant, Oil, Speed and the G meter (highest since the screen was
opened), and the gear in the Speed tile's corner (`1`-`10`, `N`, `R`, `P`).

**Stats (0.1.18):** min / max of the session and the distance driven. Reset at REC LOG, held at STOP LOG
(before the first REC LOG it counts from the app's start). Which values: Settings → *Stats values*. Max only:
speed, rpm, braking / accel / lateral left / right g. Min and max: oil, coolant, intake air, boost, gearbox oil.

**New sources (0.1.18, from the MIT kit's apps; to confirm on the car):** boost = FES sport display
(`displayBoostPressure` × 0.01 bar); gear = `VehicleInformation` `statusGearboxDrive` / `DataPowerTrain2`;
gearbox oil = `BasicDataSet.valueTemperatureTransmissionOil` − 48, else **read-only UDS** to the gearbox unit
(0x18, `22 6000`); intake air = **read-only UDS** to the engine unit (0x12, `22 F40F`, else OBD `01 0F`).
Both UDS reads go through `uds_guard.js` and the kit's `ReadOnlyDiag` (`engine_reads.js`), every 1 s / 5 s, only
while the screen is shown or a log records. Off: Settings → *Engine unit reads*.

**Log:** REC LOG writes `data/logs/<YYYYMMDD-HHMMSS>.csv` at 10 rows a second, and keeps recording with
the screen hidden. Columns: `t_iso, t_ms, lat, lon` (smoothed), `gps_lat, gps_lon, gps_age_ms` (the raw
fix), `heading_deg, speed_kmh, rpm, coolant_c, oil_c, throttle_pct, brake_on, brake_pct, steer_deg,
g_long, g_lat, yaw_dps, track_id, demo, gps_speed_raw, gps_quality_raw, gps_lat_raw, gps_lon_raw, throttle_raw,
throttle_virtual_raw, throttle_gradient_raw, steer_raw, steer_raw_nocrc, gear, boost_bar, iat_c, gearbox_c, distance_m`
(`columns.js`). Settings → *Log values* switches groups off (Engine / Driver / Dynamics / Raw); time, position,
speed and distance are always logged. The Track Analyser format adds frame `0x704` (boost, intake air, gearbox
oil, gear: `canlog.js`). The newest 30 sessions are kept.

**Brake:** the car reports "driver braking" (on / off), not pedal travel or pressure. The red bar shows
how hard from the deceleration (1.3 g = 100 %).

**GPS:** `de.bmw.infotainment.GPSData` · `GPSPositionCAN` (latitude / longitude) and `GPSPositionExtendedCAN` (heading, speed, fix quality), read once a second; the CSV has `gps_lat_raw` / `gps_lon_raw`. Position = `(raw - 2^31) / 3 600 000` degrees (offset binary, milliarcseconds; checked on a G87), so the dot appears with the first fix. The service
exists on iDrive 8, but no app reads a position from it yet, so `gps.js` works the position out itself.
It finds the latitude and longitude fields by name and learns their unit, by checking which candidate
unit makes GPS distance match the distance the wheels travelled. The map shows what stage it's at:

| Map says | Meaning |
|---|---|
| *No GPS on this unit* | The GPSData service is missing |
| *Waiting for GPS* | No record or no fix yet |
| *No GPS fix* | The car's own GPS reports no fix (roof, tunnel). Its last position keeps coming but is ignored: the dot moves by speed + yaw, the map corner says "no fix", no GPS position is logged and lap timing waits (0.1.42) |
| *The car's GPS record has no position* | Neither GPS record has latitude / longitude (not the case on the G87 since 0.1.17: `GPSPositionCAN` has them) |
| *GPS: learning its units* | Drive a few hundred metres |

The raw ground speed and fix quality are logged as `gps_speed_raw` and `gps_quality_raw` (their scales
are unknown). One fix a second is enough for the map, because the dot is moved between fixes from speed
and yaw. It is not enough for lap timing (CLAUDE.md, Open questions).

**Brake (0.1.31):** the bar is the stability control's brake on / off plus the deceleration (about 100 % at 1.3 g). The
brake / crank torque test of 0.1.20 was removed: that signal (Legacy2SoundDesign) never arrives on the G87.

**Calibrated on the G87 (2026-11-27):** steering = (raw - 32768) x 0.04395 deg, + = left, about +-387 deg at full
lock; the NoCRC message carries it as is, the CRC message with its two bytes swapped. Brake flag 16 = released,
23 = pressed. Throttle: a 12-bit value delivered with its nibbles out of order, so real = `(raw & 0xFF) << 4 | raw >> 8`,
x 0.025 % (0 released, 4000 floored: raw 250); it only
moves with the engine running. The CSV logs `throttle_raw`, `steer_raw` and `steer_raw_nocrc`.

**REC LOG format** (Settings): **Both** (default), **Columns** (the spreadsheet CSV below) or **Track Analyser**:
`can_log_YYYYMMDD_HHMMSS.csv` in [CanBusTrackAnalyser](https://github.com/mfreitas84/CanBusTrackAnalyser)'s
format (`ts_utc,can_id,data`), decoded there by its `bmw_g87` car. Frames, big-endian (`canlog.js`):

| Frame | Bytes |
|---|---|
| `0x700` | rpm (u16) · speed km/h x100 (u16) · coolant C x10 (s16) · oil C x10 (s16) |
| `0x701` | throttle % x100 (u16) · brake % x100 (u16) · brake on (u8) |
| `0x702` | steering deg x10, + = left (s16) · yaw deg/s x100 (s16) · heading deg x100 (u16) |
| `0x703` | g long x1000 (s16) · g lat x1000 (s16) |
| `0x400` / `0x401` / `0x403` | the analyser's GPS frames, on each new fix (lat / lon x1e7; speed cm/s + fix; g x100) |

SAVE USB copies both kinds; upload them on the analyser's page ("Upload zip / CSV files") with the G87 car active.

**Settings > Diagnostics** (no SSH needed): a fixed, read-only report. It holds every GPS / latitude /
longitude / position name in the car's SOME/IP catalog with short excerpts, the last raw value of each car
record, versions, and the stick's mount and USB-helper state. **Save to USB** writes `<VIN>_logs/Track Dash/diag/diag-<time>.txt`
; **Catalog to USB** copies the whole catalog to `<VIN>_logs/someip-interfaces.json` (~5 MB, for browsing every
signal on the PC: put it in `reference/`); **To log** puts the report in the app log (and the QR debug log with
Logging = Debug). It runs nothing from outside the app. The USB helper (0.1.2) keeps a readable copy of the
catalog in `/dev/shm/mdev-usb/` for this (refreshed when the car's file changes), since the app's own user may
not read `/etc/oap`.

The app version shows in the header's top right corner.

**G meter** (Dash, right of Speed): the dot is each 10 Hz reading as it comes (no smoothing), with a fading
trail of the last second; rings at 0.5 / 1.0 / 1.5 g, combined g top right. Braking moves the dot up,
accelerating down; the lateral side follows the car's sign (to confirm on a drive).

**Wide screen:** on iDrive 8 the dash also uses the screen's sides (the kit's page is narrower than the screen).

**Save USB** (needs the Store tool **mdev USB helper**, from this same source):
- The car mounts USB sticks read-only (G87: `/dev/sda1` FAT on `/media/<label>`, `ro`, open permissions).
  An app can't change that, so the tool [`tools/mdev-usb`](tools/mdev-usb) runs a small root `sh` script.
  It makes the stick writable **only while Track Dash asks** (a time stamp in `/dev/shm/mdev-usb/request`,
  rewritten every second while copying), then `sync` and read-only again about 10 s later. It touches only
  FAT / exFAT mounts directly under `/media`, and only a stick it made writable itself.
- SAVE USB works any time a stick is in (no parked rule: restarting the car to copy didn't help). It copies every session CSV to
  `<stick>/<VIN>_logs/Track Dash/session/` (a file already there with the same size is skipped; the one still recording is left out).
- Without the tool the button says "install mdev USB helper from the Store".
- Lap sessions (Laps page) go to `<stick>/<VIN>_logs/Track Dash/laps/` with the same button.

**Lap timing and USB GPS** (v0.1.39):
- Laps are timed on a saved circuit (its start / finish) or stage (start and finish gates). The Dash shows the running
  lap and the best to compare with (this session's on the track; before its first lap the best ever); every finished lap pops up for 4 s (green = session best). The **Laps** page lists every lap
  of the session (all runs, best highlighted, the others' difference to it, the driver), each track's session best and
  best ever (kept after **Clear session**). The session is a CSV per session in the app's `data/laps/`.
- **Hands-free:** open the app at the track; it finds the track by GPS (also while another screen is shown), the first
  crossing of the start / finish starts the timing, every lap after that is timed and stored without a press. Laps
  keep being timed while the app runs in the background.
- With a USB GPS (10 Hz, [`tools/gps_bridge`](tools/gps_bridge) on an Arduino, or a native-USB u-blox), laps are timed
  on the GPS's own fix times. Without one, on the car's own GPS (1 Hz + dead reckoning), less exact; no label on screen,
  the lap CSV says which (`source`, `gps_hz`, `gps_sats_min`). A car-GPS lap is the track best only until a USB GPS lap
  replaces it. Every log with a position uses the USB GPS while it has a fix and logs `gps_src`, `gps_hz`, `gps_sats`.
  Settings > **Lap timing** = "Only with the USB GPS" switches the car-GPS fallback off; **GPS source** =
  "Car GPS only" ignores the USB GPS.
- The USB GPS needs the Store tool **mdev USB GPS helper** ([`tools/mdev-gps`](tools/mdev-gps)): a root `sh` script
  that reads the first `/dev/ttyACM*` / `/dev/ttyUSB*` (read-only, 115200 baud) into `/dev/shm/mdev-gps/nmea.txt`,
  since apps can't open serial ports. Settings > Diagnostics shows its state ("USB GPS" tile, "USB GPS feed" in the report).

**What to check on the car (v0.1.0):**

| # | Check | Expected |
|---|---|---|
| 1 | Tiles | Coolant, oil, speed live; no DEMO badge |
| 2 | Throttle bar | Follows the pedal (green). If it stays `--` / `waiting`: the pedal signal doesn't notify on this car |
| 3 | Brake bar | Goes red when braking. The log line `inputs: statusBrakingDriver raw value ...` shows what the car sends: send it to me |
| 4 | Steering bar | Turning left fills to the left. If it's mirrored, tell me |
| 5 | g long / lat | Plausible under braking and in corners |
| 6 | REC LOG | The REC badge counts up. STOP LOG says how many rows; the file is in `data/logs/` |

## Performance (`mdev_perf`)

Acceleration times, the way a GPS performance meter does it (own code).

- **Run** page: the speed now and **READY** once the car has stood still 1 s (0-100 armed); the five ranges of the
  run shown (green = best in the history; distance and slope of each under it); the speed over time with the run's
  **time, distance, height, slope and peak**. While a run goes the graph draws live.
- **History** page: every run with date, driver, the five times, peak, slope and the GPS rate / satellites, kept until
  **Clear history** (pressed twice). The best time of each range is green. Tap a run to see its graph.
- **Runs, automatically:** from a stop (0-xxx) or rolling (any range whose lower speed the car passes accelerating).
  A run ends when you lift (5 km/h under the peak), after 3 s with no new top speed, or on a gap in the data; runs
  that reached no range are not kept.
- **USB GPS only:** speed and altitude from the USB GPS (Store tool **mdev USB GPS helper**, 10 Hz), timed on the GPS's
  own fix times. Without it the app is locked: a popup says what is missing (helper not running / no GPS plugged in /
  GPS sends nothing); after Close (or any button) the pages stay grayed, "Waiting for the USB GPS", and nothing is
  timed. Once the GPS sends, the app unlocks by itself ("waiting for a fix" until it has one).
  Settings: **Driver** (who drives + Driver 1-3 names with the on-screen keyboard, as Track Dash), **Splash screen at start** (s, 0 = off, as Track Dash); group **Runs**: **Valid run: slope at least** (default -1 %), **Rollout 1 ft** (drag strip
  start, off by default).
- **Valid / invalid:** a time driven downhill steeper than the slope limit is **INVALID** (red) and never a best; the
  graph says VALID / INVALID. Without altitude the slope can't be checked and the run counts. `runs.csv` has a valid
  column per range and per run.
- **Save USB** copies `runs.csv` (one row a run) and `run_<time>.csv` (each run's trace) to
  `<VIN>_logs/Performance/runs/`; the App Manager lists them as **Runs**.
- Read-only: nothing is sent to the car. Use it on a closed track.
- Preview: `node tools/preview_perf.js` (made-up runs); tests: `node tests/test_perf.js`.

## Exhaust Flap (`mdev_flap`)

**OPEN · CLOSE · OEM** (big cards, header tabs, or the HMI's bar buttons). The DME's diagnostic flap job over
TASU (UDS, not CAN), to the DME (0x12): only `0x2F` (the flap) and `0x22` (reads). Paths, in this order:
MHD `2F 02 01/02/00` (tuned DMEs; an untuned one refuses it for good), then the BMW job found at start:
`611E` regulated (`03 0333` open 10 % · `03 1CCD` close 90 % · `00` back to the DME; position `22 651E` / 81.92)
or `60FD` plain (`03 03E8` · `03 2328` · `00`; position `22 64FD` signed / 100). ≤ 20 % = OPEN, ≥ 80 % = CLOSED.

The DME takes the flap back after a few seconds, so OPEN / CLOSE are **re-sent every N s** (Settings →
*Open: re-send every* / *Close: re-send every*, 1–15 s, default 3). OEM is sent once. Start-up is read-only
(discovery + position every 2 s while the screen is shown). Stop all (any app's settings) hands back and stops.
These flap commands are the one exception to "no writes while moving" (CLAUDE.md SAFETY RULE, `uds_guard.js`).
On the PC it runs against a simulated DME (`sim.js`, badge SIM).

## Logging (both apps): Settings → Logging

| Mode | What is written |
|---|---|
| **Normal** (default) | The kit's small app log `data/<id>.log` (two files of 256 KB at most) |
| **Debug** | Normal, plus `data/debug/<YYYYMMDD-HHMMSS>.log`: the start state (settings, every SOME/IP source and whether it works), the **raw value of every field**, unscaled, one line per field, written when it changes (or every 30 s), checksum / counter members left out, long records as numbered parts `RAW <name> [i/n] ...`, counters every 5 s, every button, screen and setting change, OBD requests and replies, and errors with their stack. 2 MB a file, newest 5 kept. **Back to Normal by itself after 2 hours** (counted across restarts) |
| **Off** | No log files at all. The existing app and debug logs are deleted, and the kit's own file log is switched off (a one-line patch, listed in `kit/UPSTREAM.md`). Your REC session CSVs are kept |

**Settings → Delete debug logs** shows how many debug files there are and deletes them after a confirm (the app log and REC session CSVs stay). With Logging = Debug a fresh file starts at once.

To get a debug log off the car without SSH: **Settings → Debug log (QR)** shows it as QR codes. Photograph
them, and `python kit/tools/qrlog_decode.py <photos>` turns them back into text. Over SSH it's in
`/var/opt/public/oap/oap_<uid>/data/debug/`.

**For the first drive, set Logging = Debug** in both apps. The raw values answer the open questions:
which fields arrive, what the brake flag sends, and the steering and yaw signs.

```sh
node tests/test_debug.js                                         # the logging switch
```

## Safety

Every UDS / OBD request goes through two independent checks before it reaches the car:
[`uds_guard.js`](apps/mdev_trackdash/uds_guard.js) (this repository's rule: read / parked-only /
never) and, for reads, the kit's `ReadOnlyDiag`, which refuses anything but 22 / 01 / 09. Track Dash sends only
reads (intake air, gearbox oil). The flap app's 0x2F commands are the one exception (see Exhaust Flap). The kit's
**Stop all** (in any kit app's settings) stops it at once.

## Licence

MIT ([LICENSE](LICENSE)). `kit/` is MIT, Copyright (c) 2026 cauliflowermossgrape ([kit/UPSTREAM.md](kit/UPSTREAM.md)).
