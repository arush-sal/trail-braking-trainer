# 0020. Feedback Worker on `/api/*`, deployed as signed prebuilt Build Output

- Status: accepted
- Date: 2026-12-22
- Requirements: R-001, R-031, R-032, R-038
- Narrows: ADR 0008 ("no Worker script"). Keeps ADR 0010 (preview before approval).

## Context
The public launch (spec `docs/superpowers/specs/2026-12-22-public-launch-design.md`)
adds a feedback page whose reports must reach the owner without the visitor
needing an account. That needs server code. The site was an assets-only Worker
deployed with `cf deploy DIR`, and `cf` documents that form as assets-only: a
configured entrypoint makes it fail. The owner's aru.sh mail runs on Mailgun
(MX `mxa/mxb.mailgun.org`), so Cloudflare Email Routing is not an option.
Later releases add accounts (ADR 0024) and an Android relay (ADRs 0021-0023)
to the same Worker or next to it.

## Decision
- **Code:** a dependency-free TypeScript workspace `apps/api` becomes the script
  of the existing `trail-braking-trainer` Worker. Assets config
  `runWorkerFirst: ["/api/*"]`: only `/api/*` runs code; every other path is
  served as static assets, so training never depends on server code (R-001
  holds). First route: `POST /api/feedback`, mailed through the Mailgun HTTP
  API (`apps/api/src/mail/mailgun.ts`).
- **Build tool:** `cf build` delegates to a build tool listed in the project's
  `package.json`. We use `@cloudflare/vite-plugin` (Cloudflare's recommended
  one; Vite is already the web build tool) in a deploy-only Vite project
  `deploy/` whose `publicDir` is the already-built `apps/web/dist` and whose
  Worker entrypoint is `apps/api/src/index.ts`. The web build itself is not
  changed. The plugin resolves Worker-friendly export conditions, so any
  later runtime dependencies are inlined into the one script.
- **Build Output:** `cf build` writes `.cloudflare/output/v1/`:
  `config.json`, `workers/default/worker.config.json`,
  `workers/default/bundle/index.js` (the Worker, unminified) and
  `workers/default/assets/` (the site). The Worker script is outside the assets
  directory, so it is never served.
- **Release bundle:** the signed tarball's root holds that `.cloudflare/output/v1/`
  tree plus `build-manifest.json`, which lists every file including the Worker.
  `scripts/verify-release.sh` checks them all as before.
- **Deploy:** from the extracted bundle root, `cf deploy --prebuilt` (rollback),
  `cf workers versions create --prebuilt --preview-alias` (preview) and
  `cf workers deployments create` (promote, unchanged). Always `--no-provision`
  (no implicit cloud resources) and `CF_SEND_TELEMETRY=false DO_NOT_TRACK=1`.
  `cf` uploads `bundle/index.js` byte for byte, so deployed bytes are signed bytes.
- **Secrets:** declared with `bindings.secret()` (`MAILGUN_API_KEY`,
  `MAILGUN_DOMAIN`, `MAILGUN_API_BASE`, `FEEDBACK_TO`), stored as GitHub
  `preview`/`production` environment secrets, and passed with `--secrets-file`
  on **every** upload. `cf` refuses to upload a version whose declared secrets
  are missing, so a missing secret fails the deploy instead of shipping a
  broken form.
- **Rate limits:** two Workers Rate Limiting bindings, `RL_FEEDBACK_IP`
  (5 / 60 s, key `CF-Connecting-IP`) and `RL_FEEDBACK_GLOBAL` (30 / 60 s,
  constant key).
- **Routes:** `workersDev: false`, `previewUrls: true`. Version preview URLs
  keep working; the public `workers.dev` route (a second public
  `/api/feedback` and copy of the site) goes away. That route is a trigger
  setting, which `versions create` and `deployments create` never apply, so
  `deploy.sh --promote` sets it through the Worker subdomain API
  (`enabled: false, previews_enabled: true`) and refuses to promote unless
  Cloudflare reads it back that way. A one-step `cf deploy` (rollback)
  applies it from the config.
- **Rollback to an assets-only release (v0.1.x):** those bundles have
  `index.html` at their root and no Build Output. `scripts/deploy.sh` deploys
  them with `cf deploy DIR` from `deploy/assets-only/`, a minimal config
  without an entrypoint.

## Consequences
- New dev dependencies: `@cloudflare/vite-plugin` (pulls `workerd` and
  `miniflare`, dev-only; scanned like every other dependency). `deploy/`
  becomes an npm workspace so `npm ci` installs them.
- `cf` 1.1.0 drops the rate limit `scope: "global"` option on upload (the
  validator reports it as an unexpected field), so limits count per Cloudflare
  location and are approximate: a burst showed 429s interleaved with
  successes after the first five. Mailgun's account quota is the hard ceiling.
  Add Turnstile if spam appears; revisit `scope` when `cf` supports it.
- After an assets-only rollback the Worker has no secrets; the next Worker
  release brings them back through `--secrets-file` (verified).
- Preview versions run the real Worker with the real secrets, so a test report
  sent from the preview reaches the owner's inbox. That is the intended
  pre-approval check.
- A main-Worker preview binds production resources (later: D1, the relay DO).
  Later features keep those changes backward compatible (expand-only
  migrations, additive relay messages).

## Amendment, 2026-12-23 (v0.2.1): missing assets are never index.html
`notFoundHandling: "single-page-application"` answered every unmatched path
with index.html and HTTP 200, and the `/assets/*` rule in `_headers` then marked
that HTML as immutable for a year. During the v0.2.0 rollout, edges still on
v0.1.2 answered requests for new files that way (5 of 190 assets and
`robots.txt` in one pass, all correct minutes later). A browser caught in that
window could keep HTML in place of a script, the core or a voice clip. The
weakness dates from v0.1.0.

- `notFoundHandling: "none"` plus an `ASSETS` binding: unmatched requests reach
  the Worker, which returns the index.html asset for pages (GET, HEAD), 405 for
  other methods, and 404 with `no-store` for `/assets/*`.
- `runWorkerFirst` stays `["/api/*"]`, so existing files never run code. Direct
  visits to pages other than `/` now do.
- `check-build-output.sh` refuses a build without this configuration.
- A rollout is protected only when the version being replaced has the fix, so
  the first protected rollout is the one after v0.2.1.
- Rolling back to v0.2.0 (its signed config) or v0.1.x (`deploy/assets-only`)
  brings the old behaviour back, and the rollout away from such a rollback is
  unprotected again.
- A browser that already stored HTML for a file whose hashed name is unchanged
  in v0.2.1 keeps it until its cache is cleared or force-reloaded. No such
  visitor is known, so there is no repair code for it.

Checked on throwaway Worker `tbt-dev-fallback` (deleted), last with the exact
v0.2.1 bundle and the project's smoke, feedback and phone tests: the core loads
and runs in Chromium and Firefox. Pages served through
the Worker carried the same CSP and `no-cache` as `/`, plus Referrer-Policy,
Permissions-Policy, COOP and nosniff; missing assets returned 404 `no-store`.

## Amendment (2026-12-23): accounts in the release (v0.3.0)
- The signed bundle also carries the database `migrations/`, and the relay's
  Build Output once the Worker binds it. The build and packaging gates refuse
  accounts without their origin, rate limits, cron or migrations.
- The approved job now changes more than traffic: relay, migrations, cron, then
  traffic, each confirmed before the next. Preview still changes nothing.
- `ACCOUNTS_MODE` is a GitHub environment variable given at upload, so the same
  signed bundle can be redeployed with accounts off. `cf` 1.1.0 takes upload-time
  values only as declared secrets.

## Evidence / validation
Throwaway Workers on the owner's account, 2026-12-22, `cf` 1.1.0,
`@cloudflare/vite-plugin` 2.2.2, Vite 8.4.2, compatibility date 2026-11-01,
dummy Mailgun key (Mailgun rejects it, so a 502 proves the secrets arrived and
the mail path ran). All three Workers were deleted afterwards
(`tbt-dev-launch`, `tbt-dev-do`, `tbt-dev-dobind`); no other Worker was touched.

| Check | Result |
|---|---|
| `cf build` with a Worker entrypoint | Needs `@cloudflare/vite-plugin` or Wrangler listed in `package.json`; with the plugin it delegates to `vite build` and writes the Build Output above |
| `cf deploy --prebuilt --no-provision --secrets-file` | Deployed; bindings listed (2 rate limits, 1 text var, 4 secrets) |
| `/`, `/train` | 200 `text/html` (SPA fallback) after about 45 s of edge propagation (`error code: 1042` before that) |
| `GET /api/feedback`, `/api/nope`, cross-origin POST | 405, 404, 403; all with the four API headers |
| Valid POST | 502 `mail_failed` (secrets present) |
| Rate limit | 25-request burst: first five 502, then 429s interleaved with 502s (approximate) |
| `scope: "global"` | Dropped on upload (API shows `ratelimit` bindings without scope) |
| Deployed script vs `bundle/index.js` | Byte-identical (sha256 `6919f9cd...`, 7122 bytes) |
| `cf workers versions create --prebuilt --tag --preview-alias --secrets-file` | Version + preview + alias URLs printed in the format `deploy.sh` parses; alias served the new assets and 502 on POST; production unchanged |
| `cf workers deployments create` (promote) | Production served the promoted version after about 1 min; secrets intact |
| Assets-only rollback (`cf deploy DIR`, config without entrypoint) | Served the old assets; `POST /api/feedback` 405 (no Worker) |
| Version upload without `--secrets-file` after that rollback | Refused: "required secrets have not been set" |
| Roll forward with `--secrets-file` + promote | Served the new version; POST 502 (secrets back) |
| `workersDev: false`, `previewUrls: true` | `workers.dev` route 404; version alias URL 200 |
| `cf deploy --prebuilt --dry-run` from a directory holding only `.cloudflare/output/v1/` | Works (no config file needed) |
| For later releases: DO export `exports.durableObject({ storage: "sqlite" })` + cross-Worker `bindings.durableObject({ worker, exportName })` | DO Worker deployed ("Durable Object exports reconciliation: Created: Relay"); calls through the binding reached it and SQLite storage persisted; the binding Worker's version preview and alias URLs still worked |
