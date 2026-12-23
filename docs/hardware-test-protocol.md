# Phase 1 manual hardware and browser test protocol

Purpose: collect evidence for R-003, R-028, R-029, R-037 and the gates in
`validation-log.md`. Automated tests use fakes; only this protocol can verify
real devices. Record every run as a row in `validation-log.md`, and paste the
"Copy diagnostics report" JSON into `docs/evidence/<date>-<device>-<browser>.json`.

## Setup
1. `make build && npm run preview -w apps/web` (or `make dev`), open the URL.
2. Note OS, kernel/driver, browser + version, wheel/pedal model and firmware,
   wheel mode (PC / compat), USB hub vs direct.
3. Fanatec: record exact base model (CSL DD vs ClubSport DD+) from the base's
   label or Fanatec app, and pedal model.

## T1 Device discovery and axis layout (per browser: Chrome, Firefox; Safari if macOS)
1. Connect device(s), press a button (browsers expose gamepads only after input).
2. Devices panel: record device name/index, axes count, buttons count.
3. For brake, throttle, steering: use "Detect", move only that control.
   Record axis/button index, raw value at rest and at full travel, inversion.
4. Pedals on a separate USB device from the wheel: confirm both appear and
   can be mapped independently.

## T2 Resolution, rate, noise
1. Leave controls at rest 30 s: record raw jitter (min/max) per axis.
2. Move each control slowly full range: note visible step size (resolution).
3. Record measured device Hz and poll interval p50/p95/max.

## T3 Calibration is optional
1. Without calibration: confirm B/T read 0% at rest and ~100% at full travel,
   or record what they read instead (do not "fix" in code without evidence).
2. With calibration (range capture, center, deadzone): record improvement.

## T4 Disconnect / reconnect (R-029)
1. Unplug the mapped device mid-stream: channel must show n/a and a loss event.
2. Plug a different controller: it must NOT take over the mapping.
3. Replug the original: mapping restores.

## T5 Background behavior (validation gate)
For each: visible + focused, visible + unfocused (click another window),
hidden tab, minimized window, full-screen game in front, laptop on battery saver.
Record poll interval stats, gap count, whether values keep updating, and
whether the tone keeps tracking input. Do not assume any of these work.

## T6 Audio
1. "Enable audio", test tone, select brake: pitch tracks pedal.
2. Record control-update latency p50/p95 from the panel.
3. Acoustic end-to-end latency (optional): record pedal + headphone/speaker
   audio with a phone at 240 fps or a mic next to the pedal; measure onset gap.
4. Note any glitches, clicks, or suspended audio after tab switches.

## T7 Capabilities
Record SpeechRecognition presence (and whether it is on-device), secure
context, AudioContext base/output latency.

## T8 GT7 collector over WebSocket (mock now, real in Phase 5)
1. `node tests/mock-collector/server.mjs --origin <app origin>`; connect from
   the app on http://localhost and from the HTTPS preview/prod origin.
2. Repeat against the LAN IP (`--host 0.0.0.0`) from another device.
3. Record: connection allowed/blocked, any Local Network Access prompt,
   mixed-content errors, per browser.

## T9 Phone app (R-044..R-050), on a physical Android phone
Record phone model, Android version, Android System WebView version (Android settings, Apps), PC browser and router. Any
failure: note the exact text on both screens.
1. Install from `/pair`: scan the PC's code with the phone's camera, download, install. Then
   `apksigner verify --print-certs` on the same file shows the committed fingerprint.
2. Pair: scan inside the app, off a real monitor. The numbers match; Allow; the app shows Connected.
   Also once with Don't allow, and once with a code older than 2 minutes.
3. Remote during a real session: Start, Pause, Resume, Skip, Stop. Start is refused while the PC tab is
   hidden or its sound is off, with a reason on the phone.
4. Second screen: brake, throttle and steering follow the pedals; note any visible delay. The result
   appears after the last round.
5. Setup from the phone, seated in the rig: Detect and Calibrate each control, Centre, Invert, Deadzone; the
   values on the phone follow the pedals. Change the volume and the drill, start it. Open History, read an old
   session and delete one; both are the same on the PC.
6. Leave and return: lock the phone for 5 minutes, close and reopen the app, restart the phone. It
   reconnects without pairing again.
   Once more with a new address in between: change the phone's name or its Wi-Fi MAC setting, reconnect.
7. Network: turn Wi-Fi off and on; try mobile data only and a guest network. The app says it can't reach
   the PC and recovers once both are on the same network.
8. PC browser with and without microphone permission (this changes the addresses it reveals).
9. Unpair on the PC while connected: the phone stops at once and asks to pair again. Then unpair from
   the phone.
10. TalkBack on: pair, Start, Stop, calibrate one control.
11. The oldest phone at hand (Android 8 to 10).
12. With an older version installed (v0.3.2 or later): the app says "Update available", Update downloads the new APK, it
    installs over the old app, and the phone is still paired.
