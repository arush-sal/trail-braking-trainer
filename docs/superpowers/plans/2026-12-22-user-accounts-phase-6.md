# User accounts: phase 6 (web pages and end-to-end tests)

**Goal:** `/account`, `/account/email`, `/pair` and `/privacy` on top of the phase 2-5 API, in the
Cockpit v3 style, tested against the real Worker.

**Spec:** design doc "Web UI" and "Verification". Requirements R-040..R-043.

## Decisions
- Off-nav routes (`nav: false`), like `/feedback`. The header (or the Menu sheet below 900 px)
  shows Account when signed in, and Sign in once `ACCOUNTS_PUBLIC` is true. An ordinary visit makes
  no `/api` request.
- One focal action per state: the sign-in buttons, then Pair a phone.
- The sign-in token is taken out of the address in `main.tsx`, before anything renders.
- The QR stays dark on light, because cameras read inverted codes poorly. Library: `uqr` 0.1.3
  (MIT, no dependencies), drawn as our own SVG, so the CSP is unchanged.
- `/privacy` describes accounts only while accounts are on.

## Tests
- `client.test.ts`, `PairSheet.test.tsx`: account state, token stripping, the pairing steps,
  late replies.
- `tests/e2e/account.spec.ts` (Chromium): the bundled Worker in workerd, real D1, the production
  CSP, stand-in Mailgun and Google, a virtual passkey authenticator, a simulated phone. This is
  also the workerd smoke test for `jose` and `@simplewebauthn/server`.
- `tests/e2e/account-pages.spec.ts` (every browser): off, hidden and public modes, the phone layout.

## Review (Codex, 2026-12-22)
Nine findings, all applied: lost and refused Allow replies, late email sign-ins moving the visitor off
another page, overlapping passkey prompts, wrong messages for server errors, a failed first load shown
as "not available", the pairing question read out, polling that stopped too late, and the cookie line
on `/privacy`.

## Left for later
- android-app's companion host: call `svc.companion()?.start()` once signed in, `refresh()` after
  Allow, Unpair and Remove browser, and `stop()` on sign-out and account deletion. Its branch must
  land first.
- Phase 7, the deploy handoff: written, `docs/accounts-deploy.md`. The wiring itself is
  deployment-engg's, after the v0.2.0 tag.
- Real Google, Mailgun, phone and authenticator checks, recorded in `docs/validation-log.md`.
