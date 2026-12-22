# Public launch (v0.2.0) design

- Date: 2026-12-22
- Status: draft, owner answers folded in; awaiting owner approval
- Requirements: R-001, R-027, R-031, R-032, R-037; proposed new R-038 (feedback page), R-039 (public-ready site)

## Intent

The site at https://trail-braking-trainer.aru.sh is about to be promoted to a
wider audience: general sim racing enthusiasts looking for a way to improve.
Today it runs v0.1.2 (2026-11-14); master is 76 commits ahead (Cockpit v3 UI,
built-in voice, Pulse tones, controller navigation, retry round, Fanatec
invert). The site, its copy and its repo were written for the owner and
reviewers, not for strangers.

This work ships current master plus launch work as **one release, v0.2.0**,
so a sim racer who has never heard of the project can land, understand it, get
a session going, and tell the owner what went wrong.

## Audience

General sim racers who want to improve braking, steering and throttle control.
Not developers. They arrive from a shared link (Discord, Reddit, forums), often
on a phone first, then on the desktop rig where the wheel is.

## Goals

1. v0.2.0 released and deployed through the existing signed pipeline, with the
   preview-then-approve flow (ADR 0010) exercised for real.
2. Copy that speaks to sim racers: what they will improve, what they need, how
   to start. No developer jargon in the UI.
3. Phones see the Main and Feedback pages only (owner decision, revised after
   review), with a line explaining training needs a desktop.
4. Links shared on social platforms show a proper title, description and image;
   favicon and robots.txt are real files.
5. A dedicated feedback / report-a-bug page whose submissions reach the owner's
   inbox, without the visitor needing any account.
6. README and requirements ledger reflect the real state.

## Non-goals

- Accounts, stored history, or any server-side storage of user data (R-027).
- Offline/PWA support, a native app, a mobile training experience.
- A full SEO program (sitemap, prerendering, structured data). Add when search
  traffic matters.
- CAPTCHA on the feedback form at launch (see Spam).
- Changes to gt7-telemetry-collector.

## Anti-goals (failure even if it technically works)

- Claiming hardware support that `docs/validation-log.md` does not show.
- A feedback path that loses the visitor's text on failure, or that can be used
  to send mail to anyone other than the owner.
- Phone visitors downloading the 4.9 MB WASM core for a page that cannot train.
- Breaking the owner's existing aru.sh email (Mailgun MX).
- Production changing other than through a signed tag + owner approval.

## Constraints

- Static site on Cloudflare Workers Static Assets, deployed with the lockfile
  pinned `cf` CLI 1.1.0 from a verified, signed release bundle (ADR 0008, 0010).
  Deployed bytes must be the bytes in the signed GitHub Release.
- CSP (`apps/web/public/_headers`): `connect-src 'self' ws: wss:
  https://cloudflareinsights.com`, `form-action 'none'`. Same-origin `fetch` to
  `/api/feedback` is already allowed; no CSP change is needed.
- aru.sh mail is handled by Mailgun (MX `mxa/mxb.mailgun.org`, SPF includes
  Mailgun). Cloudflare Email Routing would replace those MX records: not usable.
- R-001: no backend may be required for direct hardware use. The feedback
  Worker is optional to training; everything else stays static.
- Repo rules: TDD, `make test` + `make lint` green, owner-signed commits,
  one Codex review per phase, phase branch -> PR -> CI green -> merge, `act`
  on kronos before pushing workflow changes, no deploy or cloud resource
  creation without owner authorization.

## Approaches considered

### Where feedback goes (owner picked C)

- A. Prefilled GitHub issue: nothing new to run, but public and needs a GitHub
  account.
- B. Prefilled email (mailto + copy): no account, but clunky and publishes an
  address.
- **C. On-site form + small Cloudflare Worker that emails the owner.** Best
  for visitors; costs the project's first server-side code and spam handling.

### How the Worker sends mail (assistant's call, owner did not object)

- Cloudflare Email Routing `send_email` binding: rejected, would replace the
  Mailgun MX records and break existing aru.sh mail.
- **Mailgun HTTP API from the Worker**: no DNS change; one domain-scoped
  sending key as a Worker secret.

### Release sequencing (owner picked 2)

- 1. v0.2.0 = master as-is (pipeline shake-out), then v0.3.0 = launch.
- **2. One launch release v0.2.0 with everything.** One approval, one
  announcement. Accepted risk: first preview run, first Worker code and new
  secrets land together; mitigated by doing the deploy-path work first and
  dry-running the release workflow with `act` before tagging.

## Design

Items marked **[call]** are the assistant's calls, open to owner correction.

### 1. Feedback page (`/feedback`)

- New client route `/feedback`, label "Feedback", reachable on phones too, from
  a footer link on every view, from Device (hardware report), and from the "not yet
  tested" notes. **[call]** Not in the five-item header nav, to keep it short.
- Form fields: type (Bug / Hardware report / Idea), message (required, max
  4000 chars), reply email (optional; used only to reply).
- Device details: shown in full as readable text before sending, with an
  "Include these details" checkbox. **[call]** Checked by default, since the
  visitor sees exactly what is sent. Contents: app version + commit, user
  agent, input source, each connected device's id, mapping, axis/button
  counts, and per-channel calibration summary (range, invert, calibrated).
  No input traces, no session results.
- A hidden honeypot field; submissions with it filled are accepted silently and
  dropped.
- On success: a short confirmation and the form clears. On any failure: an
  error that says what to do, and **the visitor's text stays in the form**. A
  "Copy report" button appears on failure so nothing is lost.
- Short privacy note on the page: what is sent, that it goes to the developer's
  inbox via Mailgun, that nothing is stored on the site.

### 2. Feedback Worker (`POST /api/feedback`)

- New npm workspace `apps/api` (name agreed with the user-management and
  android-app sessions, which build on it later), TypeScript, no runtime
  dependencies. It is the script of the existing `trail-braking-trainer`
  Worker. The skeleton this session builds exposes: a route table later
  phases add entries to; one helper that sets API headers on every `/api`
  response (`Cache-Control: no-store`, `X-Content-Type-Options: nosniff`,
  `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`,
  `Referrer-Policy: no-referrer`); a Mailgun module
  (`src/mail/mailgun.ts`, `sendMail({to, subject, text, replyTo?})`,
  tracking off); the feedback route as its own module; the bundled script
  that gets signed. user-management reviews the skeleton's shape before it
  merges. Assets config routes only `/api/*` to the Worker
  (`run_worker_first`); every other path stays static, so training never
  touches server code.
- Request rules: `POST` only (else 405), unknown `/api/*` 404,
  `Content-Type: application/json`, body <= 32 KiB (413; 4000 four-byte
  code points alone are 16000 bytes), `Origin` must match
  the request's own host (403; this works on production and preview hosts),
  schema validation (400): `kind` in {bug, hardware, idea}, `message` 1-4000
  code points, `email` optional, <= 254 chars, no CR/LF, basic shape check,
  `details` optional, <= 8 KB serialized.
- Rate limit: Workers Rate Limiting binding keyed on `CF-Connecting-IP`
  (**[call]** 5 requests / 60 s) -> 429.
- Mail: Mailgun `POST /v3/<domain>/messages`, plain text only (never HTML),
  `From: Trail Braking Trainer feedback <feedback@<mailgun domain>>`,
  `To: <FEEDBACK_TO>`, `Reply-To` = visitor email when given and valid,
  subject `[TBT <kind>] <first 60 chars of message, CR/LF stripped>`, body =
  message, then app version, then details. Mailgun failure -> 502.
- Config: secrets `MAILGUN_API_KEY`, `FEEDBACK_TO`; vars `MAILGUN_DOMAIN`,
  `MAILGUN_API_BASE` (US or EU endpoint). Missing config -> 503, never a
  silent success.
- **[call]** Secrets live in the GitHub `preview` and `production`
  environment secrets (next to the Cloudflare token) and are passed with
  `cf ... --secrets-file` on **every** version upload. So the previewed
  version is the promoted version, nothing is set out-of-band, and a
  rollback to an assets-only v0.1.x followed by a roll-forward cannot lose
  them. Reason: setting secrets directly on the Worker creates an untagged
  version outside the signed flow, and an assets-only Worker may not accept
  secrets at all (both reviewers). deploy.sh writes the file to a 0600
  temp path and deletes it.
- Mailgun: **[call]** one dedicated app-mail sending subdomain and key
  (separate from the owner's root aru.sh mail), later shared with sign-in mail.
  A second key per feature buys nothing: Mailgun quota is per account, and
  feedback goes only to the owner, so it cannot hurt recipient reputation. The
  global feedback limit below protects the shared quota. Mailgun tracking off.
- Hardening: cap the body while streaming (Content-Length may be absent);
  reply email must be exactly one address (no commas, no control chars);
  strip all control characters from the subject; send Mailgun parameters
  with `URLSearchParams`; Worker responses set `X-Content-Type-Options:
  nosniff` and `Cache-Control: no-store` (`_headers` does not apply to
  Worker responses).
- Abuse: the per-IP rate limit is approximate and per Cloudflare location,
  and IPv6 clients can rotate; **[call]** add a second, global limit on a
  constant key (e.g. 30/60 s) as the backstop.
- Stores nothing. Logs no message bodies or emails.
- Success -> 202 `{ "ok": true }`.

### 3. Build, release and deploy path

- The Worker script is built once in the release `build` job, ships inside the
  signed release tarball, is listed in `build-manifest.json`, and is checked by
  `scripts/verify-release.sh` like every other file. It is not served as a
  static asset.
- `cf deploy DIR` creates an assets-only Worker and rejects a configured
  entrypoint. Server code ships as signed prebuilt **Build Output** deployed
  with `--prebuilt` (config key `entrypoint`). The Worker file sits outside
  the public assets directory in the bundle, so `bundle()` in deploy.sh,
  `verify-release.sh` and `check-dist.sh` change with the layout. `cf` must
  not re-bundle the script at upload (deployed bytes = signed bytes); the
  spike proves this.
- deploy.sh keeps a separate assets-only path so rolling back to a v0.1.x
  bundle still works with the new config.
- **[call]** `workersDev: false` if version preview URLs still work without
  it (removes a second public `/api/feedback` on workers.dev).
- Phase 1 spike (owner decision): on a **throwaway Worker** on workers.dev,
  deleted afterwards, using an owner-provided API token scoped to Workers
  Scripts Edit (+ Access read). Production is never touched. Exit criteria:
  `--prebuilt` upload of a tagged unrouted version with `--secrets-file`;
  preview alias works; promote routes that exact version; assets-only
  rollback works; roll-forward delivers a real feedback mail.
- Same spike, for later releases (asked by the other sessions; **[call]**,
  needs one more throwaway Worker): `cf` config supports a SQLite Durable
  Object migration (`new_sqlite_classes`) and a cross-script DO binding
  (`script_name`); binding an **external** DO does not suppress version
  preview URLs on the main Worker.
- New ADR 0020: feedback Worker on `/api/*` (narrows ADR 0008's "no Worker
  code"; notes R-001 still holds).
- Rollback to v0.1.x (assets-only) must still work.

### 4. Phone experience

- Phone mode = **[call]** `(hover: none) and (pointer: coarse)` (touch-primary
  devices, so phones and tablets). A desktop window snapped narrow keeps the
  full site; width alone would break half-screen desktop users.
- In phone mode: header nav and menu sheet hidden; `/feedback` renders the
  feedback page, every other path renders Main; Main shows one line, e.g. "Training needs a desktop browser (Chrome or Edge)
  with a wheel, pedals or controller." Calls to action that lead to
  Device/Train are hidden.
- Phone mode must not download `core.wasm` or start gamepad/audio services.
  `App` creates services on mount and `WasmStatus` loads the core, so
  **[call]** `main.tsx` decides phone mode before mounting and renders a
  small phone shell instead of `App`. A "Show the full site" link covers
  misclassified touch devices. Tests: cold loads of `/`, `/train` and
  `/feedback` with a saved setup make no `core-*.wasm` request.

### 5. Public copy

- Main: rewritten for sim racers: what you will improve (smooth brake release
  into the corner, throttle pickup, steering consistency), how (follow a target
  by ear, eyes on the screen not required), what you need (desktop browser +
  wheel/pedals/controller), and an honest support line: "Tested on Linux with
  Chrome. Windows, macOS and Edge not yet tested." (until the validation log
  says otherwise). Main also carries the short tested-hardware list, since
  phones never see Guide.
- Privacy line, accurate: training inputs and results never leave the
  browser and are gone when the tab closes; device setup is saved in this
  browser; feedback you send goes to the developer; page loads are counted by
  Cloudflare Web Analytics; voice commands and some browser voices may send
  audio or text to the browser vendor (existing notices).
- No UI text points at repo paths (`docs/validation-log.md`). Replace with a
  "Tested with" section in Guide, derived from the validation log's
  owner-verified rows: Fanatec ClubSport DD+ with CSL Elite Pedals V2 (via
  base) and a PlayStation controller, both on Ubuntu 24.04 + Chrome 159; Bose
  QC45 over Bluetooth for audio (tested with the PlayStation controller
  setup only). GT7 is labelled "not verified with a live PS5" wherever it can
  be selected. Everything else: "should work, not yet tested", linking to a
  prefilled hardware report.
- Device source tags: "unverified" -> "Not yet tested" (or "Tested" only where
  the log shows it). "PROPOSED presets" -> wording like "starting presets,
  adjust to taste", keeping "not coaching advice".
- Desktop footer: Feedback, GitHub repo, licence (BSL 1.1), privacy summary.
- Copy follows the approved Cockpit v3 taste: spacious, few words. The owner
  reviews final copy in the preview before approving production.

### 6. Sharing and discovery basics

- `index.html` (static, so scrapers see it): meta description, canonical URL,
  Open Graph (`og:title`, `og:description`, `og:url`, `og:image`, `og:type`),
  `twitter:card=summary_large_image`, `theme-color`.
- Social card: 1200x630 PNG at a stable path (`/social-card.png`), in the
  site's dark theme with the target-vs-actual curve motif.
- Favicon: SVG + 32 px PNG + 180 px apple-touch-icon in `public/`.
- `robots.txt`: allow all, disallow `/api/`.
- Each must be a real file (today `/robots.txt` and `/favicon.ico` return the
  SPA's HTML). `_headers`: sensible caching for these non-hashed files.

### 7. Privacy and security

- `docs/security.md`: new data flow (browser -> Worker -> Mailgun -> owner
  inbox), retention (owner inbox only; Worker stores nothing; Cloudflare and
  Mailgun logs per their policies), threats (spam/quota abuse, header
  injection, cross-site posting, oversized bodies) and mitigations above.
- Guide gets a short Privacy section: analytics (ADR 0009), speech and voice
  commands (existing notes), feedback.
- Spam: rate limit + honeypot + size caps at launch. **[call]** No Turnstile
  (it would add a third-party script and CSP origins). Add it if spam shows
  up. Known ceiling: distributed spam is bounded only by Mailgun's quota.

### 8. Docs and ledger

- README: top section rewritten for visitors (what it is, live link, what you
  need, tested-with, feedback link); Status table made accurate against the
  validation log; developer material stays below.
- `docs/requirements.md`: add R-038 (feedback page + Worker) and R-039
  (public-ready site: copy, phone mode, discovery basics); update R-032 once
  the v0.2.0 tag has run the preview flow.
- `docs/release-process.md`: Worker, secrets, bundle layout changes.
- `apps/web/package.json` version -> 0.2.0 (the release job requires it to
  equal the tag).

## Windows testing (owner offers a machine; proposal)

Most sim racers use Windows; only Ubuntu + Chrome is owner-verified. On an
owner-provided Windows machine (SSH with admin, plus a logged-in desktop
session so a real browser window can run), this session can test without
the owner:

- the production bundle and the preview in real Chrome and Edge: load, CSP,
  WASM core, audio engine start, built-in voice clip decoding, speech voice
  list, feedback page, phone emulation;
- the full Playwright e2e suite on Windows;
- the Windows Gamepad API path end to end with **virtual** controllers
  (an XInput pad via ViGEmBus, a DirectInput wheel/pedal device via vJoy),
  driven by script. Both are kernel drivers installed with admin rights.

It cannot test, and the copy will not claim: a real Fanatec on Windows
(Fanatec driver, pedal polarity, firmware) or how the audio actually sounds.
Results go in `docs/validation-log.md` as "virtual controller" evidence; the
hardware list stays Linux-only unless the owner does a short hands-on check.

## Owner actions (outside the repo)

0. Provide the scoped Cloudflare token for the throwaway-Worker spike, and the
   Windows machine access if the Windows plan is accepted.
1. Add a Mailgun sending subdomain (DNS TXT/CNAME records only; the root
   aru.sh MX is untouched), create a key scoped to it, and say US or EU
   region.
2. Choose the inbox for reports.
3. Add `MAILGUN_API_KEY` and `FEEDBACK_TO` as environment secrets on GitHub
   `preview` and `production` (exact commands provided when ready).
4. Confirm the Cloudflare API token there is unexpired and covers a Worker
   script with a rate-limiting binding.
5. At release, in this order: push the signed `v0.2.0` tag; open the
   Access-protected preview from the run summary; review copy and send a
   test report; approve production. A secret change after the preview
   upload needs a new upload and review.
6. Announce.

## Acceptance criteria

- `/feedback` submission from the preview arrives in the owner's inbox with
  correct subject, reply-to and details; failure paths (400/403/405/413/429/
  502/503) covered by Worker unit tests; the page keeps text on failure (e2e
  with a mocked endpoint).
- Phone emulation (Playwright, touch + coarse pointer) shows Main only and
  makes no request for `core-*.wasm`.
- `/robots.txt`, favicon files and `/social-card.png` served with correct
  content types from the deployed site; `index.html` carries the meta tags.
- No UI string references a repo path; every "tested" claim maps to a
  validation-log row.
- Spike exit criteria (section 3) met, including rollback to v0.1.x and
  roll-forward with a real feedback delivery.
- Release workflow dry-run with `act` on kronos passes (release, preview and
  deploy jobs skipped); real v0.2.0 run goes tag -> preview -> approval ->
  promote; live `version.json` reports 0.2.0.
- `make test`, `make lint`, `make test-e2e` (Chromium/Firefox/WebKit in CI),
  `make test-release` green.

## Proposed phases

1. Deploy path spike + Worker (riskiest first): `cf` mechanism, bundle layout,
   Worker with tests, deploy script and release workflow changes, ADR 0020.
2. Feedback page UI.
3. Phone mode, public copy, Tested with, discovery basics.
4. Docs, ledger, version bump, `act` release dry-run on kronos.
5. Owner release (tag, preview review, approval) and post-deploy checks.

Each phase: branch -> PR -> CI green -> merge to master (production changes
only on the tag), one Codex review per phase.

## Coordination with parallel work

Owner decision: **launch first, the others follow.** `user-management`
(accounts in `apps/api`, behind `ACCOUNTS_ENABLED`) and `android-app`
(companion app; separate Durable Object Worker `trail-braking-trainer-relay`,
no public route) ship in later tagged releases, dark first. This session owns
deploy and release wiring for all of them.

- **Master policy until the v0.2.0 tag (assistant's reading of the owner's
  answer):** docs-only changes from other tracks may merge anytime; their
  product code (including android-app's browser-local history, which changes
  the "results gone when the tab closes" promise in the launch copy) merges
  after the tag.
- **ID registry (agreed across sessions):** ADR 0020 and R-038/R-039 here;
  ADR 0021-0023 and R-044+ android-app; ADR 0024 and R-040-R-043
  user-management.
- **Later releases (not v0.2.0):** D1 `DB` with expand-only migrations applied
  before the preview upload; rate-limit bindings `RL_EMAIL`, `RL_PAIR`; a
  daily Cron Trigger; `RELAY` binding to the relay Worker, which deploys
  before the main Worker in the approved job; secrets `GOOGLE_CLIENT_ID`,
  `GOOGLE_CLIENT_SECRET` through the same `--secrets-file` path; vars
  `SITE_ORIGIN`, `ACCOUNTS_ENABLED`, `EMAIL_DAILY_CAP`. The relay's first
  deploy is a one-time, owner-approved dark bootstrap before the first
  release that carries the `RELAY` binding (android-app's proposal).

## Left to the builder

- The exact Worker bundling and `cf` deploy mechanism (decided in phase 1).
- Component structure, social card artwork, exact copy wording (owner reviews in
  preview).
- Rate-limit numbers within reason, test layout.
