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
- **Sign-in on the website:** Google, passkey, or an email link sent through
  Mailgun.
  - Every account has a verified email. Passkeys are added after the first
    sign-in.
  - Google links to an existing account by email only when Google is
    authoritative for the address (`@gmail.com`, or a Workspace `hd` claim).
    For any other address, an email link must be confirmed first.
- **The Android app has no login.**
  - A signed-in browser shows a QR code with a single-use 2-minute code. The
    phone claims it with a hash of a token it generated itself.
  - The browser shows "Allow <device>?" next to a 4-digit number that the
    phone also shows. Only Allow activates the phone.
  - A phone controls only the browser it paired with (android-app owner
    decision).
- **Build:** our own TypeScript on the main Worker (`apps/api`), using `jose`
  for Google ID tokens and `@simplewebauthn/server` for passkeys. Accounts
  live in Cloudflare D1. No auth framework, no hosted identity provider.
- **Data kept:** email, Google subject id, passkey public keys, browser
  labels and device names, and last-seen dates. No results, input traces or
  history ever reach the server. Every token is stored only as a SHA-256 hash.
- **Retention:** a daily scheduled job deletes accounts idle for one year.
- **Kill switch:** `ACCOUNTS_MODE` (`off` | `hidden` | `on`) gates the account routes only
  (`/api/feedback` stays ungated). Account routes also answer only on the
  production origin.
- **This narrows ADR 0008:** "no Worker code" becomes "Worker code for
  `/api/*` only" (shared with ADR 0020). Static assets are unchanged.
- **Impact on ADR 0010:** release previews can't exercise sign-in, because
  Google's redirect, passkeys and cookies are tied to the production domain.
  Sign-in is tested locally against stand-in Google and Mailgun servers. The
  first production go-live is dark: the owner signs in, then turns accounts
  on. android-app's relay Durable Object lives in its own Worker, because
  Cloudflare generates no preview URLs for a Worker that implements a Durable
  Object.
- **Analytics (ADR 0009):** the beacon is excluded from `/account*` and
  `/pair*` by a Web Analytics rule that the owner adds in the dashboard (Manage
  site > Advanced options > Add rule; supported for automatic injection, per
  https://developers.cloudflare.com/web-analytics/configuration-options/rules/).
  Codes only arrive by a fresh page load on those paths, never by in-app
  navigation, and pages strip them from the address immediately.
- **Ownership:** deployment-engg owns all deploy and release wiring.
  Android-app owns the relay Worker and the app. This ADR owns the account
  routes, the tables and the `/api/relay` entry.

## Consequences
- New attack surface: sessions, sign-in flows and pairing. The threat model
  is in `docs/security.md`.
- New outside processors: Mailgun (sign-in mail) and Google (when chosen).
  They are disclosed on `/privacy`, along with the contact `tbt-admin@aru.sh`.
- The production database changes only after the owner approves a release
  (owner decision, 2026-12-22, in line with ADR 0010). A preview
  runs no migrations and cannot reach the database, because account routes
  answer only on the production origin. Migrations stay expand-only, so old code keeps
  working during promotion and after a rollback.
- Cron triggers are not applied by promoting a version, so the approved job
  must deploy them; the one-year retention depends on it.
- Owner tasks before go-live:
  - A Google OAuth web client with redirect
    `https://trail-braking-trainer.aru.sh/api/auth/google/callback`.
  - The D1 database.
  - The `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` GitHub environment
    secrets (passed on upload, as in ADR 0020). Mailgun is shared with
    feedback.
  - The Web Analytics rule.
  - Approval of the first deploy that carries account code.
  - Signing in on production with `ACCOUNTS_MODE=hidden` (routes work, no Sign-in
    link), then switching it to `on`.
- Account code merges to master only after the v0.2.0 tag.

## Amendment (2026-12-23): one public release
Owner decision: v0.3.0 ships history, accounts, the relay and the Android app
together, with `ACCOUNTS_MODE=on` and the Sign in link public. This replaces
the dark launch above (hidden first, then on). The owner checks the live site
right after approval, before announcing. The way back is a patch release with
`ACCOUNTS_MODE=off`, or a rollback to v0.2.1; `docs/accounts-deploy.md` has the
consequences of each. Accepted risk: sign-in, pairing and mail delivery meet
real services for the first time while already public.

Starting a Google or passkey sign-in is now limited per IP (`RL_AUTH`),
because each start stores a row and needs no login.

## Evidence / validation
None yet. Live sign-in, passkeys and pairing are recorded in
`docs/validation-log.md` only with evidence.
