# Track Dashboard + USB Logger — MGU (iDrive 8) custom app

Portable project brief. Drop at repo root. Any Claude Code session (or a human) should be
able to start cold from this.

Notes layer (decodes, workflows, gotchas, incidents, ideas): the owner's Obsidian vault,
`Projects/iDrive8/` (hub "iDrive 8 Apps"). This repo stays the source of truth for code and facts.

## Hardware & platform
- Car: BMW **G87 M2**. Head unit: **MGU iDrive 8, BDC3** variant.
- Already rooted with `cauliflowermossgrape/idrive7-8-ssh-root` (`--arch id8-bdc3`,
  flash + enroll + `--persist`). Coding backed up via `preflight` before flashing;
  re-code / Digital-Key re-pair handled with E-Sys/ISTA.
- `robertnisipeanu/mgu-store` installed (updater, deploy tool, `mgu-render` GPU renderer,
  `mgu-uplink`). Apps install at next unit restart.
- Dev hosts: Windows PC (this checkout) and macOS. ENET cable + USB-C→Ethernet adapter; also reachable
  over the car Wi-Fi hotspot.
- Goal: test each app on this car first, then make the repository public as an MGU Store source.

## Code we build on (and what we may NOT copy)
- **MGU App Kit** — `cauliflowermossgrape/idrive7-apps`, **MIT**. Vendored in `kit/` at a pinned commit
  (`kit/UPSTREAM.md`, re-sync with `tools/sync_kit.py`). Gives us: `build.py` (app.json → BMW package),
  `preview.js`, `emu.js` (browser emulator), `extract_sdk.js`, the runtime (`mgu.js`, `signals.js`,
  `diag.js`, `readonly-diag.js`, `parked.js`, `gauges.js`, ...). Its GPL-3.0 renderer and emulator
  engine are left out of git on purpose.
- **IterioDev/car-apps** (incl. `iteriodev_cardash`) — **PolyForm Strict 1.0.0**: install and use
  unchanged only; **no copying, modifying, derivative works or redistribution.** Only the files listed in
  cardash's `renderer/kit/NOTICE` are MIT (ported from the kit above). `obd.js` and `tasu-guard.js` are
  NOT among them — never copy them. Our gate (`uds_guard.js`) is written from the SAFETY RULE below; OBD
  decoders are written from SAE J1979.
- **mgu-store** — GPL-3.0; we only use it (install route, renderer on the car), we don't copy from it.
- Reference clones for reading live outside this repo (`../_refs/`).

## App SDK — how vehicle data is read (NO raw CAN)
SDK = BMW `oap-sdk` (cardash pins 24.10.2), extracted from your own unit; apps link the on-unit SDK.
Two data paths — use BOTH, as `iteriodev_cardash` does:

1. **SOME/IP service proxies (joynr)** — declare interfaces in `manifest.json` `proxies`
   (+ matching `permissions.json`). SDK returns proxy objects. IMPORTANT: BMW notifiers often
   don't fire on MGU — **poll the getters** (cardash polls rpm @ 50 ms while a screen is visible).
   Useful services:
   - `de.bmw.infotainment.vehicle.CDS` / `CDS2`  → rpm, oil/coolant/intake temps
   - `de.bmw.infotainment.vehicle.Vehicle2`      → road speed
   - `de.bmw.infotainment.drivingexcitement.FES` → crank torque, sport-display boost/power/torque %, g
   - `de.bmw.infotainment.displaydata.DisplayDataServer2` → gear, rpm needle, power meter
   - `de.bmw.powertrain.Powertrain` / `AcceleratorPedal`  → gear display, raw pedal
   - Harman `...environment.levelmonitor.LevelMonitor` ("Inst1") → system/battery voltage

2. **OBD/UDS via TASU** — proxy `com.harman...tasu.tasu.InternalTasu`. Internal diagnostic tester.
   Send UDS/OBD-II to ECUs by diag address: **DME 0x12**, EGS/gearbox 0x18.
   Source of boost, IAT, throttle, fuel pressures, DPF, DTCs (not on the SOME/IP bus).
   Transport: the kit's `diag.js` (sendTasuRequest, tester 0xF2) behind `readonly-diag.js` (22/01/09
   only, paced). Our own `uds_guard.js` in front of it. Write our own J1979 decoders (PID table,
   multi-PID requests, supported-PID bitmaps) as the track page needs them — NOT cardash's obd.js.
   Key PIDs: 0x0C rpm (/4), 0x05 coolant (-40), 0x5C oil (-40), 0x0F iat (-40), 0x0B map (<=255kPa),
   0x70/0x87 boost sensors, 0x33 baro, 0x0D speed, 0x5E fuelRate, 0xA4 gear (to EGS 0x18).

## SAFETY RULE (non-negotiable — implemented in apps/*/uds_guard.js, tested in tests/)
Classify every UDS request before sending:
- `read` (always): 01 02 03 06 07 09 0A, 19, 22, 3E, and `10 01`.
- `parked` (only speed <1 km/h AND rpm <50, values fresh): writes, routines, resets, security access, DTC clear.
- `blocked` (NEVER): flash/memory 0x34 0x35 0x36 0x37 0x38 0x3D.
Logging is read-only (01/22). No writes while moving — with ONE exception:
- **Exhaust flap exception (decided by Miguel 2026-11-29, `apps/mdev_flap`):** 0x2F to the DME (0x12) is allowed at
  any speed ONLY for these exact payloads (`uds_guard.js` `FLAP_COMMANDS`, `check(sid, data, 0x12)`):
  MHD `02 01` / `02 02` / `02 00`; GER_EL_AGK `61 1E 03 03 33` / `61 1E 03 1C CD` / `61 1E 00`;
  EL_AGK `60 FD 03 03 E8` / `60 FD 03 23 28` / `60 FD 00`. Why: the flap is a noise actuator, changing it while
  driving is the point. Any other 0x2F / value / unit stays parked-only; 0x34–0x3D stay blocked. `tests/test_flap.js`.
  `uds_guard.js` is the same file in every app (test checks).

## Package shape (kit format)
We write only `apps/<id>/app.json` (id, `mguHmi: ["ID8"]`, `signals` with flags `r` getter / `s`
subscribe / `w` setter, `screens`, `settings`) + `main.js` (+ helpers). `kit/tools/build.py` generates
BMW's package from it: `package.json`, `manifest.json` (proxies), `permissions.json`, `rhmiData/`, and
copies `kit/runtime` in as `javascript/kit/`. Output `dist/<id>@<ver>.tgz` (contains BMW's SDK: never
publish). Drawing goes through the kit's recorder to the Store's `mgu-render`
(`/run/mgu-render/render.sock`), else PNG frames via the HMI.
Install via MGU Store: this repo is a "repo tree" source (`mgu-repo.json`; the unit builds the apps
with its own SDK), or a built `.tgz` on a USB stick. Not the kit's `push-to-car` (it installs its own
renderer/hooks beside the Store's). Tiles appear ~1-2 min later. See README.md.

## v0 scope — two features
### A. Track-day driving page (GPU / mgu-render)
Glanceable while driving. Priorities for track engine survival:
- **Oil temp, coolant temp** — big, with warning zones (amber/red thresholds, configurable).
- **Oil pressure** if obtainable (confirm PID/service on-car; may need 0x22 DID).
- rpm + shift indication, gear, speed, boost (fused 0x70/0x87/0x0B minus 0x33), IAT, battery V.
- Peak-hold on temps/boost/rpm. Metric units (match car setting later).
- Layout: thermal vitals dominant; engine/speed secondary. One screen, no paging while driving.

### B. USB logging while driving
- Capture all polled SOME/IP signals + the OBD PID set to **CSV** (timestamp + columns), ~10 Hz
  (SOME/IP) with OBD at its slower round-trip rate; one row per sample, ISO-8601 or ms epoch.
- Auto-start when car moving / screen open; flush periodically; close file cleanly on hide/shutdown.
- **ANSWERED (G87, 2026-11-28, SSH):** a stick mounts as `/dev/sda1 on /media/<label> type vfat (ro,...,uid=2010,
  fmask=0000,dmask=0000,uhelper=udisks2)`. Root can `mount -o remount,rw` it; with fmask 0000 the app (uid 12201)
  can then write. Apps run as uid 12201, one gid per app; `/dev/shm` is 1777.

## Build / deploy loop (Windows or macOS; `python3` on macOS)
1. Edit `apps/<id>/app.json` / `main.js`. 2. Run every `node tests/test_*.js`.
3. `python kit/tools/build.py <id> --preview-only` + `node kit/tools/preview.js dist/<id> preview wait=20 render`
   (or the live emulator `node kit/tools/emu.js <id>`) — no car, no SDK needed.
4. Push to GitHub → car: Store → Check now → Update (repo-tree source). For a local `.tgz` build the SDK
   must be extracted once (`kit/tools/extract_sdk.js`, see README).
5. Verify on the car (Diagnostics → Save to USB, debug log).

## Open questions to resolve on-device
- USB mount path (feature B).
- Oil-pressure availability (PID or 0x22 DID; the M2 S58 may expose it).
- GPS / position: service `de.bmw.infotainment.GPSData`, getter `GPSPositionExtendedCAN` EXISTS and is
  reachable on ID8 (IterioDev Draggy 1.2.1 declares it — facts checked against its manifest; its code is
  PolyForm Strict, never copy it). Draggy only uses `speedGPSCAN` (ground speed; scale unknown, ~17000–19000
  raw at 1–60 km/h) and `statusQualityPositionGPSCAN`, polled ~1 Hz, and notes 1 Hz is too slow to time
  splits. **No app reads lat/lon** — whether the record carries them, and their scale, is unconfirmed.
  - Track MAP: 1 Hz is enough — Track Dash dead-reckons the dot at 10 Hz from speed + yaw between fixes.
  - Lap / sector TIMING: 1 Hz is anchor-grade only. Keep lap timing out until decided: external ≥10 Hz
    GPS or beacon, or start/finish crossing on the dead-reckoned position (~±0.1–0.3 s).
  - **Checked on the car (2026-11-27): `GPSPositionExtendedCAN` has NO lat/lon.** The whole record is
    `{statusHeadingGPSCAN: 200, statusHeightGPSCAN: 65535, statusQualityPositionGPSCAN: 32, speedGPSCAN: 32768}`
    (parked: speed 32768 = 0, so offset 32768; heading / speed scales unknown). Next: other GPSData members in the
    unit's catalog (`/etc/oap/someip/someip-interfaces.json`), the navigation's position, or an external GPS.
  - **Catalog (Diagnostics report, 2026-11-28):** type `GPSPositionCANWrapper` = `{statusGPSLongitudeCAN,
    statusGPSLatitudeCAN}`, UInt32, default 2147483647 (= no fix); a name `GPSPositionCAN` exists, so GPSData most
    likely has a `GPSPositionCAN` getter (confirmed: GPSData fields GPSDateCAN, GPSPositionCAN, GPSPositionExtendedCAN,
    GPSTimeCAN, gpsRawData). **SOLVED 2026-11-28 (0.1.17): degrees = (raw - 2^31) / 3 600 000** (offset binary,
    milliarcseconds); checked parked outside with a fix. trackdash 0.1.13 polls it (app.json; the unit's build drops it if
    missing), wraps >= 2^31 to negative, and lets gps.js find the scale. Other candidates: an event (id 32769) with
    `gNSSPositionDegreeOfLatitude / ...Longitude` (UInt32), `NavigationGPS1Wrapper` (Int32 lat / lon,
    `statusLatitudeNavigation`). The next Diagnostics report lists the interfaces that carry them.
- Confirm which SOME/IP getters actually return live values on the S58 (cardash CAL notes are guesses).

## Storage & USB (learned from oap-driverecorder-next 2.5.2)
- App runs under a sandbox uid. Own dirs:
  - data: `/var/opt/public/oap/oap_<uid>/data`   (write freely here — use for logs)
  - source: `/var/opt/public/oap/oap_<uid>/source`
- The car mounts USB sticks **read-only** (for its media player). An app CANNOT write the stick directly.
  Drive Recorder's pattern to copy to USB: app writes a flag `/dev/shm/oap-driverecorder-usb` every 3 s;
  a **root helper** (`usb-rw.sh`, shipped in its player component, runs as root) remounts the stick rw
  while the flag is fresh and back to ro ~20 s later — and ONLY while the car stands still.
- Stick discovery (label, free space) is delegated to that root helper, not scanned by the app.

### USB-logger design decision (v-next, not v0)
- Log continuously to the app data dir while driving (read-only capture → CSV). ALLOWED while moving.
- Copy/flush to USB only when PARKED, via our own small root remount helper (model on usb-rw.sh),
  installed through mgu-store deploy. Do NOT keep a stick writable at speed (corruption risk on power cut).
- **Log lifecycle = per session:** on app entry, CLEAR the existing log (start a fresh CSV each launch).
- **Two on-screen buttons:**
  - "Clear log" — wipes the current session CSV in the data dir, resets the capture. Allowed any time.
  - "Save to USB" — copies the current CSV to the stick. ENABLED only when a stick is detected AND the
    car is parked; otherwise greyed with a hint ("No USB stick" / "Only while parked"). Uses the root
    remount helper (flag in /dev/shm → helper makes stick rw → copy → helper restores ro).
- Stick-present detection: delegated to the root helper (reports label + free space), same as the recorder.

## Revised v0 scope (START HERE — keep it a "quick start" reference)
Fresh, minimal, heavily-commented app that proves the plumbing end to end — NOT the full track page yet:
- One GPU (mgu-render) screen showing a few LIVE values via polled SOME/IP getters:
  rpm (CDS/CDS2), coolant + oil temp, road speed (Vehicle2). Poll ~10 Hz while screen visible.
- Keep OBD OFF in v0 — ONE OBD read (IAT 0x0F to DME 0x12) behind a setting, through our own
  `uds_guard.js` and the kit's `ReadOnlyDiag`, so the TASU path is demonstrated, gated.
  (Built as `apps/mdev_quickstart` 0.1.0; **retired 2026-11-29** — Track Dash reads all of it (rpm, temps, speed,
  IAT by 22 F40F with OBD 01 0F fallback). Gate + poller tests now in `tests/test_guard.js`.)

## Track Dash (`apps/mdev_trackdash`) — decisions (2026-11-26)
- Dash shows NO rpm (the driver's cluster has it; still logged). Throttle bar green, brake bar red,
  steering centred bar; coolant / oil / speed tiles; track map with the GPS dot.
- Track line: **record once, reuse** — saved line when GPS detects a known track, live trail otherwise,
  New circuit / New stage on the Tracks page (0.1.33). Tracks in `data/tracks.json`, CanBusTrackAnalyser format + `line`.
- Header menu: Dash · Laps · Analysis (1.0.14) · Tracks · Stats (REC LOG under the Dash map, Save to USB in Settings since 0.1.48). Log = CSV per session in `data/logs/`, 10 Hz, incl. GPS.
- Save USB: any time a stick is present (parked rule dropped 0.1.16 at the user's request: it only made them
  restart the car; the stick is rw just for the seconds a copy takes). Root helper = Store tool `tools/mdev-usb`
  (own code, not usb-rw.sh): rw only while `/dev/shm/mdev-usb/request` is fresh.
- GPS from `GPSData.GPSPositionExtendedCAN` at 1 Hz (`gps.js`, see Open questions). Open: whether it has
  lat/lon (debug log from the car), brake intensity (car gives only on/off:
  DSC `StabilizationManagement.statusBrakingDriver`; bar uses deceleration), whether pedal / steering
  (subscribe-only in the kit) notify on the S58. Yaw sign CONFIRMED (outside test 2026-12-06: yaw + = left, r = -0.98
  against the USB GPS course; `position.js` YAW_LEFT_POSITIVE = 1 is right).

- 0.1.18 (2026-11-29): Stats page (`stats.js`; reset at REC LOG, held at STOP LOG), `max` lines under the
  Dash tiles (since the screen opened), gear in the Speed tile, tricolour stripe only on each page's first box
  (`draw.js plain()`), Driver panel shortened. New sources: FES boost, VehicleInformation gear, BasicDataSet
  gearbox oil; **read-only UDS** for intake air (DME 0x12) and gearbox oil (EGS 0x18) in `engine_reads.js`
  (gate `uds_guard.js`, same file in every app). Settings groups "Log values" / "Stats values" (kit
  `group` field). The G87 M2 has the ZF 8HP, not a DCT ("DCT temp" = gearbox oil). Visual changes: preview
  before/after and wait for an ok (Obsidian Release Workflow step 3).

- 0.1.19: Settings > Diagnostics "Catalog to USB" copies the whole `someip-interfaces.json` to M2_logs
  (`UsbBridge.saveFile`, `diag.catalogPath`); helper 0.1.2 re-copies the catalog when the car's file is newer.
  Settings previews: `node tools/preview_settings.js [appId]` (kit listSheet, every settings group).

- 0.1.20: brake force test. No brake pressure / pedal travel in the SOME/IP catalog (checked 2026-11-29); the
  nearest is Legacy2SoundDesign.statusDriveFunctions.actualValueBrakeTorqueSum (+ actualValueTorqueCrankshaft),
  subscribed, logged raw (Raw group), range in Diagnostics. Scales unknown; DSC brake pressure by UDS needs a
  known DID (don't guess one).
  **RESULT (2026-12-01, removed in 0.1.31): it never sends.** statusDriveFunctions is notifier-only in the catalog (no
  getter) and the G87 sent no value in any test, engine off or running (owner's CSV + debug logs: column empty in every
  row, `brakeTorqueRaw: null`). Brake bar stays DSC on/off + deceleration (owner: the current logic is ok).

- 0.1.21: Settings > Driver name (choice: Driver 1-3, Guest, None) shown grey as "Driver (Driver 1)" in the Dash's
  Driver panel title (`draw.driverTag`). The HMI settings have no text entry; 0.1.22 adds an on-screen keyboard
  (see 0.1.22). No real names in the repo (it may go public).
  Driver bars half height (31 px), centred under the title; the % turns black only when the fill passes it.
  Over a Settings limit the WHOLE Coolant / Oil tile turns amber (from the limit) / red (+8 coolant, +10 oil),
  number white (`draw.tempZones` / `alertFill`); the Stats page colours the Oil / Coolant row the same way when
  the session MAX reached the limit. Preview it with `--set coolWarn=30 --set oilWarn=15` (demo temps ~30 °C).
  Right box of the Dash = G meter or **Tyres** (`draw.tyreBox`): tap switches (`cv.target`, only where the kit runs
  the screen; Settings > Dash right box = the same setting `rightBox`). Tyres from `vehicle.TPMS` getters
  statusTyrePressure / statusTyreTemperature / statusTargetTyrePressure (4 x UInt16, 65535 none), polled 1 Hz by
  `inputs.tyrePoller`; scales unknown -> shown "raw" and logged `tyre_p_*_raw` / `tyre_t_*_raw` until `TYRE_SCALE` +
  `CALIBRATED.tyres`. Tyre colour, 3 levels (`tyreLevel`): blue cold / green normal / red hot, by temperature,
  pressure or both (hot if either is hot, then cold if either is cold) (Settings > Tyres: tyreBy, tyreColdT / tyreHotT degC, tyreColdP / tyreHotP bar); grey while raw.
  Preview: `--set rightBox=tyres`.

- 0.1.22 (2026-11-30): built-in tracks from the owner's `id8-trackdb` JSON (AiM .kmb outlines; owner chose to commit
  it): `tools/trackdb_import.js` -> `apps/mdev_trackdash/trackdb.js` (generated, a .js because build.py packages
  only .js). Kept: Estoril, Portimão, Nordschleife, Jerez, Jarama; `DROP`: Nürburgring GP (overlaps the
  Nordschleife), Braga kart. TrackStore merges them read-only under the user's `tracks.json` (same id = user's
  copy wins; Start/finish here on a built-in saves a copy; Delete reverts). Start / finish NOT surveyed
  (`sf_verified: false`). `detect()` prefers the nearest LINE when circles overlap. Names stored WITHOUT accents
  (the fonts have none; the importer strips them, owner's call).
  Driver names editable (`names.js`): Settings > "Driver names" (app settings row, GPU settings only) opens an
  on-screen keyboard per slot; names in hidden settings `driver1Name`..`driver3Name` on the car only (never in the
  repo). "Driver name" still picks the slot; its rows show "Driver 1: <name>". Keys off while moving (> 3 km/h);
  A-Z a-z 0-9 space - . ' only, max 16. Preview: `node tools/preview_settings.js` (settings-names-*.png).

- 0.1.23 (2026-12-01): **warning overlay** (`alerts.js` rules, `overlay.js` drawing, preview
  `node tools/preview_overlay.js <dash.png>`). Coolant >= coolWarn, Oil >= oilWarn, Engine cold (rpm >= 400 and oil <
  alColdT 70), Tyre temp >= tyreHotT, Tyre pressure >= tyreHotP (tyre ones only once TPMS scales are known, never raw).
  Per warning (Settings groups "Warning: ..."): On, Show for 2/5/10 s or Until cleared, Priority 1-5 (1 wins, takes over
  at once), Background gray/blue/yellow/red/green. Closed by tap (anywhere; page targets off while it shows) or time;
  back after alRepeat (60 s) counted from the close while still true; a cleared condition (2 degC / 0.05 bar under the
  limit) shows at once next time. Box 7/8 of the page width x 272 px (~5 cm on the 14.9" display). No timing text on it
  (owner: not needed). Tests: tests/test_alerts.js.
  **Tracks page full width** (span, as the Dash): list | details + buttons | outline of the selected track (else the
  detected one, else the first in the list); the car's dot only on the track it is on.

- 0.1.24 (2026-12-01): **tyre scales** (owner's reading, cold tyres): pressure raw / 10 = bar (22 = 2.2), temperature
  raw - 40 = degC (66 = 26); `CALIBRATED.tyres` true, so the Tyres box shows bar (1 decimal: 0.1 bar steps) / degC and
  the tyre warnings can fire. CSV still logs raw. **Settings menus** (`menus.js`): "Driver" and "Warnings" rows at the
  TOP of Settings (wrapping `ctx.kitFirstRows`, as the kit's safe mode does), each the kit's listSheet over a view of
  only its settings: Driver = who is driving + Driver 1-3 name (each opens the keyboard, `names.namesSheet({only})`);
  Warnings = repeat + groups Coolant / Oil / Tyre temp / Tyre pressure / Engine cold. Those settings are `hidden` in
  app.json (out of the main list and the HMI's own settings screen). The old bottom "Driver names" row is gone (owner
  couldn't find it at the end of the list).
  **Splash** (`splash.js`): the owner's company logo (#UNDER2 motorsport, `assets/under2_logo.jpg`) for 2 s from the
  first frame after start() (all loaded), once per app start; tap skips. `tools/logo_import.py` (Pillow) makes
  `logo.js` = an 8-bit mask, deflated + base64; splash.js colours it white on the theme bg (the kit's image path
  copies pixels without blending) and draws with cv.image + kit record.js setImage (GPU) or cv.drawImage.
  (Superseded in 0.1.25: glyphs, see below.)
  **Mini logo** at the right end of the menu bar (`brand.js`, `logo_mini.js` from `assets/under2_mini.png` = the
  owner's logo_under2_v2.pdf via `pdftoppm -r 300`): a header badge `{ image }` (first badge = rightmost). Needs the
  **2nd local kit patch** (`tools/sync_kit.py` PATCHES, gauges.js `badgeW` / `badgeImage`): the GPU header is drawn by
  the kit, whose badges were text only. `python tools/logo_import.py` regenerates both logo modules.
  The mini logo is stored at each bar height (24 slim bar, 30 GPU header) and drawn 1:1 (`badgePic`): nearest-pixel
  scaling from a bigger mask lost its thin cuts ("resolution seems off"). The PDF is the better source than the
  1024 px FLEXFUEL tile (same result at 30 px). The 24 px one is baked on the slim bar's colour (bg + 7 % white).

- 0.1.25 (2026-12-01): **logos as glyphs.** On the car 0.1.24 showed NO logo (splash text yes): the kit talks
  mgu-render/1 (the Store's renderer) to every app with a header, and that dialect has no pixel images (renderd.js
  "pixel images need the upstream dialect"; only `"chrome": false` apps get the upstream one). Now `brand.js`
  registers two app fonts, `u2logo` (1000 x 334 splash) and `u2mini` (24 / 30 px), each logo one glyph U+E000,
  atlases padded to 1024 wide like the kit's own; drawn with cv.text, so they get the text colour and real
  transparency (no baked background). Kit patches now 3 files (`tools/sync_kit.py` PATCHES): mgu.js (log off),
  gauges.js (glyph badges `badgePic`/`badgeW`/`badgeImage`), fonts.js (`register`). Test: the GPU recorder gets the
  logo atlases and no images (tests/test_trackdash.js). Never use setImage / cv.image in a header app.

- 0.1.26 (2026-12-01): **AiM Tracks-DB-PT** (owner's `.ztracks` = zip of AiM `.tkk`, read by `tools/aim_tkk.py`; format
  in its docstring). Compared with the built-ins: outlines coarser (16-21 m vs 4-5 m between points), no sectors; its
  `ipl` gates sit 15-26 m off the racing line = pit-lane gates, not S/F. Findings applied (owner said yes):
  **Portimao was the BIKE layout** (identical to AiM "AIA Bike"): AiM "AIA Car" section spliced in (straight fill,
  no gap > 4 m; a Catmull-Rom spline overshot at the hairpin), now 4610 m (published 4653). **S/F for Estoril and
  Portimao from AiM's first outline point** (on the main straight; Estoril's old guess was in a corner, 442 m off):
  `sf_source` "AiM ...", still `sf_verified: false`, Tracks page says "from AiM". Both live in
  `tools/trackdb_overrides.json`, applied by `trackdb_import.js`. The importer also drops a closing point < 2 m from
  the first (Portimao seam kink). Estoril keeps an 11 m sideways jog at its seam (source data; ~1 px on the map).
  The other 41 AiM tracks (PT karts, Vila Real, Montalegre) not imported.
  **Splash 4 s on EVERY entry** (the app keeps running when left; a frame gap > 1.5 s = opened again).
  **Version + mini logo at the header's right end**: badge `right: true` -> kit patch in `headerCompact` right-aligns
  the badges in the room the kit gives (it stops left of the HMI's status icons, so none are covered).
  Kit patches: 3 files, 9 entries (tools/sync_kit.py).

- 0.1.28 (2026-12-01): STOP LOG said "Log saved: 0 rows" though the files were written (owner): the count was read
  after stop(), when Recorder.status() falls back to the columns logger, which never ran with Log format = Track
  Analyser. Now read before stopping (main.js toggleRec; test in test_trackdash.js).

- 0.1.29 (2026-12-01): **press and hold the Dash map 2 s = clear the live trail** (owner: GPS draws the road well,
  needed an easy reset). `hold.js` on the kit's `ctx.onTouch` (takes the gesture only on a down inside the map; a lift
  before 2 s or a slide > 30 px cancels; fires once while still held); ring + "Hold to clear the trail" / "Trail
  cleared" (`draw.holdRing`). Only where the map shows the live trail (no saved track line), no overlay / splash /
  App Manager stop.

- 0.1.30 (2026-12-01): **splash only at the real app start** (owner: it came back after every car popup, a popup
  stops the frames like leaving the app does; the 0.1.26 frame-gap rule is gone). App Manager 0.1.1 / agent: ticked
  files (below).

- 0.1.31 (2026-12-01): the 0.1.20 brake / crank torque test removed (subscription, `brake_torque_raw` /
  `torque_crank_raw` columns, Diagnostics line): the signal never arrives (see 0.1.20). Owner's logs also confirmed:
  throttle reaches 100 %, statusBrakingDriver catches every press (25 of 25, down to 0.09 g), brake bar 0 % whenever
  the brake is off, logging 9.7 Hz, GPS 1 fix/s.

- 0.1.32 (2026-12-01; Flap 0.1.3, Manager 0.1.2): **stick folder `<VIN>_logs`** (owner: several cars, one stick).
  `vin.js` (same file in every app): Harman `com.harman.infotainment.systemfunctions.logistic.logistic.LogisticInternalVIN`
  instance `SystemFunctionsLogisticDataVinInst1`, method `readInternalVIN()` -> { length, internalVin: UInt8[] } (from
  the unit's catalog; "_optional" in every app.json); else Track Dash's `engine_reads.readVin()` (OBD 09 02, else UDS
  22 F190, DME 0x12, through the gate, only with Engine unit reads on); shared via /dev/shm/mdev-apps/vin.json and
  cached in data/vin.txt; none yet = `CAR_logs` (not M2-specific: the repo goes public). The VIN never goes in a log
  (only "...<last 6>") nor in the repo (tests use a made-up one). All copies in per-app folders: Save USB ->
  `<VIN>_logs/Track Dash/session/` (same place as the App Manager's copy), Diagnostics -> `Track Dash/diag/`, catalog at
  the car folder's top. usb.js: `folder` option, `listStick()` (read-only listing of *_logs folders), `removeOnStick()`
  (app folder, loose files or car folder; only inside *_logs, names only). App Manager page **USB**: cars | apps |
  files, Delete app / Delete car folder (pressed twice), refreshed every 5 s while shown.
  Owner's CAN tip "brake pressure ID 239, offset 2, length 2": raw CAN, which these apps cannot read (SOME/IP only; the
  head unit is not on that bus): an external CAN logger would be needed.

- 0.1.33 (2026-12-01): **New circuit / New stage on the Tracks page** (`maker.js`; owner's design). Stage = open road,
  start and finish lines apart; circuit = closed. Press New circuit / New stage at the start (allowed while moving: a
  passenger presses): start gate (24 m) across the heading (none yet = from the first 15 m). A point every 2 m, apart
  from the trail and from track detection. Finish here (stage: finish gate there; circuit: also closes by itself within
  15 m / 45 deg of its start after 600 m). Review: name (default "Stage YYYY-MM-DD HHhMM"; Rename = names.js keyboard
  with `text`, 24 chars, keys only while parked), Save / Discard (twice); Cancel (twice) while recording. Header badge
  "REC STAGE x km". Draft in `data/make.json` (kept over popups / restarts). Saved stage: `type: 'stage'`, `start` /
  `finish` gates, open line (ends pinned to the gates), detected only within 250 m of its line (`STAGE_NEAR_M`); Dash
  draws it open with green / red gates. A circuit started on an imported track without a line gives it the line.
  Save lap / Restart trail buttons gone; the Tracks page's right box = draft, else selected, else detected, else the
  live trail (no more "first saved track"). **Trail** (owner): independent of saving; starts afresh on leaving a track /
  stage with a line, and on the 2 s hold. **Delete** removes built-ins too (`hidden_builtin` in tracks.json; no
  restore yet). No timing (no external GPS yet). Later (owner): import tracks from Settings (no git needed).

- 0.1.34 (2026-12-01): TPMS 65533 = not set (the G87 sends it as the target pressure; was read as 6553 bar, unused).
  Owner's 0.1.33 logs: VIN folder, per-app stick folders, Diagnostics all ok (parked tests only; track / stage recording
  not yet tried on the road).
  **GPS test** (`gnss_probe.js`, Settings "GPS test", default on; owner: lap timing without an external antenna would be
  "a very NICE feature"): listens to the unit's other GPS sources from its catalog and measures how often each gives a
  NEW value: NMEARawData / NMEARawData2 (inst 1, 2) events GNSSRawDataAll / gnssRawDataAll; SatellitePositioning (inst 1,
  RawGnss_Internal) events updatePosition (`nmeaString`, raw NMEA) / updatePPS and field basicPearlChain (1-5 x Int32
  lat / lon + heading, getter); navigation.PositioningCAN fields statusGpsPosition / gpsRawData; GPSData instance
  `DeadReckoning_internal` GPSPositionCAN (the unit's own dead reckoning; if the dash's GPS breaks after 0.1.34, drop
  that instance from app.json first); GPSData 1 GPSPositionCAN polled at 10 Hz (how often the dash's own source really
  changes). Fields polled 10 Hz only while the dash polls. lat / lon decoded by NMEA text or by the scale that lands
  within 0.05 deg of the dash's fix (`guess()`). Out: Diagnostics rows + report section "GPS test", debug raw, and
  `logs/gnss_<time>.csv` beside each REC LOG session (changed values only). All `_optional` (the unit's build drops what
  it lacks). Listen / read only; nothing used by the dash yet.

- 0.1.35 (2026-12-01): **Tracks list scrolls** past what fits (6 rows; it was cut at 7, owner): kit page scroll
  (`cv.scroll = { y, bar }` + `ctx.onScroll`; a drag on the page or the controller moves it a row at a time, a tap still
  selects), scroll bar on the list's right; back to the top after Save. The GPS test CSV is written with REC LOG in
  every Log format (Track Analyser too).

- 0.1.36 (2026-12-01; Manager 0.1.3, Flap 0.1.4): **App Manager lists scroll** (owner: many files on the car or the stick
  were cut off). `ui.scrollList()` for Logs (apps x kinds, files) and USB (cars, apps, files): a drag starting on a list
  scrolls that list (`ctx.onTouch` picks the area, `ctx.onScroll` moves it), else the page's main list (files); bar on
  the right; back to the top when another row / car / app is picked. agent.js lists up to 100 logs per kind (was 30).
  **GPS test, first car result (garage, no fix):** NMEARawData, NMEARawData2 and SatellitePositioning updatePosition /
  updatePPS fire, each exactly 1/s (PPS-locked). updatePosition = the Qualcomm receiver's full NMEA ($GNGGA / $GNRMC /
  $GNGSA / GSV, time to 0.01 s); NMEARawData2 adds epoch ms and an error ellipse; no-fix = lat / lon 4294967295,
  NO_FIX. So the unit's GNSS is 1 Hz: lap timing = 1 Hz fixes with their own time stamps + 10 Hz dead reckoning
  between them. Polled sources (basicPearlChain, PositioningCAN, DeadReckoning_internal) still unknown: the Diagnostics
  report lists them; the Diagnostics sheet now also says how many sources stayed silent / failed.

- 0.1.37 (2026-12-02): **USB GPS check** in Settings > Diagnostics (`usb_probe.js`; owner looks at an external 10 Hz GPS,
  e.g. Adafruit 4279 = CP210x USB serial). Read-only, no root: /sys/bus/usb/devices (vid:pid, maker, name, bound
  driver; hubs skipped), /dev/ttyUSB* / ttyACM* (and whether this app could open one), /sys/bus/usb/drivers and
  /lib/modules/<kernel>/modules.builtin / modules.dep for cdc_acm, cp210x, ch341, ftdi_sio, pl2303. Card tiles: USB GPS
  yes / maybe / no / ?, USB serial (driver of what is plugged in), GPS test in ONE tile ("4 x 1.0/s"; the card's tiles
  are narrow); the sentence in the note line; full list in the report ("USB devices"). Test with any USB serial board
  (an ESP32 dev board: CP2102 or CH340), no firmware needed. A port found = a root helper (like mdev-usb) will read it
  (apps cannot open /dev/tty*).

- 0.1.38 (2026-12-02): the Diagnostics report's "USB devices" also answers the two other routes for a USB GPS whose
  driver the kernel lacks (owner: "can we install drivers with root?"): **usbfs** `/dev/bus/usb` present? (a root helper
  can talk to a CP210x / CH340 chip directly, no kernel driver) and **driver loading**: sig_enforce, modules_disabled,
  lockdown, /proc/config.gz, and the vermagic a module built for this kernel must carry (read from one of its modules).
  Report only, no tiles. Order of preference: kernel already has the driver > usbfs helper > Wi-Fi GPS (ESP32 + GNSS on
  the hotspot) > building / insmod-ing our own module (exact kernel build needed; a bad one can crash the unit).
  **Result (owner's report 2026-12-02):** kernel 4.14.300-apl; cdc_acm, ftdi_sio, pl2303 = modules (there); **cp210x
  and ch341 MISSING** (so the Adafruit 4279 / CP2102 / CH340 boards get no kernel driver); usbfs present (2 buses);
  module loading not disabled, sig_enforce / lockdown unreadable, no /proc/config.gz, vermagic "4.14.300-apl SMP preempt
  mod_unload". The ESP32 test board never enumerated (only the SanDisk stick on 1-1): likely a charge-only cable or
  port. GPS choice: a u-blox GPS with native USB (cdc_acm -> /dev/ttyACM0) works with the kernel as is; a CP210x one
  needs a usbfs root helper. Also from that report: SatellitePositioning.basicPearlChain latitude / longitude are
  milliarcseconds, signed (139480030 / 3 600 000 = the dash's fix); the RawGnss_Internal / [2] instances,
  PositioningCAN and GPSData DeadReckoning_internal sent nothing.
  **Arduino Mega test (owner, report 2026-12-02 00:29, saved after swapping the Mega back for the stick):** cdc_acm went
  from "module" to "loaded" = the Mega (16U2, cdc_acm) enumerated on that socket and the kernel loaded cdc_acm by itself.
  Owner saw on the card with the Mega in: USB GPS = yes, USB serial = cdc_acm (= /dev/ttyACM0 there). **Confirmed: a
  native-USB u-blox GPS (cdc_acm) works on this unit.** Next: root helper (Store tool) -> 10-25 Hz fixes to Track Dash.
  **Plan (owner, 2026-12-02): build the GPS on an Arduino Uno R4** (GPS module on its serial pins -> R4 USB, cdc_acm ->
  /dev/ttyACM0). Owner tested the R4 in the car: accepted (cdc_acm). Any UART GPS module then works (u-blox M8 / M9N /
  M10, Adafruit Ultimate GPS breakout); the R4 sketch sets the rate (10-25 Hz), baud and messages. Mind 5 V pins vs
  3.3 V GPS RX.
  Owner's R4 = **Uno R4 WiFi**; GPS candidate NEO-M9N (NEVEN, neven7.eu, with active antenna; u-blox marks the M9N
  end of life, M10 = replacement). **`tools/gps_bridge/`** (0.1.0, not yet flashed): finds the GPS baud, sets it by
  UBX-CFG-VALSET in RAM only (115200, RATE_HZ 10, NMEA GGA + RMC), passes lines to USB, adds `$PMDEV,...` status each
  second (OK / NOGPS), USB command `$PMDEV,RATE,n`. Compile-checked on a PC with stub Arduino headers only. Still to do:
  root helper (Store tool) reading /dev/ttyACM0 -> /dev/shm for Track Dash, Track Dash source switch + Diagnostics tile.
  **Owner's order (2026-12-02, gnss.store):** MAX-M10S board with SMA (ELT0151; onboard 3.3 V regulator, UART + I2C on a
  6-pin JST SH, 10 Hz with 4 GNSS / 18 Hz single) + AllBand+ ANN-MB2 antenna (ELT0317; active, 3.0-5.0 V bias ~15 mA,
  SMA, 5 m cable, magnetic, IP67; multiband, the M10 uses its L1 band). Open: does the board's SMA feed antenna bias,
  input voltage range (5 V?), UART logic level: ask gnss.store / check the board's schematic before powering.
  **Revised plan (owner, 2026-12-02):** step 1 = the 2016 Freematics ONE+ puck (Gurui H-8123-U8 = u-blox 8, TTL 115200,
  passive BD182 patch; red / black power, two data wires to identify) on the R4 now (sketch 0.1.1 sets u-blox 6/7/8 by
  legacy CFG-PRT / RATE / MSG; 0.1.2 declares struct KV above the functions, else the Arduino IDE stops with "KV does not name a type"; 0.1.3 had "GPS" on the R4 WiFi LED matrix, removed again in 0.1.4 at the owner's ask; uploads had failed with "No device found on COMx" because 0.1.1-0.1.4 crashed at start: Serial1.end() before any begin() = bus fault on the R4 (Renesas core), fixed in 0.1.5; owner restored the R4 WiFi USB bridge with Arduino's unor4wifi updater. **0.1.5 works with the puck (owner, 2026-12-02):** `$PMDEV,0.1.5,OK,115200,10,20,...`, only $GNRMC + $GNGGA at 10 Hz = both wires right and the legacy setup reached the u-blox 8; RMC times step 0.10 s; first fix after a few minutes at a window: quality 1, 8 satellites, HDOP 1.68, still 10 Hz, standing still drifts ~0.3 m over 6 s and speed noise < 0.16 kn; the clock jumped back 2 s once before the fix, so trust times only from fix lines). Step 2 = **UM980 board (gnss.store ELT0220-S, SMA, Unicore UM980: L1/L2/L5, single 1.5 m /
  RTK 0.8 cm + 1 ppm with RTCM corrections, up to 50 Hz*, 3.3 V LVTTL UARTs)** + the ANN-MB2 multiband antenna (then
  worth it); skips the MAX-M10S. The sketch needs a Unicore setup path (its own ASCII commands, not UBX) before then;
  RTK (NTRIP corrections over the R4 WiFi) is a later option.

- 0.1.39 (2026-12-02; Manager 0.1.4): **USB GPS + lap / stage timing** (owner: "work on 2 and 3"; design below is the
  owner's). Root helper = Store tool **`tools/mdev-gps`** (`gps-helper.sh`, own code, BusyBox sh): every 1 s the first
  /dev/ttyACM* then /dev/ttyUSB*, `stty 115200 raw -echo -hupcl` (never 1200: Arduino bootloader), `cat port >>
  /dev/shm/mdev-gps/nmea.txt` (emptied over 256 KB), `status` JSON; in `mgu-repo.json` components. `ext_gps.js`: reads
  the new bytes at 10 Hz (starts at the file's end), drops lines with a bad checksum (the puck's damaged starts),
  merges RMC + GGA of one epoch into a fix with its UTC time, `$PMDEV` = bridge status; state nohelper / noport / nodata
  / nofix / ok. `GpsCsv`: every fix to `logs/gps10_<time>.csv` with REC LOG. Settings **GPS source** (Auto / Car GPS
  only) and **Lap timing** (USB GPS else car GPS approx / Only with the USB GPS). position.js takes the USB fix's course.
  `laps.js` LapTimer: gate crossing interpolated between fixes (USB: on the GPS's own times; car: fused 10 Hz position,
  `approx` in the CSV only, no label on screen (owner); a car lap is the track best only until a USB lap replaces it);
  a lap whose source changes is dropped; min lap = track `min_lap_s` (else 20 s);
  direction = first crossing; a fix right on the gate counts once. **Session** (owner): all laps of all runs (run = one
  visit to a track) in `data/laps.json` until Clear session; track bests kept for good; CSV per session
  `data/laps/laps_<id>.csv` (driver per lap) -> Save USB `<VIN>_logs/Track Dash/laps/`, App Manager kind "Laps".
  UI: Dash map gets a LAP / BEST strip (owner: current lap + the best to compare with: the session best on that track,
  else "BEST EVER" before its first lap; was PREVIOUS); **Laps page** (2nd tab):
  laps newest first, best green "BEST", others +diff, driver (track column when several), right = session / ever best
  per track + Clear session (pressed twice); **lap popup 4 s** after each lap / stage finish (green = session best, blue
  else, "NEW TRACK BEST"; tap closes). Demo: a demo circuit with a start / finish (`demo.track()`), timed in memory.
  Previews: `node tools/preview_laps.js`. Tests: tests/test_laps.js (timer, NMEA, helper with fake ports).
  **Hands-free (owner):** arrive, open the app, drive: the car GPS poller now runs always (1 Hz) and all polling runs
  while a timed track is detected, so detection and timing go on with another screen shown. Logs (owner): session CSV
  `gps_src` / `gps_hz` / `gps_sats` (car sats from its own NMEA GGA, gnss_probe, needs Settings "GPS test" on), lap CSV
  `gps_hz` (mean over the lap) / `gps_sats_min`, gps10 CSV `hz`; position columns (and the Track Analyser format) use
  the USB GPS while it has a fix.
  Dash map box: the GPS in use's fix rate top right, small grey ("10 Hz" / "1 Hz"; was in the title).
  Laps page: TOP KM/H per lap (the car's road speed, max over the lap; lap CSV `top_speed_kmh`).
  Settings **Splash screen at start** (`splashS`, s: 0 = off, default 4; splash.js reads it at the first frame).
  Not yet on the car: helper install, real laps.

- 0.1.40 (2026-12-02): the Dash map box's top right shows the satellites beside the GPS rate ("10 Hz  12 sat";
  owner). Car GPS satellites come from its NMEA (Settings "GPS test" on); none known = Hz only.

- 0.1.42 (2026-12-03): **car GPS fix check** (owner said yes). Owner's garage logs (3 Dec): the car's receiver had NO_FIX
  ("EMPFANG_NICHT_AUSREICHEND", empty GGA / RMC V) but GPSData.GPSPositionCAN kept giving its LAST position every second,
  unchanged, and statusQualityPositionGPSCAN reads 32 with or without a fix (useless). Track Dash took it as a new fix
  each second (map "1 Hz", Track Analyser 0x400 / 0x401 frames marked fix 3). Now `gnss_probe.nmeaFix()` (GGA quality,
  else RMC A / V) -> `gnss.carFix(now)` true / false / null (unknown, e.g. GPS test off = as before). With false: no
  pos.fix (the dot dead-reckons), not counted in the Hz, no GPS position in either log, no car lap timing feed, map
  corner "no fix" (amber), map text "No GPS fix" when there is no position. Test: test_laps.js (the garage NMEA).
  The diag reports sent with it were the 2 Dec ones again (0.1.38); none from 0.1.39+ yet (has "USB GPS feed").
  `menus.js` / `names.js` now shared with Performance (Warnings row only where the app has al* settings; the "who is
  driving" label takes the bracket of the app's driverName label).

- 0.1.43 (2026-12-03; Perf 0.1.5, Manager 0.1.6, Flap 0.1.5): **the VIN was in the app logs** (owner's 3 Dec logs: usb.js
  wrote "N files copied to /media/<stick>/<VIN>_logs", and the agent / toasts repeated the dst). usb.js (same file in
  every app) now cuts any `<VIN>_logs` in its log lines and in the dst it hands back to `...<last 6>_logs` (`hideVin`,
  test_agent.js). The stick folder keeps the full VIN.
  **USB GPS flicker** (same logs; owner: Performance detection intermittent): the mdev-gps helper read /dev/ttyACM0 fine,
  but the R4 bridge said NOGPS (nothing from the GPS module on its pins), ~1880 of ~2180 lines failed the checksum, and
  the port dropped a few times; Perf locked whenever no good line came for 3 s. Now: `ext_gps.js` (shared) keeps
  `lastBytes`, `feeding(now)` (port + any bytes in 3 s), `gpsSilent(now)` (bridge status NOGPS, < 3 s old) and the 5
  newest damaged lines (positions masked as POS) in the Diagnostics report. **Perf 0.1.5**: detected = NMEA or bytes
  arriving and the bridge not saying NOGPS; once detected it locks only after 10 s without (`LOSE_MS`); new popup reason
  `nogps` ("The Arduino gets nothing from the GPS module"). **gps_bridge 0.1.6**: the `$PMDEV` status goes out only
  between whole GPS lines (a GPS stopped mid-line for 200 ms gets the line ended first). Not yet flashed.
  **gps_bridge 0.1.7** (owner): the LED matrix is back as in 0.1.3 ("GPS" steady while GPS lines arrive, blinking when
  silent, full bottom row with a fix); the 0.1.3 upload trouble was the Serial1.end() crash, fixed in 0.1.5.
  **gps_bridge 0.1.8** (owner: "why search for other speeds when we know which one"): in the car L and TX went dark
  (owner), = the GPS was silent and the 4-speed search (1.5 s each, blocking, every 10 s) stopped all USB output. Now
  ONE fixed speed `GPS_BAUD` 115200 (the puck's own; set 38400 for an M9N / M10), no search, no baud change, never
  blocks (status every second while silent). The setup (rate + GGA / RMC) is re-sent when the GPS speaks after >= 0.5 s
  of silence, at most every 2 s (a GPS that restarted runs at its factory 1 Hz). Likely root cause of the silence in
  the car: power from the car's USB socket (owner to measure the R4's 5V pin / try a powered hub).
  Owner's next car test (3 Dec, 0.1.8): "GPS" started blinking, then many matrix LEDs blinked at random = looks like an
  R4 brownout / reset. The car's battery was low (car parked, engine off: its energy management may cut USB power);
  owner charges it and re-tests. GPS stays on the R4's 3.3V pin (the puck's 5 V tolerance is unknown: don't move it to
  5V until its markings say so).
  **0.1.8 was wrong about the puck's speed.** Owner's logs (3 Dec 17:13-17:17, Track Dash 0.1.43, battery charged, matrix
  steady): bridge "0.1.8 OK, 0 lines/s", 0 fixes, the damaged lines were 0x00 / 0xF8 / 0xFE / 0xE0 / 0xC0 bytes = a GPS
  at a LOWER speed read at 115200. The puck powers up at its own speed (likely 9600); 0.1.5's search had switched it to
  115200 and the PC kept it powered, so it looked like 115200. Also the port was gone 17:14:01-17:15:21 (first REC LOG:
  unplugged or a reset), present for the second.
  **gps_bridge 0.1.9:** reads whole lines and passes only checksum-correct NMEA to USB (garbage, half lines and UBX
  answers stay out; the status goes between lines); no good line for 3 s = tries 115200, 9600, 38400, 230400, 57600,
  4800, 1.2 s each, never blocking; found at another speed = switched to 115200 (VALSET + CFG-PRT) and set up. Status
  state OK / SEARCH (bytes, no good lines) / NOGPS; baud field = the port's speed now; LED / matrix follow GOOD lines.
  Track Dash 0.1.44 / Perf 0.1.6: `ext_gps.gpsSilent` = bridge state not OK (SEARCH too); Perf's nogps text "no usable
  data". Simulated on a PC (GPS at 9600: found in ~1.3 s, 20 good lines/s after); not yet on the R4.

- 0.1.45 (2026-12-06): **Settings > GPS diagnostics** (`gps_diag.js`, owner: car GPS and USB GPS side by side; Settings
  preferred over a hidden 10 s hold). Live page, read only: Status, Fix (2D / 3D, GGA quality, RMC mode), satellites used
  (per constellation, GSA) and in view (GSV, NMEA 4.10 signal groups counted once), signal C/N0 best / mean, P / H / V DOP,
  accuracy 1 sigma (GST), fix rate + epochs/s, NMEA lines/s (+ damaged for USB), speed (+ VTG), heading, altitude (+ geoid),
  lat / lon, GPS time, last fix age, sentences seen; bottom: metres apart, speed difference, how much later the car's NMEA
  reaches the app, road speed. Car = its receiver's NMEA (`gnss.carNmea`, needs "GPS test" on; else GPSData position only);
  USB = `ext.recent` (good lines of the last 2 s, new in ext_gps.js) + `ext.last`. The bridge sends only GGA + RMC, so
  USB in-view / signal / PDOP stay "--". Preview: `node tools/preview_gps_diag.js`. Tests: tests/test_gps_diag.js.
  **gps_bridge 0.1.10 + mdev-gps 0.1.1 (owner: more GPS data "only if zero impact on timing"):** the GPS also sends GSA +
  GST (~2/s) and GSV (1/s; off above 12 Hz). GPS link 230400 (2x the USB side: the 1 KB GSV burst fits in one 100 ms
  fix slot); RMC / GGA go to USB at once, extras + status wait in a 24-line queue and go out only in the gap before the
  next fix (12 ms guard; epoch phase = earliest RMC arrival; never between an RMC and its GGA); full queue = extra
  dropped, never a fix. PC simulation (blocking USB writes, serial GPS link): fix-line delay identical with / without
  extras at 10 and 25 Hz (mean 7.8, max 10 ms). `$PMDEV` gains uptime s, speed searches, setups, extras dropped (parsed
  by ext_gps, shown on the page + report). Helper file cap 256 KB -> 1 MB (emptied less often than before). The page
  takes the newest GSA / GSV / GST burst (`ext.recent` now 2.5 s). Not yet flashed. Perf 0.1.7 = the shared ext_gps only.
- **gps_bridge 0.1.11** (2026-12-06, owner's bench: the GPS silent - `NOGPS`, no byte at any speed, uptime counting, setups
  1 - on car USB, a lighter charger and 12 V into VIN; fine on a PC and any wall charger; suspected: R4 TX (5 V idle)
  feeding the GPS through its RX while its supply ramps slowly, so it never starts): no touching the GPS lines for 2 s
  after power-on, pin 1 a plain input (`pinMode(1, INPUT)`) unless the GPS is heard or a setup goes out (re-begin
  drives it), no setup before the GPS is heard, `$PMDEV` last field = TX driven. Also fixed: `lost` used the loop's
  start time, older than a lastGoodMs set during the loop -> unsigned wrap -> the GPS looked lost for an instant
  (0.1.10 could start a needless speed search). Simulated: timing unchanged, nothing sent before the GPS is heard.
  Not yet flashed; hardware alternative: 10 kOhm series resistor in TX -> GPS RX.
  0.1.11 on the bench: same; and with the GPS working on USB, switching the 12 V supply on stops it AT ONCE (so not a
  start-up ramp). **gps_bridge 0.1.12**: `$PMDEV` ends with A0 / A1 mV (owner has no voltmeter: jumper GPS 3.3 V -> A0,
  GPS TX -> A1; TX idles ~3300 mV while the GPS lives).
  **0.1.13**: A2 = the 5 V rail through 10 k / 2.2 k (owner's parts), read on AR_INTERNAL (1.5 V) = absolute; A0 / A1 scaled by it.
  **0.1.14**: 0.1.13's A2 maths overflowed 32 bits (~1175 for 5 V): pin mV first, then the divider.
  **Bench result (0.1.14, 2026-12-06):** PC USB: 5 V rail 4630 mV, GPS 3.3 V 3322, GPS TX idles ~3.0 V, OK. 12 V on:
  rail 4630 -> ~5030 (VIN regulator), GPS 3.3 V and TX idle UNCHANGED, yet NOGPS (no byte). = the GPS keeps running;
  the R4 (RA4M1, 5 V logic) stops reading its ~3.0 V highs once its rail is a full 5 V (input-high threshold is a
  fraction of VCC). Fits all: PC / chargers via USB (~4.6 V) work; car USB, lighter charger, 12 V VIN (~5 V) don't.
  Fix = level shifter GPS TX -> R4 RX (BSS138 module or 74AHCT125 at 5 V), not firmware.
  **Confirmed (2026-12-06):** 1N4148 (cathode at GPS TX) + 10 k pin 0 -> 5V: USB + 12 V = OK, 28 lines/s, rail 5057.
  The diode trick lifts the high to GPS TX + ~0.6 V (~4.1 V at pin 0), not 5 V; ~0.14 mA flows back into the GPS TX pin
  (A1 reads ~3.53 V, inside u-blox's VCC + 0.5 V). Fine for now; BSS138 module = cleaner for the car.
  Owner keeps the diode fix for the first track day. **GPS hat rev A** (`tools/gps_bridge/hat/`, owner's ask): Uno proto
  shield, Molex Micro-Fit 3.0 2x3 to the GPS unit (GND, 3V3, TX, RX, PPS, 5 V via JP1 default open), 74AHCT125 GPS TX ->
  D0 and PPS -> D2, LD1117V33 own 3.3 V, 1k/2k R4 TX -> GPS RX, A0 / A1 / A2 checks kept. `make_schematic.py` -> SVG.
  **PCB rev A** (`tools/gps_bridge/hat/pcb/`, owner asked for a board to order): 2 layers, Uno shield outline (header /
  hole positions from KiCad's Arduino_UNO_R3 footprint), J1 at the left edge between USB-C and barrel jack. Built with
  KiCad 7 pcbnew Python (`build_pcb.py`), routed by OUR grid router (`route_pcb.py`: A*, 0.2 mm grid, margin 0.48 mm;
  running a downloaded Freerouting jar was refused here), `make_outputs.py` = DRC (0 errors, 0 unconnected), Gerber zip,
  1:1 PDF, previews. KiCad 7 kicad-cli has no `pcb drc`: use pcbnew.WriteDRCReport. Not yet ordered.
  **Hat V2** (`tools/gps_bridge/hat_v2/`, owner: GPS module on the hat, passive antenna on an SMA; "make one for each",
  board house solders it, passive + active option): variants `max` (MAX-M10S) and `neo` (NEO-M9N), one `parts.py`
  (parts + nets) -> board, schematic, JLCPCB BOM / CPL. SMD top side; edge SMA at the left edge; 1.4 mm CPWG, 0.25 gap,
  via fence; active-antenna bias-T 27 nH + 10 R from VCC_RF behind solder jumper JP2 (open); AMS1117-3.3; 74AHCT125
  (TX -> D0, TIMEPULSE -> D2 + PPS LED); V_BCKP via 47 R + Schottky + optional 0.22 F supercap; A0-A2 checks kept.
  Facts from the u-blox manuals: RF_IN DC-blocked + 50 ohm inside both; NEO V_USB must go to GND; MAX V_IO = VCC, pin
  15 reserved open; defaults 9600 (MAX) / 38400 (NEO), both found by the sketch's speed search. DRC 0 errors / 0
  unconnected both. LCSC numbers only for parts we are sure of; module / SMA / AHCT125 / 27 nH blank. Not yet ordered.
- 0.1.46 (2026-12-06): small fix: GPS diagnostics shows no accuracy before a fix (the puck's GST sends 3 750 346 m
  placeholders then; owner's bridge 0.1.10 serial output: OK, 230400, 28 lines/s, 0 dropped, no fix yet indoors).

- 0.1.47 (2026-12-07; Perf: shared ext_gps.js only): **CAN log carries every USB GPS fix** (owner's outside test: 0x400
  matched the gps10 fixes exactly, but ~3 % were missing, one fix per 100 ms row, and 0x401 was road speed). Now with the
  USB GPS in use `FrameLogger.gpsFix()` (via `Recorder.gpsFix`) writes 0x403 / 0x400 / 0x401 for each fix at the fix's
  own time, 0x401 = GPS speed; the rows then add no GPS frames (car GPS path unchanged: one fix per row, road speed).
  **Logging cost:** gps10 and gnss CSVs wrote each row with its own writeSync; now batched, one write a second, rest at
  stop / exit. All formats together ~4 KB/s (~15 MB/h). Tests: test_canlog.js.

- 0.1.48 (2026-12-07, preview sent, waiting for the owner's ok; work branch only): **REC LOG under the Dash map, whole
  width** (owner) instead of a header tab (header = Dash / Laps / Tracks / Stats); STOP LOG solid red while recording, the
  REC m:ss badge stays in the header (`draw.logButtons`). **Save to USB = a Settings row** at the top (after Driver /
  Warnings, `main.js usbRow` via ctx.kitFirstRows): card with stick, free space, session logs, lap files; its Save button
  only while a stick is found (the kit's card can't grey a button), else the note says why. The HMI bar's BTN_USB stays
  for the software path. Previews: `node tools/preview_dash.js` (the kit preview's software path leaves page buttons out),
  `node tools/preview_settings.js` (Save to USB stand-in row).

- 0.1.49 (2026-12-07): **REC LOG button did nothing** (owner): the 2 s trail hold (`hold.js`) took every touch that began in
  the map box, the button's too. Now the hold area is `m.holdRect` = the box above the button (draw.dash); test in
  test_trackdash.js. **Screens gallery** in git: `node tools/screens.js` -> `docs/screens/<app>/*.png` + README index
  (every app, demo / made-up data; runs the other apps' previews meanwhile so the App Manager shows them live, with
  seeded made-up logs). Re-run after a visual change.

- **1.0.0 (2026-12-07): release** (owner: 0.1.49 works on the car). Track Dash and Performance both 1.0.0 (same code as
  0.1.49 / 0.1.8). Exhaust Flap 1.0.0 (was 0.1.6 in review): the header gets the mini logo at its right end beside the version, as the other
  apps (`brand.js`, `logo.js`, `logo_mini.js` = the same files, test_perf checks).
- 1.0.1 (2026-12-08, preview sent, waiting for the owner's ok): **Laps page track layout** (owner). The right box's button
  Layout <-> Best laps (same button, other text); in layout mode a "Colour: ..." drop-down below it: White (the track line),
  Speed, Total G (hypot of lateral / longitudinal), Lat G (size, left = right) - blue -> red scaled to that lap's own min /
  max - or Long G (braking red .. 0 grey .. accelerating green, each side to its own peak; owner kept Total G and asked for
  both separate), legend under the map. Path = `LapTimer.sample(lat, lon, kmh, g, gLat, gLong)` while a lap runs (USB GPS fixes, else the 10 Hz position; not with car
  no-fix), the session best's kept per track in laps.json `session.traces` (`traceOf(id)`) until Clear session; laps
  driven before 1.0.1 have no path (White only). Track = the one now, else the session's first. Hidden setting
  `lapColour`. Preview `node tools/preview_laps.js` (layout-*.png, a made-up Estoril lap).
- 1.0.2 (2026-12-08): **track layout zoom** (`zoom.js` MapZoom; owner took the suggestion). The car gives apps ONE finger
  (kit ctx.onTouch phase / x / y), so no pinch: double tap = 2x centred on the spot, again 4x, again whole map; + / - / Fit
  at the box's right edge (1x .. 8x); a drag moves the map while zoomed (any point can reach the centre, never off the box).
  main.js routes ctx.onTouch to the Dash hold or the zoom (`zoomRect` / `zoomSkip` = button rects left to the kit; off while
  the colour menu, a lap popup or a warning shows). Lines cut to the box by `clipPolyline` (the software path ignores
  cv.clip); buttons over the map get a backing in the panel's colour. Zoom resets on Layout / another track, kept over a
  colour change. Not on the Dash map (glance while driving; it has the 2 s hold).
- 1.0.3 (2026-12-08): the solid backing behind the layout's Best laps button cut the panel's white header line (owner);
  now it starts below it (y + 5).
- 1.0.4 (2026-12-08, merged): **overlay CSV for video tools** (`overlay_csv.js`; button renamed from Export video, owner: misleading; owner: export for video
  tools from the Laps page). A row per position while a timed track is detected (USB GPS fixes at their UTC time, else the
  10 Hz position on the head unit's clock; not in the demo) to `data/overlay/overlay_<lap session id>.csv` (Clear session = new
  file): utc ms + ISO, lat / lon, speed, run, lap (0 = out / in lap), "lap start" 1 on each lap's first row, lap time,
  G lat / long / total, throttle, brake % + on, steering, rpm, gear, temps, IAT, boost, gps src, driver, track; headers with
  the unit in brackets. Batched 1/s, ~4 MB / h of track time. Laps page bottom: **Export overlay** (grey until a file exists)
  beside Clear session -> `<VIN>_logs/Track Dash/overlay/`. Not in Save to USB / App Manager. **Checked against Telemetry
  Overlay's manual, Custom CSV** (owner, 2026-12-08): commas; headers "name (unit)"; `utc (ms)` + `date`
  (YYYY-MM-DDTHH:mm:ss.sssZ); its groups `lat (deg)` / `lon (deg)` / `alt (m)` (USB GPS altitude, else empty) and
  `accel x (m/s²)` (long) / `accel y (m/s²)` (lat) from the car's G (no z: the car has none); text columns `(text)`
  (gear, gps, driver, track) with commas / quotes turned into spaces (no CSV quoting); °C. Open: the manual does not say how
  empty cells are read, nor whether the accelerometer gauge needs z. Extra columns need its "Read extra streams" setting
  (shown with a _ prefix). RaceRender not checked.
  **Lap prediction** (owner): Settings "Lap prediction on the Dash" (default on) and "Predict against" = Track best (any
  driver) / Best of the selected driver (Settings > Driver; none yet = no prediction). Every lap keeps its path in time
  (a point / 4 m); the fastest with a path = `laps.json refs[track].all`, each driver's = `refs[track].drivers[name]`, kept for
  good (Clear session too), same usb-over-car rule as the bests; laps before 1.0.4 have no path. Running lap: each position
  matched to the reference's nearest segment (near the last match, else anywhere; > 40 m off = none) -> delta = now - ref time
  there, predicted = ref lap + delta; ref chosen at each lap's start. Dash strip: LAP | PREDICTED | VS TRACK BEST / VS
  <DRIVER> delta (green ahead, red behind); without a prediction the old LAP | BEST. Previews `node tools/preview_dash.js`
  (dash-predict-*), test_laps.js / test_overlay_csv.js.
  **No upper lap limit** (owner: cool-down laps): the 0.1.39 rule "no crossing for 5 min = lap dropped" also dropped every
  lap longer than 5 min (all of the Nordschleife). Now a lap is dropped only when the car stands still 2 min within 15 m
  (pits, parked: `STOP_MS` / `STOP_M`) or after 60 min (`LAP_MAX_MS`); slow laps are timed and kept.
  **Standing still 2 min also ends the run** (owner: no manual reset between outings): the next crossing starts a new run
  (run 2, 3 ... in the same session; laps count from 1 again), as leaving the track and coming back. Session unchanged
  (only Clear session).
- 1.0.5 (2026-12-08; Manager 1.0.1 (was 0.1.7; owner: moved to 1.0.1), waiting for the owner's ok): **App Manager covers the overlay CSVs** (owner): Track Dash's
  agent lists `data/overlay/*.csv` as kind `overlay` / "Overlay" (copy -> `<VIN>_logs/Track Dash/overlay/`, the same
  folder as Export overlay; not busy: appended once a second); the manager's Kinds grid gets an Overlay chip (6 chips, 3
  rows), on by default. An overlay file deleted while being written is started again (header first) at the next write.
  **Laps page list** (owner): the list scrolls (since 1.0.1: drag on the page / controller, bar on the right; checked);
  **Track column always** (a session can hold old laps from another track); **filters** Driver / Run / Track in the list's
  title row (`draw.lapFilterOptions` / `lapMatches`, drop-down each, combine AND, red when set, "x of y laps" beside them,
  "No laps match the filter"); kept in memory, back to All on Clear session, the list to its top on a change. Diffs stay
  against each track's session best. Previews `node tools/preview_laps.js` (laps-two-tracks / scrolled / filter-menu /
  filtered).
  **Right box follows the selected lap** (owner: the old "Best laps" box mixed several tracks). A tap on a list row selects
  it (red outline; none tapped / filtered out = the newest shown). Lap info: track, run / lap / driver / date, THIS LAP
  (green = session best, else + to it), SESSION BEST, BEST EVER (date, driver), SESSION LAPS, LAP TOP SPEED, SESSION TOP
  SPEED, all for that lap's track (`draw.lapStats`). Layout = that lap's own path: every lap now writes
  `data/laps/traces/<session>_<run>_<lap>.json` (~40 KB; memory in the demo), `LapTimer.lapTrace(run, lap)`; laps before
  1.0.5 only have the session best's path. Gone with Clear session. Preview laps-selected-estoril.png.
  **Session buttons under the list** (owner: Clear session clears every track's laps, Export overlay exports them all):
  "N laps, M runs since", Export overlay, Clear session in a strip at the bottom of the left box (`draw.sessionFoot`,
  one list row less); the right box is all lap info / layout.
- 1.0.6 (2026-12-09, preview sent, waiting for the owner's ok): **track records under the Tracks page's map** (owner):
  for the track shown, over all sessions: BEST LAP and TOP SPEED, each with date, driver and weather (`draw.trackRecords`).
  laps.json gains `top[track]` = { kmh, date, driver, ambient } (highest lap top speed, kept for good; filled from the
  session's laps on the first load) and `ambient` on the best / each lap. **Weather, both routes (owner chose "Both"):**
  (1) the car's outside air = **OBD 01 46** (SAE J1979 ambient air, A - 40) to the DME 0x12 in `engine_reads.js` every 30 s
  (read, through the gate, only with "Engine unit reads"; whether the S58 answers PID 46 is NOT confirmed yet: Diagnostics
  tile "Outside air"); (2) **Open-Meteo** (`weather.js`, no key): the record's hour at the track's detect point (2
  decimals), forecast API for the last 90 days, archive API before; asked ONLY when a lap ends (a record may have been
  saved) and once after the app starts (owner: few requests; weather hardly changes in a session): one answer per track +
  hour reused for every record (`wxSeen`), 5 s between requests, a failure retried after 15 min, 3 tries (`WX_TRIES`,
  `wxMissing` / `setWx`), no polling; Settings "Weather from the internet" (default on). Whether apps on the unit
  can reach the internet is NOT known yet: Diagnostics tile "Weather" (ok / offline / no data) + report section. Only the
  track position and date go out. The middle box's "Best lap" line is gone (it is under the map now). Preview
  `node tools/preview_tracks.js`. Tests: test_weather.js, test_laps.js, test_trackdash.js.
- 1.0.7 (2026-12-09): **session header values** (owner: weather is a header value, not a row value). `session_info.js`:
  `logs/info_<time>.csv` beside each REC LOG session, two columns key,value: app, version, started, ended, duration_s,
  rows, log_format, driver(s), track(s), gps sources, demo; with Settings > Log values > "Weather in the session info file"
  (`logWeather`, default on): outside_c start / end / min / max (car, OBD 01 46) and wx_start_* / wx_end_* (text, air,
  rh, rain, wind, cloud, WMO code) + wx_hours_utc (one line per hour). Approximate location (owner): lat / lon_start_approx
  and _end_approx = the first / last GPS fix rounded to 2 decimals (~1 km). No VIN. Written at REC LOG, every 60 s
  and at STOP LOG (tmp + rename); busy while recording (Save USB / App Manager skip it), copied with the session.
  Internet weather where the car is (GPS fix, else the track's detect point), asked at REC LOG and again only when the
  hour or the 0.1 deg area changes (`wxRecTick`, shares weather.js and `wxSeen`; 15 min after a failure). The session
  CSV has NO weather columns (a short-lived 1.0.7 draft had them).
- 1.0.8 (2026-12-09): REC LOG only on the Dash map (owner): the Tracks page's map inherited `m.logBtns` and drew it
  too; `draw.tracks` now passes `logBtns: null` (test_trackdash.js).
- 1.0.9 (2026-12-09): Tracks page map = the track line only (owner): no car dot, no GPS status ("no fix" / Hz /
  sats / GPS messages; `clean: true` in drawMap). The middle box's "GPS: ..." line stays. Recording a new circuit / stage
  still shows the car's dot.
- 1.0.10 (2026-12-09): the Dash's brake bar no longer says "on/off + decel" (owner); "no data" / "est. from decel"
  (no DSC flag) stay.
- 1.0.11 (2026-12-12): **3D track view** on the Laps page layout (owner: "track design in 3D using the GPS elevation";
  chose Laps page + both sources). `elev.js`: a height every ~10 m (bins) along the track's saved line; sources (1) gps =
  each lap's USB GPS altitude (lap trace point [6], new; car GPS gives none) put on the line (<= 30 m off), per-bin mean,
  shifted to the profile by the median difference, blended (weight <= 10 laps), bins 15 m off dropped, lap < 60 % covered
  dropped; added at each lap end with a path; (2) dem = Open-Meteo `/v1/elevation` (Copernicus 90 m, no key), up to 400
  points / 100 per request, asked only while the 3D view shows a track with no heights and Settings `weatherNet` (label
  now "Weather and track heights from the internet") is on; 3 tries, 15 min apart. GPS wins once a lap is in; stored in
  `data/elev.json` (a changed line point count resets that track). Demo / previews: `demoHills` (made up, labelled so).
  `view3d.js`: our own projection (yaw + pitch, heights stretched x1-x10 to ~12 % of the track's size), ground shadow,
  wall pieces + ribbon drawn back to front (<= 260 pieces), start / finish post; colours = height ramp (White) or the lap's
  Speed / G per bin. `Orbit`: one-finger drag turns / tilts (8-85 deg), double tap resets; main.js routes the layout
  touches to it in 3D (zoom off). Button 2D / 3D left of Lap info. Track without a saved line: "No 3D view". Diagnostics
  report line "track heights (3D)". Tests: tests/test_elev.js. Previews: preview_laps.js layout-3d-*.png.
- 1.0.12 (2026-12-12): **2D / 3D on the Tracks page** (owner: "both"): the saved track's map (`trackMap3d`, heights via
  `m.elevOf` = the same elev.js profile / terrain request as the Laps page) and a New circuit / stage drawing (`drawMake`):
  maker.js keeps `alt` beside each point (USB GPS altitude, `feed(ll, hdg, now, alt)`; null = car GPS / old draft), drawn
  smoothed (+-8 points); on Save the drive's heights seed the new track's GPS profile (`elev.addLap`). One button
  (`btn3d`, top right of the map box, `act.track3d`) for both; own `trkOrbit` (drag turns / tilts, double tap resets),
  routed only on the Tracks page (`trkRect` / `trkSkip`). Shared `box3d` (height colours, legend, source, hint).
  Previews: preview_tracks.js tracks-3d / tracks-stage-drawing-2d / -3d. Tests: test_elev.js.
- 1.0.13 (2026-12-12): **Dash map 2D / 3D** (owner: "and the track dash main page?"): button at the map box's top right
  (the GPS Hz / sats text moves left of it), only on a saved track's line (the live trail stays 2D). 3D = a FIXED view
  (YAW0 / PITCH0, no drag: a glance while driving; the 2 s trail hold only exists without a line), height colours, the car's
  dot on the ribbon at its bin (`view3d.render` `dot`), lap strip and REC LOG as in 2D. Kept in hidden setting `dash3d`.
  main.js `elevOf(tr)` now shared by all pages (`dotBin`). Preview dash-3d / dash-3d-predict. Test: test_elev.js.
- 1.0.14 (2026-12-12): **Analysis tab** (owner: a lap analysis "directly load laps from the track dash app and display
  graphs for each logged channel ... compare with other lap"; owner chose a tab in Track Dash over a separate app: apps
  run as different uids and cannot read each other's data). Header = Dash / Laps / **Analysis** / Tracks / Stats
  (P_ANALYSIS = 2). Lap paths gain point [7] = ms since the lap's start (the feed's clock: USB fix UTC, else the head
  unit's) and [8..16] = throttle, brake % (brake() est.), steering, rpm, gear (number), boost, IAT, oil, coolant
  (`sample(..., alt, ts, ch)`); laps.json's session-best copy keeps only [0..6]. The track best / each driver's best
  keep their WHOLE path for good in `data/laps/refs/<track>_<date>_<run>_<lap>.json` (`ref.trace`, `refsOf(id)`,
  `refTrace(name)`; a replaced one is deleted when no ref uses it; Clear session keeps them). `analysis.js`: x axis =
  lap A's own distance, lap B's positions put on A's path (nearest piece near the last match, > 40 m off = none; B's
  first point only on A's first stretch), both resampled every 2 m; delta = tA - tB (green below 0 = A ahead); sectors
  = thirds of A's distance (no surveyed sector lines; they add up to the lap times); laps before 1.0.14 = time from
  distance / speed scaled to the lap time ("Times worked out from speed"). Page (`draw.analysis`): left = A / B pickers,
  mini map with both dots, values at the line, sectors; right = up to 4 stacked graphs (Graphs picker, hidden setting
  `anaGraphs`, default speed, delta, throttle, brake; a 5th replaces the oldest), + / - / Fit; `Cursor`: drag = the line
  (at the edge it pans when zoomed), double tap 2x there (8x then whole lap). Lap B default: session best on A's track,
  else the best ever when faster, else the next fastest. Laps page Lap info: **Analyse** button. Preview
  `node tools/preview_analysis.js` (two made-up Estoril laps). Tests: tests/test_analysis.js.
- 1.0.15 (2026-12-12): **own sector splits + touchable mini map** (owner: "how are sectors defined? free to change?" /
  "the map, how to move the cursor"). Splits = points on the track saved in the track (`sectors: [[lat, lon]]`,
  `TrackStore.setSectors`; a built-in gets the user's copy). Analysis title row: **Split here** (adds a split at the line,
  on lap A's path; refused within 20 m of the lap's ends or another split; max 9 = 10 sectors) and **Remove split** (the
  split nearest the line; none left = thirds). `analysis.splitsOn`: each split put on lap A's path (nearest point, > 40 m
  = missed, e.g. another layout), ordered along the lap. Sector table header SECTOR (own) / THIRDS (default), rows shrink
  past 3 sectors and the value rows above give way; splits drawn violet (`SPLIT_COL`) in the graphs and map. Mini map:
  tap / drag = the line at the nearest point of lap A's path (`nearestStep`: near the last point first, +-300 m, so a
  track passing close to itself keeps the dragged stretch; else anywhere, <= 40 px); zoomed, the shown part follows
  (`Cursor.touch(..., map)`, main.js `anaMap`). Changing splits keeps the line / zoom (cache `base`). Preview
  analysis-splits.png. Tests: test_analysis.js (12).

- 1.0.16 (2026-12-12, preview sent, waiting for the owner's ok): **sector splits on the maps** (owner: "show them as a line
  with different color on the 2d and 3d layout"): the track's own splits (`track.sectors`, set on the Analysis page) as
  violet (`SPLIT_COL`) lines across the line on the Tracks page map (2D in its cached layer, `m.splits`; 3D) and the Laps
  page layout (2D, clipped with the zoom; 3D). `draw.splitSegs` (nearest line point, <= 40 m, across the line's direction);
  3D: `view3d.render` `splits` (bins, main.js `splitBins` = each located on its own) = like the start / finish: a straight post from the track line (ribbon, at its own height) up 16 px (`SPLIT_POST`) to a violet dot (owner).
  Not on the Dash map (since 1.0.17 it is). Tracks page middle box: "N sector splits (violet; set on Analysis)". **Analysis graphs: no limit**
  (owner: "channels limited or can be added? ... scroll ... not break the cursor or zoom"): `MAX_GRAPHS` gone,
  `VISIBLE` = 4 on screen at the height of 4, more scroll a graph at a time by the kit's page scroll (`cv.scroll` +
  ctx.onScroll `anaScroll` px: a drag on the graph names / scroll bar / left panel, or the controller); a drag over the
  graphs is still the line (ctx.onTouch takes it first), graphRect unchanged; "1-4 of 8" beside the title; an added graph
  scrolls into view; the value rows list the graphs in view first. New channels: Total G (path [3]), Yaw rate ([18], d.yaw,
  + = left) and Gearbox oil ([17], d.gearbox) - [17] / [18] only in laps driven on 1.0.16. Previews preview_analysis.js
  (analysis-scroll-*), preview_tracks.js (tracks-splits-*), preview_laps.js (layout-splits-*). Tests: test_analysis.js (14).

- 1.0.17 (2026-12-12, preview sent): **sector splits on the Dash map too** (owner): 2D lines across the track (drawMap draws
  `track.sectors` wherever it shows a saved line: Dash + Tracks page, the `m.splits` flag is gone) and 3D posts with a dot
  (the Dash's fixed 3D view, `E.splitBins` from main.js elevOf). Previews preview_dash.js dash-splits / dash-3d-splits.

- 1.0.18 (2026-12-12, preview sent): **3D start / finish from the track line** (owner: "must start from the line when 3d"):
  `view3d.render` sf = a post from the ribbon at its height up `SF_POST` 22 px to its dot (was from the ground), as the
  splits. (The demo circuit's 2D gate was checked: on the line, square to it.) **Laps page Sectors view** (owner): a button
  beside "Lap session" switches Lap times <-> Sectors (`lapSecView`, `act.lapSectors`). Sectors view: RUN, LAP, TIME, then
  S1..Sn (up to 10): each sector's time and + to the fastest of that sector on that track in the session, the fastest in
  purple (`PURPLE` #c45cff, "FASTEST"); foot "Best sectors together: x" (the fastest sectors added up, the selected lap's
  track; "thirds" when it has no own splits). Sector times = main.js `lapSectors` = `analysis.prepare` on the lap's own path
  with its track's splits (else thirds), the same as the Analysis page; 6 laps worked out per frame ("..." until then),
  cached by session / lap / splits; a lap without a path = "No path recorded". Fastest compared only between laps with the
  same splits (`draw.sectorTable` key track + count + own / thirds). Filters / scroll / row select work as in the lap
  times. Previews preview_laps.js laps-sectors(-own). Tests: test_analysis.js (16).

- 1.0.19 (2026-12-12): **real heights for the built-in tracks** (owner: "from internet google maps or similar ... the most
  real and accurate"). Google's Elevation API needs a paid key and its terms forbid storing results: not used. Instead
  `tools/track_heights.py` (Python + rasterio, `pip install rasterio`; downloads cached in `.dem_cache/`, gitignored) reads
  each line point's ground height from the best OPEN model per country, bilinear, light smoothing (+-2 points for 1 / 5 m
  models): Spain (Jerez, Jarama) **IGN MDT05** 5 m LiDAR ground model (WCS servicios.idee.es, Elevacion4258_5);
  Rheinland-Pfalz (Nordschleife) **LVermGeo DGM1** 1 m LiDAR ground model (21 GeoTIFF 1 km tiles, EPSG:25832, listed in
  the state's meta4 files for Landkreis 07131 / 07233); Portugal **DGT LiDAR 2024 MDT 2 m** ground model (CC BY 4.0;
  downloads need a DGT account, cdd.dgterritorio.gov.pt collection MDT-2m: the owner downloads the tiles, the script reads
  them from `--dgt DIR` (default .dem_cache/dgt), `--dgt-list` = the tiles a track needs (public STAC search
  /dgt-be/v1/search); 500 x 500 px, EPSG:3763, nodata -999). Both Portuguese tracks use it: Portimao (tiles 155030 / 155031 /
  156030 / 156031; DGT - Copernicus median +0.6 m), Estoril (090199 / 090200; median +0.8 m, 24.5 m relief). Without DGT
  tiles the script falls back to Copernicus GLO-30 30 m SURFACE model (AWS COG).
  Output `apps/mdev_trackdash/track_heights.js` (generated, ~46 KB, keyed by id + line point count, licences in its
  header). elev.js `surveyOf(track)` (same id + point count, the user's copy too) -> profile src 'survey' (label = the
  source), WINS over GPS laps and terrain requests (no Open-Meteo request for them); other / own tracks unchanged.
  Checks: Nordschleife 332-627 m (295 m relief; published ~300 m), steepest 50 m 15.8 % (published max ~17 %); Estoril
  24.5 m, Portimao 28 m, Jerez 19 m, Jarama 28 m; no spikes (test_elev.js). Previews tracks-3d(-nordschleife / -jarama).

## Performance (`apps/mdev_perf`, 0.1.0, 2026-12-02)
- Owner: a performance app "inspired in dragy" (the idea only; IterioDev Draggy is PolyForm: nothing copied). Ranges
  0-100, 100-200, 200-250, 200-300, 250-300 km/h (`perf.js RANGES`); graph speed / time with run time, distance,
  height, slope; History tab kept until Clear history; downloadable like the logs, with the driver (Settings Driver
  choice; the VIN folder).
- `perf.js` PerfMeter: standing start armed after 1 s < 1 km/h, t0 = least-squares line through the 2-25 km/h samples
  back to 0 (the last stopped sample is not the start: tests/test_perf.js checks 0.01 s wherever the start falls
  between samples); rolling start = +5 km/h within 2 s; run ends 5 km/h under the peak, 3 s with no new peak, a gap
  > 1.5 s, a speed-source change (dropped) or 120 s; run time / distance up to where it first came within 1 km/h of
  its top speed. Ranges by interpolated crossings; distance = trapezoid; height / slope from altitude interpolated
  between its samples (the car's comes at 1 Hz). Rollout 1 ft optional.
- Speed: USB GPS (ext_gps.js, same file as Track Dash's; RMC speed + GGA alt, UTC fix times) while it has a fix, else
  Vehicle2 statusCarSpeed2 (x 1/64, poller.js, same file) polled while the screen shows or a run goes; altitude /
  satellites from SatellitePositioning.updatePosition NMEA GGA. Demo (demo.js, a made-up car) after 5 s without speed;
  demo runs never go in the history. No TASU, read only.
- History `data/perf.json`; CSVs `data/runs/runs.csv` + `run_<id>.csv` -> Save USB `<VIN>_logs/Performance/runs/`,
  App Manager kind "Runs" (Manager 0.1.5: kind chips 40 px / 46 apart; Apps page one row, a column per app).
- Shared files: agent / usb / debug / vin (test_agent), ext_gps / splash / names / menus / brand / logo (test_perf).
- 0.1.1 (2026-12-02): **valid / invalid run by slope** (owner): Settings > Runs "Valid run: slope at least" (%, default
  -1, steps -0.5 .. -5). A range (its own slope) or a run (whole slope) steeper downhill than that is INVALID: red, never a
  best; no altitude = slope unknown = counts as valid ("SLOPE NOT CHECKED"). Checked when drawn, so a new limit applies to
  the whole history; runs.csv gets `<range>_valid`, `valid`, `slope_limit_pct` and is rewritten when the limit changes.
  Settings got a "Runs" group (slope limit, rollout, speed source) and labels that say what each does.
- 0.1.2 (2026-12-02): **USB GPS only** (owner: "if usb gps is not present, disable the app until it is detected").
  Detected = the helper's state `ok` or `nofix` (the GPS sends NMEA). Else locked: popup "USB GPS NOT DETECTED" with the
  reason (nohelper / noport / nodata), closed by its Close (GPU) or any tab / HMI button; then the pages are grayed
  ("WAITING FOR THE USB GPS"), header badge NO USB GPS, History taps / scroll / Clear off, Save USB still works, the
  helper's file read 1/s only. Unlocks by itself; a later loss shows the popup again. The car-speed fallback, the
  Vehicle2 / SatellitePositioning signals, `poller.js`, `carKmh` / `gga` and the Speed source setting are gone.
  Demo only by the hidden setting `demo` (the kit preview turns it on; `--set demo=off` previews the lock).
- 0.1.3 (2026-12-02; Track Dash 0.1.41): **splash** as Track Dash (owner): `splash.js` is now the same file in both apps
  (test_perf), `new Splash(ms, name)` with the name under the logo ('TRACK DASH' / 'PERFORMANCE'); same setting
  `splashS` (Splash screen at start, s, 0 = off, default 4; test checks it matches). The no-GPS popup comes after it.
- 0.1.4 (2026-12-03): **driver names as Track Dash** (owner): Settings > Driver at the top (menus.js + names.js, same files
  as Track Dash's): who drives (`driverName`, was `driver`) + Driver 1-3 names with the on-screen keyboard (keys off over
  3 km/h); the name goes with each run. **Tricolour only on the first box** of the Run page (`draw.plain`, as Track Dash).
- 0.1.8 (2026-12-07): **run summary + range detail** (owner: see the 100-200 time straight away). A tap on a History run =
  its **summary**: every range it timed with time / distance / slope (green = history best, red = invalid by slope) |
  **drag distances** it covered (`perf.js DRAG`: 60 ft, 330 ft, 1/8 mile, 1000 ft, 1/4 mile, 1/2 mile, 1 km, 1 mile) with
  time and speed there, standing starts only, from the end of the 1 ft rollout when used (`dragTimes`). **Graph** switches
  that right box to the whole run's speed / time graph (button then reads **Distances**, back to the table; owner); the
  Run page now always shows the newest run (History no longer sends a run there). A tap on a range = its **detail**: 10 km/h blocks of that range only (owner: no
  block outside a timed range), BLOCK = the block's time, ABSOLUTE = from the range's start (its end anchored to the
  stored range time: the trace keeps speed to 0.1 km/h), a bar per block; right: speed / time of that range only
  (`draw.rangeGraph`, y = v0-5 .. v1+5, a dot per block). Back: range -> summary -> list. All from the stored trace, so
  old runs too. **Slope is checked per range** (as since 0.1.1): a 0-300 run steep only in 100-200 has 100-200 invalid
  (red, never a best) and the others valid. **Run status** (owner, `perf.js runStatus`) from its ranges: VALID (green) all
  valid, PARTIAL (yellow, "PARTIAL: 4 OF 5 VALID") some, INVALID (red) none, SLOPE NOT CHECKED (no altitude). Used on the
  Run page tag, History SLOPE colour, the summary, the run-saved toast and runs.csv (`valid` = 1 only when all valid / not
  checked, new `status` column); the whole run's own slope no longer decides. The range page shows only the range's own. Preview `node tools/preview_perf.js` (perf-2b..2h). Tests: test_perf.js.
- 1.0.1 (2026-12-08): the run header no longer starts with "Standing start" / "Rolling start" (owner: read as the page's
  title; "1 ft rollout" moved to the line's end). **Range Compare** (owner): on a range's detail, Compare (next to Back)
  lists the other History runs that timed that range (`draw.compareList`: fastest first, time, vs this, slope; scrolls);
  a tap puts that run on the graph in amber (its own range start at 0) and its BLOCK / ABSOLUTE times beside this run's
  in amber, legend (yellow) with its time, the difference, its distance, slope and VALID / INVALID; the button reads Reset (picking or compared), which goes back to
  this run alone. Back / another range also resets. **Blue** (owner): a block where the compared run is faster than this one (by >= 5 ms, `draw.fasterBlock`) has its BLOCK
  time and bar in blue (`FASTER` #3d9bff) and its piece of the compared line in the graph blue too; ABSOLUTE blue where the compared run is ahead at that speed (its time from the range's start
  lower by >= 5 ms); legend "compared run faster". Preview perf-2e2 / perf-2e3; test in test_perf.js.
- 1.0.2 (2026-12-08): **rolling start only near a range** (owner: the run and graph started at any steady speed, far from
  any range). Rule: a rolling run starts 10 km/h under a range's low value (`ROLL_LEAD_KMH`; 90 for 100-x, 190 for 200-x,
  240 for 250-300) with that value still ahead, at the interpolated crossing (`perf.js rollStart`); already above it (e.g.
  steady at 95) = from the 2 s window's low. Higher ranges come with the same run. An acceleration from 60 starts at 90;
  one that never reaches 90 is no run. Standing starts unchanged.
- 1.0.3 (2026-12-08): the **range detail header** no longer shows the whole run's peak / run time / distance / slope (owner:
  not relevant there, the range's own line has them): GPS Hz + sats and **max accel x.xx g** over that range
  (`perf.js maxAccelG`: GPS speed slope over +-2 samples, only points inside the range). Run summary header unchanged.
- 1.0.4 (2026-12-08): **Save to USB = a Settings row** (owner: same as Track Dash 0.1.48): the header tab is gone (Run /
  History / Settings); row at the top after Driver, card with stick, free space, runs, run files; Save button only while a
  stick is found, else the note says why; the last copy message in the note. HMI BTN_USB kept for the software path.

## App Manager (`apps/mdev_manager`, 0.1.0) + `agent.js` in every app (2026-12-01)
- Owner wanted: per app running?, Stop, memory / CPU, logs list / read / copy to USB / delete; header = how many of OUR
  apps. Decisions: **Stop = go idle, NEVER a process kill** (an unexpected exit makes CorruptAppsHandler wipe the
  app's data, a 2nd uninstalls it: kit mgu.js #39); **only this repo's apps**; **logs only** (app log `<id>.log*`,
  `debug/*.log`, Track Dash sessions `logs/*.csv`) are listed / read / copied / deleted - never settings.json /
  tracks.json; a file being written (`busy`) is neither copied nor deleted.
- How (apps run as different uids; like the kit's panic.js): each app writes ONLY `/dev/shm/mdev-apps/<id>.json`
  (status every 2 s: pid, mem rss/heap, cpu % via process.cpuUsage, logs listed every 10 s, `done` answers, `view`);
  the manager writes `manager.json` (numbered requests, last 20; requests present at an app's start are not
  replayed). Read = the newest 64 KB of a listed log by name to `<id>.view.txt`. Copy = usb.js `saveFiles` to
  `<VIN>_logs/<title>/<kind>/` (mdev-usb root helper; M2_logs before 0.1.32). Folder made 1777.
- `agent.js`, `usb.js`, `debug.js` are the SAME FILE in every app (tests/test_agent.js). New app: `new Agent(ctx, {
  usb, logs: [extra kinds], onStop, onResume })`, gate its work on `agent.stopped`, draw `agent.banner(cv, t, y)`.
- Track Dash 0.1.27 stop: recording saved, SOME/IP + UDS polling off, alerts off. Flap 0.1.1 stop: flap handed back
  (OEM), no sends / reads. Cost measured in previews: each app 0.1-0.6 % CPU total.
- Manager UI (`ui.js`): Apps (cards: state, mem, CPU + last minute, logs, Stop/Resume), Logs (apps x kinds with files,
  files of a row: tap = tick, READ pill = Read; Copy to USB / Delete (pressed twice) act on the TICKED files, else whole
  kinds - 0.1.1, owner: copy chosen files; request `files: [{ id, cat, name }]`, each app its own, by listed name), Read (wrapped, newest at the bottom, Older/Newer).
  Preview: `MDEV_APPS_DIR=<dir> node tools/preview_manager.js` with the app previews running on the same dir.

## Logging switch (every app): Settings > Logging = Normal / Debug / Off — `apps/*/debug.js`
- Same file in each app (test_debug.js checks they match). Debug = raw values 1 Hz + stats 5 s + events,
  `data/debug/`, 2 MB x 5 files, auto-off after 2 h (counted across restarts via `data/debug/.since`).
- Off = no files at all: deletes app + debug logs, sets `MGU_FILE_LOG=off`, which a local kit
  patch (`tools/sync_kit.py` PATCHES, re-applied on every sync) honours in `mgu.js` fileLog. Session CSVs kept.
- New apps: create `new Debug(ctx)` first in start(), feed `dbg.raw()` from every signal handler,
  `dbg.stats()`, `dbg.settingsRow()` (QR export), add the `logging` setting to app.json.
- No logging, no USB, no settings sprawl. Clean app.json / manifest.json / permissions.json.
Once this runs on-car, layer: (1) the track-day thermal layout + peak-hold, (2) dataDir CSV logger,
(3) parked USB copy via root helper.
