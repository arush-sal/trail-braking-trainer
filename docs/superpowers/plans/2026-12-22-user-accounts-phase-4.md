# User accounts: phase 4 implementation plan (passkeys)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a passkey to a signed-in account, sign in with a discoverable passkey, remove one.
API only; the Account view is phase 5.

**Architecture:** `apps/api/src/auth/passkey.ts` on `@simplewebauthn/server` 14.2.1. Challenges
are single-use `auth_challenges` rows (`webauthn-reg` bound to user and browser,
`webauthn-login`), named by `__Host-tbt_chal` (5 min). Tests drive a software authenticator
(`src/test/authenticator.ts`: P-256 keys via Web Crypto, a minimal CBOR encoder, `none`
attestation, DER signatures) through `handle()` against Miniflare D1.

**Spec:** design doc "Passkeys" and "Browser session and CSRF" (recent sign-in rule).

## Global constraints

- Phase 1-2 and phase 3 constraints still apply.
- RP: `rpID` = host of `SITE_ORIGIN`, `expectedOrigin` = `SITE_ORIGIN`, `rpName` =
  `Trail Braking Trainer`, `userVerification: 'required'`, `residentKey: 'required'`,
  `attestationType: 'none'`, `userName` = account email, `userID` = UTF-8 bytes of `users.id`.
- Registration requires a recent sign-in: `now - sessionCreatedAt <= 15 min` (`RECENT_SIGNIN_MS`),
  otherwise 403 `{error:"reauth"}`. Both register calls also need `authBrowser` (Origin + JSON).
- Login options and verify are unauthenticated: Origin + JSON (`readAuthPost`).
- Stored: `credential_id` (base64url), `public_key` (base64url of COSE bytes), `counter`,
  `transports` (JSON). Verify updates `counter` and `last_used_at`.
- Routes (exact paths): `POST /api/auth/passkey/register/options`, `.../register/verify`,
  `POST /api/auth/passkey/login/options`, `.../login/verify`, `POST /api/auth/passkey/remove`.

## Review focus

1. **Replay of an assertion or attestation**: the challenge is consumed on the first verify, and
   a second verify with the same response is 401/400. Pinned in Tasks 4.2 and 4.3.
2. **Registration with another user's challenge cookie** (shared browser): refused, because the
   challenge is bound to the user. Pinned in Task 4.2.
3. **Assertion signed by a key not stored for that credential id**: 401, no session. Pinned in
   Task 4.3.
4. **User verification flag missing (UV=0)**: refused for both registration and login. Pinned in
   Tasks 4.2 and 4.3.
5. **Removing another user's passkey**: 404, nothing deleted. Pinned in Task 4.4.

---

### Task 4.1: software authenticator (test helper)

**Files:** `src/test/authenticator.ts`, `src/test/authenticator.test.ts`.

- `cborEncode(value)`: unsigned/negative ints, byte strings, text, arrays, maps (string or int
  keys).
- `softAuthenticator(origin, rpId)` returns
  `{ register(options, { uv?: boolean }): Promise<RegistrationResponseJSON>; login(options, { uv?: boolean; wrongKey?: boolean }): Promise<AuthenticationResponseJSON>; credentialId: string }`.
  It keeps a signature counter and the user handle from registration.
- [ ] Test: a registration response verifies with `verifyRegistrationResponse`, then a login
  response verifies with `verifyAuthenticationResponse` (the library itself is the oracle).
- [ ] Commit `test(api): software WebAuthn authenticator for passkey tests (R-040)`.

### Task 4.2: register options + verify

- [ ] Failing tests:
  - `register options need a recent sign-in` (403 `reauth` after 15 min).
  - `register options carry rpID, user, residentKey required, UV required, excludeCredentials`.
  - `register verify stores the credential and lists it in /api/me`.
  - `register verify rejects UV=0`.
  - `register verify with another user's challenge is refused`.
  - `register verify replay is refused`.
  - `duplicate credential id is 409`.
- [ ] Implement, pass, commit `feat(api): add a passkey to a signed-in account (R-040)`.

### Task 4.3: login options + verify

- [ ] Failing tests:
  - `discoverable login signs in and bumps counter and last_used_at`.
  - `login rejects UV=0, an unknown credential, a wrong key, and a replayed assertion`.
  - `login options and verify require the exact Origin`.
- [ ] Implement, pass, commit `feat(api): sign in with a discoverable passkey (R-040)`.

### Task 4.4: remove

- [ ] Failing tests:
  - `remove deletes the own passkey (204)`.
  - `another user's passkey is 404 and kept`.
  - `remove needs Origin + JSON`.
- [ ] Implement, pass, commit `feat(api): remove a passkey (R-040)`.

> **Executed as (2026-12-22):** Tasks 4.2-4.4 landed as one commit (one module). Transports are
> typed `string[]` in `@simplewebauthn/server` 14.
>
> Codex review (phases 3 + 4, cross-model): applied a conditional counter update (a concurrent
> sign-in or a removal mid-verification yields no session) and a required `userHandle` matching
> the account. Not reproduced in tests: removal during verification (no hook to pause the
> library); the conditional UPDATE covers it.

### Task 4.5: Ship phase 4

- [ ] Requirements status, security status line.
- [ ] `act` Security + Tests (`flock ~/act-tests.lock`, `--artifact-server-port 34590`) on kronos.
- [ ] Peer review (Codex if available). Record the findings here.
- [ ] Deferred to phase 5 e2e: a workerd smoke test that loads `@simplewebauthn/server` in the
  real runtime (its `@peculiar/*` dependencies).
