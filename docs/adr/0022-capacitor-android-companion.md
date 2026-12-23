# 0022. Android companion app built with Capacitor

- Status: accepted; Android project, native plugins, pairing and Remote in place (Phase 4), run on an Android 17 emulator; signed release build in place (Phase 7). v0.3.0 installed and paired on the owner's phone, not yet through the full T9 test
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
- Android System WebView 111 or newer (`minWebViewVersion`). Vite 8's default
  build target is Chrome 111, and `color-mix()` in the site's styles needs 111
  too; WebRTC data channels and the plugins need less. An older WebView shows
  a page that says to update it.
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
- `@capacitor/barcode-scanner` (official), in ZXing mode (below).
- `TokenStore`, a small plugin in the app itself, for the device token and the
  device name (below).
- `android:allowBackup="false"`.
- The screen stays awake during a session (WebView Wake Lock, else
  `@capacitor-community/keep-awake`).
- `CapacitorHttp` for claim and status, so no CORS.
- `LocalNetwork`, a small plugin in the app itself, for the permission below.
  It also opens the app's page in Android's settings.

**Token store.** `capacitor-secure-storage-plugin` was dropped: when the
Keystore did not start it stored the token unencrypted, and it reported
success for writes that failed. `TokenStore` replaces it.

- AES-256-GCM. The keys are made in the Android Keystore and cannot be
  exported; there is no user authentication, and StrongBox is not required.
- The IV and ciphertext go to the app's private preferences with `commit()`,
  so "saved" means on disk.
- Every failure rejects. There is no fallback.
- One key per entry. If a key stops working, saving that entry again replaces
  only that key. So the app can always pair again, and a problem with the
  device name's key can't cost the token.
- An entry that can never be decrypted (its key is gone, or the data is
  damaged) is deleted and reads as "nothing stored", so the app shows Pair.
  That was simpler than a separate answer the app would treat the same way.
  When the Keystore only fails to answer, the read rejects: the app says it
  couldn't read its pairing and offers Retry. It does not say "unpaired".
- In a browser (dev server and `--mode e2e` only) it uses `localStorage`.
  `make android` fails if the app contains that code or the e2e scan hook.

**Scanner without Google ML Kit** (privacy decision). The scanner plugin ships
two engines. The app uses ZXing, and Gradle leaves out ML Kit and the Google
services that come with it. ML Kit collects device, app and usage data for
diagnostics (<https://developers.google.com/ml-kit/android-data-disclosure>).

- The minified release goes from 26.0 MB to 4.4 MB (unsigned APK), the debug
  APK from 41.9 MB to 19.8 MB.
- Asking the plugin for its ML Kit mode would crash the app. `scanQr` always
  asks for ZXing, and a test pins that.
- The R8 rules list the missing ML Kit classes one by one, so a plugin update
  that needs more of them fails the build. `make android` builds the minified
  release for that reason.

**Local network permission.** The link (ADR 0021) needs a runtime permission
on Android 17 and later, because the app targets SDK 37.

- `ACCESS_LOCAL_NETWORK`, in the `NEARBY_DEVICES` group. Android 17 (API 37)
  enforces it for apps that target 37 or higher. Older Android has no such
  permission, so the plugin answers `granted` there.
- It covers TCP and UDP in both directions, multicast, and resolving `.local`
  names. A WebView inherits the permission of the app around it, so WebRTC in
  the WebView is covered.
- Without it JavaScript sees no exception. Android documents `EPERM` for
  blocked UDP; in the page the connection just ends as `failed`. So the app
  must ask before it connects, not wait for an error.
- The system prompt reads "Allow Trail Braking Trainer to find, connect to,
  and determine the relative position of nearby devices?". It does not mention
  Wi-Fi or the PC, so the app explains itself first.
- `denied` does not always mean "never ask again". Dismissing the prompt with
  Back also reports `denied`, and Android still shows the prompt the next
  time. The app keeps offering the request, and points to the system settings
  (Permissions, Nearby devices) if the answer is still `denied`.
- Nothing more is needed for mDNS: the phone does not have to resolve the PC's
  `.local` name. The PC calls the phone's address and appears as a
  peer-reflexive candidate (ADR 0021).
- Chrome's own Local Network Access check does not apply: WebView turns it off
  and grants its permission.

**A new address needs a new page (2026-12-23).** The PC calls the address the
phone offers, and a running WebView can go on offering an old one.

- Seen on the owner's phone after a rename and a screen lock, and on the
  Android 17 emulator each time Wi-Fi reconnected. The app stayed on "Can't
  reach your PC on this network".
- In Chromium's source the address list is read again when the connection
  type, the network id or private DNS changes. New addresses alone do not
  count, and a WebView does not check again when the app returns to the front.
- So the app asks Android for its IPv4 address when its page opens, when a
  link starts and when a link fails. If it changed, the app loads its page
  again. The token is stored, so it connects by itself. A link that survives
  is left alone.
- Retry on that screen always loads the page again.
- Limit: with a VPN as the default network, a new Wi-Fi address goes
  unnoticed. Retry covers that.

Sources:
<https://developer.android.com/privacy-and-security/local-network-permission>,
<https://developer.android.com/about/versions/17/behavior-changes-17>,
<https://chromium.googlesource.com/chromium/src/+/refs/heads/main/android_webview/browser/aw_field_trials.cc>.

**Hardening.**
- No backup: `allowBackup="false"`, plus data-extraction rules that exclude
  every domain, because `allowBackup` alone does not stop phone-to-phone
  transfers on every device.
- No cleartext traffic.
- Permissions: `INTERNET`, `ACCESS_LOCAL_NETWORK`, `CAMERA`, and
  `ACCESS_NETWORK_STATE`, without which the WebView gets no network-change
  events. `VIBRATE` (never prompts) gives a short tick when a control is
  pressed or a code is read; without it the scanner's vibration would crash.
- WebView debugging is on in debug builds only. Capacitor's logging is off in
  every build (`loggingBehavior: 'none'`): it prints plugin call data, which
  includes the device token.
- The content security policy is the meta tag in `index.html`. The native side
  never adds a CSP response header: Capacitor injects its bridge as an inline
  script ahead of the meta tag, and a header would block it.
- `versionName` is the version in `apps/companion/package.json`; `versionCode`
  is derived from it (1.2.3 gives 1002003). A prerelease version fails the
  build.

**Browser-only settings.** These stay browser-only, because consent belongs
on the device concerned: "Allow network voices", voice commands and the
microphone.

**Distribution.**
- A signed APK attached to the GitHub Release that the owner's tag creates,
  with checksum, SBOM and attestation like the web bundle. The first APK tag
  needs the owner's explicit go-ahead.
- One job builds the APK and never sees the key; a second one signs it and runs only this
  repository's scripts and the SDK's tools. npm and Gradle packages therefore never run next to the key.
- `scripts/sign-apk.sh` accepts only the certificate committed in
  `apps/companion/android/release-cert.sha256`, so a wrong key cannot reach a release. Any failure
  stops the whole release: website and app are published together or not at all.
- Signature schemes v2 and v3. Android 8 (minSdk 26) reads v2; v1 is only for older versions.
- Until a run on a physical phone is in `docs/validation-log.md`, every public mention calls the app a
  beta that has not been tested on a real phone.
- Google Play comes later and is run by the owner, with this same key.
- App Links (`assetlinks.json`) are deferred, because the app scans the QR
  itself.

**CI and builds.**
- CI builds a debug APK and an unsigned minified release, and runs the unit
  tests and Gradle lint on ubuntu-latest (preinstalled SDK plus
  `actions/setup-java`; no new third-party actions).
- Dependabot gets a `gradle` entry. Library versions that only Capacitor and
  its plugins use are not pinned here; they move with the npm packages.
- Local Android builds run on kronos.

### The app says when it is out of date (2026-12-23)

The owner asked for this after v0.3.1: an app from GitHub gets no updates by itself. When the app opens
or comes back to the front, it reads `version.json` from the site. If that version is newer than its own,
a line above the screen says so and links the APK; Android asks before it installs, and refuses an APK
with another signature. The line is hidden during a session, also while its link is lost, and while pairing. "Update this app" (another
protocol major) has the same link.

- The site is the source, not GitHub's API: a release publishes the APK before its site goes live, so that
  version can always be downloaded, and the app talks to no further service.
- The app builds the link itself from a checked version number. The site cannot send it elsewhere.
- Rejected: installing from inside the app. It needs the permission to install packages, which Google Play
  allows only for few kinds of apps.
- On Google Play, Play updates the app, so the notice has to go before the first upload there.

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
- Phase 4, Android 17 emulator (API 37, WebView 145) against Chrome 159 on its
  host: with the permission missing, a data channel to an address on the
  phone's own network failed; after Allow, it opened in the same app process.
  A private address outside the phone's own range connected even without the
  permission, so a test must use the phone's own subnet.
- Phase 4, Waydroid (Android 13, WebView 111, exactly the minimum): the app
  starts, loads the bundled page, and the plugin answers `granted`.
- Phase 4, the real app on the Android 17 emulator against the real API,
  database and relay in workerd, with Chrome as the PC: camera scan, number,
  Allow, both permission prompts, Start, Pause, Resume, Stop, restart, network
  loss, Back and Unpair. `TokenStore` was checked there with a deleted key, a
  damaged key and a failing disk write.
- Phase 7: `make android` signs the real minified APK with throwaway keys and checks 12 ways it must
  refuse. The first dependency scan found Guava 33.3.1 (CVE-2026-102554) under the barcode scanner's
  CameraX; the build now asks for 33.8.0.
- All of this is emulated; full rows in `docs/validation-log.md`. Still open:
  a physical phone with its camera and Keystore hardware, and real Wi-Fi.
- Planned:
  - Vitest screen tests with faked Capacitor scanner, HTTP and storage
    plugins.
  - The Phase 1 spike APK on the owner's phone.
  - The final manual run in `docs/hardware-test-protocol.md`: pairing,
    remote, live, calibration from the phone, history, revoke, Keystore
    persistence across restart.
