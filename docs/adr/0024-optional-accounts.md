# 0024. Optional user accounts for the Android companion

- Status: accepted (owner decision, 2026-12-22; narrows spec 1.1 "no account system" and instruction 5)
- Date: 2026-12-22
- Requirements: R-001, R-040, R-041, R-042, R-043
- Design: `docs/superpowers/specs/2026-12-22-user-accounts-design.md`

## Context
An Android companion app (ADRs 0021-0023) pairs with the in-browser trainer.
It acts as an in-rig remote, a setup screen away from the PC, and a second
screen for live readouts and history. The owner wants public user accounts, so
paired phones and browsers belong to a user who can see and revoke them.

Until now the spec forbade any backend or account system (spec 1.1,
instruction 5), and the site was static files only (ADR 0008).

The public launch (ADR 0020) adds the first Worker code, a feedback endpoint
on `/api/*`. Accounts build on that same Worker.

## Decision
- **Accounts are optional.** The trainer works fully logged out. Direct
  hardware use never needs the API (R-001 still holds). Sign-in only matters
  for pairing a phone.
- **Who can sign up:** anyone. Each account lists its browsers and their
  paired phones, and each can be revoked. Deleting the account removes
  everything.
- **Sign-in on the website:** an email link sent through Mailgun, nothing else
  (amended 2026-12-23, below). So every account has a verified email.
- **The Android app has no login.**
  - A signed-in browser shows a QR code with a single-use 2-minute code. The
    phone claims it with a hash of a token it generated itself.
  - The browser shows "Allow <device>?" next to a 4-digit number that the
    phone also shows. Only Allow activates the phone.
  - A phone controls only the browser it paired with (android-app owner
    decision).
- **Build:** our own TypeScript on the main Worker (`apps/api`), with no runtime
  dependencies. Accounts live in Cloudflare D1. No auth framework, no hosted
  identity provider.
- **Data kept:** email, browser labels and device names, and last-seen dates. No results, input traces or
  history ever reach the server. Every token is stored only as a SHA-256 hash.
- **Retention:** a daily scheduled job deletes accounts idle for one year.
- **Kill switch:** `ACCOUNTS_MODE` (`off` | `hidden` | `on`) gates the account routes only
  (`/api/feedback` stays ungated). Account routes also answer only on the
  production origin.
- **This narrows ADR 0008:** "no Worker code" becomes "Worker code for
  `/api/*` only" (shared with ADR 0020). Static assets are unchanged.
- **Impact on ADR 0010:** release previews can't exercise sign-in, because
  account cookies are tied to the production domain.
  Sign-in is tested locally against a stand-in Mailgun. The
  first production go-live is dark: the owner signs in, then turns accounts
  on. android-app's relay Durable Object lives in its own Worker, because
  Cloudflare generates no preview URLs for a Worker that implements a Durable
  Object.
- **Analytics (ADR 0009):** the beacon stays off `/account*` and `/pair*`. Codes only arrive by a fresh
  page load on those paths, never by in-app navigation, and pages strip them from the address immediately.
  Cloudflare's own per-path rule needs a paid plan, so the Worker does it (owner decision, 2026-12-23): it
  answers these paths with `Cache-Control: no-cache, no-transform`, which stops Cloudflare from injecting
  the script (https://developers.cloudflare.com/web-analytics/faq/), and with a CSP without the two
  analytics origins, so an injected script would not run. A `_headers` rule can't do this, because the
  pages are served as `/`. Up to v0.3.1 the script did load there; tested with the real script in three
  engines, it reported the page address without the code.
- **After sign-in (owner decision, 2026-12-23):** the email link's page opens Device, not Account, with a
  hint that offers pairing. The hint lives in memory only: no storage, gone after a reload or "Not now",
  and not shown once any browser of the account has a phone; Account always offers pairing. An Android
  browser gets "Get the Android app" instead, another touch device nothing (owner feedback, 2026-12-23:
  signed in on the phone itself, the hint asked to pair a phone that was already paired).
- **Ownership:** deployment-engg owns all deploy and release wiring.
  Android-app owns the relay Worker and the app. This ADR owns the account
  routes, the tables and the `/api/relay` entry.

## Consequences
- New attack surface: sessions, sign-in flows and pairing. The threat model
  is in `docs/security.md`.
- New outside processors: Mailgun (sign-in mail). It is
  disclosed on `/privacy`, along with the contact `tbt-admin@aru.sh`.
- The production database changes only after the owner approves a release
  (owner decision, 2026-12-22, in line with ADR 0010). A preview
  runs no migrations and cannot reach the database, because account routes
  answer only on the production origin. Migrations stay expand-only, so old code keeps
  working during promotion and after a rollback.
- Cron triggers are not applied by promoting a version, so the approved job
  must deploy them; the one-year retention depends on it.
- Owner tasks before go-live:
  - The D1 database.
  - Approval of the first deploy that carries account code.
  - Signing in on production with `ACCOUNTS_MODE=hidden` (routes work, no Sign-in
    link), then switching it to `on`.
- Account code merges to master only after the v0.2.0 tag.

## Amendment (2026-12-23): one public release
Owner decision: v0.3.0 ships history, accounts, the relay and the Android app
together, with `ACCOUNTS_MODE=on` and the Sign in link public. This replaces
the dark launch above (hidden first, then on). The owner checks the live site
right after approval, before announcing. The way back is the
`ACCOUNTS_MODE` variable (a redeploy of the same signed release), or a rollback to v0.2.1; `docs/accounts-deploy.md` has the
consequences of each. Accepted risk: sign-in, pairing and mail delivery meet
real services for the first time while already public.

## Amendment (2026-12-23): email link only
Owner decision: "remove the Google Sign-In. We only work with the Email Link".
Google and passkey sign-in were built and tested but never deployed. Their
code, tables and dependencies (`jose`, `@simplewebauthn/server`) are removed;
the history up to `2e2acfb` has them. The first migration was edited in place,
because no production database had run it.

Consequence: sign-in depends on Mailgun and on the daily mail cap
(`EMAIL_DAILY_CAP`, 200). When either fails, no new link can be
sent; links already sent still work, and people already signed in are not
affected.

## Evidence / validation
None yet. Live sign-in and pairing are recorded in
`docs/validation-log.md` only with evidence.
