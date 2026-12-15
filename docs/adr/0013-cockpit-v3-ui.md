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
