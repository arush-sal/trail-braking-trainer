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

**Theme.** Only `pace` ships (`:root`). The slate and charcoal token blocks stay
in `tokens.css` as unused alternates behind `[data-theme]`; there is no UI to
switch themes.

**Fonts.** Atkinson Hyperlegible (400, 400 italic, 700) and Barlow Condensed
(500, 600, 700, used for numerals) are self-hosted woff2 from the design folder,
bundled by Vite under `/assets/` (about 120 kB), so `font-src 'self'` holds. The
OFL licences ship in `public/fonts/`.

**MOCK input removed from the product.** No MOCK source option, no default
`'mock'` source and no follow/offset/noise/inject-overlap controls; MOCK wording
is gone from the banner, recovery guidance and panels. The default source is
Gamepad / wheel. The synthetic generator moved to `apps/web/src/testing/`, and
the WASM overhead benchmark uses a local fixed frame. `tests/mock-collector`
(the GT7 collector mock server) stays as a test tool.

**Test input driver.**
- e2e-mode builds (`--mode e2e`) add `window.__tbtTest.driver` (start, stop,
  set follow/offset/noise, injectOverlap). App loads `src/testing/driver.ts` by
  a dynamic import inside `if (import.meta.env.MODE === 'e2e')`, so production
  drops it. The driver selects a hidden `test` source and feeds frames through
  the same `onFrame` -> `svc.pushFrame` boundary as the real sources, with
  `sourceId` `tbt-test-driver`. The header source pill reads "Test driver"
  with a "test" suffix (real sources say "unverified").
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

**Banner.** One line on every view, "Pre-release: hardware unverified; results
stay in this tab only.", with a "Full note" disclosure holding the full honesty
text. Source loss and GT7 no-steering are still stated in the panels and alerts
where they matter.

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
- DevicesPanel: gamepad adapter and mappings, alive while Gamepad is selected.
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
