# User accounts + phone pairing: design

- Date: 2026-12-22
- Status: approved by the owner (2026-12-22)
- ADR: 0024
- Amended 2026-12-23: email link only. Google and passkey sign-in below are removed (ADR 0024).
- Requirements: R-001, R-040, R-041, R-042, R-043
- Plan: `docs/superpowers/plans/2026-12-22-user-accounts-phase-1-2.md`

## Context

The android-app session is building a Capacitor Android companion app. It pairs with
the in-browser trainer to give the user an in-rig remote, setup away from the PC,
second-screen live readouts, and history. The owner wants public user accounts
(anyone can sign up) so paired phones and browsers belong to a user who can see and
revoke them.

Today the site is static files only: an assets-only Cloudflare Worker with no server
code (ADR 0008). Spec 1.1 and instruction 5, R-001 and `docs/security.md` forbid a
backend and accounts. This work changes that principle on purpose (owner decision,
2026-12-22) and keeps everything else intact: the trainer still works fully logged
out, and session results are never stored on the server.

## Owner decisions (2026-12-22)

- Audience: public. Anyone can create an account, and each account lists its paired
  phones and browsers, each revocable.
- Website sign-in: Google, passkey, email link. The Android app has no login: it pairs
  with the signed-in account through the browser.
- Every account has a verified email. Passkeys are added after sign-in, as a faster way
  back in. A lost passkey is recovered with an email link.
- Email sender: Mailgun.
- Build approach A: our own TypeScript on the Worker, with `jose` (Google ID tokens)
  and `@simplewebauthn/server` (passkeys). No auth framework, no hosted IdP.
- Via android-app: a phone controls only the browser it paired with, and both must be on
  the same LAN. The proposed transport is a LAN-only WebRTC data channel, with the
  relay used only for signaling (pending owner confirmation). Distribution is a GitHub
  Releases APK. History is browser-local, for everyone.
- Verification: prod + kill switch, no staging site. Release previews can't test auth;
  the first go-live is dark (`ACCOUNTS_MODE=hidden`), the owner signs in on prod, then
  switches to `on` and announces.
- Analytics: the beacon is excluded from `/account*` and `/pair*` by a Web Analytics rule
  (owner sets it in the dashboard; phase 1 confirms it is supported and documents it),
  and the page still strips codes from the URL at once.
- Privacy contact: `tbt-admin@aru.sh`.
- Retention: accounts idle for 1 year (no sign-in, no phone use) are deleted by a daily
  Cron Trigger, with no warning email.

## Goals / non-goals / anti-goals

- Goals: optional sign-in (3 methods), one account per verified email, a device list
  (browsers + their phones) with revoke, account delete, QR phone pairing with browser
  approval + a matching confirmation number, shared auth helpers for the relay, and a
  privacy notice.
- Non-goals: passwords, a login in the app, server-side results, traces or history
  (android ADR 0023), setup sync, admin console, data export file, captcha (add if abuse
  shows up), passkey rename.
- Anti-goals: the trainer needs login for direct hardware use; any session data reaches
  the server outside the relay's in-transit signaling; any third-party script beyond the
  already-accepted Cloudflare beacon (ADR 0009); account enumeration through sign-in
  responses; a sign-in token or pairing code reaching a third party.

## Approaches considered

- **A. Own code + `jose` + `@simplewebauthn/server` (picked).** We control the
  tables that phone pairing shares, store the minimum, and keep the dependency tree
  small. Cost: we own ~500-800 lines of security-sensitive glue and its tests.
- B. Better Auth: least code, but a large, fast-moving dependency with its own schema.
  Pairing would still be custom.
- Hosted IdP (Auth0/Clerk/Firebase): dropped. Its own emails clash with Mailgun, its
  scripts would loosen the CSP, and every user's data would sit with a third party.

## Ownership split with android-app session (agreed by message)

- **Mine (ADR 0024, R-040..R-043):** main Worker entry; D1 tables below; all
  `/api/auth/*`, `/api/me`, `/api/devices*`, `/api/pair/*`; the `/account`, `/pair` and
  `/privacy` pages; the QR + Allow UI; helpers in `apps/api/src/auth/verify.ts`:
  `authBrowser(env, request) -> {userId, webSessionId, browserId} | null` (cookies, plus an
  exact Origin check on upgrades and state-changing calls) and `authPhone(env, token) ->
  {userId, deviceId, browserId} | null` (active devices only); the revoke hook.
- **android-app (ADR 0021 pairing/relay protocol, 0022 Capacitor app, 0023 browser-local
  history, R-044+):** the relay DO in its **own Worker** (`trail-braking-trainer-relay`),
  bound from the main Worker with `script_name`. Reason: Cloudflare generates no version
  preview URLs for a Worker that implements a DO, and ADR 0010 depends on them. Also the
  phone app, the browser relay client, Keystore token storage, and browser-enforced
  authorization leases (a revoke is best-effort against a live peer-to-peer channel).
- **Revoke hook:** on phone unpair, browser remove, sign-out and account delete, call
  `RELAY.get(idFromName(userId)).fetch('https://relay/internal/revoke', POST
  {deviceId} | {browserId} | {webSessionId} | {all: true})`. It is best-effort and
  skipped when the `RELAY` binding is absent. The DO checks D1 on connect; leases cover
  live channels.
- Spec 1.1: I land my amendment first (phase 1), and android rebases its history amendment on it.

## Design

### Runtime and layout
- Routes match exact paths (the shared `apps/api` route table, ADR 0020). Ids travel in the
  JSON body or a query string, never in the path. Every account route is wrapped by
  `accountRoute()` (`src/auth/gate.ts`).
- Shared Worker with the public-launch session (deployment-engg, v0.2.0, its ADR 0020,
  R-038 feedback, R-039 public-ready site): it creates the `apps/api` workspace skeleton
  (entry, `/api/*` route table, API-header helper, Mailgun client module) for
  `/api/feedback`, and owns all deploy wiring (prebuilt Build Output via `cf --prebuilt`,
  secrets from GitHub environment secrets via `--secrets-file` on every upload, verify-release).
  Accounts code adds modules inside it and merges to master only after the v0.2.0 tag.
- Workspace `apps/api` (TypeScript, Workers runtime), picked up by the root `apps/*`
  glob. Entry `apps/api/src/index.ts`: `/api/*` is handled, everything else goes to
  `env.ASSETS.fetch`.
- Migrations are expand-only (additive, backward compatible). Preview versions share
  production bindings, so the preview upload applies migrations before code, and old
  code keeps serving production until promote.
- Deploy wiring (owned by deployment-engg; `deploy/cloudflare.config.ts`: `main`, `assets.run_worker_first:
  ["/api/*"]`, D1 `DB`, rate-limit bindings `RL_EMAIL` and `RL_PAIR`, `RELAY`, secrets `GOOGLE_CLIENT_ID`,
  `GOOGLE_CLIENT_SECRET`, `MAILGUN_API_KEY`, `MAILGUN_DOMAIN`, `MAILGUN_API_BASE`,
  vars `SITE_ORIGIN`, `ACCOUNTS_MODE`, `EMAIL_DAILY_CAP`) is added by deployment-engg
  after v0.2.0 (phase 7 handoff). Account code merges only after the v0.2.0 tag. `cf
  deploy` auto-provisions resources by default; deploys must disable that, because the
  owner creates D1 and secrets.
- Kill switch `ACCOUNTS_MODE` (`off` | `hidden` | `on`; unset = `off`), on the account
  routes only (`/api/auth/*`, `/api/me`, `/api/devices*`, `/api/pair/*`, `/api/account`,
  `/api/relay`; `/api/feedback` is not gated):
  - `off`: every account route returns 404, and the SPA shows no account UI.
  - `hidden`: the routes work, but the header shows no Sign-in link. `/account` is
    reachable by URL, so the owner can sign in and test pairing on prod (dark launch).
  - `on`: public.
  - The SPA learns the mode from `GET /api/me`: a 404 means off, and a 401 body
    `{error: "signed_out", mode}` carries hidden or on.
- Static CSP: no new origins. Google is a top-level navigation, WebAuthn is a browser
  API, Mailgun is server-side. Worker responses set their own headers (`_headers`
  covers static assets only): `Cache-Control: no-store`, `X-Content-Type-Options:
  nosniff`, `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`,
  `Referrer-Policy: no-referrer`.
- Auth only works on `SITE_ORIGIN`. Other hosts get 404 on account routes.

### Data (D1; migrations in `apps/api/migrations/`; FKs on, every child `ON DELETE CASCADE`)
- `users(id, email UNIQUE lowercased, google_sub UNIQUE NULL, created_at,
  last_active_at)`. A row is created only after the email is proven. `last_active_at` is
  set on every sign-in (`startSession`) and bumped, at most daily, on session refresh
  and on `authPhone` success.
- `passkeys(credential_id PK, user_id->users, public_key, counter, transports,
  created_at, last_used_at)`.
- `browsers(id PK, user_id->users, label, created_at, last_seen_at)`: stable browser
  identity, so a pair survives sign-out/sign-in. The id lives in cookie
  `__Host-tbt_browser` (HttpOnly, Secure, SameSite=Lax, Path=/, Max-Age 400 days). It is
  set at sign-in if absent and never cleared on sign-out; if it belongs to another user,
  a new id is issued. It grants nothing without a session.
- `web_sessions(id, user_id->users, browser_id->browsers, token_hash UNIQUE,
  created_at, last_seen_at, expires_at)`.
- `devices(id, user_id->users, browser_id->browsers, name, token_hash UNIQUE,
  status 'pending'|'active'|'denied', created_at, last_seen_at)`. `authPhone` accepts only
  `active`. `denied` rows are kept so the phone's status poll can report `denied`, and the
  cron prunes them.
- `pairing_codes(id, code_hash UNIQUE, user_id->users, browser_id->browsers,
  device_id NULL->devices ON DELETE SET NULL, confirm NULL,
  state 'open'|'claimed'|'approved'|'denied', expires_at)`. `confirm` (4 digits, not
  secret) is stored at claim, so the browser's poll can show it.
- `auth_challenges(id, kind 'oauth'|'webauthn-reg'|'webauthn-login'|'google-confirm',
  value, extra JSON, user_id NULL, browser_id NULL, expires_at)`: single use, deleted
  on consume. The cookie `__Host-tbt_chal` (HttpOnly, Secure, SameSite=Lax, Path=/) holds
  only the id. Lifetime is 10 min, or 15 min for `google-confirm` to match its email link.
- `email_links(token_hash PK, email, purpose 'signin'|'google-confirm',
  challenge_id NULL, expires_at)`: deleted on use. Account delete also deletes rows by email.
- `email_sends(email_hash, sent_at)`: rate-limit ledger, pruned after 24 h.
- Secrets (session, email, pairing code, device token) are 32 random bytes, base64url,
  stored only as SHA-256. Every consume or transition is one conditional
  `UPDATE/DELETE ... WHERE state=? AND expires_at>? RETURNING`, so two racers cannot
  both win.
- Daily Cron Trigger (`scheduled` handler): delete users with `last_active_at` older than
  365 days (cascade, plus `email_links` by email), then prune every expired row
  (sessions, codes, challenges, email links, `email_sends` older than 24 h, `pending` and
  `denied` devices older than 1 hour). One job, no per-route pruning.

### Browser session and CSRF
- Cookie `__Host-tbt_session` (HttpOnly, Secure, SameSite=Lax, Path=/, Max-Age 400 days,
  the browser cap). The real lifetime is server-side: 30-day idle expiry in D1, refreshed
  at most daily, so the cookie never needs re-issuing.
- State-changing `/api/*` browser calls require `Origin == SITE_ORIGIN` and
  `Content-Type: application/json`. GETs don't check Origin and change no account
  state. The one exception is the Google top-level navigation pair
  (`/api/auth/google/start` and `/callback`). Start only writes a single-use challenge;
  callback is protected by state bound to the `__Host-tbt_chal` cookie, plus PKCE and
  nonce. `/api/pair/claim` and `/api/pair/status` (native app, no Origin) are
  authenticated by code and token instead, and rate-limited.
- Sensitive actions (add passkey, delete account) need a recent sign-in: the session is
  younger than 15 minutes, otherwise the UI asks to sign in again.
- `GET /api/me` -> `{email, passkeys[], browsers[{..., phones[]}]}` or 401.
  `POST /api/auth/signout` deletes the session, deletes this browser's open pairing
  codes, and calls the revoke hook `{webSessionId}`.

### Sign-in methods
- **Email link:** `POST /api/auth/email/start {email}` always returns the same 202. Limits:
  the Workers rate-limit binding per IP (coarse, per location), at most 5 per email per
  hour and `EMAIL_DAILY_CAP` overall per day (both from `email_sends`). Mailgun HTTP API
  via `fetch`, with click and open tracking off. The link is
  `SITE_ORIGIN/account/email#t=<token>` (15-min TTL). The page reads and immediately
  strips the fragment (`history.replaceState`), calls the non-consuming
  `POST /api/auth/email/peek {token}` -> `{email}`, and shows "Sign in as <email>"
  (helps spot a login-CSRF link). The button calls `POST /api/auth/email/finish
  {token}`, which consumes the link, creates the user if new, and starts a session.
- **Google:** `GET /api/auth/google/start` stores state, PKCE verifier and nonce in
  `auth_challenges`; scopes are `openid email`. `GET /api/auth/google/callback`
  compares state (constant-time), consumes the challenge, exchanges the code via `fetch`,
  and verifies the ID token with `jose` (Google JWKS, `iss`, `aud`, `exp`, `nonce`,
  `email_verified`).
  - A known `google_sub` signs in.
  - Otherwise, when Google is authoritative for the email (`@gmail.com`, or an `hd`
    claim), link to the user with that email or create one.
  - Otherwise, send a `google-confirm` email link and show "Check your email". The
    `google-confirm` challenge (`google_sub`, email) stays in `auth_challenges`, and its id
    goes in `__Host-tbt_chal`. Finish succeeds only in the browser that holds that cookie
    and only when the email-link row's `challenge_id` matches. It then links `google_sub`
    and signs in. A link opened in another browser says "Open this link in the browser
    where you chose Google".
  - Issuer, token and JWKS URLs can be overridden by env, for the mock IdP in tests only.
- **Passkeys:** add while signed in with a recent sign-in
  (`/api/auth/passkey/register/{options,verify}`); sign in with discoverable credentials
  (`/api/auth/passkey/login/{options,verify}`). Challenges are single-use
  `auth_challenges` rows bound to kind (and to user for registration).
  `@simplewebauthn/server` verifies with expectedOrigin `SITE_ORIGIN`, rpID equal to its
  host, and `userVerification: 'required'`. The browser uses native
  `PublicKeyCredential.parse*OptionsFromJSON` and `toJSON()`, and the passkey option is
  hidden when those are missing. `POST /api/auth/passkey/remove {id}` (own rows, Origin +
  JSON) removes one from the Account view.

### Phone pairing (no app login)
1. A signed-in browser: `POST /api/pair/start` -> `{codeId, code, expiresAt}` (2-min
   TTL, single use, bound to this `browser_id`). It shows a QR of
   `SITE_ORIGIN/pair#c=<code>` plus a countdown.
2. The phone generates a 32-byte token and calls `POST /api/pair/claim {code, deviceName,
   tokenHash}`. This creates a `pending` device, moves the code `open -> claimed`,
   stores `confirm` (4 random digits) on the code row, and returns `{confirm}`.
   Rate-limited per IP.
3. The browser polls `GET /api/pair/poll?codeId=<id>` at 1 Hz and shows "Allow <deviceName>?
   Check the phone shows <confirm>". `POST /api/pair/approve|deny {codeId}` is allowed
   only from the browser that started the code. It is one conditional UPDATE on
   `state='claimed' AND expires_at>now AND browser_id=?`, and moves the code to
   `approved` (device `active`) or `denied` (device `denied`).
4. The phone polls `POST /api/pair/status` (`Authorization: Bearer <token>`) at 1 Hz and
   gets `pending|active|denied|expired`. The token never appears in a server response,
   and after claim it travels only as a bearer header or subprotocol entry, never in a
   URL.
- The device is bound to the code's `browser_id`. Sign-out followed by sign-in on the same
  browser keeps the pair. Sign-out cancels open codes.
- `/pair` with no app installed shows "Scan with the Trail Braking Trainer app" + a GitHub
  Releases link and strips the fragment. Android App Links (`/.well-known/assetlinks.json`)
  are added if android-app supplies the fingerprint.

### Relay entry (mine, ~20 lines; the DO itself is android-app's)
- `GET /api/relay` (WebSocket upgrade). Browser: `authBrowser` (cookies + exact Origin).
  Phone: `authPhone` with the token from `Sec-WebSocket-Protocol: tbt.companion.v1,
  bearer.<base64url token>` (no token in the URL, no Origin check: the bearer isn't
  ambient). The route strips any client `X-Tbt-*`, and adds `X-Tbt-Role`
  (browser|phone), `X-Tbt-User`, `X-Tbt-Browser`, `X-Tbt-Device` (phone) and
  `X-Tbt-Session` (browser, the webSessionId). It removes every `bearer.*` entry from
  `Sec-WebSocket-Protocol`, so only `tbt.companion.v1` is forwarded, then forwards to
  `RELAY.get(idFromName(userId)).fetch(req)`. 401 on failure.
- `GET /api/devices` (browser) -> `[{deviceId, status}]` for this browser only, or 401
  when the session is gone. It is cheap: one indexed query on `devices(browser_id)`. The browser's lease check calls it every 5 min and on relay
  `revoked` pushes (ADR 0021).
- QR payload format (agreed): `${SITE_ORIGIN}/pair#c=<43-char base64url code>`.

### Device list, revoke, delete
- `POST /api/pair/unpair` (from the phone, bearer token, rate-limited like status) -> deletes that
  phone, ends a code still waiting for Allow, + revoke `{deviceId}`; 401 when already gone.
- `POST /api/devices/phone/remove {id}` (own rows) -> delete + revoke `{deviceId}`.
- `POST /api/devices/browser/remove {id}` ("Remove browser") -> delete the browser, which
  cascades to its sessions, codes and phones, + revoke `{browserId}`. Removing the
  current browser clears its cookies.
- `POST /api/account/delete {email}` (typed confirmation + recent sign-in) -> delete the user
  (cascade) + `email_links` by email + revoke `{all: true}` + clear cookies.

### Web UI
- A header "Sign in" link (an email chip when signed in) goes to a new `/account` route.
  It is not one of the five nav views (ADR 0012 unchanged). Nothing else gates on login.
- Signed out: Continue with Google, Sign in with passkey, Email me a link.
- Signed in: email; Passkeys (add, remove); Browsers (label, last seen, "This browser",
  Remove), each with its phones nested (name, last seen, Unpair); Pair a phone with this
  browser (QR, countdown, Allow/Deny with the confirm number); Sign out; Delete account;
  Privacy link.
- Style: Cockpit v3 (ADR 0013), spacious, few words. QR encoding uses one small pinned
  dependency (builder picks), rendered as SVG under the existing CSP.
- `/privacy` (static): what is stored, the processors (Cloudflare incl. the Web Analytics
  beacon on other pages, Mailgun, Google when used), that no results or traces are
  stored, how to delete, contact `tbt-admin@aru.sh`, and deletion after 1 year idle.

### Docs / governance
- ADR 0024: accounts, Worker code, D1, Mailgun; amends ADR 0008 "no Worker script" and
  notes the impact on ADR 0010 previews.
- Spec 1.1 + instruction 5: "no account system" becomes "optional accounts for
  companion pairing only; the trainer works logged out; no results on the server". The
  ban on cross-session training history stays; android-app's ADR 0023 amends it. R-001
  wording kept ("no backend required for direct hardware use").
- R-040 sign-in + email-anchored accounts; R-041 device list/revoke/delete; R-042
  pairing codes + approval + confirm number; R-043 privacy notice + data minimization.
- `docs/security.md`: a labelled *planned* threat model (phase 1). The current-state text,
  `SECURITY.md` scope, README and `docs/architecture.md` change when the code ships
  (phase 2+).
- Design doc committed at `docs/superpowers/specs/2026-12-22-user-accounts-design.md`.

### Owner tasks (outward-facing: never done by an agent)
- Google Cloud OAuth client (web), redirect `https://trail-braking-trainer.aru.sh/api/auth/google/callback`.
- Mailgun: shared with feedback (deployment-engg owner actions: sending subdomain + scoped key, tracking off). Nothing extra unless sign-in mail gets its own domain.
- Secrets `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` go in the GitHub `preview` and
  `production` environment secrets, passed on upload (the deployment-engg mechanism).
  Mailgun secrets are shared with feedback.
- Cloudflare: create the D1 database, add the Web Analytics rule excluding
  `/account*` and `/pair*`, approve the first deploy that carries Worker code, sign in on
  prod with `ACCOUNTS_MODE=hidden`, then switch it to `on`.


## Decided for the builder
Test harness: plain vitest with Miniflare (D1, workerd). `@cloudflare/vitest-pool-workers`
0.23 needs vitest ^4.1, and the repo runs 5.1.2.

## Left to the builder
QR lib, handler structure, D1 migration tooling via `cf`, mock
OIDC + mock Mailgun servers, Account view layout within Cockpit v3, browser label text.

## Phases (one branch + PR + CI green + Codex review + merge each)
1. **Docs:** design doc, ADR 0024, spec/R-001 amendment, R-040..R-043, security.md.
2. **Accounts core on deployment-engg's `apps/api` skeleton:** Miniflare + D1 harness,
   schema + migrations, sessions + browser cookie, Origin guard, the account-route gate
   (`ACCOUNTS_MODE` + `SITE_ORIGIN`), `authBrowser`/`authPhone`, `/api/me`, sign-out,
   revoke hook, plus `/api/relay` and `GET /api/devices` (android-app's phase-3
   dependency). `make test`/`make lint` cover `apps/api`. Merges after the v0.2.0 tag.
3. **Email link + Google** (limits ledger, peek/finish, google-confirm, mock IdP + mock Mailgun).
4. **Passkeys** (register with recent sign-in, discoverable login, remove).
5. **Pairing, device and account management, retention job** (API only).
6. **Web pages:** `/account`, `/account/email`, `/pair`, `/privacy` as off-nav routes (`nav: false`),
   QR + Allow/Deny with the confirm number, local dev config, e2e including a workerd smoke test of
   the sign-in libraries. Phones get the full site (owner decision, 2026-12-22), so these pages
   need no phone-specific handling.
7. **Deploy handoff (deployment-engg owns live deployment, owner-confirmed):** a written
   deploy spec for deployment-engg covering the D1 binding + expand-only migrations
   applied before code, the Cron Trigger, `RL_EMAIL`/`RL_PAIR`, the `RELAY` binding
   (relay first), secrets and vars. I review its PR, run `act` checks where my code is
   affected, and give the owner the checklist. I don't edit deploy/release files.

## Verification
- TDD per phase. `make test` and `make lint` include `apps/api`.
- API tests in the Workers runtime with local D1:
  - Sessions and cookie attributes, the Origin guard (POST only), API headers.
  - Rate limits and the daily cap, identical 202s.
  - ID-token rejects (iss/aud/exp/nonce/unverified email), the authoritative-vs-confirm
    link paths.
  - Single-use challenges (replay fails), recent-sign-in gates.
  - Pairing races (double claim, double approve, approve from the wrong browser, expiry,
    deny), the confirm number matching on both sides.
  - Revoke hook calls (stubbed RELAY), cascade delete incl. `email_links`.
  - Retention cron: an idle-366-day user is deleted, an idle-364-day user is kept,
    expired rows are pruned.
  - `/api/relay`: client `X-Tbt-*` stripped, browser Origin enforced, bearer read from
    the subprotocol, 401 paths.
- Playwright e2e against `cf dev`:
  - Email sign-in via captured mock-Mailgun mail, with the fragment stripped.
  - Google via mock OIDC; passkeys via a Chromium CDP virtual authenticator.
  - Pairing driven through the claim API as the phone; unpair, remove browser, delete account.
  - Trainer fully usable logged out and with `ACCOUNTS_MODE=off`; `hidden` hides the Sign-in link.
- The CSP e2e stays green with no new origins. The production bundle has no test hooks.
- Workflow changes run with `act` (heavy on kronos) before push.
- No real Google/Mailgun/Cloudflare calls until the owner sets them up. Live sign-in is
  recorded in `docs/validation-log.md` only with evidence.
