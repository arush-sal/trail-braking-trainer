# 0013. Cockpit v3 UI: native-first stack, no MOCK input, test input driver

- Status: accepted
- Date: 2026-12-16
- Requirements: R-001, R-018, R-027, R-029, R-037

## Context
The owner approved the Cockpit v3 design (`design/cockpit-v3/DESIGN.md` plus a
static, CSP-clean prototype). DESIGN.md section 3 targets Tailwind v4, shadcn
(Radix), class-variance-authority, tailwind-merge and anime.js. The rebuild is
phased; Phase A delivers tokens, fonts, base components, the app shell, the
overlay/shortcut policy and the removal of the MOCK input from the product.

## Decision
**Stack (deviation from DESIGN.md section 3).** Native-first:
- The prototype CSS (tokens, components, shell) is ported as plain CSS files in
  `apps/web/src/styles/`. Small React components in `apps/web/src/ui/` wrap
  native elements: `button` (variants, keycaps; `aria-disabled` keeps focus but
  rejects activation), `details` (Disclosure), `dialog` (Sheet), `input
  type=range` (Slider), radios (SegmentedControl), `button role=switch`
  (Switch), a Stepper and our own Toaster (one list, at most 3 messages, 5 s
  each; each toast is `role=status`, or `role=alert` for the error tone).
- No Tailwind, cva, tailwind-merge or anime.js: motion is CSS transitions and
  keyframes, and `prefers-reduced-motion` turns it off.
- No Radix in Phase A. A later phase may add Radix DropdownMenu only if the
  roving-focus More menu cannot be done natively.
- Why: no new runtime or build dependencies, no runtime style injection to
  patch around under `style-src 'self'` (Radix Select, scroll lock and Sonner
  inject CSS), and the prototype already proved the look with plain CSS.
- Sheets use a modal `<dialog>`: the browser moves and contains focus and Esc
  closes it; the component returns focus to the opener (or, if the opener is
  gone, to the visible view's heading) and locks page scroll with a
  reference-counted class on `<html>`, not an injected style.
  Exception (2026-12-17, owner request): the Train Change session sheet returns
  focus to its setup line (a `tabIndex=-1` paragraph beside the button), not
  to the button. On the button, Space would reactivate it (the native
  activation rule in `bindings.handleKey`) and reopen the sheet instead of
  pausing. The setup line is visible, next to where the user was, cannot be
  activated, and Tab reaches the button next; P and Esc work from it. The
  native-activation rule itself stays uniform (Sheet `returnFocus`).

**Theme.** Only `pace` ships (`:root`). The slate and charcoal token blocks stay
in `tokens.css` as unused alternates behind `[data-theme]`; there is no UI to
switch themes.

**Fonts.** Atkinson Hyperlegible (400, 400 italic, 700) and Barlow Condensed
(500, 600, 700, used for numerals) are self-hosted woff2 from the design folder,
bundled by Vite under `/assets/` (about 120 kB), so `font-src 'self'` holds. The
OFL licences ship in `public/fonts/`.

**MOCK input removed from the product.** No MOCK source option, no default
`'mock'` source and no follow/offset/noise/inject-overlap controls; MOCK wording
is gone from recovery guidance and panels. The default source is
Direct Device (a wheel, pedals or
gamepad). The synthetic generator moved to `apps/web/src/testing/`, and
the WASM overhead benchmark uses a local fixed frame. `tests/mock-collector`
(the GT7 collector mock server) stays as a test tool.

**Test input driver.**
- e2e-mode builds (`--mode e2e`) add `window.__tbtTest.driver` (start, stop,
  set follow/offset/noise, injectOverlap). App loads `src/testing/driver.ts` by
  a dynamic import inside `if (import.meta.env.MODE === 'e2e')`, so production
  drops it. The driver selects a hidden `test` source and feeds frames through
  the same `onFrame` -> `svc.pushFrame` boundary as the real sources, with
  `sourceId` `tbt-test-driver`. The header source pill reads "Test driver"
  with a "test" suffix (real sources say "connected" / "no input", or "not connected" for GT7).
- Production-bundle tests (`csp`, `smoke`, `recovery` under `make test-dist`)
  have no hooks: Playwright injects a fake Gamepad (`navigator.getGamepads`
  overridden by `addInitScript`), so the real Gamepad adapter path runs.
- `scripts/check-dist.sh` fails if a bundle contains a test-only marker
  (fixed strings in `scripts/test-only-markers.txt`: the hook name, the driver
  source id and the mock unit). It runs in `make build`, `make test-e2e`,
  `make test-dist` and `scripts/package-release.sh`, so no release tarball is
  packed unscanned. `make test-release` proves it rejects each marker and that
  packaging refuses such a bundle; `src/testing/markers.test.ts` pins the
  markers to the source so a rename fails a test instead of opening the gate.

**No banner; Settings.** There is no global pre-release strip. The honesty text
lives in Settings (header gear, every view) under "About this build", next to
"Hardware is unverified until recorded in docs/validation-log.md."; the header
source pill no longer says "unverified" (that read as a connection error); it
shows the source and its live state ("connected" / "no input"; GT7 "connected" /
"not connected"; "test" for the e2e driver), derived from the 10 Hz view state,
and the unverified note lives in About. Source loss, GT7 no-steering,
provisional steering markers and the History tab-memory note stay where they
matter. Settings holds the Sound (Check sound, shared with Device step 3), Keys, Voice and Speech rows, Diagnostics and Forget
saved setup; each opens its sheet on top (nested dialog, Esc closes only the
top). `App` owns the single gamepad adapter (`useGamepad`) and the Settings
sheet so it works from any view without touching a running session. Device ends
with a one-line pointer to Settings. No keyboard shortcut for Settings.

**Default voice.** Speech language defaults to en-GB regardless of browser
locale. Automatic ranking tiers: en-GB female (name heuristic `UK_FEMALE`,
since browsers expose no gender), other en-GB, other English, the rest; the
naturalness score orders voices within a tier and novelty voices rank last.
Network voices still need consent, so a network-only UK female is skipped
until it is allowed. An explicit voice choice always wins.

**Overlay and shortcut policy.** `bindings.handleKey` ignores events that are
already `defaultPrevented` and keys whose target is inside an open dialog,
popover or menu. Esc that closes a sheet therefore never stops the session; the
next Esc (outside the overlay) does. Keyboard learning follows the same rules:
it only captures keys from where the learn started (the page, or the overlay
it was started in, for a later Customize keys sheet); Enter/Space still
activate a focused button, link or summary; Esc cancels a learn and is never
learnable (reserved).

**State ownership.** All views stay mounted (`hidden`, ADR 0012), and sheets are
siblings of the views, so neither navigation nor opening/closing a sheet
unmounts anything. Owners are unchanged:
- App: input source, latest frame and readout, session runner and bridge, and
  the `test` source selection.
- DevicesPanel: gamepad adapter and mappings, alive while Gamepad is selected
  (Phase C: replaced by `useGamepad` in the Device view, alive for the page).
- Gt7Panel: the collector socket, alive while GT7 is selected.
- SessionPanel: the setup form, and results portalled into History.
Switching the source still unmounts the other source's panel, as before.
`App.state.test.tsx` proves these survive a tour of all five views plus a
sheet open/close.

## Consequences
- E2E specs drive input via `tests/e2e/input.ts` (driver or fake gamepad).
  The existing Firefox and WebKit skips in `tests/e2e/browsers.ts` stay.
- The phone command bar (Pause/Resume, Stop; 48 px keycaps, safe-area insets)
  shows at 640 px and below on every view while a session runs, so Stop is
  always one tap away.
- The per-view redesigns (Train, Device, History, Main, Guide) are later
  phases. Until then the existing content is restyled by token-based element
  rules (`styles/app.css`, "EXISTING CONTENT").

## Evidence / validation
Unit tests: `ui/ui.test.tsx`, `controls/bindings.test.ts` (overlay policy),
`app/App.test.tsx`, `app/App.state.test.tsx`, `testing/driver.test.ts`. E2E:
`shell.spec.ts` (one Esc closes the sheet only; the phone bar pauses) and
`csp.spec.ts` (fonts load, a sheet opens and closes, a gamepad session reaches
results, no CSP violations). No hardware, speech or sound claim changes:
these stay unverified until recorded in `docs/validation-log.md`.

## Phase B: Train view (2026-12-16)
Requirements: R-001, R-005, R-018, R-027.

- **Hero.** `features/train/`: a fused `StageChip` (hidden when IDLE; the
  countdown variant is the 3x5 light sequence plus numeral, driven by the
  core's `countdown` events; one persistent polite `role=status` announces each
  stage once, countdown seconds replace its text, Rest does not tick), "Round X
  of N", the instruction and Next cue, Pause/Resume and Stop keycaps (Start (G)
  when idle), and a More menu. Key chips and `aria-keyshortcuts` come from the
  live bindings. "Last command failed" appears only when the runner counts a
  real rejection (`runner.failures`): a toast plus a 6 s note.
- **Instruction source.** `instruction.ts` derives the text only from the
  setup the runner started the session with (`runner.active`; `runner.setup`
  is the edited-for-next form) and the core snapshot: timed phases from
  `elapsedMs` and the phase durations (phase `name` wins, otherwise generated
  from the target ramps), self-paced as the terminal target (no Next time),
  freeform as a neutral instruction.
- **More menu: native, no Radix.** A menu button plus a `role=menu` list with
  a roving tabindex (arrows, Home/End), Esc closes and returns focus, Tab and
  outside clicks close. Esc is consumed in the menu, and the bindings overlay
  policy already ignores keys inside `[role=menu]`, so it never stops the
  session. No new dependency; no CSP change.
- **Chart.** Custom SVG in two stacked layers: the static layer (lanes per
  drill channel, grid, ticks, phase bands, the core's desired trajectory from
  `bridge.previewSamples` as the dashed target, tolerance band) is React-rendered
  and memoized; the live layer (actual lines, playhead "2.4 s", riding labels
  "B 21 / 18" with collision avoidance, future shade) is its own SVG and
  compositing layer, written as SVG attributes with append-only path strings.
  Live writes happen in `requestAnimationFrame`, requested by a timer at most
  every 33 ms (100 ms under reduced motion) and only when the trace changed,
  and stop when the view or the tab is hidden. An always-on 60 Hz rAF loop was
  measured to starve the test driver's and the session bridge's timers under
  CPU load (more source-gap invalid attempts in `eyes-free.spec`); the
  timer-requested frame removed that regression.
- **Trace buffer.** `trace.ts` is fed once per bridge step with the snapshot
  and the latest frame from App's single ingestion boundary, so it records
  while the view is hidden. Time is the core's `elapsedMs` (a pause freezes
  it); stale, gap-flagged or missing frames are null points (the line breaks,
  values read n/a); it resets on PREPARE/COUNTDOWN and halves resolution at
  its cap (4096 points).
- **Deviation, LEDs, Inputs.** Signed primary-channel pp plus "in tolerance"
  or "outside", only while a timed round has a live target; the 15-LED strip
  is `aria-hidden` and hidden without deviation or overlap; overlap lights the
  three outer LEDs at each end steadily with text. Inputs show drill channels
  only (throttle also on overlap), n/a never 0, gauges via CSSOM custom
  properties and SVG attributes. Values update at App's 10 Hz display tick and
  freeze while PAUSED. Chart details hold a legend and a values table (every
  0.5 s); a polite text summary updates at most every 2 s.
- **Setup.** `SessionPanel` now renders a one-line summary plus a Change
  session `Sheet` holding the restyled form (mode, preset or controls, drill
  editor, sound, spoken feedback, rounds/rest, and under More options the
  countdown, round length, fluctuation alerts and the Core (WASM) status). The
  form state stays in `SessionPanel` (always mounted), so it survives closing
  the sheet and navigation, and the runner stays configured while the sheet is
  closed. Numbers use a new `NumberStepper` (a labelled number input between
  -/+ buttons) so they stay typeable. While the core is not ready, the Core
  status is shown inline under a placeholder.
- **Sound.** While the session audio is locked, one "Enable sound" button sits
  in the hero; while running only a subtle "Sound running" state remains.
- **Phones.** At 640 px and below the hero keys hide while a session runs; the
  sticky bar carries Pause/Resume, More and Stop, so nothing is doubled.
- **E2E port.** `playwright.config.ts` reads `E2E_PORT` (default 4173) for the
  base URL and the preview server; `csp.spec` and `gt7.spec` derive the page
  origin from it, so parallel worktrees do not share a server.
- **Review follow-ups.** The trace resets on a `roundStarted` event, a new
  round number or the core clock going back (with a 0 s countdown PREPARE and
  COUNTDOWN are never published); compaction keeps the first point of every
  gap and, if that frees nothing, cuts the oldest half as a prefix, so a gap is
  never bridged. The rest countdown keeps its remaining time across a pause, as
  the core does. The Chart details values table is built only while open, in
  one pass, with at most 50 time columns.
- **Rest debrief.** During REST the hero shows up to three numbers from the
  finished round's real results (mean error, share in tolerance, start delay),
  for the first drill channel that has them; metrics that are not applicable
  are left out. One 320 ms rise with a 60 ms stagger, none under reduced
  motion.
- **P: Change session.** P opens or closes the Change session sheet, also from
  inside it; it does nothing while the Train view is hidden or another dialog
  or menu is open. P is reserved (never a command binding, never learnable),
  handled in `controls/bindings` like Esc, and shown as a key chip on the
  button.

## Phase C: Device view, "Set up your rig" (2026-12-16)
Requirements: R-001, R-005, R-018, R-027.

- **Layout.** `features/device/DeviceView.tsx`: a sticky slim stepper (an `ol`
  of in-page anchor links; `aria-current="step"` follows the most visible
  section through IntersectionObserver, `useCurrentStep.ts`), then three
  sections (Pick input, Calibrate, Check sound) and one-line settings rows that
  open sheets. Sections, not a wizard: everything stays reachable. The old
  DevicesPanel and Controls dumps and the Device readout `dl` are gone; their
  logic moved into the new pieces.
- **Step checks** (`summaries.ts`, pure): 1 when a live frame carries any value
  (n/a does not count); 2 for Gamepad when brake is calibrated or every mapped
  channel is, never mid-capture, and for GT7 (and the test driver) once live
  brake arrives, since the collector already sends 0-100% values and there is
  nothing to calibrate; 3 when the session audio is running.
- **Pick input.** A summary line ("Direct Device 2 devices, input 60 Hz"; the
  frame rate stays visible here and the slow-input alert sits under it) and
  Change input, which reveals the source cards as a native radio group
  (Direct Device; GT7 collector "gt7.inputs.v1, unverified live; no
  steering"). Details holds the device list and the public-info suggestions.
  Selecting GT7 shows the restyled Gt7Panel, which reports its status for the
  summary. Gt7Panel still owns the socket and stays mounted while GT7 is the
  source; switching sources still closes it, as before.
- **One gamepad adapter for the page.** `useGamepad` creates the adapter once
  and polls only while Gamepad is the source. Mappings now also survive
  switching to GT7 and back (previously lost with the panel).
- **Calibrate cards** (`ChannelCard.tsx`): channel and status badges
  (unmapped / uncalibrated / calibrated / capturing), the Train pedal or dial
  gauge with a big value (n/a, never 0), a range bar in raw units (calibrated
  span, live capture span, current position, all CSSOM custom properties),
  a one-line hint, Calibrate range (Stop and Cancel while capturing), Detect
  (toggles to Stop detecting), Set center for steering, Invert, and Advanced
  (native device and kind selects, index stepper, deadzone range). Throttle is
  marked optional. For GT7 the cards show values only.
- **Range capture discard (adapter).** `cancelRangeCapture` drops the capture;
  the mapping is only ever changed by `stopRangeCapture`, so it stays exactly
  as before. A mapped device disconnecting mid-capture, `stop()` (source
  change) and remapping the channel to another control all discard the
  capture, so a partial range is never applied; a disconnect logs a
  `capture-cancelled` event and shows a toast. `captureRange` exposes the live
  min/max for the range bar.
- **Check sound.** Enable sound unlocks the same `SonifyEngine` Train uses
  (`services.sonify`); Test tone plays a new 300 ms 440 Hz `testTone()` on it;
  the volume slider sets its master gain. More options holds the session
  update/output latency readouts plus the existing AudioCheck and SonifyCheck
  audition panels (their own engines, unchanged).
- **Settings rows and sheets** (now in the Settings sheet, opened from the header gear). Keys, Voice and Speech summaries are generated
  from the live bindings, voice status and announcer. Customize keys
  (`KeysPanel`: keycaps, learn key/button; learning is scoped to the sheet and
  cancelled when it closes), Set up voice (`VoicePanel`: notice,
  acknowledgement, Enable, Check on-device speech; consent unchanged), Change
  speech (`SpeechPanel`: categories, style, radio blip, rate, voice, network
  consent, Test voice; behaviour unchanged, switches instead of checkboxes) and
  Diagnostics (an accordion of raw values, normalized and polling, visibility,
  source events, capabilities, Copy diagnostics report).
- **Responsive.** Cards 3-up, 2-up below 1100 px, 1-up below 600 px; at 390 px
  one column, 44 px targets, and the stepper stays on one line.
- **Evidence.** Unit: `adapter.test.ts`, `engine.test.ts`, `summaries.test.ts`,
  `useCurrentStep.test.tsx`, `DeviceView.test.tsx`, `ControlsPanel.test.tsx`,
  `App.state.test.tsx` (mappings across GT7 and back, GT7 socket and learned
  keys across navigation and all four Device sheets). E2E: `csp.spec` (Detect,
  Calibrate, Stop on a fake gamepad, the gauge moves, four sheets, no
  violations) and `device.spec` (Esc in a sheet never stops the session; a key
  learned in the sheet starts it). No hardware claim changes.

## Phase D: History "Debrief", Main, Guide and cleanup (2026-12-16)
Requirements: R-005, R-018, R-026, R-027.

- **Debrief** (`features/results/ResultsView.tsx`, `styles/history.css`; the h1
  is "Debrief", the nav item stays History). Head: "Review only, not needed
  while driving." and a session line from the real results (drill name from
  `results.drill`, or Freeform; attempts; completed). Focal area: a round list
  (an `ol` of buttons, `aria-current` on the selection; round/attempt, an
  outcome dot and word, the headline mean error of the first channel that has
  one, n/a otherwise) drives the per-channel desired-vs-actual charts, now drawn
  with the Train chart classes. The quiet zoom row (- + left right 0) keeps the
  keyboard support on the focused chart group; filtered trace, the data tables
  and the self-paced x-axis choice moved into a closed "Chart tools"
  disclosure. Four tiles: mean error, within tolerance (steering below it),
  start and end delay, only for metrics the round has; N/A shows as N/A with its
  reason under the value (and as a tooltip), never 0; an attempt without metrics
  says "Not measured: source lost" instead. Suggestions: one card per core
  recommendation; "Apply to next session" opens an inline confirm
  (`role=alertdialog`, non-modal, closed by default, focus moves to Confirm, Esc
  or Cancel return focus); only Confirm calls SessionPanel's existing
  `applyRecommendation`, so the change reaches the next session's form only.
  "More detail" (one closed disclosure) holds every metric table with the
  details switch and low-coverage marks, compare rounds (segmented channel and
  x-axis, round chips over hidden checkboxes) and trends.
- **The session line says "completed", not "scored"**, so the existing
  "no score/grade/overall anywhere" guard stays as strict as before.
- **Phones.** Below 900 px the round list becomes a chip grid so the chart stays
  near the top; below 600 px the chart uses a narrower viewBox (360 instead of
  640 units, chosen by a `matchMedia` hook) so tick labels stay at 12 px, and
  zoom keys are 44 px.
- **Entry motion.** The five reveal blocks rise 8 px over 240 ms with a 40 ms
  stagger, once per results view (the class is removed after the last block's
  `animationend`); none under reduced motion.
- **Main** (`app/views.tsx`, `styles/pages.css`). The h1 is the headline "Brake
  release, trained by ear." (still a direct child of the view, so navigation
  focus works), one sentence and Open Train. The hero never shows simulated
  numbers: with live input (any channel available in App's 10 Hz readout) it
  shows the real readout (Train pedal and dial gauges, n/a never 0) and, only
  while a timed round has a target, the signed deviation and LED strip; a
  "Pause live view" toggle freezes it. Without live input it shows a static
  SVG illustration (no values, badge and caption say Illustration); nothing
  animates, so it needs no pause control. Then three one-line quick start steps
  and three "What you train" cards.
- **Guide.** A 68ch reading column (the view itself, at the 18 px reading size,
  so the h1 lines up), five numbered sections with one visible sentence each and
  the rest of the previous text in closed disclosures; the illustration is
  reused in section 1; the "General guidance only, not coaching advice." note
  stays.
- **History empty state.** "No results yet. Run a session on Train." with a link
  and the tab-memory note (R-027).
- **Cleanup.** Removed `features/results/results.css`, the Phase A panel rule
  for view sections (and the Train/Device rules that only undid it), and the
  unused `.sources`, `.big`, `.toggle`, `.card` and `article` fallbacks. The
  remaining element fallbacks in `app.css` are still used by the drill editor,
  audio checks, keys/voice panels and core status; class-less radios and
  checkboxes are now drawn with tokens (`appearance: none`) instead of
  `accent-color`, so no default widget remains.
- **Evidence.** Unit: `results.test.tsx` (round list selection, tiles with N/A,
  apply/confirm/cancel/Esc, disclosures, entry motion), `views.test.tsx` (Main
  live vs illustration with no numbers, pause; Guide disclosures; empty state),
  `App.state.test.tsx` (results and an applied suggestion survive navigation and
  the sheets; the next session's difficulty changes). E2E: `drills.spec.ts`
  (graphs and metrics via the round list and More detail; a debrief flow: round
  2 redraws the chart, apply and confirm, the Change session sheet shows the new
  difficulty), `csp.spec.ts` (History disclosures, compare overlay, Main live
  hero and Guide disclosures without violations), `smoke.spec.ts` (Main switches
  from the illustration to the live readout). No hardware claim changes.

## Amendment: training pauses when the chart leaves the view (2026-12-17)
Owner request: "The feedback sound should stop, and training should pause the
moment the Train page's graph leaves the page scroll." This replaces the
ADR 0012 rule that the session and audio keep running on other views.
- **Trigger.** `TrainView` watches the chart (`IntersectionObserver`, out below
  25% visible, held 150 ms so scroll jitter never pauses), the view's own
  `visible` flag (another view) and `document.visibilityState` (tab hidden; both
  immediate). Only a transition from shown to not shown pauses; starting a
  session while the chart is away does not. A sheet over Train is a `<dialog>`
  above the page and leaves the chart intersecting, so it never pauses (no
  focus or dialog checks).
- **Sound and speech.** `sessionRunner.pauseOutOfView()` (a no-op unless pause
  is allowed: lead-in, COUNTDOWN, ACTIVE, REST) ramps every tone to 0 over 15 ms
  (`SonifyEngine.stop()`), drops queued and current non-critical speech
  (`announcer.stopNormal()`; critical alerts keep playing), then pauses through
  the normal command path. A pending Get ready lead-in or Set is cancelled
  (round 1: held). The spoken countdown is "Get ready ... Set ... Go!" (ADR
  0015 amendment); the chip lights still show 3, 2, 1. "Paused." is said once, as an alert (always on: the user may not be
  looking).
- **No auto-resume.** Back in view, a note ("Paused: chart was out of view.
  Press Space to resume.", the bound key) and one toast. Resume is the normal
  path, so the lead-in and countdown rules apply.
- **Consequences.** E2E specs inject input through the driver without leaving
  Train. On a 390x700 phone the chart sits near the end of the page and cannot
  fully leave the viewport by scrolling; shorter screens can.
- **Evidence.** Unit: `TrainView.test.tsx` (debounce, view and tab hidden, sheet
  open, note and toast, no auto-resume), `sessionRunner.test.ts`
  (`pauseOutOfView` per state), `engine.test.ts` (`stop()` ramp),
  `announcer.test.ts` (`stopNormal`). E2E: `train.spec.ts` (scroll out pauses
  and no tones are scheduled; back in view: note, still paused, Space resumes;
  another view pauses, the Settings sheet does not).

## Amendment: controller navigation (R-018, R-003)

- **Decision.** On a standard-mapping gamepad, L1/R1 (buttons 4/5) move to the
  previous/next top-bar view (no wrap, once per press, 250 ms debounce) and
  focus its heading, like a nav link. The D-pad (12/13, 15% of the viewport per
  press, auto-repeat) and each stick (Y only, 0.25 deadzone, about 1200 px/s at
  full deflection; whole steps under reduced motion) scroll the page, or the
  top open sheet. A candidate with any axis or button mapped as a training
  input (steering, brake or throttle) never scrolls; buttons that are training
  inputs or command buttons never navigate. Horizontal input (D-pad 14/15,
  free stick X past 0.5) moves focus to the previous/next visible, enabled
  control in DOM order inside the top open sheet or the visible view (a roving
  Tab, no wrap, auto-repeat), scrolled into view with the focus ring. A
  (button 0) presses the focused control (click; a select steps to its next
  enabled option, since a picker needs a user gesture); B (button 1) closes the
  top open sheet, as Close and Esc do, and does nothing when none is open.
  Settings > Keys has a
  "Controller navigation" switch (default on, saved only when off).
- **Safety.** L1/R1 do nothing while a session runs (PREPARE, COUNTDOWN,
  ACTIVE, REST, PAUSED): many wheels report their shift paddles as buttons 4/5,
  and leaving Train would trip the out-of-view pause mid-drive. Nothing is
  shown. They also do nothing while a modal sheet is open (nav links are inert
  then) or a gamepad button is being learned. A, B and focus moves are also
  off during a session (wheel buttons map there), except while a sheet is
  open: then focus moves only within that sheet and B closes it, so Settings
  stays usable mid-session. B only ever closes a dialog; it never sends a
  session command, so it can never stop a session. Inside an open sheet A, B
  and the D-pad belong to navigation even if the user bound them as command
  buttons (a B bound to Stop closes the sheet, no Stop); with no sheet open the
  user's bindings win. While a gamepad button is learned, all controller
  navigation is off; while a key is learned, everything is off except B, which
  cancels the learn and leaves the sheet open, as Esc does. Aria-disabled
  controls and anything inside [inert] or [hidden] are skipped by focus moves. Scrolling stays allowed
  during a session; the out-of-view pause covers the chart leaving the view.
- **Focus (2026-12-24).** Controller navigation, scrolling included, works only while
  the trainer's window has focus. With GT7 in a Remote Play window beside it, the
  D-pad and right stick belong to the game; scrolling the chart away would pause
  the session. Training input and learned command buttons work without focus.
- **Scope.** Standard mapping only: non-standard devices (many wheels) have no
  known L1/R1 or D-pad index; a later "learn" option can add them. It runs in
  the command-button poll (services), only while a standard pad is connected
  and the tab is visible; the training input path is untouched. That poll runs
  on its own 16 ms timer, not animation frames: rAF can be throttled while the
  page is visible (measured about 2 Hz in Playwright WebKit right after load;
  Safari Low Power Mode, occluded windows), and a short press would be missed.
- **Evidence.** Unit: `padNav.test.ts`, `services.test.ts`, `App.test.tsx`.
  E2E (fake standard pad, not hardware): `device.spec.ts`.

## Amendment: every enable has a disable; Disable sound (R-014, R-018, R-005)
Owner: "There is an Enable Sound option but no disable sound option anywhere.
Every setting that can be enabled should have a disable button also, and
vice-versa."
- **Pattern.** A Switch for persistent on/off settings; a button whose label
  flips for actions (Enable/Disable, Connect/Disconnect, Calibrate/Stop,
  Detect/Stop detecting, Turn preview audio on/off). No control is enable-only
  or disable-only. The audit found session sound to be the only gap.
- **Disable sound.** Wherever sound can be enabled (Train hero, Check sound in
  Device step 3 and the Settings Sound sheet: one `SoundCheck` component),
  running sound shows "Disable sound"; while off the button reads "Enable
  sound" again. The Train hero lamp reads "Sound off", the Check sound badge
  "Sound off", the Settings Sound row "Sound off. Press Enable sound to turn it
  back on." The Main view has no sound control (it never plays session audio);
  there is no separate phone bar for sound.
- **Semantics: mute, not suspend.** `SonifyEngine.setMuted(true)` sets the
  master gain to 0, halts sounding tones and schedules nothing new (tone
  updates, pulses, alerts, Test tone, previews) until unmuted. It emits to the
  engine's state listeners; `services` forwards the flag to the announcer
  (cancels speechSynthesis, stops the current clip, drops the queue, plays
  nothing new) and the keep-alive (stopped without changing the "Keep
  Bluetooth audio awake" setting). The AudioContext keeps running, so the
  session continues and Enable sound (a click) unmutes at once with no new
  unlock. Suspending was rejected: a suspended context is the "audio paused"
  failure path (spoken critical alert, warning badge), and Built-in clips
  would fall back to speechSynthesis, so it would not be a real off. Test tone
  turns sound back on (it is a request to hear something).
- **Everything goes quiet.** Mute also stops alert, test-tone and blip
  notes already scheduled (no late note after unmuting), and Disable sound
  suspends the Pitch and Sonification preview engines and marks them off.
  Enable sound leaves the previews off; the user turns them back on.
- **Not persisted.** The mute lives in memory only and every page load starts
  unmuted. Sound needs an Enable sound gesture on every load anyway, and a
  saved mute would let a later session start silently for an eyes-free user
  who forgot it (R-005 honesty). It is a session action, not a setting.
- **Safety while off (R-005).** Nothing is heard, but nothing is hidden: the
  Train view still shows source loss in its alert region, the stage chip still
  shows the countdown, and the announcer still sends the always-on `alerts`
  category and critical lines (source lost, rejections, mic state) to the
  aria-live region for screen readers, unless the page already announces them.
  "Already announces" means the Train stage chip is on screen: Train is the
  shown view (it stays mounted, hidden, on other views) and the chip is laid
  out. On Device or any other view these lines reach the live region once.
- **Evidence.** Unit: `engine.test.ts` (session mute), `keepAlive.test.ts`,
  `announcer.test.ts` (session mute), `services.test.ts` (forwarding, not
  saved), `summaries.test.ts`, `TrainView.test.tsx`, `DeviceView.test.tsx`.
  e2e: `train.spec.ts` (no tone updates, pulses, alerts, clips, speech or
  keep-alive while off; all resume after Enable sound mid-session),
  `csp.spec.ts` (Train hero and Settings Sound toggles, no violations). Real
  speakers and headphones are unverified (`docs/validation-log.md`).
