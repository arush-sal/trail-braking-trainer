# Architecture

```text
apps/web (React + TS)                          core (Go -> WASM)
  input/* adapters --InputFrame--> wasm/sessionBridge.ts
                                     | observe(batch) -> tick(now) -> snapshot(now)
                                     v  at a fixed cadence (60 Hz), JSON strings
                              tbtCore.api  (cmd/wasm, glue only)
                                     v
                              api.Runner  --> session.Session (state machine)
                                          --> engine detectors (overlap,
                                              fluctuation, completion, primary)
                                          --> drills (validation, TargetAt)
  audio / speech / controls  <-- typed events + Snapshot (subscribe/getSnapshot)
```

Ownership (spec 8): Go core owns drill/session determinism and metrics;
TypeScript adapters own Gamepad/WebSocket/speech/audio; React owns views.
`sessionBridge.ts` is the **single bridge facade**: React, audio and the
command dispatcher read state from its `Snapshot` and events and never run
their own session state machine. Training uses no backend and uploads no session
telemetry or results. Device setup is saved in `localStorage` (`app/setupStore.ts`,
key `tbt.setup.v1`, ADR 0014), and finished sessions in IndexedDB (`history/store.ts`,
database `tbt.history.v1`, ADR 0023): `SessionPanel` saves each one once, and History
lists them under Past sessions. Target layout: spec section 9.

## WASM loading and caching

`scripts/build-wasm.sh` writes `core.wasm` and the toolchain's `wasm_exec.js`
to `apps/web/public/wasm/` (served as-is by `vite dev`, read by
`make test-wasm`). For builds, `apps/web/vite/wasmAssets.ts` emits both as
content-hashed `assets/wasm_exec-<sha256/16>.js` and `assets/core-<sha256/16>.wasm`,
bakes those URLs into the app JS (`import.meta.env.VITE_*_URL`) and removes the
unhashed `dist/wasm/`. So each `index.html` -> app JS -> runtime + core chain is
fixed by content, and everything under `/assets/` is cached immutably; only
`index.html` and `version.json` revalidate (`apps/web/public/_headers`). An
old tab keeps its own consistent set; if a deploy removed those files, the core
load fails with an alert that asks for Retry or a reload. Retry reuses an
already-loaded `wasm_exec.js` (it is the same hashed file for this page) but
always re-fetches `core.wasm` into a fresh `Go` instance.

## Session runner (Phase 3 glue)

`features/session/sessionRunner.ts` wires the bridge to audio, speech and
commands; it holds no session state (it reads `Snapshot` every step):

- Frames: every frame from the active source (unavailable/stale included)
  -> `bridge.pushFrame`; the latest frame is also kept for audio.
- Each bridge step: events -> `SonifyEngine.alert` (`overlapOnset`,
  `fluctuation`, round start/end, session complete, entering `SOURCE_LOST`)
  and announcer phrases (countdown, Go, round outcome, session summary,
  source lost/restored; overlap is never spoken). Then an `AudioScene` from
  the snapshot (`primary`, `controls`, timed `target` -> desired, self-paced
  `terminalTargets`) + latest frame (`nowMs = receivedMonoMs`) ->
  `SonifyEngine.update` while COUNTDOWN/ACTIVE/REST; silence otherwise.
- Source safety: no frame for > 500 ms (`MAX_FRAME_GAP_MS`, the core's
  frame-gap limit; also when the readout turns n/a), a stale frame, or a
  required channel unavailable while running -> `sourceLost` command once;
  good frames while `SOURCE_LOST` -> `sourceRestored`. A gap frame (samples
  missing for > 500 ms) is not a lost source: it is never sonified, and only
  the core acts on it, invalidating an ACTIVE attempt (ADR 0016).
- Countdown speech: a countdown line starts within 250 ms of its event or is
  dropped (never handed late to speechSynthesis); pause, stop, loss or a held
  lead-in drops any pending countdown line (ADR 0016). Set (the "2" light) and Go! (the "1" light, 1 s before lights out) are runner-timed (ADR 0015).
- Commands: one `createDispatcher` (sources keyboard, button, voice, UI and the companion
  phone); `allowed()` from `snapshot.state`, sink
  -> `bridge.command` (`complete`/`skip` -> `completeRound`/`skipRound`);
  `start` outside PREPARE first calls `bridge.start(setup)` with the axes the
  live source provides. Rejections (state or core error) are spoken.
- Speech start/end -> `SonifyEngine.duck` + voice `suppress`/`release`.

`app/services.ts` owns one `SonifyEngine`, announcer, voice and binding set
(keyboard on `window`; gamepad command buttons from a separate poll that
runs only while a button is bound or being learned, whatever the training
source; the Devices panel only supplies training mappings so those inputs
cannot be bound as commands). Voice "stop" asks for confirmation aloud.
Source restore needs 3 consecutive good frames received after the loss.
Only the `--mode e2e` build exposes `window.__tbtTest` (bounded phrases,
alerts with AudioContext scheduling/latency, events, snapshot, audio
stats); `make test-e2e` builds `--mode e2e` into `dist-e2e` for Playwright
and fails if the production `dist` contains the hook.

## Bridge contract (API v1, ADR 0007)

`tbtCore.api` methods, all JSON strings in and out, mapping 1:1 onto
`core/api.Runner`:

| JS | Go | Returns |
|---|---|---|
| `start(cfgJson)` | `Start` | `Result` |
| `command(name, nowMs)` | `Command` | `Result` |
| `tick(nowMs)` | `Tick` | `Result` |
| `observe(framesJsonArray)` | `ObserveJSON` | `Result` |
| `snapshot(nowMs)` | `Snapshot` | `Snapshot` |
| `presets()` | `Presets` | `PresetsInfo` |
| `validateDrill(drillJson)` | `ValidateDrill` | `Result` |

`tbtCore.version()` and `tbtCore.validateFrame()` are unchanged.

- **Start config:** `{apiVersion: 1, availableAxes, fluctuationAlerts?,
  noiseFloor?}` plus either freeform `{controls, session?}` or guided
  `{drill, completion?}`. Freeform `session` fields default to
  `session.DefaultConfig`; `requiredAxes` is always the selection. Guided
  rounds/rest/countdown/timing/round duration come from the drill;
  `completion` (self-paced only) defaults to `either`. Unknown fields,
  `B+T` selections and controls missing from `availableAxes` are rejected.
  `start` is refused while a session is running (stop first) and always
  builds a new session with fresh detectors.
- **Result:** `{apiVersion, events[], outOfOrder?, invalid?, frameError?,
  eventsDropped?, error?}`. At most 1024 events per call.
- **Events** (`kind` + `atMs`): `stateChanged{from,to}`,
  `countdown{round,remaining}`, `roundStarted{round}`,
  `roundEnded{round,outcome}`, `sessionComplete`,
  `overlapOnset{brake,throttle}` (R-010, ACTIVE frames only),
  `fluctuation{axis}` (R-013, only when enabled, ACTIVE frames only),
  `primaryChanged{axis}` (R-011).
- **Snapshot:** `{apiVersion, state, mode, controls, round, rounds,
  roundsDone, primary, elapsedMs?, target?, selfPaced?, terminalTargets?,
  tolerance?}`. `target` (from `drills.TargetAt`) only for timed guided
  drills while an attempt is open; self-paced drills never get one (spec
  3.4), only `terminalTargets` and `selfPaced: true`.
- **Ordering:** frames older than the session clock are dropped and
  counted (`outOfOrder`), invalid frames dropped and counted (`invalid`);
  a batch never fails as a whole. The TS bridge sends `observe` before
  every `tick` and `command`.
- **Commands:** `start`, `pause`, `resume`, `completeRound`, `skipRound`,
  `stop`, plus source reports `sourceLost`, `sourceRestored`.
- **Input coverage:** while ACTIVE the core needs a valid frame at least
  every `session.maxFrameGapMs` (default 500 ms, ADR 0016); otherwise the attempt
  becomes `invalidSourceLost` (SOURCE_LOST). Overlap/fluctuation alert state
  resets on every state change.

## Server code: `/api/*` Worker (ADR 0020)

Training needs no server (R-001). From v0.2.0 the site's Cloudflare Worker also runs a small,
dependency-free TypeScript program (`apps/api`) for `/api/*`, and for requests that match no file:
it answers pages with index.html and missing `/assets/*` with a 404. Existing files are static assets. `apps/api/src/index.ts` matches exact paths from a route table (`routes.ts`), answers
404/405/500 itself and gives every response the API headers (`http.ts`). The first route is
`POST /api/feedback` (`feedback/feedback.ts`), which mails the owner through Mailgun
(`mail/mailgun.ts`). `make build` bundles it with `cf build` in `deploy/` (Cloudflare Vite plugin,
the built site copied unchanged as assets); the signed release ships that Build Output and
`scripts/deploy.sh` uploads it with `--prebuilt`. Later features (accounts, ADR 0024; the Android
relay, ADRs 0021-0023) add routes and bindings to the same program.

## Planned: Android companion (ADR 0021-0023, in progress)

Accepted design (R-044..R-050); only the modules listed at the end of this
section exist so far. An Android Capacitor app
(`apps/companion`, ADR 0022) pairs with one signed-in browser through a QR
code, a matching confirm number and an explicit Allow. The two peers talk over
a LAN-only WebRTC data channel (`tbt.companion.v1`). A Cloudflare relay Worker
(`apps/relay`) relays signaling only, through the main Worker's `/api/relay`
route (ADR 0021). The browser stays the single authority:

- Phone commands enter the existing `createDispatcher` as source `phone`.
- Setup operations go to the page parts that own calibration, drill and sound (`app/phoneSetup.ts`).
- Snapshots (runner state plus per-command `allowed` flags), live values
  and results (metrics, then one message per round) stream to the phone.
- Every phone command or op gets a `result` reply.
- The browser announces `ready` (audio unlocked, tab visible, current view)
  and refuses Start, Resume or Retry while hidden or while audio is locked.
  Any of the three switches the PC to Train.
- Live values also stream while idle when the phone's Calibrate screen asks
  (`liveIdle`).

Training history is browser-local IndexedDB (ADR 0023, implemented); the paired phone reads it over the link.

**Implemented so far (the relay is deployed, but no released site uses it yet; not verified on a physical phone):**
the signaling relay (`apps/relay`, built by `cf build` in `deploy/relay/`;
tested in local workerd and on Cloudflare) and the
protocol and link modules in `apps/web/src/companion/`. `protocol.ts`
holds the `tbt.companion.v1` messages and strict validators (fixtures and
schema in `tests/contracts/companion/v1/`). `framing.ts` caps frames at
16 KB, chunks bigger messages, reassembles up to 8 MB and applies
backpressure. `candidates.ts` filters candidates and SDP to LAN addresses and
checks the selected pair. `link.ts` is the shared WebRTC link: the phone
offers and reconnects, the browser answers. The link holds messages until the
first selected-pair check answers, or for 2 s if there is no answer, and closes
whenever it sees a non-LAN address; the browser side enforces this (it holds the
data and usually sees the phone's address), and `lanVerified` says whether a LAN
address was actually seen. `relaySignal.ts` maps link signals to relay messages
for both ends. Tests: units with a fake RTCPeerConnection, one Chromium e2e with
two contexts over real WebRTC on loopback (`tests/e2e/companion.spec.ts`), one
Chromium e2e of the whole product, the phone app's own build against the site with
the real API, database and relay (`tests/e2e/companion-app.spec.ts`), and
the main Worker's `/api/relay` against the relay in workerd
(`apps/relay/test/integration.test.ts`).

**Browser host (automated tests, and an Android 17 emulator; not verified with a physical phone).**
`companion/host.ts` (`createCompanionHost`, made on first use by `services.companion()`; none without
Web Locks). `App` runs it from the account state (ADR 0024): signed in starts it or re-checks the phones,
signed out or accounts off stops it, so a visitor without an account makes no companion request (R-001).
While `/api/me` gives no answer, `App` asks again every 30 s, when the network returns and when the tab becomes visible, but never in a hidden tab:

- Start: `GET /api/devices`. 404 (accounts off), 401 (signed out) or no active device leaves it idle:
  no lock, no relay socket, no WebRTC. No usable answer: idle, and it asks again with backoff.
- One host tab: it runs only while holding the Web Lock `tbt.companion.host`; another tab shows
  `other-tab` and waits for the lock. `pagehide` releases it.
- Relay socket: `/api/relay` with subprotocol `tbt.companion.v1`. On an unexpected close it
  re-checks the devices (a refused upgrade looks like a plain close), then reconnects with backoff;
  never after 4001 `replaced`; 4003 stops it. It pings every 30 s and replaces a connection that
  stops answering. `peer online` for an active device makes one browser-role link; an offer that
  arrives before the device check answers is kept for it. An open LAN link outlives a relay outage.
- Lease (ADR 0021): while a phone is online it re-checks every 5 minutes (30 s after a failed or
  unanswered check), on a `revoked` push,
  on `visibilitychange` (to visible), `online` and wake from sleep (a 200 ms poll firing more than
  60 s late). A device no longer active loses its link; 401/403/404 stops the host. Network errors
  never extend it: every link drops 10 minutes after the last successful check, and a command that
  arrives after that is ignored.
- To the phone: `ready` and `snapshot` (runner snapshot, `allowed` per command, label, whole seconds left in a
  countdown or rest) on change, at most 5 per second, and a `result` for every `command` and `op`. Commands go through the
  shared dispatcher as source `phone`; Start, Resume and Retry answer `hidden` or `audio-locked`
  first and switch the PC to Train. Any op or command a newer phone knows and this site does not answers
  `unsupported`.
- Second screen (R-048): `live` (inputs and target) ten times a second in COUNTDOWN, ACTIVE and REST;
  `roundResult` when a round ends; `sessionResults`, then one `roundTraces` per poll, when the session
  ends. The host reads results from the core as the state changes, so they always match the state it
  sent. A phone that connects later gets them too, for as long as that state lasts. The inputs, the
  clock and the results come from `phoneFeed` in `app/services.ts`.
- Setup (R-047): `setup` (channel status with invert and deadzone, sound, the drill list, the chosen one and the drill as it would be trained)
  on connect and on every change. `app/phoneSetup.ts` runs the ops. The parts of the page stay the owners:
  `GamepadHost` and `SessionPanel` hand over calibration and the drill form while they are mounted, so a change
  from the phone goes through the same code, checks and saving as one made on the PC. Calibration ops answer
  `session-running` unless the session is idle or over; a cancel always passes. `detect` waits up to 20 s for a
  movement. The host itself cancels a waiting `detect` or range when a session starts on the PC and when the phone
  is gone, so a later press never remaps anything. The new `setup` is sent before the op's `result` (a drill
  choice follows with the next poll).
  `setDrill` is judged by the core, and its error text goes back to the phone. `liveIdle` turns on `live` outside a session.
- Past sessions (R-049): `historyList` answers with summaries, `historyGet` with the metrics and then one
  `roundTraces` per round, `historyDelete` deletes on the PC.
- Settings shows a Phone row (Connected with Disconnect, In use by another tab, Waiting for your
  phone, Disconnected, Replaced by another tab) only when the host is not idle.

**Phone app, web side (automated tests only, not verified on a phone).** `apps/companion/src`, React in a
Capacitor WebView. It imports the site's protocol, link, relay mapping, `StageChip`, `Button`, `Sheet` and
tokens through `@web`:

- `pairing.ts`: accepts only `${SITE_ORIGIN}/pair#c=<43 characters>`; makes the token on the phone and sends its
  hash. A repeated claim is identical; a 404 after a lost answer asks `/api/pair/status` first. It polls once a
  second, and less often (up to every 10 s) while there is no answer. Unpair, and Cancel during pairing, also call `/api/pair/unpair`; when Unpair gets no confirmation, the
  phone still forgets the token and says to remove it from the account on the PC. If it can't forget the token
  either, it stays paired, says so, and offers another try.
- `storage.ts`: the token and the device name, in the app's own `TokenStore` plugin only (Android Keystore, ADR
  0022). It rejects on every failure. At start-up an unreadable token shows Pair with Retry, not "unpaired".
- `relay.ts`: the phone's relay socket (token as a subprotocol, ping, backoff). 4001 stops it, 4003 means
  unpaired, and any other loss checks the token first (401 means unpaired).
- `session.ts`: one state for the screens (unpaired, pairing, permission, connecting, connected, replaced,
  incompatible, unpairing). It asks for Android's local-network permission before the first link, makes a link
  when the relay says the PC is online, and keeps an open link through a relay outage. When the app returns to
  the front, or the PC comes back, it checks the relay and the link at once; a link without an answer in 3 s is
  replaced. After a minute in the background the app closes the relay and
  the link (newer Androids freeze it sooner), and connects again when it is back in front. The screen stays awake while a session runs and the app is
  in front.
- `App.tsx`, `Remote.tsx`: Pair, Connecting, Remote and the Settings sheet. An older site sends no seconds: the
  Remote then shows the stage without them.
- `SecondScreen.tsx`: input bars with the target while a session runs, the last round's numbers while resting,
  and the site's `ResultsView` after it. Live values have their own subscription, so they redraw only the bars,
  and they disappear after 2.5 s without news. Results are kept in memory only, until the next session or the
  link's end; an open Results sheet comes back after a reconnect.
- `Setup.tsx`, `History.tsx`: two sheets between sessions, offered only when the PC sends its `setup` (an older
  site does not) and closed when a session starts. Setup shows a change once the PC has it; the drill editor is
  the site's own. A dragged slider sends one value at a time and always the last. Leaving a detection or a range
  cancels it on the PC. Past sessions are kept in memory only while open.
- `index.html` has a CSP whose only connection is the site's relay; the pairing API uses native HTTP. The site
  is fixed at build time (`VITE_SITE_ORIGIN`). `?demo=<state>` shows any screen on the dev server only.

## Optional accounts API (ADR 0024)

`apps/api` is the Worker for `/api/*` (shared with the feedback endpoint, ADR 0020). Account
routes live in `apps/api/src/auth/` and are each wrapped by `accountRoute()`: they answer 404
unless `ACCOUNTS_MODE` is `hidden` or `on`, the D1 binding exists, and the request origin is
exactly `SITE_ORIGIN`. Training never touches this code; the trainer works logged out.
`verify.ts` holds the only session and device-token checks (`authBrowser`, `authPhone`), which
`/api/relay` uses before forwarding to the companion relay (ADR 0021). Tests call
`handle(req, env, routes)` in Node against a real D1 from Miniflare (`src/test/d1.ts`). The
Worker has no runtime dependencies.

The pages live in `apps/web/src/features/account/`. `client.ts` holds the account state (`off`,
`signedOut`, `signedIn`) from `GET /api/me`, asked only on account pages or where someone signed in before; when a request fails or a static server answers, the
site shows no account UI and training is unaffected. `apps/api/src/test/stack.ts` runs the bundled
Worker in workerd with D1 and a stand-in Mailgun for `tests/e2e/account.spec.ts`.
