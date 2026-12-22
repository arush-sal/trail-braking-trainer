# Public launch (v0.2.0) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship master plus a feedback page (backed by an `apps/api` Worker that mails the owner via Mailgun), a desktop hint for phones, public copy and sharing basics as signed release v0.2.0.

**Architecture:** The existing static React + Go WASM site stays as is. A new dependency-free TypeScript Worker (`apps/api`) becomes the script of the existing `trail-braking-trainer` Worker and handles `/api/*` only (`run_worker_first`). The Worker is built once in the release job, signed inside the release tarball, and deployed with `cf ... --prebuilt` plus `--secrets-file`. Phones get the full site plus one dismissible `PhoneHint`.

**Tech Stack:** TypeScript 7, React 19, Vite 8, Vitest 5, Playwright 1.66, `cf` CLI 1.1.0, Cloudflare Workers (Static Assets, Rate Limiting binding), Mailgun HTTP API, GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-12-22-public-launch-design.md`

## Global Constraints

- Node 26.15.0, npm 11.21.3; exact version pins; `apps/api` has **no runtime dependencies**.
- TDD: failing test first; `make test` and `make lint` green before a phase is reported done.
- Commits: owner-authored, `git commit -s -S`, no assistant co-author trailer. Messages cite R-IDs.
- One phase = branch `launch-phase-N` from master -> PR -> CI green -> merge; one Codex review per phase.
- Workflow changes run with `act` (heavy jobs on kronos) before push; never run release/preview/deploy/upload jobs under act.
- Production changes only via a signed `vX.Y.Z` tag + `production` approval. The shared dev token (`/tmp/cf-token`, raw token only; derive the account id from `GET /accounts` in the same subshell) may only touch Workers named `tbt-dev-*`.
- CSP in `apps/web/public/_headers` is unchanged (same-origin `fetch` is already allowed).
- No UI text references repo paths. No "tested" claim without a `docs/validation-log.md` row. Support line until the log says otherwise: `Tested on Linux with Chrome. Windows, macOS and Edge not yet tested.`
- Feedback limits: message 1-4000 code points; email optional, <= 254 chars, one address, no control chars; details <= 8192 bytes serialized; request body <= 32768 bytes (spec's 16 KB raised: 4000 four-byte code points alone are 16000 bytes).
- Rate limits: per IP 5 / 60 s, global 30 / 60 s.
- Worker API headers on every `/api` response: `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`, `Referrer-Policy: no-referrer`.
- Phones get the full site plus one dismissible hint on touch-first devices, `(hover: none) and (pointer: coarse)` (owner decision 2026-12-22; replaces the phone shell).
- ASCII in all files unless no equivalent exists.

## Review Focus

1. Feedback submission fails (offline, 429, 502, 503): the visitor's text must stay in the form and a "Copy report" button must appear -> Task 7 test `keeps text and offers copy on failure`.
2. Multibyte messages (emoji, accents) at the 4000 limit must be accepted by client and server alike (count code points, not UTF-16 units) -> Task 3 test `accepts 4000 emoji` and Task 7 counter test.
3. Touchscreen laptop (touch + fine primary pointer) must not see the phone hint -> Task 8 unit test on the media query (`touch.test.ts`); Playwright's hasTouch cannot emulate one.
4. Every page must render the full site on a phone without page errors -> Task 8 e2e `every page renders the full site on a phone, with a dismissible hint`.
5. Social scrapers read static HTML only: `og:image` and canonical must be absolute `https://trail-braking-trainer.aru.sh/...` URLs in `index.html` -> Task 10 unit test `meta tags are absolute`.

---

## Phase 1: Worker and deploy path (branch `launch-phase-1`)

### Task 1: `apps/api` skeleton, route table, API headers

**Files:**
- Create: `apps/api/package.json` (`@tbt/api`, private, `type: module`, scripts `test: vitest run`, `lint: eslint .`, `typecheck: tsc --noEmit -p tsconfig.json`, `build` per Task 5), `apps/api/tsconfig.json` (as web's, `lib: ["ES2023"]`, `types: ["@cloudflare/workers-types"]` only if the spike in Task 4 adds that dev dep; otherwise declare the few types in `src/env.ts`), `apps/api/eslint.config.js`, `apps/api/vitest.config.ts` (`environment: 'node'`)
- Create: `apps/api/src/env.ts`, `apps/api/src/http.ts`, `apps/api/src/routes.ts`, `apps/api/src/index.ts`
- Modify: root `package.json` scripts so `npm test`, `npm run lint`, `npm run typecheck` run both workspaces (`--workspaces --if-present`)
- Test: `apps/api/src/index.test.ts`, `apps/api/src/http.test.ts`

**Interfaces:**
- Produces:
  - `env.ts`: `interface RateLimit { limit(o: { key: string }): Promise<{ success: boolean }> }`; `interface Env { ASSETS: { fetch(r: Request): Promise<Response> }; RL_FEEDBACK_IP: RateLimit; RL_FEEDBACK_GLOBAL: RateLimit; MAILGUN_API_KEY?: string; MAILGUN_DOMAIN?: string; MAILGUN_API_BASE?: string; FEEDBACK_TO?: string; APP_VERSION?: string }`
  - `http.ts`: `const API_HEADERS: Readonly<Record<string, string>>`; `apiJson(body: unknown, status: number, extra?: HeadersInit): Response`; `readCapped(req: Request, maxBytes: number): Promise<string | null>` (null when over the cap, counted while streaming, Content-Length ignored)
  - `routes.ts`: `type Handler = (req: Request, env: Env) => Promise<Response>`; `type Route = { path: string; methods: readonly string[]; handler: Handler }`; `const routes: Route[]` (empty until Task 3)
  - `index.ts`: `default { fetch(req: Request, env: Env): Promise<Response> }`

- [ ] **Step 1: Write failing tests**

```ts
// index.test.ts (routes injected via a test-only export `handle(req, env, table)`)
it('404s unknown /api paths with API headers', async () => {
  const r = await handle(new Request('https://x/api/nope'), env, []);
  expect(r.status).toBe(404);
  expect(r.headers.get('cache-control')).toBe('no-store');
  expect(r.headers.get('content-security-policy')).toBe("default-src 'none'; frame-ancestors 'none'");
});
it('405s a wrong method with Allow', async () => {
  const r = await handle(new Request('https://x/api/t', { method: 'GET' }), env, [{ path: '/api/t', methods: ['POST'], handler: ok }]);
  expect(r.status).toBe(405); expect(r.headers.get('allow')).toBe('POST');
});
it('passes non-/api paths to ASSETS', async () => { /* env.ASSETS.fetch called once, its response returned */ });
// http.test.ts
it('readCapped returns null past the cap without Content-Length', async () => { /* ReadableStream body of cap+1 bytes */ });
it('apiJson sets all four API headers and JSON content type', ...);
```

- [ ] **Step 2: Run** `npm test -w apps/api` -> FAIL (modules missing).
- [ ] **Step 3: Implement** the four modules. `handle` matches `new URL(req.url).pathname` exactly against `route.path`.
- [ ] **Step 4: Run** `npm test -w apps/api && npm run lint -w apps/api && npm run typecheck -w apps/api` -> PASS.
- [ ] **Step 5: Commit** `feat(api): Worker skeleton with route table and API headers (R-038)`.

### Task 2: Mailgun module

**Files:**
- Create: `apps/api/src/mail/mailgun.ts`
- Test: `apps/api/src/mail/mailgun.test.ts`

**Interfaces:**
- Consumes: `Env` (Task 1)
- Produces: `type Mail = { to: string; subject: string; text: string; replyTo?: string }`; `type MailConfig = { apiKey: string; domain: string; apiBase: string; from: string }`; `mailConfig(env: Env): MailConfig | null` (null if any of key/domain/base missing or base not one of `https://api.mailgun.net`, `https://api.eu.mailgun.net`; `from` = `Trail Braking Trainer <noreply@${domain}>` unless overridden by the caller); `class MailError extends Error { status: number }`; `sendMail(cfg: MailConfig, mail: Mail, fetchImpl?: typeof fetch): Promise<void>`

- [ ] **Step 1: Failing tests**

```ts
it('posts form data with basic auth and tracking off', async () => {
  // capture fetch: URL === 'https://api.mailgun.net/v3/mg.example/messages', method POST,
  // Authorization === 'Basic ' + btoa('api:k'), body URLSearchParams has from,to,subject,text,
  // 'h:Reply-To' (only when replyTo), 'o:tracking'='no', 'o:tracking-clicks'='no', 'o:tracking-opens'='no'
});
it('throws MailError with status on non-2xx', ...);            // 401 -> MailError.status 401
it('mailConfig is null when a value is missing or base is foreign', ...); // 'https://evil.example' -> null
```

- [ ] **Step 2: Run** `npm test -w apps/api -- mailgun` -> FAIL.
- [ ] **Step 3: Implement** with `URLSearchParams` body (never HTML).
- [ ] **Step 4: Run** -> PASS.
- [ ] **Step 5: Commit** `feat(api): Mailgun sendMail module, tracking off (R-038)`.

### Task 3: `POST /api/feedback`

**Files:**
- Create: `apps/api/src/feedback/feedback.ts`
- Modify: `apps/api/src/routes.ts` (register `{ path: '/api/feedback', methods: ['POST'], handler: handleFeedback }`)
- Test: `apps/api/src/feedback/feedback.test.ts`

**Interfaces:**
- Consumes: `apiJson`, `readCapped` (Task 1); `mailConfig`, `sendMail`, `MailError` (Task 2)
- Produces: `const LIMITS = { bodyBytes: 32768, message: 4000, email: 254, detailsBytes: 8192 }`; `type Kind = 'bug' | 'hardware' | 'idea'`; `type Feedback = { kind: Kind; message: string; email?: string; details?: Record<string, unknown>; website?: string }`; `parseFeedback(raw: unknown): { ok: true; value: Feedback } | { ok: false; error: string }`; `composeMail(f: Feedback, to: string, serverVersion: string): Mail`; `handleFeedback(req: Request, env: Env, fetchImpl?: typeof fetch): Promise<Response>`

Order of checks: config (503 `{"error":"unavailable"}`) -> Origin host equals request host (403) -> `Content-Type` starts with `application/json` (415) -> per-IP limit on `CF-Connecting-IP` then global limit on key `global` (429) -> body cap (413) -> JSON + schema (400 with `error`) -> honeypot `website` non-empty (202, no mail) -> send (502 on `MailError`/network) -> 202 `{"ok":true}`.
Mail: subject `[TBT <kind>] <message with all control chars replaced by spaces, trimmed, first 60 code points>`; From `Trail Braking Trainer feedback <feedback@${domain}>`; `replyTo` = email; body = message, blank line, `--`, `Kind: <kind>`, `Reply-To: <email or none>`, `Server version: <APP_VERSION or unknown>`, blank line, `Details:` + `JSON.stringify(details, null, 2)` or `not included`.

- [ ] **Step 1: Failing tests** (fake env with counting `RateLimit`s and a capturing fetch)

```ts
it('202 and one Mailgun call for a valid report', ...);
it('503 when Mailgun config is missing, no mail', ...);
it('403 when Origin host differs from request host', ...);       // Origin https://evil.example
it('415 without application/json', ...);
it('429 when the per-IP limit fails', ...); it('429 when the global limit fails', ...);
it('413 for a 32769-byte body', ...);
it('400 for unknown kind, empty message, 4001 code points, two emails, CRLF in email', ...);
it('accepts 4000 emoji', ...);                                    // '\u{1F600}'.repeat(4000)
it('202 and no mail when honeypot is filled', ...);
it('502 when Mailgun returns 500', ...);
it('subject strips control chars and caps at 60 code points', ...);
it('details over 8192 bytes -> 400', ...);
```

- [ ] **Step 2: Run** `npm test -w apps/api -- feedback` -> FAIL.
- [ ] **Step 3: Implement** `feedback.ts`; email check: `/^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/` and no `[\x00-\x1f\x7f]`.
- [ ] **Step 4: Run** `npm test -w apps/api` -> PASS.
- [ ] **Step 5: Commit** `feat(api): POST /api/feedback with limits, origin check and honeypot (R-038)`.

### Task 4: Live spike on throwaway Workers (needs the shared dev token)

**Files:**
- Create: `docs/adr/0020-feedback-worker-api.md` (decision + spike evidence)
- Modify: `docs/validation-log.md` (one row per exit criterion, Context = `tbt-dev-*` Workers, cf 1.1.0)
- Throwaway (never committed): `/tmp/claude-1000/s/265764359605/scratchpad/spike/`

**Interfaces:**
- Produces (recorded in ADR 0020, consumed by Tasks 5-6): the build tool `cf build` uses for `apps/api` (Cloudflare Vite plugin or Wrangler, exact pinned dev dependency); exact config keys for `entrypoint`, `assets.runWorkerFirst`, rate-limit bindings and vars; the Build Output layout under `.cloudflare/output/v1/`; whether `cf workers versions create` accepts `--prebuilt`; whether uploaded script bytes equal Build Output bytes; the assets-only rollback command.

- [ ] **Step 1:** Load the token in a subshell only (`export CLOUDFLARE_API_TOKEN="$(cat /tmp/cf-token)"` plus the account id from `GET /accounts`). Confirm `npx cf workers list` works and do not touch any non-`tbt-dev-*` script.
- [ ] **Step 2:** In the scratch project (copy of `deploy/cloudflare.config.ts` renamed `tbt-dev-launch`, `domains: []`, entrypoint `apps/api/src/index.ts`, `runWorkerFirst: ['/api/*']`, the two rate limits, `APP_VERSION` var), run `cf build`; record which build tool it demands and the output tree.
- [ ] **Step 3:** `cf deploy --prebuilt --no-provision --tag v0.0.1 --secrets-file s.json` (dummy `MAILGUN_API_KEY`, real-looking `MAILGUN_DOMAIN`, `MAILGUN_API_BASE=https://api.mailgun.net`, `FEEDBACK_TO`). Check: `/` serves the SPA; `GET /api/feedback` -> 405; valid POST -> 502 (Mailgun rejects the dummy key, which proves the secrets arrived); 6 quick POSTs -> a 429.
- [ ] **Step 4:** Compare the deployed script bytes (API script content) with the Build Output file hash.
- [ ] **Step 5:** `cf workers versions create --prebuilt --tag v0.0.2 --preview-alias v0-0-2 --secrets-file s.json`; preview URL serves; production unchanged; promote with `cf workers deployments create --strategy percentage --versions '[{"version_id":"<id>","percentage":100}]'`; secrets still present (502 not 503).
- [ ] **Step 6:** Assets-only rollback of a v0.1.2-style bundle with a minimal assets-only config in a temp dir; then roll forward (Step 5 again) -> secrets present.
- [ ] **Step 7:** Check `workersDev: false` still yields version preview URLs.
- [ ] **Step 8 (later releases, for android-app):** `tbt-dev-do` declaring `exports: { Relay: exports.durableObject({ storage: 'sqlite' }) }` (a minimal `Relay` class), and `tbt-dev-launch` binding `RELAY: bindings.durableObject({ worker: 'tbt-dev-do', exportName: 'Relay' })`: record whether both deploy, the binding resolves (a test route calls the DO once), and the binding Worker still gets version preview URLs. Send android-app the exact config that worked.
- [ ] **Step 9:** Delete every `tbt-dev-*` Worker; list deletions in ADR 0020.
- [ ] **Step 10:** Write ADR 0020 (decision, layout, commands, evidence) and the validation-log rows; commit `docs(adr): 0020 feedback Worker on /api/* and prebuilt deploy (R-001, R-032, R-038)`.

### Task 5: Build, package and verify the Worker inside the signed bundle

**Files:**
- Modify: `Makefile` (`build` also produces the Build Output; new var `RELEASE_SRC` = the directory packed), `scripts/package-release.sh`, `scripts/verify-release.sh`, `scripts/check-dist.sh`, `deploy/cloudflare.config.ts`, `apps/api/package.json` (`build`), `.gitignore` (`.cloudflare/`)
- Test: `scripts/test-release.sh`

**Interfaces:**
- Consumes: ADR 0020 layout (Task 4)
- Produces: release tarball root `trail-braking-trainer_X.Y.Z_web/` containing the full Build Output (assets + Worker script + config) plus `build-manifest.json` listing every file; `check-dist.sh DIR` additionally fails if the Worker script path appears under the served assets directory; deploy-ready directory = extracted bundle root.

- [ ] **Step 1: Failing assertions in `test-release.sh`:** synthetic bundle with a Worker file -> manifest lists it; a tampered Worker byte -> `verify-release.sh` fails with `manifest mismatch`; Worker script placed inside the assets dir -> `check-dist.sh` fails with `Worker script is served as an asset`.
- [ ] **Step 2: Run** `make test-release` -> FAIL.
- [ ] **Step 3: Implement** script and Makefile changes; keep reproducibility (sorted tar, fixed mtime).
- [ ] **Step 4: Run** `make test-release && make build && make package verify-dist VERSION=0.0.0-test` -> PASS; `make test-dist` still green.
- [ ] **Step 5: Commit** `build(release): ship the signed Worker in the release bundle (R-031, R-032, R-038)`.

### Task 6: Deploy script, workflows, docs

**Files:**
- Modify: `scripts/deploy.sh` (all modes use `--prebuilt --no-provision`; `--preview` and default mode write a 0600 temp secrets JSON from env `MAILGUN_API_KEY MAILGUN_DOMAIN MAILGUN_API_BASE FEEDBACK_TO`, pass `--secrets-file`, delete via trap, fail closed if any is empty outside `--dry-run`; `bundle()` accepts the new layout; new assets-only path for bundles without a Worker, per ADR 0020)
- Modify: `.github/workflows/release.yml` (preview job env: the four secrets from the `preview` environment), `.github/workflows/rollback.yml` (same from `production`), `deploy/cloudflare.config.ts` (`workersDev: false` if Task 4 Step 7 passed)
- Modify: `docs/release-process.md` (layout, secrets, owner setup), `docs/security.md` (feedback data flow, retention, threats), `docs/architecture.md` (Worker box)
- Test: `scripts/test-release.sh`

- [ ] **Step 1: Failing assertions:** `deploy.sh --preview` without `MAILGUN_API_KEY` (non-dry-run, fake token) fails with `MAILGUN_API_KEY not set`; dry-run prints a `--secrets-file` path and that file is gone afterwards; an assets-only v0.1.x-style bundle dry-runs through the assets-only path.
- [ ] **Step 2: Run** `make test-release` -> FAIL.
- [ ] **Step 3: Implement**; run `zizmor --persona=regular .github/workflows`.
- [ ] **Step 4: Run** `make test-release lint test` -> PASS; then `act` on kronos for `test.yml` and the `verify-tag`/`gates`/`build` jobs of `release.yml` (release, preview, deploy skipped) -> PASS (artifact upload failures under act are expected).
- [ ] **Step 5: Commit** `ci(release): prebuilt Worker deploy with secrets file and assets-only rollback (R-031, R-032)`.
- [ ] **Phase 1 close:** Codex review, address findings, PR (R-001, R-031, R-032, R-038), CI green, merge; ping `user-management` to review the skeleton shape before merge.

## Phase 2: Feedback page (branch `launch-phase-2`)

### Task 7: `/feedback` route, form, details, client

**Files:**
- Create: `apps/web/src/features/feedback/details.ts`, `client.ts`, `FeedbackView.tsx`, `feedback.css`
- Modify: `apps/web/src/app/route.ts` (add `{ path: '/feedback', label: 'Feedback', nav: false }`; header nav and menu render only entries without `nav: false`), `apps/web/src/app/App.tsx` (new `View at="/feedback"`; footer links Feedback, GitHub, Licence, Privacy -> `/guide#privacy`), `apps/web/src/features/device/DeviceView.tsx` (link `Report this device` -> `/feedback?kind=hardware`)
- Test: `details.test.ts`, `client.test.ts`, `FeedbackView.test.tsx`, `tests/e2e/feedback.spec.ts`

**Interfaces:**
- Consumes: `DeviceInfo`, `Mappings` from `apps/web/src/input/gamepad/adapter`; `/api/feedback` contract from Task 3
- Produces: `type Kind = 'bug' | 'hardware' | 'idea'` (in `client.ts`, mirrors the API); `type FeedbackDetails = { app: string; commit: string; userAgent: string; source: string; devices: { id: string; mapping: string; axes: number; buttons: number }[]; channels: Record<string, { min: number; max: number; invert: boolean; calibrated: boolean }> }`; `collectDetails(i: { version: string; commit: string; userAgent: string; source: string; devices: DeviceInfo[]; mappings?: Mappings }): FeedbackDetails`; `formatDetails(d: FeedbackDetails): string`; `type SubmitResult = { ok: true } | { ok: false; reason: 'invalid' | 'rate' | 'unavailable' | 'network' | 'server'; message: string }`; `submitFeedback(p: { kind: Kind; message: string; email?: string; details?: FeedbackDetails; website: string }, fetchImpl?: typeof fetch): Promise<SubmitResult>`; `FeedbackView({ details: FeedbackDetails | null; initialKind?: Kind })`

UI copy (exact): heading `Feedback`; kinds `Bug`, `Hardware report`, `Idea`; checkbox `Include these details`; privacy note `Sent to the developer's inbox by email (Mailgun). Nothing is stored on this site. Your email is used only to reply.`; success `Thanks. Your report was sent.`; errors: rate `Too many reports from here. Try again in a minute.`, unavailable/server/network `Could not send right now. Your text is still here; try again or copy it.`; button on failure `Copy report`.

- [ ] **Step 1: Failing tests:** `collectDetails` maps devices/mappings and never includes frames or results; `submitFeedback` maps 202/400/429/503/502/network to the right `SubmitResult`; `FeedbackView`: counter counts code points (4000 emoji = 4000), details text shown and omitted when unchecked, `?kind=hardware` preselects, **keeps text and offers copy on failure**, clears on success; honeypot input is `aria-hidden`, `tabIndex=-1`, off-screen.
- [ ] **Step 2: Run** `npx vitest run --root apps/web src/features/feedback` -> FAIL.
- [ ] **Step 3: Implement**; spacious Cockpit v3 styling, few words.
- [ ] **Step 4: e2e** `feedback.spec.ts` with `page.route('**/api/feedback')`: success path, 429 path keeps text, details payload matches checkbox, footer link reaches `/feedback`; tag tests that need hooks with `@hooks`. Run `make test-e2e E2E_PROJECT=chromium` (one worker locally) -> PASS.
- [ ] **Step 5: Commit** `feat(web): feedback page with device details and safe failure (R-038)`.
- [ ] **Phase 2 close:** Codex review, PR, CI, merge.

## Phase 3: Phone shell, public copy, sharing basics (branch `launch-phase-3`)

### Task 8: Phone shell before mount

> **Superseded 2026-12-22 (owner decision).** Phones get the full site. What shipped instead: `apps/web/src/phone/touch.ts` (`isTouchFirst`), `apps/web/src/phone/PhoneHint.tsx` (one dismissible line, mounted in `App`), and `tests/e2e/phone.spec.ts` checking every page on a phone. `main.tsx` is unchanged. The steps below record the original plan.

**Files:**
- Create: `apps/web/src/phone/isPhone.ts`, `apps/web/src/phone/PhoneShell.tsx`, `apps/web/src/phone/phone.css`
- Modify: `apps/web/src/main.tsx` (`isPhone()` ? render `PhoneShell` : `import('./app/App')` then render `App`)
- Test: `isPhone.test.ts`, `PhoneShell.test.tsx`, `tests/e2e/phone.spec.ts`

**Interfaces:**
- Consumes: `FeedbackView`, `collectDetails` (Task 7) with `devices: []`; `MainPhoneContent` (Task 9 adds copy; Task 8 ships a placeholder that Task 9 replaces)
- Produces: `isPhone(mm?: (q: string) => { matches: boolean }, storage?: Pick<Storage, 'getItem'>): boolean`; `PhoneShell()`; `FULL_SITE_KEY = 'tbt.fullSite'`

- [ ] **Step 1: Failing tests:** `isPhone` true only for the coarse/no-hover query and false when `tbt.fullSite` is `'1'`; `PhoneShell` renders Main for `/`, `/train`, `/history`, `/device`, `/guide`, the feedback form for `/feedback`, no header nav, the line `Training needs a desktop browser with a wheel, pedals or controller.`, and a `Show the full site` button that sets the flag and reloads.
- [ ] **Step 2: e2e** `phone.spec.ts` (Playwright `devices['Pixel 7']`): `phone deep links render Main without core` (no request matching `/core-.*\.wasm/` or `wasm_exec` for `/`, `/train`, `/history`, `/feedback`, also with a saved setup in localStorage); `touch laptop gets full site` (`hasTouch: true`, `isMobile: false`) shows the header nav.
- [ ] **Step 3: Run** -> FAIL. **Step 4: Implement.** **Step 5: Run** unit + `make test-e2e E2E_PROJECT=chromium` -> PASS, and the full existing e2e suite still passes (App now loads via dynamic import).
- [ ] **Step 6: Commit** `feat(web): phone shell with Main and Feedback, no core download (R-039)`.

### Task 9: Public copy, Tested with, privacy

**Files:**
- Create: `apps/web/src/content/testedWith.ts`
- Modify: `apps/web/src/app/views.tsx` (Main lede/quick start/cards for sim racers; `MainPhoneContent`; Guide sections `Tested with` and `Privacy` with `id="privacy"`), `apps/web/src/features/device/DeviceView.tsx` (tags `Not yet tested` / `GT7: not verified with a live PS5; no steering`), `apps/web/src/features/device/gamepad.tsx`, `apps/web/src/features/device/ChannelCard.tsx`, `apps/web/src/features/settings/SettingsSheet.tsx`, `apps/web/src/features/drills/DrillEditor.tsx`, `apps/web/src/features/session/SessionPanel.tsx` (replace repo-path and `PROPOSED` wording)
- Test: `apps/web/src/content/testedWith.test.ts`, `apps/web/src/app/copy.test.ts`, existing tests updated

**Interfaces:**
- Produces: `SUPPORT_LINE: string` (value from Global Constraints until Task 11 changes it on evidence); `TESTED: readonly { setup: string; platform: string; note?: string }[]` = ClubSport DD+ with CSL Elite Pedals V2 (via base), Ubuntu 24.04 + Chrome 159; PlayStation controller, Ubuntu 24.04 + Chrome 159; Bose QC45 Bluetooth audio, note `tested with the PlayStation controller setup`

Privacy copy (exact, Guide and Main short form; revised in the phase 3 review): `Your inputs and results stay in this browser and are gone when the tab closes. Device setup is saved in this browser. Feedback you send goes to the developer. Page loads are counted by Cloudflare Web Analytics. Voice commands, and network voices if you turn them on, may send audio or spoken text (including results) to your browser's maker.`

- [ ] **Step 1: Failing tests:** `copy.test.ts` reads every non-test `.tsx` under `apps/web/src` and fails on `/docs\/[\w./-]+\.md/` or `PROPOSED`; Main renders `SUPPORT_LINE` and every `TESTED.setup`; Guide has `#privacy` with the exact privacy copy.
- [ ] **Step 2: Run** -> FAIL. **Step 3: Implement** copy (spacious, few words; keep "not coaching advice"). **Step 4: Run** `make test` + e2e -> PASS (update e2e selectors that matched old copy).
- [ ] **Step 5: Commit** `feat(web): public copy, Tested with and privacy (R-037, R-039)`.

### Task 10: Sharing and discovery files

**Files:**
- Modify: `apps/web/index.html` (description, canonical `https://trail-braking-trainer.aru.sh/`, `og:title`, `og:description`, `og:url`, `og:image` `https://trail-braking-trainer.aru.sh/social-card.png`, `og:type website`, `twitter:card summary_large_image`, `theme-color`, icon links), `apps/web/public/_headers` (`/robots.txt`, `/social-card.png`, `/favicon.svg`, `/favicon-32.png`, `/apple-touch-icon.png`: `Cache-Control: public, max-age=86400`)
- Create: `apps/web/public/robots.txt` (`User-agent: *`, `Allow: /`, `Disallow: /api/`), `apps/web/public/favicon.svg`, `tools/social-card/card.html`, `tools/social-card/render.mjs` (Playwright screenshot -> `apps/web/public/social-card.png` 1200x630, `favicon-32.png`, `apple-touch-icon.png` 180x180), the three PNGs
- Test: `apps/web/src/app/meta.test.ts`, `apps/web/src/app/headers.test.ts` (extend), `tests/e2e/smoke.spec.ts` (extend, hook-free)

- [ ] **Step 1: Failing tests:** `meta tags are absolute` (parse `index.html`, assert each tag above and absolute https URLs); PNG headers give 1200x630 and 180x180; `_headers` has the cache rules; e2e on the production bundle: `/robots.txt` is `text/plain`, `/social-card.png` is `image/png`, `/favicon.svg` is `image/svg+xml`.
- [ ] **Step 2: Run** -> FAIL. **Step 3: Implement**; render images with `node tools/social-card/render.mjs`. **Step 4: Run** `make test test-dist` -> PASS.
- [ ] **Step 5: Commit** `feat(web): social card, favicon, robots.txt and meta tags (R-039)`.
- [ ] **Phase 3 close:** Codex review, PR, CI, merge.

## Phase 4: Docs, evidence, version (branch `launch-phase-4`)

### Task 11: README, ledger, evidence, version bump

**Files:**
- Modify: `README.md` (visitor section first: what it is, live link, what you need, Tested with, Feedback link; Status table matches the validation log), `docs/requirements.md` (add R-038, R-039 rows; R-001 note; acceptance rows), `docs/validation-log.md` (Windows results from the background run, labelled virtual controller where applicable), `apps/web/package.json` and `apps/api/package.json` `version` -> `0.2.0`, `apps/web/src/content/testedWith.ts` (`SUPPORT_LINE` only if Windows evidence justifies it)
- Test: `make test lint`

- [ ] **Step 1:** Update docs and version; if `SUPPORT_LINE` changes, update `testedWith.test.ts` first.
- [ ] **Step 2: Run** `make test lint build test-dist test-release` -> PASS.
- [ ] **Step 3: Commit** `docs: public launch README, ledger and evidence; version 0.2.0 (R-032, R-037, R-038, R-039)`.

### Task 12: Release dry run and Windows rerun

- [ ] **Step 1:** `act` on kronos: `release.yml` jobs `verify-tag` (with a local `v0.2.0` tag in the act clone only), `gates`, `build` -> PASS (signing/attestation steps that need GitHub OIDC are expected to fail under act; record which).
- [ ] **Step 2:** Rerun the Windows harness (`%USERPROFILE%\tbt-test` on 172.16.1.47) on the phase-4 production bundle in Chrome and Edge, plus phone emulation; add rows to `docs/validation-log.md`.
- [ ] **Step 3:** Codex review of the phase; PR; CI; merge.

## Phase 5: Owner release

### Task 13: Release v0.2.0

- [ ] **Step 1 (owner):** Mailgun sending subdomain + scoped key + region; inbox; add `MAILGUN_API_KEY`, `MAILGUN_DOMAIN`, `MAILGUN_API_BASE`, `FEEDBACK_TO` to GitHub environments `preview` and `production` (`gh secret set NAME --env preview` and `--env production`); confirm the production Cloudflare token is unexpired and can upload a Worker script with a rate-limit binding.
- [ ] **Step 2 (owner):** `git tag -s v0.2.0 -m v0.2.0 <master commit> && git push origin v0.2.0`.
- [ ] **Step 3:** Watch the run to the preview job; post the preview URL.
- [ ] **Step 4 (owner):** Open the preview (Access sign-in), review copy, send a test report and confirm it arrives; approve `production`.
- [ ] **Step 5:** Post-deploy checks on https://trail-braking-trainer.aru.sh: `version.json` = 0.2.0; headers unchanged; `/robots.txt`, `/social-card.png`, favicon types; `GET /api/feedback` -> 405 with API headers; phone emulation shows Main only and no core request; Windows Chrome/Edge smoke against live. Record in `docs/validation-log.md`; update R-032 in `docs/requirements.md`; vault session note; tell `user-management` and `android-app` the tag is out.
