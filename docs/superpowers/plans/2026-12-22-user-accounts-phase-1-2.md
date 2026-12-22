# User accounts: phases 1-2 implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Record the accounts decision (phase 1), then stand up the API Worker skeleton with
schema, sessions, browser identity, auth helpers, `/api/me`, sign-out, `/api/relay` and
`GET /api/devices` (phase 2). No sign-in method yet. Deploy wiring belongs to
deployment-engg (owner-confirmed).

**Architecture:** A new `apps/api` npm workspace holds a TypeScript Cloudflare Worker. It
handles `/api/*` and hands every other path to the static assets. State lives in D1. Tests
run in plain vitest (Node). They import modules directly against a Miniflare D1 proxy, or
call `dispatchFetch` on the rolldown-bundled Worker running in workerd.

**Tech stack:** TypeScript 7.0.2, Cloudflare Workers + D1, Miniflare 5.20261217.1 (tests),
rolldown 1.5.1 (bundle), vitest 5.1.2, `@cloudflare/workers-types` 5.20261217.1.
`@cloudflare/vitest-pool-workers` is ruled out: its peer is vitest ^4.1, and this repo runs 5.1.2.

**Spec:** `docs/superpowers/specs/2026-12-22-user-accounts-design.md`. Phases 3-6 get their
own plan files once phase 2's harness exists.

## Global constraints

- Branch per phase: `accounts-phase-1`, `accounts-phase-2`. Worktrees go under
  `.worktrees/`. Commits use `git commit -s -S`, authored by the owner. No
  `Co-Authored-By` or other assistant trailer (owner's global rule overrides any
  attribution reminder).
- Every commit or PR references R-040..R-043 (and R-001 where the principle changes).
- New deps are pinned exact (no `^`), at the latest at install time.
- Times are INTEGER Unix milliseconds. Row ids come from `crypto.randomUUID()`.
- Secrets: 32 bytes from `crypto.getRandomValues`, base64url without padding (43
  chars). Only `SHA-256(secret)`, as base64url, is stored.
- Cookies: `__Host-tbt_session` and `__Host-tbt_browser` are both `HttpOnly; Secure;
  SameSite=Lax; Path=/; Max-Age=34560000` (400 days, the browser cap). Session lifetime is
  enforced server-side: 30-day idle `expires_at` in D1.
- Every `/api/*` response, 404s included, has `Cache-Control: no-store`,
  `X-Content-Type-Options: nosniff`,
  `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`, and
  `Referrer-Policy: no-referrer`.
- Account routes (`/api/auth/*`, `/api/me`, `/api/devices*`, `/api/pair/*`,
  `/api/account`, `/api/relay`) return 404 when `env.ACCOUNTS_MODE` is `off` or unset,
  or when the request origin isn't `env.SITE_ORIGIN`. `hidden` and `on` serve them; the
  only difference is the SPA Sign-in link. Other `/api/*` routes (deployment-engg's
  `/api/feedback`) are not gated.
- Shared Worker: deployment-engg (public launch v0.2.0, its ADR 0020, R-038/R-039)
  creates the `apps/api` skeleton, the Mailgun client and all
  deploy wiring. Secrets go in GitHub environment secrets, passed with
  `--secrets-file` on every upload. Accounts code merges to master only after the v0.2.0
  tag. Phase 1 (docs) may merge any time.
- Local test runs are throttled (`--maxWorkers=1`, targeted files). Full suites and `act`
  run on kronos.

## Review focus

1. **Expired session cookie presented** -> 401 from `/api/me`, never a stale user.
   Pinned in Task 2.4 (`authBrowser rejects expired session`).
2. **POST without Origin, or with a lookalike Origin** (`https://trail-braking-trainer.aru.sh.evil.com`)
   -> rejected. Pinned in Task 2.4 (`origin must match exactly`).
3. **Shared PC: user B signs in on a browser whose cookie belongs to user A** -> B gets a new
   browser id, and A's browser row is untouched. Pinned in Task 2.3.
4. **Revoke hook with `RELAY` absent, or with `RELAY` throwing** -> sign-out still succeeds.
   Pinned in Task 2.5.
5. **Static paths under the Worker** (`/`, `/train`, `/assets/x.js`) -> served by
   `ASSETS`, unchanged, even with `ACCOUNTS_MODE=off`. Pinned in Task 2.2.

---

## Phase 1: docs (branch `accounts-phase-1`)

### Task 1.1: Design doc + this plan in the repo

**Files:**
- Create: `docs/superpowers/specs/2026-12-22-user-accounts-design.md`, the approved
  design as agreed in the planning session (session-only execution notes dropped).
- Create: this file.

- [ ] Copy and adjust. Replace absolute home paths with repo-relative ones.
- [ ] `git add docs/superpowers && git commit -s -S -m "docs(accounts): design and phase 1-2 plan (R-040..R-043)"`

### Task 1.2: ADR 0024 + spec + requirements

**Files:**
- Create: `docs/adr/0024-optional-accounts.md` (template
  `docs/adr/0000-template.md`). It is accepted, dated 2026-12-22, and covers R-001 and
  R-040..R-043. Context: the companion app needs account-bound pairing. Decision: the
  owner decisions list and approach A. It amends ADR 0008 ("no Worker script" becomes
  "Worker script for `/api/*` only") and notes ADR 0010: previews can't exercise
  auth, so the kill switch and a dark launch replace them. It also cross-references
  android-app ADRs 0021-0023. Consequences: owner tasks, the new attack surface.
  Evidence: none yet.
- Modify: `trail-braking-trainer-implementation-plan.md`:
  - Line 20 (instruction 5): replace "auth accounts" with "auth accounts (except the
    optional companion accounts of ADR 0024)".
  - Line 34: split it. "Do not create a backend, account system ..." becomes "No results
    database, no automatic analytics uploads (except ADR 0009), and no cross-session
    training history (android-app's ADR 0023 amends that). The only backend is the optional account/pairing API of ADR 0024;
    the trainer works fully logged out."
  - Section 2 table: append rows R-040..R-043 (P0) with the exact titles from the design.
- Modify: `docs/requirements.md`: add R-040..R-043 rows and
  status "Not started", target phases as in the ledger rows. Add to R-001's status: "Optional accounts API (ADR 0024) is not
  required for direct hardware use." Add a "Decisions changed vs spec" bullet linking ADR 0024.

- [ ] Write the ADR and edits.
- [ ] Check: `grep -c 'R-04[23]' docs/requirements.md trail-braking-trainer-implementation-plan.md` -> at least 1 each.
- [ ] Commit `docs(adr): 0024 optional accounts (R-001, R-040..R-043)`.

### Task 1.3: Security, README, architecture, SECURITY.md

> Executed as: a clearly labelled *planned* accounts section in `docs/security.md` (nothing is built yet,
> so current-state lines stay true). README, `SECURITY.md` and `docs/architecture.md` change in
> phase 2, when `apps/api` code exists.

**Files:**
- Modify: `docs/security.md`:
  - The intro ("no backend, accounts, cookies") is rewritten.
  - Assets gains accounts (email, Google subject id, passkey public keys, device names,
    last-seen times) and auth secrets (hashed tokens, Mailgun/Google secrets in Worker
    secrets).
  - Trust boundaries gains 6 (browser <-> API Worker/D1), 7 (Worker <-> Mailgun), 8
    (browser <-> Google OIDC) and 9 (phone <-> API).
  - STRIDE gets rows for session theft, CSRF, login CSRF (peek page), email-link
    interception, account linking via a non-authoritative Google email, stream-viewer
    pairing, pairing races, enumeration, email flood, and revoke vs live channel.
  - Each row names its mitigation from the design.
- Modify: `SECURITY.md` "Scope": add the `/api/*` Worker. "Design summary": optional
  accounts, with no results stored.
- Modify: `README.md`: privacy/design summary lines that say there is no backend.
- Modify: `docs/architecture.md:21`: "No backend" becomes "No backend for training; the
  optional accounts API (`apps/api`, ADR 0024) handles sign-in and pairing only".
- Verify, and record in ADR 0024 "Owner tasks", whether Cloudflare Web Analytics can exclude
  paths for an automatically injected beacon. Use the Cloudflare docs
  (developers.cloudflare.com/web-analytics). If it can't, record the fallback for the owner:
  strip at once + accept the window, or turn off auto-injection for the site.

- [ ] Write the edits; `make lint` (eslint over docs isn't run, but this confirms nothing else broke) and `make test`.
- [ ] Commit `docs(security): threat model for optional accounts (R-040..R-043)`.

### Task 1.4: Ship phase 1

- [ ] Codex peer review of the phase diff (one review). Fix the valid findings.
- [ ] Push, then open a PR to `master` listing R-001 and R-040..R-043. Wait for CI green.
- [ ] Fast-forward master (`gh pr merge --squash` only if the signature verifies,
  otherwise an owner-signed ff). Push.
- [ ] SendMessage to android-app: phase 1 landed, rebase your spec amendment.
- [ ] Vault: session note + ADR 0024 decision note, linked.

---

## Phase 2: API Worker skeleton (branch `accounts-phase-2`, from the updated master)

> **Executed as (2026-12-22):** built on deployment-engg's `apps/api` skeleton (exact-path route
> table, `apiJson`, `handle(req, env, table)`). Differences from the tasks below:
> - Account code lives in `src/auth/` (gate, crypto, cookies, session, verify, account, revoke,
>   relay). `env.DB` is optional; `accountRoute()` 404s without it and gives handlers an
>   `AccountEnv` with `DB` and `SITE_ORIGIN` checked.
> - Tests import modules or call `handle()` in Node against a real D1 from Miniflare 5
>   (`convertV4MiniflareOptions`), with no rolldown bundle and no relay-stub worker (a fake
>   namespace object instead).
> - `apiEmpty()` was added to `http.ts`. Sign-out returns 401 for a missing or foreign Origin and
>   415 for non-JSON.
>
> Phase 2 review (Codex): no must-fix. Applied: revoke timeout + non-2xx warning, sign-in ends the
> presented session, stronger revoke/Authorization tests, corrected revoke comments. Deferred to
> phase 5 e2e (needs the signed Worker bundle): a workerd-level `/api/relay` upgrade test with a
> stub Durable Object. Verification: `apps/api` 100/100; `act` Tests `check` job on kronos passed
> through perf (only `act`'s artifact uploads fail); `act` Security OSV-Scanner + Trivy passed.

**Prerequisite:** deployment-engg's `apps/api` skeleton is on master. Before you start,
read its layout and use its names wherever these tasks overlap: package scripts,
tsconfig, eslint, bundling, route table and API-header helper. Then drop those Create
items from Tasks 2.1-2.2. The behaviors and tests below stay. If its harness has no
workerd/D1, add Miniflare as described. Merge only after the v0.2.0 tag.

### Task 2.1: Workspace, harness, schema (spike)

**Files:**
- Create: `apps/api/package.json`:
  - `@tbt/api`, private, `"type": "module"`.
  - Scripts: `test` = `vitest run`, `lint` = `eslint .`, `typecheck` =
    `tsc --noEmit -p tsconfig.json`, `build` = `rolldown -c rolldown.config.ts`.
  - devDeps pinned: `@cloudflare/workers-types`, `miniflare`, `rolldown`, `typescript`
    7.0.2, `vitest` 5.1.2, `eslint` 10.17.0, `@eslint/js`, `typescript-eslint`, `globals`
    (same versions as `apps/web`).
- Create: `apps/api/tsconfig.json` (ES2023, `"types": ["@cloudflare/workers-types"]`, strict,
  no DOM lib), `apps/api/eslint.config.js` (js + tseslint recommended,
  `globals.serviceworker`), `apps/api/rolldown.config.ts` (input `src/index.ts`, output
  `dist/worker.js`, ESM, platform `neutral`, conditions
  `["workerd","worker","browser","import"]`), `apps/api/vitest.config.ts` (environment
  node, include `test/**/*.test.ts`, `globalSetup: test/build.ts`, which runs the
  rolldown build once).
- Create: `apps/api/migrations/0001_init.sql` with the design's full schema: `users`,
  `passkeys`, `browsers`, `web_sessions`, `devices`, `pairing_codes`, `auth_challenges`,
  `email_links`, `email_sends`. FKs with `ON DELETE CASCADE`, the UNIQUEs from the design,
  and indexes on every FK column plus `email_sends(email_hash, sent_at)`. Nothing is
  deployed until phase 6, so this file may still change.
- Create: `apps/api/src/env.ts` (`export interface Env { ASSETS: Fetcher; DB: D1Database;
  RELAY?: DurableObjectNamespace; SITE_ORIGIN: string; ACCOUNTS_MODE?: 'off' | 'hidden' |
  'on' }`).
- Create: `apps/api/test/harness.ts`, exporting `startWorker(vars?: Partial<Env-vars>):
  Promise<{ mf: Miniflare; db: D1Database; fetch(path: string, init?: RequestInit):
  Promise<Response>; close(): Promise<void> }>`. It runs `dist/worker.js` with a D1 `DB`,
  applies every `migrations/*.sql`, uses an `ASSETS` stub service that answers
  `200 asset:<path>`, and defaults to `SITE_ORIGIN=https://tbt.test` and
  `ACCOUNTS_MODE=on`. It also exports `envFor(t)`, which returns an `Env` built on
  `t.db` for direct module tests.
- Modify: root `package.json` scripts `test`, `lint` and `typecheck` to
  `npm run <x> --workspaces --if-present`.
- Modify: `.gitignore`: add `apps/api/dist`.

- [ ] **Step 1: failing test** `apps/api/test/schema.test.ts`: `migrations apply and
  cascade` inserts a user, a browser, a session and a device, deletes the user, then
  asserts `SELECT count(*)` = 0 in `browsers`, `web_sessions` and `devices`.
- [ ] **Step 2:** `npm test -w apps/api -- --maxWorkers=1` -> FAIL (no harness or schema).
- [ ] **Step 3:** Write the files above with a stub `src/index.ts` (`fetch` -> `env.ASSETS.fetch(request)`).
  Add `PRAGMA foreign_keys` only if D1 needs it (D1 enforces FKs by default; the test
  proves it).
- [ ] **Step 4:** Test passes. `npm run lint -w apps/api && npm run typecheck -w apps/api` are clean.
- [ ] **Step 5:** Commit `feat(api): workspace, Miniflare harness and D1 schema (R-040)`.

### Task 2.2: Router, gate, API headers

**Files:**
- Create: `apps/api/src/http.ts`:
  - `json(body: unknown, status = 200, headers?: HeadersInit): Response`
  - `withApiHeaders(res: Response): Response` (the 4 headers)
  - `notFound(): Response`
  - `readCookie(req: Request, name: string): string | null`
  - `cookie(name: string, value: string, maxAgeS: number): string` (fixed
    attributes; `maxAgeS = 0` clears)
- Modify: `apps/api/src/index.ts`, `export default { fetch(req, env, ctx) }`:
  - A non-`/api/` path goes to `env.ASSETS.fetch(req)`.
  - Otherwise, the account-route gate (`ACCOUNTS_MODE` not off + exact origin, account
    routes only), then a route table keyed by
    `"METHOD /path"`. An unknown route is 404. Every result goes through
    `withApiHeaders`.
- Test: `apps/api/test/http.test.ts` (via `startWorker`)

- [ ] Failing tests:
  - `static paths go to assets`: `/`, `/train` and `/assets/a.js` return body `asset:/...`
    with no `Cache-Control: no-store`, also with `ACCOUNTS_MODE=off`.
  - `api 404 when off`: `ACCOUNTS_MODE=off` (and unset), `/api/me` -> 404 with the 4 headers.
  - `hidden mode serves account routes`: `ACCOUNTS_MODE=hidden`, `/api/me` -> 401.
  - `gate leaves other api routes alone`: `ACCOUNTS_MODE=off` does not 404 a
    non-account route (e.g. `/api/feedback` if present).
  - `api 404 on foreign host`: `https://evil.test/api/me` -> 404.
  - `unknown api route 404 with headers`.
- [ ] Run -> FAIL. Implement. Run -> PASS. Commit `feat(api): /api gate, router and security headers (R-040, R-043)`.

### Task 2.3: Crypto, sessions, browser identity

**Files:**
- Create: `apps/api/src/crypto.ts`:
  - `randomSecret(): string`
  - `sha256(s: string): Promise<string>` (base64url)
  - `timingSafeEqual(a: string, b: string): boolean`
- Create: `apps/api/src/auth/session.ts`:
  - `startSession(env: Env, req: Request, userId: string): Promise<{ sessionId: string;
    browserId: string; setCookies: string[] }>`. It calls `ensureBrowser` and then inserts
    `web_sessions`, and sets `users.last_active_at = now` (so a returning idle user is
    never pruned right after signing in).
  - `ensureBrowser(env, req, userId): Promise<{ browserId: string; setCookie?: string }>`:
    - Cookie id present with a row for this user: bump `last_seen_at` and reuse it.
    - Absent, or the row belongs to another user: insert a new row, with `label` from
      `browserLabel(userAgent)`, and return a `setCookie`.
  - `browserLabel(ua: string | null): string`, giving `"<Browser> on <OS>"`, e.g.
    `"Chrome on Linux"`, or `"Browser"` when unknown.
  - `SESSION_TTL_MS = 30 * 86400_000` and `REFRESH_EVERY_MS = 86400_000`.
- Test: `apps/api/test/session.test.ts` (direct module tests via `envFor`)

- [ ] Failing tests:
  - `randomSecret is 43 base64url chars and unique` (1000 samples).
  - `sha256 matches node crypto`.
  - `startSession stores only the token hash` (no row column equals the cookie token).
  - `session cookie attributes`: `__Host-tbt_session=`, `HttpOnly`, `Secure`,
    `SameSite=Lax`, `Path=/`, `Max-Age=34560000`; D1 `expires_at` = now + 30 days.
  - `startSession bumps last_active_at`.
  - `browser cookie reused for same user` (same id, no new setCookie).
  - `shared PC: other user's browser cookie gets a new id` (A's row unchanged, B gets
    a new id + setCookie with `Max-Age=34560000`).
  - `browserLabel parses Chrome/Firefox/Safari on Linux/Windows/macOS/Android`.
- [ ] Run -> FAIL. Implement. Run -> PASS. Commit `feat(api): sessions and stable browser identity (R-040, R-042)`.

### Task 2.4: `authBrowser` / `authPhone`

**Files:**
- Create: `apps/api/src/auth/verify.ts`. This is the shared helper for android-app's
  relay route:
  - `authBrowser(env: Env, req: Request): Promise<{ userId: string; webSessionId:
    string; browserId: string; sessionCreatedAt: number } | null>`:
    - Reads `__Host-tbt_session` and looks up the hash where `expires_at > now`.
    - When `req.method !== 'GET'` or `Upgrade: websocket` is present, requires
      `Origin === env.SITE_ORIGIN` exactly.
    - When `last_seen_at` is older than `REFRESH_EVERY_MS`, bumps `last_seen_at`,
      `expires_at` and `users.last_active_at`.
  - `authPhone(env: Env, token: string): Promise<{ userId: string; deviceId: string;
    browserId: string } | null>`:
    - Hashes the token and accepts only `status='active'` devices.
    - Bumps `devices.last_seen_at` at most hourly, and `users.last_active_at` at most
      daily.
  - `requireJson(req: Request): boolean` (`Content-Type` starts with `application/json`).
- Test: `apps/api/test/verify.test.ts`

- [ ] Failing tests:
  - `authBrowser accepts valid GET without Origin`.
  - `authBrowser rejects expired session`.
  - `origin must match exactly`: a POST with no Origin, with `https://tbt.test.evil.com`,
    or with `http://tbt.test` -> null; a POST with `https://tbt.test` -> ok.
  - `websocket upgrade needs Origin` (GET + `Upgrade: websocket` without Origin -> null).
  - `refresh bumps at most daily` (two calls within a day -> one update; a call after
    a day -> `expires_at` extended).
  - `authPhone rejects pending and unknown tokens, accepts active`.
  - `authPhone bumps last_active_at at most daily`.
- [ ] Run -> FAIL. Implement. Run -> PASS. Commit `feat(api): authBrowser and authPhone helpers (R-040, R-042)`.

### Task 2.5: `/api/me`, sign-out, revoke hook

**Files:**
- Create: `apps/api/src/revoke.ts`: `revoke(env: Env, userId: string, payload: {deviceId:
  string} | {browserId: string} | {webSessionId: string} | {all: true}): Promise<void>`.
  If `env.RELAY` is absent, it returns. Otherwise it POSTs JSON to
  `https://relay/internal/revoke` on `env.RELAY.get(env.RELAY.idFromName(userId))`,
  catching and `console.warn`-ing any error (best-effort).
- Create: `apps/api/src/routes/account.ts`:
  - `GET /api/me` -> `{ email, passkeys: [{id, createdAt, lastUsedAt}], browsers: [{id,
    label, lastSeenAt, current, phones: [{id, name, lastSeenAt}]}] }`. Phones are
    `status='active'` only. 401 `{error:"signed_out", mode}` when `authBrowser` is
    null, where `mode` is `hidden` or `on`, so the SPA knows whether to show Sign-in.
  - `POST /api/auth/signout`:
    - Requires `authBrowser` + `requireJson`.
    - Deletes the session row, then deletes this browser's `pairing_codes` in
      `('open','claimed')` and their `pending` devices.
    - Calls `revoke(..., {webSessionId})`.
    - Responds 204 with `Set-Cookie` clearing `__Host-tbt_session` only.
- Test: `apps/api/test/account.test.ts` (via `startWorker`; seed rows with SQL + a known token)

- [ ] Failing tests:
  - `me 401 signed out carries mode` (`hidden` vs `on`).
  - `me lists passkeys, browsers with current flag, active phones only`.
  - `signout clears session cookie, keeps browser cookie, deletes session row`.
  - `signout cancels open and claimed pairing codes for this browser only`.
  - `signout rejects missing Origin (401) or non-JSON (415)`.
  - `revoke is skipped without RELAY` (direct test, no throw).
  - `revoke posts payload to idFromName(userId)` (a fake namespace records the
    `idFromName` arg, URL, method and body).
  - `revoke swallows RELAY errors` (a fake throws; resolves).
- [ ] Run -> FAIL. Implement. Run -> PASS. Commit `feat(api): /api/me, sign-out and revoke hook (R-040, R-041)`.

### Task 2.6: `/api/relay` entry + `GET /api/devices` (android-app phase-3 dependency)

**Files:**
- Create: `apps/api/src/routes/relay.ts`, `GET /api/relay`, requiring `Upgrade: websocket`
  (else 426):
  - Browser: `authBrowser`, which enforces the exact Origin on upgrades.
  - Phone: when `Sec-WebSocket-Protocol` has a `bearer.<token>` entry, `authPhone(token)`,
    with no Origin check.
  - Otherwise 401.
  - Builds a new `Request`:
    - Deletes every client `X-Tbt-*` header.
    - Sets `X-Tbt-Role` (`browser`|`phone`), `X-Tbt-User` and `X-Tbt-Browser`, plus
      `X-Tbt-Session` (browser) or `X-Tbt-Device` (phone).
    - Rewrites `Sec-WebSocket-Protocol` to `tbt.companion.v1` only.
  - Returns `env.RELAY.get(env.RELAY.idFromName(userId)).fetch(newReq)`. 503 when
    `RELAY` is absent.
- Modify: `apps/api/src/routes/account.ts`: `GET /api/devices` -> `[{deviceId, status}]`
  for `authBrowser().browserId`, one query using the `devices(browser_id)` index; 401
  when signed out.
- Test: `apps/api/test/relay.test.ts`. The harness gains an optional second worker,
  `relay-stub`, with a DO class `Relay` that answers 101 or 200 and echoes the received
  headers as JSON. It is bound as `RELAY` (`scriptName: 'relay-stub'`).

- [ ] Failing tests:
  - `browser upgrade forwards role, user, browser, session headers`.
  - `browser upgrade without exact Origin is 401`.
  - `phone upgrade via bearer subprotocol, no Origin needed` (forwards `X-Tbt-Device`, and
    the forwarded protocol is exactly `tbt.companion.v1`, with no `bearer.`).
  - `pending or unknown phone token is 401`.
  - `client X-Tbt-* headers are stripped` (a client-sent `X-Tbt-User: evil` never reaches
    the DO).
  - `non-upgrade is 426`, `no RELAY is 503`.
  - `devices lists only this browser's devices with status`, `devices 401 signed out`.
- [ ] Run -> FAIL. Implement. Run -> PASS. Commit `feat(api): relay entry and device lease endpoint (R-042)`.
- [ ] SendMessage android-app the final header names and status codes.

### Task 2.7: Ship phase 2

- [ ] `make lint` and `make test` locally with `--maxWorkers=1` on api; full CI-equivalent on
  kronos (rsync + `bash -lc 'make setup lint test build'`).
- [ ] New deps change the CI install, so run `act` on kronos for `test.yml` job `check`
  (`--init`) and `security.yml` (skip SARIF upload). Fix any failures before pushing.
- [ ] Update `docs/requirements.md` R-040 status: "Partial: API skeleton (sessions, browser
  identity, /api/me, sign-out); no sign-in method yet".
- [ ] Codex peer review of the phase diff. Fix the valid findings.
- [ ] Push, PR, CI green, merge as in Task 1.4. Send android-app the verify.ts location
  and the signatures as built. Write the vault note.
- [ ] Write `docs/superpowers/plans/<date>-user-accounts-phase-3.md` (email link + Google)
  on top of this harness.
