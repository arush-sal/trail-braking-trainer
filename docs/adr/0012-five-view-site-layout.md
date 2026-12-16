# 0012. Five-view site layout

- Status: accepted
- Date: 2026-12-13
- Requirements: R-001, R-018, R-027

## Context
The app was a single long page: input source, MOCK controls, readout, session,
controls, audio checks, device diagnostics, GT7 and core status, top to bottom.
The owner asked for the structure to follow the reference trainer site
trailbraking.uk, which is a client-routed SPA with a header nav in the order
Main, Device, Train, History, Guide.

## Decision
- We adopt the same views at clean paths: `/`, `/device`, `/train`, `/history`
  and `/guide`. The nav order is the same and the active link has
  `aria-current="page"`. Unknown paths render Main. Routing is a small
  `pushState`/`popstate` hook (`apps/web/src/app/route.ts`), with no router
  dependency. Hosting already falls back to the SPA (ADR 0008).
- We copy the structure only. All copy, styling (our dark high-contrast theme)
  and branding are our own. No text, assets, screenshots or donation links come
  from the reference site.
- All views stay mounted and the inactive ones are `hidden`. Input sources, the
  session runner, audio and keyboard/voice controls (R-018) keep running when
  the user switches pages mid-session. (Amended 2026-12-17, ADR 0013: leaving
  the Train view mid-session now pauses training.)
- Results render on History through a React portal from `SessionPanel`, so the
  recommendation state stays local. History holds only the current session, in
  this tab's memory (R-027). It is not a stored log.
- The pre-release honesty banner is shown on every view.

## Consequences
- E2E specs navigate to the view they exercise.
- Focus moves to the view heading on navigation, and `document.title` follows
  the view.

## Evidence / validation
`make test` (452 unit tests) and `make lint` pass. The e2e suite runs in
Chromium, Firefox and WebKit. One WebKit `timed hold` drill flake also
reproduces on unmodified master (2 of 4 repeats), so it predates this change.
