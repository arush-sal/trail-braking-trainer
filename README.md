<div align="center">

<h1>Trail Braking Trainer</h1>
<p>Browser-based muscle-memory trainer for precise, smooth, repeatable brake, steering and throttle input.</p>

[![Live](https://img.shields.io/badge/Live-trail--braking--trainer.aru.sh-brightgreen)](https://trail-braking-trainer.aru.sh)
[![Tests](https://github.com/arush-sal/trail-braking-trainer/actions/workflows/test.yml/badge.svg)](https://github.com/arush-sal/trail-braking-trainer/actions/workflows/test.yml)
[![Security](https://github.com/arush-sal/trail-braking-trainer/actions/workflows/security.yml/badge.svg)](https://github.com/arush-sal/trail-braking-trainer/actions/workflows/security.yml)
[![CodeQL](https://github.com/arush-sal/trail-braking-trainer/actions/workflows/codeql.yml/badge.svg)](https://github.com/arush-sal/trail-braking-trainer/actions/workflows/codeql.yml)
[![Release](https://github.com/arush-sal/trail-braking-trainer/actions/workflows/release.yml/badge.svg)](https://github.com/arush-sal/trail-braking-trainer/actions/workflows/release.yml)
[![Go 1.27](https://img.shields.io/badge/Go-1.27-00ADD8?logo=go&logoColor=white)](core/go.mod)
[![Node 26](https://img.shields.io/badge/Node-26-339933?logo=nodedotjs&logoColor=white)](.node-version)
[![License: BSL 1.1](https://img.shields.io/badge/License-BSL%201.1-blue)](LICENSE)

<a href="https://trail-braking-trainer.aru.sh">Live site</a> &middot;
<a href="#try-it">Try it</a> &middot;
<a href="#how-it-works">How it works</a> &middot;
<a href="#status">Status</a> &middot;
<a href="#supported-and-unsupported-paths">Supported paths</a> &middot;
<a href="#developer-quickstart">Developer quickstart</a> &middot;
<a href="#using-the-app">Using the app</a> &middot;
<a href="#known-limitations">Known limitations</a> &middot;
<a href="#verifying-a-release">Verify a release</a> &middot;
<a href="#faq">FAQ</a> &middot;
<a href="#license">License</a>

</div>

Smooth brake release, steering and throttle, trained by ear. Pick a drill,
follow a target tone with your pedals and wheel, and see how closely you
matched it: accuracy, smoothness, timing and consistency per round. Built for
sim racers who want a consistent trail brake. It is not a racing-line advisor,
lap-time optimizer, or race engineer.

## Try it

1. Open <https://trail-braking-trainer.aru.sh> with a wheel, pedals or a
   controller connected. A desktop works best; Chrome recommended.
2. **Device:** press a pedal or button so the browser shows your hardware, then
   detect and (optionally) calibrate brake, steering and throttle.
3. **Train:** pick a guided drill, turn on sound, and go. Results appear on
   **History**.

**Tested with** (owner-verified, `docs/validation-log.md`): Fanatec ClubSport
DD+ with CSL Elite Pedals V2 (via the base), and a PlayStation controller, both
on Ubuntu 24.04 with Chrome 159; Bose QC45 headphones over Bluetooth (with the
controller setup). Windows, macOS and Edge are not yet tested with real
hardware. Anything else should work; please
[report how your setup works](https://trail-braking-trainer.aru.sh/feedback?kind=hardware).

**Privacy:** your inputs and results stay in your browser: up to 200 finished
sessions are kept in History until you delete them, and so is your device setup; feedback you
send goes to the developer; page loads are counted by Cloudflare Web Analytics; voice commands,
and network voices if you turn them on, may send audio or spoken text to your
browser's maker.

**Feedback and bugs:** <https://trail-braking-trainer.aru.sh/feedback> (no
account needed). Releases:
<https://github.com/arush-sal/trail-braking-trainer/releases>. Spec:
`trail-braking-trainer-implementation-plan.md`.

## How it works

```mermaid
flowchart LR
  subgraph SRC[Input sources]
    G[Gamepad API wheel and pedals]
    C[GT7 collector WebSocket<br/>gt7.inputs.v1, collector v0.3.0+]
  end
  SRC --> F[InputFrame<br/>normalized, null when unavailable]
  F --> B[sessionBridge<br/>60 Hz batching]
  B --> W[Go core in WASM<br/>drills, session state machine,<br/>overlap / fluctuation / completion detectors, metrics]
  W --> S[snapshots and events]
  S --> A[Web Audio sonification<br/>and speech announcer, eyes-free]
  S --> R[Results view<br/>graphs and metrics]
  K[Keyboard / gamepad buttons / voice / UI] --> D[command dispatcher] --> W
```

## Status

**Released and live ([latest release](https://github.com/arush-sal/trail-braking-trainer/releases/latest)).**
Owner-tested on the setups under "Try it"; everything else (other wheels and pedals, Windows,
macOS, Edge, Firefox, Safari, GT7 with a live PS5) is unverified until a row exists in
`docs/validation-log.md`.

| Area | State |
|---|---|
| Input | Gamepad adapter (default source) with diagnostics and optional calibration. Owner-verified on a Fanatec ClubSport DD+ with CSL Elite Pedals V2 and a PlayStation controller (Ubuntu 24.04, Chrome 159). |
| Fanatec / Logitech / DualSense | ClubSport DD+ verified (pedals needed Invert; the app suggests it, never applies it). Other Fanatec bases, Logitech and DualSense not tested; follow `docs/hardware-test-protocol.md`. |
| Windows, Edge | The automated suite passes in Windows 11 with Chrome 159 and Edge 159 using synthetic input only (2026-12-22). No real hardware tested on Windows. |
| Go core | Drills, targets, session state machine, overlap/fluctuation/completion/primary detectors, metrics. WASM session API v1 (ADR 0007). |
| Audio + speech | Sonification of position, movement and smoothness (dual tone / deviation / self-paced end-state), alerts, spoken cues with ducking. Owner listening test passed on Bose QC45 over Bluetooth (countdown clips, session brief, Pulse tones); other outputs and browser speech voices are unverified. |
| Commands | One dispatcher for keyboard, learned gamepad buttons, voice (browser SpeechRecognition, privacy notice) and UI. Voice and gamepad buttons are unverified. |
| Sessions | Freeform and guided (preset catalog, plus a parameter drill editor with core-validated preview), rounds/rest/countdown, source-loss handling. Sessions of every drill type complete in e2e with the synthetic test driver (e2e builds only, ADR 0013). |
| Metrics, graphs | Separate accuracy / smoothness / timing / consistency metrics (no combined score; formulas in `docs/metric-definitions.md`), desired-vs-actual graphs per channel, suggestions applied only on confirm. Thresholds are PROPOSED. Finished sessions are saved in this browser only (History; switch off in Settings; ADR 0023). |
| GT7 collector WebSocket | Consumes `gt7.inputs.v1` from gt7-telemetry-collector v0.3.0+ (ADR 0011). Tested against the collector's contract fixtures and a test collector server only; **not yet verified with a live PS5 from this app**. **GT7 steering is unavailable.** |
| Feedback (R-038) | `/feedback` page posts to `/api/feedback` on the site's Worker (`apps/api`; ADR 0020), built to mail the developer via Mailgun. Rate-limited, honeypot, nothing stored on the site. The owner confirmed a test report arrived by email (2026-12-23). |
| Android app, **beta** (R-044..R-050) | A remote and second screen for the session in your browser: start, pause and stop, live values, results. Between sessions it also picks and adjusts the drill, calibrates the controls, sets the sound and opens past sessions. Needs an account, and both devices on the same local network; training data goes directly between them. Tried on one real phone (the owner's, with v0.3.0, v0.3.1 and v0.3.3); the rest is tested on emulators only. Get it from `/pair` on the site; from v0.3.2 on, it says when there is a newer version. |
| Phones (R-039) | The full site, plus one dismissible line saying training works best on a desktop with a wheel and pedals. Checked in phone emulation only; not tested on a real phone. |
| Security, privacy, errors | CSP and security headers (`apps/web/public/_headers`), threat model and privacy review (`docs/security.md`), and a recovery path for every spec 8 failure. The production site loads Cloudflare Web Analytics (cookieless page-load metrics, no session data; ADR 0009). |
| Release, SBOM, signing, deploy | Tag-driven release workflow: reproducible tarball, Syft SBOMs, Cosign + GitHub attestations, GitHub Release (`docs/release-process.md`). Deploy: Cloudflare Workers via the `cf` CLI at `trail-braking-trainer.aru.sh` (ADR 0008); from v0.2.0 the Worker code ships inside the signed bundle as prebuilt Build Output, previewed behind Cloudflare Access before approval (ADRs 0010, 0020). v0.1.0-v0.1.2 were signed and deployed by an earlier, one-step version of this workflow; since v0.2.0 a release is previewed, approved and then promoted. |

Per-requirement status: `docs/requirements.md`. Hardware evidence:
`docs/validation-log.md`.

## Supported and unsupported paths

| Path | Status |
|---|---|
| All drills, audio, results with synthetic test input | Works in automated tests (headless Chromium baseline; Firefox/WebKit in the CI matrix). |
| Gamepad API wheels and pedals (Chrome/Edge/Firefox) | Implemented. Owner-verified on a Fanatec ClubSport DD+ (with CSL Elite Pedals V2) and a PlayStation controller in Chrome on Linux; other devices and browsers unverified. Browsers expose a device only after you press a pedal or button on the page. |
| Separate pedal and wheel devices | Supported by per-control device mapping. Unverified. |
| GT7 brake and throttle via the collector | Run `gt7-collector --ps5=<ps5-ip> --rtps=none --ws-listen=127.0.0.1:8765 --ws-origin=<page origin>` (v0.3.0+), then connect from the GT7 panel. Unverified with a live PS5 from this app. |
| GT7 steering | **Unavailable.** With a controller, GT7's steering value is not your stick. With a wheel it follows your hands (one wheel tested, `docs/research/gt7-steering-evidence.md`) and collector v1.1.0 sends it, but the trainer does not use it yet. The trainer never substitutes wheel angle or yaw. |
| GT7 with a controller, over Remote Play | Connect the controller to the PC, play GT7 in a Remote Play window and keep the trainer visible beside it with **Direct Device** selected. The browser reads the controller itself, so brake, steering and throttle should all work; no collector needed. **Not yet tried with a live PS5.** Reading a controller while another window has focus was measured only in Chrome on Linux, with a virtual controller. |
| Spoken output | **Built-in voice** by default: the countdown, Go, alerts and other fixed lines are pre-rendered clips of a natural UK English female voice (Piper Cori, public domain; ADR 0015), played from this site's own files. Lines with numbers (round and session summaries) use the browser's speech voices: local voices by default; network voices (which may send spoken text, including your results, to the browser vendor) only after you explicitly allow them in Settings, Change speech. The automatic browser voice is UK English female (en-GB, chosen by name), whatever the browser language. Settings, Change speech, Voice also offers **System voice** (browser speech for everything) and **Screen reader** (no speech audio; lines go to your screen reader). The owner heard the countdown cues every round on one setup (Bose QC45 over Bluetooth, Ubuntu 24.04 with Chrome 159); other clips, devices and browsers are unverified. |
| Voice commands | Only where the browser has SpeechRecognition (not Firefox). The browser may process audio remotely. Keys and buttons always work. |
| Hidden or background tab | Not supported. Input and audio may be throttled. Keep the tab visible. |
| HTTPS page to `ws://` collector | Browser-dependent (Chrome/Edge show a local-network permission prompt; Firefox normally allows loopback; Safari likely blocks and needs `wss://`). Untested; see `docs/input-protocol.md`. |
| Offline use | Not supported. There is no service worker, by design. |

## Developer quickstart

Requires Go (version in `core/go.mod`) and Node (version in `.node-version`). `make lint`
and `make security` also need golangci-lint, govulncheck, osv-scanner, trivy and zizmor on
`PATH`.

```sh
make setup   # npm ci + go mod download/verify
make test    # Go (race) + Vitest
make lint    # go vet (native + js/wasm), golangci-lint, eslint, tsc
make build   # WASM + Vite bundle -> apps/web/dist
make dev     # Vite dev server
make test-wasm  # contract fixtures through built core.wasm
make test-e2e   # Playwright e2e in Chromium (E2E_PROJECT, E2E_SPECS) against built bundles
make smoke-test # all browser tests in Chromium, Firefox and WebKit; run before a release tag
make package VERSION=0.1.0  # SBOMs (syft) + reproducible tarball + checksums -> dist-release/
make verify-dist VERSION=0.1.0
make android     # Android companion: APKs, unit tests, lint, signing checks (JDK 21, ANDROID_HOME)
```

`make dev` serves the app at <http://localhost:5173>. Use a desktop Chrome or Edge for
gamepad and speech features.

## Using the app

1. **Pick a source.** Direct Device (a wheel, pedals or gamepad; the default) or GT7 collector.
2. **Audio check.** Click **Enable session audio**. Browsers need a click before they play
   sound. Use **Audio check** for a test tone and volume. Headphones are recommended but not
   required, and the default gain is conservative.
3. **Map devices** (Gamepad). Press a pedal so the browser shows the device. Then click
   **Detect Brake / Steering / Throttle control** and move that control. Invert, deadzone,
   range capture and steering centre are optional. **Copy diagnostics report** helps with
   bug reports.
4. **Controls.** Default keys are G start, Space pause/resume, Enter complete round, S skip,
   Escape stop. You can rebind them, or learn wheel or controller buttons. Training inputs
   cannot be bound as command buttons. Voice commands are opt-in, after you read the privacy
   notice. Say "stop" twice to stop.
5. **Choose a drill.** Freeform gives continuous feedback for B, S, T, B+S, S+T or B+S+T.
   B+T is not allowed. Guided offers presets (hold, sweep, progressive, multi-stage; timed or
   self-paced) or custom parameters, with dual-tone or deviation audio and optional
   fluctuation alerts. You also set rounds (default 8), rest and countdown.
6. **Train eyes-free.** Start with the button, G, or voice. Rounds advance automatically.
   Brake+throttle overlap plays a warning and the round continues. If the source is lost,
   you hear an alert and the round is invalidated, never scored.
7. **Review results.** You get accuracy, smoothness, timing and consistency per round and for
   the session (no overall score), plus desired-vs-actual graphs per channel. Suggestions
   apply to the next session only if you confirm them. Finished sessions stay under Past sessions on History,
   in this browser only (turn this off in Settings, or delete them on History).

When something fails (no gamepad, microphone denied, audio suspended, collector unreachable,
missing steering, core not loading, slow input, files not loading), the app says what
happened and what to do. The full list is in `docs/security.md`, "Error recovery paths".

### On your phone (Android, beta)

1. On the PC, sign in and open **Account**, then **Pair a phone**.
2. Scan the code with your phone's camera. It opens a page with the app; your phone asks before it
   installs an app from the browser. Needs Android 8 or newer.
3. Open the app, scan the code again and compare the number on both screens, then press **Allow** on the PC.

Phone and PC must be on the same Wi-Fi or wired network. Guest networks usually keep devices apart.

## Known limitations

- Real-hardware and listening evidence covers only the setups under "Try it" (all Ubuntu 24.04 with Chrome 159).
  Sound mappings, thresholds and presets are starting values, not tuned recommendations.
- GT7 collector: steering unavailable. Brake/throttle via collector v0.3.0 are unverified with a live PS5, an HTTPS page, LAN/`wss://` and Safari.
- Background tabs are unsupported, and there is no native adapter.
- Voice recognition depends on the browser and may be remote. It is not available offline.
- There is no export, and history stays in one browser (nothing syncs between devices). Device setup
  (mappings, calibration, keys, speech and sound settings) is saved in the browser until you use Forget
  saved setup.
- Slow-input warning threshold (20 Hz) and source-loss timeout (250 ms) are PROPOSED.
- Headless Firefox on the dev host ran synthetic test input slowly (~18 Hz). Real Firefox is unmeasured.

## FAQ

**Do I need a wheel or GT7?** To train, yes: a gamepad, wheel or pedals, or
the GT7 collector. The simulated MOCK input was removed from the app
(ADR 0013); synthetic input exists only in automated tests.

**Does it store my data?** Only in your browser: your finished sessions
(History, on by default; turn it off in Settings or delete sessions on
History) and the device setup (Settings, Forget saved setup clears it).
Your inputs and results are never uploaded. A feedback report you send is
emailed to the developer and not stored on the site. The production site
loads Cloudflare Web Analytics (cookieless page-load metrics, no session
data; ADR 0009).

**Why is there no GT7 steering?** GT7 sends the steering after its own processing.
With a controller that is not your stick: use Remote Play on the PC and Direct
Device instead (see the table above). With a wheel it does follow your hands
(one wheel tested, `docs/research/gt7-steering-evidence.md`), but the trainer
does not use it yet.

**Which browsers work?** Chromium is the baseline, and Firefox and WebKit run
in the CI matrix. Voice commands need the browser's SpeechRecognition, so they
are not available in Firefox.

**Is it a racing-line or lap-time tool?** No. It trains input precision and
smoothness only.

## Verifying a release

Download every asset of Release `vX.Y.Z` into one directory, then (needs
`sha256sum`, [cosign](https://github.com/sigstore/cosign) v3, `gh`, `jq`, GNU tar):

```sh
scripts/verify-release.sh X.Y.Z path/to/assets
```

or by hand (the same checks; `V` is the version without `v`):

```sh
V=X.Y.Z
R=arush-sal/trail-braking-trainer
sha256sum --strict -c checksums.txt   # confirm it lists all three files below
for f in trail-braking-trainer_${V}_web.tar.gz trail-braking-trainer_${V}_web.spdx.json \
         trail-braking-trainer_${V}_source.spdx.json checksums.txt; do
  cosign verify-blob --bundle "$f.sigstore.json" \
    --certificate-identity "https://github.com/$R/.github/workflows/release.yml@refs/tags/v$V" \
    --certificate-oidc-issuer https://token.actions.githubusercontent.com "$f"
done
A=(--repo "$R" --signer-workflow "$R/.github/workflows/release.yml" --source-ref "refs/tags/v$V")
for f in trail-braking-trainer_${V}_web.tar.gz trail-braking-trainer_${V}_web.spdx.json \
         trail-braking-trainer_${V}_source.spdx.json; do
  gh attestation verify "$f" "${A[@]}"
done
gh attestation verify trail-braking-trainer_${V}_web.tar.gz "${A[@]}" \
  --predicate-type https://spdx.dev/Document/v2.3
```

Each release has two kinds of GitHub attestation, so the tarball appears in both:
SLSA build provenance (`https://slsa.dev/provenance/v1`: how and from which commit the
three files were built) and an SPDX SBOM attestation (`https://spdx.dev/Document/v2.3`:
what the tarball contains). They are complementary, not duplicates.

The tarball's `build-manifest.json` lists version, commit, build time and the
sha256 of every bundle file. Details: `docs/release-process.md`.

The Android app has its own files: `trail-braking-trainer_${V}_android.apk`, its SBOM and
`checksums_android.txt`, signed and attested the same way. `scripts/verify-release.sh --android X.Y.Z
path/to/assets` checks them. The APK's own signing certificate must have the SHA-256 in
[`release-cert.sha256`](apps/companion/android/release-cert.sha256)
(`apksigner verify --print-certs file.apk` prints the same value in lower case, without colons).

## License

Business Source License 1.1. See [`LICENSE`](LICENSE).

| Parameter | Value |
|---|---|
| Change Date | 2030-01-01 |
| Change License | GNU GPLv3 |
| Additional Use Grant | None |
