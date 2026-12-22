# User accounts: phase 5 implementation plan (pairing, device and account management, retention)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The API side of phone pairing (QR code, claim, browser approval with a confirm number,
phone status), removing phones and browsers, deleting the account, and the daily retention and
pruning job. API only. The web pages come in phase 6, after deployment-engg's web phases.

**Architecture:** `apps/api/src/auth/pair.ts` (pairing), `manage.ts` (remove and delete) and
`retention.ts` (`scheduled` handler logic), all behind `accountRoute()`. `index.ts` gains
`scheduled(controller, env, ctx)`. Tests: `handle()` against Miniflare D1, plus calling
`runRetention(env, now)` directly.

**Spec:** design doc "Phone pairing", "Device list, revoke, delete", "Data" (cron); android-app's
contract: claim with `{code, deviceName, tokenHash}`, and status via
`Authorization: Bearer <token>`.

## Global constraints

- Earlier phases' constraints still apply.
- The code is 32 random bytes (43 chars base64url), stored hashed, with a 2-min TTL and single
  use. Starting a new code cancels this browser's earlier open or claimed codes and their pending
  devices.
- Claim: no Origin check (native app); `RL_PAIR` per `ipKey`; `deviceName` 1-64 chars with no
  control characters; `tokenHash` is 43 base64url chars. The confirm number is 4 random digits,
  stored on the code row and returned once.
- Approve and deny: the starting browser only, Origin + JSON, one conditional UPDATE on
  `state='claimed' AND expires_at > now AND browser_id = ?`. The device moves `pending -> active`
  on approve and `pending -> denied` on deny.
- Status: bearer token; `RL_PAIR`; answers `pending | active | denied | expired` (expired means
  pending past its code's expiry); an unknown token is 401.
- Remove phone, remove browser and account delete call the revoke hook with `{deviceId}`,
  `{browserId}` and `{all:true}`. Account delete needs a recent sign-in (15 min) plus the typed
  email, deletes `email_links` by email, and clears every account cookie.
- Retention, daily: delete users idle for more than 365 days (`last_active_at`). Prune expired
  sessions, pairing codes, challenges and email links, `email_sends` older than 24 h, and
  pending or denied devices older than 1 h.
- Routes (exact): `POST /api/pair/start`, `POST /api/pair/claim`, `GET /api/pair/poll?codeId=`,
  `POST /api/pair/approve`, `POST /api/pair/deny`, `POST /api/pair/status`,
  `POST /api/devices/phone/remove`, `POST /api/devices/browser/remove`,
  `POST /api/account/delete`.

## Review focus

1. **Approve after the code expired** -> 404, and the device stays pending, so status reads
   `expired`. Pinned in Task 5.1.
2. **Approve from another browser of the same account** -> 404. Pinned in Task 5.1.
3. **Two phones claim one code at once** -> exactly one claim wins; the loser's pending device
   is removed. Pinned in Task 5.1.
4. **Removing the current browser** -> its session and browser cookies are cleared, and its
   phones are gone. Pinned in Task 5.2.
5. **Retention boundary** -> a user idle 366 days is deleted, a user idle 364 days is kept.
   Pinned in Task 5.3.

---

### Task 5.1: pairing (`pair.ts`)
- [ ] Failing tests:
  - start returns a code and cancels older codes
  - claim creates a pending device and returns confirm
  - claim validation (bad code, expired code, bad name or tokenHash) and rate limit
  - concurrent claims
  - poll shows the device name and confirm to the starting browser only
  - approve activates and status turns `active`; deny makes status `denied`
  - approve from another browser, approve after expiry
  - the token never appears in any response
  - every route is gated by mode
- [ ] Implement, pass, commit `feat(api): phone pairing with browser approval and confirm number (R-042)`.

### Task 5.2: management (`manage.ts`)
- [ ] Failing tests:
  - phone remove: own only, revoke `{deviceId}`
  - browser remove: cascades, revoke `{browserId}`, current browser clears cookies
  - account delete: recent sign-in, typed email must match, cascade incl. `email_links`,
    revoke `{all:true}`, cookies cleared
  - Origin + JSON on all three
- [ ] Implement, pass, commit `feat(api): remove phones and browsers, delete the account (R-041)`.

### Task 5.3: retention (`retention.ts`, `scheduled`)
- [ ] Failing tests:
  - the idle boundary
  - expired-row pruning per table
  - fresh rows kept
  - `scheduled` calls `ctx.waitUntil` with the run
- [ ] Implement, pass, commit `feat(api): daily retention and pruning job (R-043)`.

> **Phase 5 review (Codex, 2026-12-22):** two must-fix items, both applied with tests.
> - Allow/Deny now changes the phone and the code in one D1 transaction (a trigger-based test makes
>   either write fail).
> - Account deletion and retention also remove `google-confirm` challenges, which name the account
>   only by email and never cascade.
>
> Also added after an android-app request: an idempotent, atomic claim. Tests now check
> `authPhone` in each pairing state and seed every table an account owns.
>
> The workerd-level `/api/relay` test lives in android-app's branch
> (`apps/relay/test/integration.test.ts`). A workerd smoke test of the sign-in libraries is still
> due in phase 6. Phase 6 should also list `vite` (a vitest peer) in `apps/api`.

### Task 5.4: ship
- [ ] Docs: requirement statuses, security status line. Tell android-app the exact status codes
  and bodies.
- [ ] `act` (lock + port 34590), Codex review, push, draft PR stacked on #54.
