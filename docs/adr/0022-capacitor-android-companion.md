# 0022. Android companion app built with Capacitor

- Status: accepted (implementation not started)
- Date: 2026-12-22
- Requirements: R-044, R-046, R-047, R-048, R-050

## Context

The owner wants an Android app to use from the rig, with no keyboard or mouse
in reach. It covers four jobs:

1. remote control of the session
2. setup away from the PC (drills, calibration, sound)
3. a second screen (live readouts and results)
4. history

The link and pairing are ADR 0021; history is ADR 0023. Three ways to build
the app were considered:

| Option | Trade-off |
|---|---|
| Trusted Web Activity shell over a `/companion` page | Least work, and phone and site never drift apart. But it is the website in an app frame, depends on Chrome, and has few native features |
| **Capacitor app bundling React screens from `apps/web`** | Reuses components and the Cockpit v3 look, and adds native plugins. But the app updates separately from the site |
| Native Kotlin + Jetpack Compose | Most native feel. But every screen is rebuilt, and the protocol has to be kept in sync across two languages |

The owner chose Capacitor.

## Decision

**Workspace.** A new npm workspace, `apps/companion`. The root `apps/*` glob
already covers it.

**Stack.**
- Capacitor 9.x. 9.0.0 went GA on 2026-11-30, and npm `latest` was 9.2.0 on
  2026-12-22. Exact versions are pinned when the work starts.
  `@capacitor/barcode-scanner` 4.x requires core 9.
- minSdk 26 and compileSdk/targetSdk 37: the defaults in a Capacitor 9.2.0
  Android project, built on kronos for the Phase 1 spike. JDK 21.
- Vite + React 19, with an alias to `apps/web/src`.

**Reuse from `apps/web`.**
- `companion/protocol.ts` and `companion/link.ts`
- `ui/` and `styles/tokens.css`
- `TrainChart`, `ResultsView` and `DrillEditor`

The phone does not bundle `core.wasm`. Drill validation goes through the
browser's core via a `validateDrill` op, so the APK's rules cannot drift from
the site's.

**No login.** The app pairs through ADR 0021.
- If `/api/pair/claim` returns 404, the code is wrong, used or expired: the app
  says to show a new one on the PC. Accounts being off gives the same answer,
  but then no QR code can exist.
- If its token stops authenticating (revoked, or the account was deleted
  after a year idle), it shows "Unpaired. Pair again."

**Screens.**
- Pair: scan, confirm number, waiting for Allow.
- Connecting, and can't reach.
- Remote: large Start, Pause/Resume, Retry, Complete, Skip, and Stop (Stop
  asks to confirm), driven by per-command `allowed` flags.
- Live: B/S/T bars with a target marker.
- Setup: Drill, Calibrate (live values even while idle), Sound.
- Results.
- History.
- Settings: device name, Unpair.

**Native pieces.**
- `@capacitor/barcode-scanner` (official).
- The device token in a maintained Android Keystore-backed storage plugin,
  never plain Preferences.
- `android:allowBackup="false"`.
- The screen stays awake during a session (WebView Wake Lock, else
  `@capacitor-community/keep-awake`).
- `CapacitorHttp` for claim and status, so no CORS.

**Browser-only settings.** These stay browser-only, because consent belongs
on the device concerned: "Allow network voices", voice commands and the
microphone.

**Distribution.**
- A signed APK attached to the GitHub Release that the owner's tag creates,
  with checksum, SBOM and attestation like the web bundle. The first APK tag
  needs the owner's explicit go-ahead.
- Google Play comes later and is run by the owner.
- App Links (`assetlinks.json`) are deferred, because the app scans the QR
  itself.

**CI and builds.**
- CI builds a debug APK and runs Gradle lint on ubuntu-latest (preinstalled
  SDK plus `actions/setup-java`; no new third-party actions).
- Dependabot gets a `gradle` entry.
- Local Android builds run on kronos.

## Consequences

- A second release artifact and a Gradle toolchain (JDK, Android SDK, Android
  Gradle Plugin) to keep on latest versions.
- The APK and the site update independently. Protocol v1 and signaling stay
  additive, and a major mismatch tells the user to update the app or reload
  the site.
- The app runs in Android System WebView. It needs a recent Chromium-based
  WebView for WebRTC and shows a clear error otherwise.
- The release signing keystore lives in a GitHub secret that the owner
  creates; nobody else holds it.

## Evidence / validation

- A Capacitor 9.2.0 debug APK builds on kronos (Temurin JDK 21, Android SDK
  platform 36/37, Gradle 9.8.2); this is the Phase 1 spike, nothing more.
- Planned:
  - Vitest screen tests with faked Capacitor scanner, HTTP and storage
    plugins.
  - The Gradle debug build plus lint in CI.
  - The Phase 1 spike APK on the owner's phone.
  - The final manual run in `docs/hardware-test-protocol.md`: pairing,
    remote, live, calibration from the phone, history, revoke, Keystore
    persistence across restart.
