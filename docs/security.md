# Security and privacy review (Phase 6)

Date: 2026-11-14. Scope: spec sections 1.1, 4.3, 4.4, 6.2, 8, 10 and 11.1; requirements
R-001, R-005, R-027, R-029, R-031. Reporting process: `SECURITY.md`. Release chain:
`docs/release-process.md`.

The trainer is a static bundle (HTML, JS, CSS, Go `core.wasm` + `wasm_exec.js`). It has no
backend, accounts, cookies, or analytics. Since 2026-12-16 it stores the device setup in the
browser under the `localStorage` key `tbt.setup.v1` (ADR 0014). Since ADR 0023 it also keeps
finished sessions in the browser-local IndexedDB database `tbt.history.v1` (on by default; switch
in Settings; delete on History). Neither is ever uploaded. Optional accounts (ADR 0024; API core in the repo, not deployed) are covered in their
own threat model below. Everything below is checked against this repository at the date above,
amended for ADR 0014. Hardware and real-browser behavior is still unverified
(`docs/validation-log.md`).

## Assets

| Asset | Where it lives | Why it matters |
|---|---|---|
| Session input traces and results | JS + Go memory in one tab while a session runs. Finished sessions (display traces and metrics, no full-resolution traces) go to IndexedDB `tbt.history.v1`, this browser only (ADR 0023): capped at 200 sessions or about 50 MB, oldest pruned | Personal training data. Spec 1.1 (amended) and R-027/R-049 forbid uploading it. History is on by default with an off switch (Settings) and delete one/all (History), and is not cleared by Forget saved setup |
| Saved device setup (ADR 0014) | `localStorage` key `tbt.setup.v1`, this browser only: gamepad mappings and calibration (device id string, kind, index, invert, deadzone, min/max/center), key and gamepad-button bindings, speech settings (categories, style, radio blip, rate, voice name, the user's own "Allow network voices" consent), session volume, input source | No results and no PII beyond the device id string the browser reports. Never sent anywhere. Validated strictly on load (bad data is ignored). Cleared by "Forget saved setup" on Device |
| Built-in voice clips (ADR 0015) | Content-hashed MP3 files under `/assets/`, fetched same-origin | Public, static, no user data. Rendered offline (Piper is a build tool, never shipped); integrity tracked by `manifest.json` sha256s and `manifest.test.ts` |
| Microphone audio (voice commands, opt-in) | The browser's SpeechRecognition engine (may be a remote service) | Privacy. Spec 6.2 |
| Collector token (GT7 `GT7_WS_TOKEN`, opt-in) | A React state variable. Sent only as the `gt7.token.<token>` WebSocket subprotocol entry (`gt7.inputs.v1`, ADR 0011) | Gives access to the user's collector on the LAN |
| Bundle integrity | GitHub Release, then Cloudflare | Users run whatever code is served |
| Release signing identity | GitHub OIDC -> Sigstore, plus the Cloudflare API token in the `production` environment | Supply chain |

## Trust boundaries

1. **Page <-> browser.** The page runs with the Gamepad, Web Audio, SpeechSynthesis and
   (opt-in) SpeechRecognition APIs. The CSP and Permissions-Policy below limit what injected
   code could reach.
2. **Browser <-> GT7 collector (LAN).** The connection is user-initiated `ws://`/`wss://` to a
   URL the user types in. The collector is a separate repository. Its required controls are
   in spec 4.3: loopback by default, Origin allowlist, pairing, frame and connection caps.
   The trainer treats everything the collector sends as untrusted. It enforces a message
   size cap, validates the schema and sequence numbers, and always reports steering as
   unavailable.
3. **Browser <-> CDN (Cloudflare Workers Static Assets, ADR 0008).** The CDN serves
   same-origin static files and the `_headers` response headers. The app never sends
   telemetry to it.
4. **CI/release (GitHub Actions).** A tag runs the gates, the bundle is built once, then
   signed and attested, and those same bytes are deployed. See `docs/release-process.md`.
5. **Browser speech service.** SpeechRecognition may send microphone audio to the browser
   vendor. That is outside our control, so we disclose it in the UI.

## Threat model (STRIDE-lite)

| Threat | Boundary | Mitigation in this repo | Residual / owner |
|---|---|---|---|
| **S**poofed collector, or another site's page driving the user's collector (CSWSH) | 2 | The token goes only in the subprotocol, never in the URL or a message. The URL is rejected if it contains credentials. Mixed content is refused for public hosts. The client asserts the negotiated `gt7.inputs.v1` and never sends data | The collector (v0.3.0) enforces the exact Origin allowlist, token, Host check and caps (its ADR 0003); not verified from this app against a live collector |
| **S**poofed release or CDN content | 3, 4 | Cosign bundles, GitHub attestations, `checksums.txt`, and deploy of the verified Release assets (`docs/release-process.md`) | Users have to verify. See README "Verifying a release" |
| **T**ampered or hostile collector frames | 2 | `CLIENT_MAX_MESSAGE_BYTES` cap. Strict parser (`protocol.ts`). Duplicate and out-of-order frames are dropped. Gaps are counted. Go `Decode` rejects malformed frames. Steering is forced unavailable | - |
| **T**ampered bundle in transit | 3 | HTTPS (`workers.dev` sits under the HSTS-preloaded `.dev` TLD; HSTS for the custom domain is a Cloudflare zone setting). `nosniff`. CSP `script-src 'self'` | No SRI. All scripts are same-origin, so it would add nothing |
| **R**epudiation | - | No accounts. The only server-side action is mailing a feedback report the visitor chose to send; the sender is not verified (see Feedback Worker) | - |
| **I**nformation disclosure: telemetry or session data leaves the device | 1, 3 | Results, traces and metrics are never uploaded. Browser storage holds the device setup under one `localStorage` key, `tbt.setup.v1` (no results, no PII beyond the browser's device id string; never sent; cleared by Forget saved setup; ADR 0014), and finished sessions in IndexedDB `tbt.history.v1` (ADR 0023; off switch and delete; never sent). No network calls from app code except same-origin assets, the user-initiated WS, and `POST /api/feedback` when the visitor sends the feedback form (never results or traces; see Feedback Worker). Production only: Cloudflare Web Analytics beacon, injected at the edge, page-load metrics only (ADR 0009). CSP `connect-src 'self' ws: wss: https://cloudflareinsights.com` blocks all other third-party HTTP. `Referrer-Policy: no-referrer` | `ws:`/`wss:` lets injected code open a WebSocket to any host (trade-off below) |
| **I**nformation disclosure: microphone | 5 | Voice is off by default. A privacy notice must be acknowledged before enabling. On-device recognition is used only when the browser reports it. Status shows whether processing may be remote. `Permissions-Policy: microphone=(self)` | Browser vendor processing (disclosed) |
| **I**nformation disclosure: secrets in the bundle | 3, 4 | No secrets exist client-side or in the signed bundle (the Worker's are uploaded separately, see Feedback Worker). The Cloudflare token and Worker secrets live only in the `preview`/`production` environments. Bundle scan below | - |
| **D**oS: collector flood, huge frames | 2 | Message size cap. Bounded reconnect backoff. UI refreshes at 4-10 Hz, not per sample. Session memory is capped in the core (`maxSamplesPerRound`) | - |
| **E**levation: XSS leading to script execution | 1 | React escaping. No `dangerouslySetInnerHTML`, `eval` or `new Function`. CSP without `'unsafe-inline'` or `'unsafe-eval'`. `object-src`/`base-uri` `'none'` | Trusted Types not enforced (see gaps) |
| **E**levation: clickjacking | 1 | `frame-ancestors 'none'` | - |
| **E**levation: CI/release compromise | 4 | Actions pinned by SHA, per-job least-privilege tokens, zizmor, protected tag + environment (`docs/release-process.md`) | Branch and tag protection settings live in GitHub and are owner-managed |

## Feedback Worker (ADR 0020)

The site's Worker runs code on `/api/*` (`runWorkerFirst`) and, from v0.2.1, for requests that match
no file: page paths get the `index.html` asset with its `_headers` (CSP included), a missing
`/assets/*` file gets an uncached 404. Files that exist are served as static assets without code. The first and only route at launch is `POST /api/feedback`.

**Data flow.** Browser (feedback page) -> `POST /api/feedback` (same origin) -> Worker -> Mailgun
HTTP API (plain text, tracking off) -> the owner's inbox (`FEEDBACK_TO`). A report holds the kind,
the message, an optional reply email and, if the visitor leaves "Include these details" ticked,
app version, user agent, input source, device ids/mappings and calibration ranges. Never input
traces or results.

**Retention.** The Worker stores nothing and logs no message content or emails. Copies exist only
in the owner's inbox and in Mailgun's and Cloudflare's own logs under their policies.

**Secrets.** `MAILGUN_API_KEY`, `MAILGUN_DOMAIN`, `MAILGUN_API_BASE`, `FEEDBACK_TO` live in the GitHub
`preview` and `production` environment secrets and reach Cloudflare only with each version upload
(`--secrets-file`, a 0600 temp file removed on exit). Declared with `bindings.secret()`, so `cf`
refuses an upload without them. The key is only ever sent to `api.mailgun.net` or
`api.eu.mailgun.net` (`mailConfig` rejects any other base).

| Threat | Mitigation | Residual / owner |
|---|---|---|
| Spam or quota abuse | Per-IP (5/60 s) and global (30/60 s) rate limits; hidden honeypot field; 32 KiB body cap counted while streaming; one recipient fixed by config | Limits are approximate and per Cloudflare location (cf 1.1.0 drops `scope`); IPv6 clients can rotate; Mailgun's account quota is the hard ceiling. Add Turnstile if spam appears |
| Cross-site posting (another page submitting on a visitor's behalf) | `Origin` must equal the request's own origin, else 403; `Content-Type: application/json` required (415), which a cross-site form cannot send without a preflight | - |
| Header injection into the mail | Reply email must be exactly one plain address (no commas, angle brackets or control characters); subject strips C0/C1 controls and line separators and is capped at 60 code points; parameters sent with `URLSearchParams`; body is plain text, never HTML | - |
| Using the Worker to mail third parties | `to` is always `FEEDBACK_TO`; the visitor's email is only `Reply-To` | - |
| Second, unprotected endpoint | `workersDev: false` removes the public `workers.dev` route; preview URLs stay behind Cloudflare Access (ADR 0010) | Preview versions run with the real secrets, so a preview report reaches the owner (intended pre-approval check) |
| Error detail leaks | Unhandled errors answer a generic 500; API responses carry `no-store`, `nosniff`, `default-src 'none'; frame-ancestors 'none'`, `no-referrer` | - |

## Optional accounts (ADR 0024): planned threat model

Status: accepted 2026-12-22. The API core (sessions, gate, `/api/me`, sign-out, relay entry) and the
email-link, Google and passkey sign-in, pairing, device and account management and the retention
job are in `apps/api/src/auth/` but **not deployed**, and `ACCOUNTS_MODE` defaults to off. The web
pages (`/account`, `/account/email`, `/pair`, `/privacy`) are built too. The site calls
`GET /api/me` only on `/account*`, or when the `localStorage` marker `tbt.account.v1` (value `1`,
set at sign-in, cleared at sign-out) says someone signed in here before, so an ordinary visit makes
no Worker request. `main.tsx` removes a sign-in
token or pairing code from the address before the app renders. Everything above describes the deployed site. This section is the threat model that the accounts work (R-040..R-043,
`docs/superpowers/specs/2026-12-22-user-accounts-design.md`) is built and tested against. Each
part moves into the main tables as it ships.

### New assets

| Asset | Where it lives | Why it matters |
|---|---|---|
| Account record | D1 `users`: email (lowercased), Google subject id when used, created and last-active times | PII. Deleted on request or after 1 year idle |
| Passkey public keys | D1 `passkeys` | Public keys only. Losing them means re-adding passkeys, not a breach |
| Browser and phone records | D1 `browsers` and `devices`: label/name, last seen | Shows which devices can control a session |
| Session, email-link, pairing and device secrets | Cookies (`__Host-tbt_session`), email links, QR codes, phone Keystore; D1 holds only SHA-256 hashes | Session theft or device impersonation |
| Worker secrets | GitHub environment secrets, passed on upload (ADR 0020): Google client secret, Mailgun key | Sign-in integrity, mail quota |

No session results, input traces or history ever reach the server (spec 1.1 as amended).

### New trust boundaries

6. **Browser <-> API Worker / D1** (`/api/*`, same origin). Cookie session, plus an exact
   Origin check and a JSON body on every state-changing call.
7. **Worker <-> Mailgun.** Sign-in links go out with click and open tracking off.
8. **Browser <-> Google OIDC.** Authorization code + PKCE + state + nonce; the ID token is
   verified with `jose`.
9. **Phone <-> API Worker.** No Origin (native HTTP). Authenticated by a single-use pairing
   code, then by a bearer device token. Rate-limited.

### Threats and planned mitigations

| Threat | Boundary | Planned mitigation | Residual |
|---|---|---|---|
| Session theft | 6 | `__Host-` cookie, HttpOnly, Secure, SameSite=Lax; hashed at rest; 30-day idle expiry; revocable per browser | XSS in the app could still act as the user (CSP as today) |
| CSRF on account actions | 6 | Exact `Origin == SITE_ORIGIN` + `Content-Type: application/json` on every non-GET. GETs change no account state, except the Google start/callback navigation pair, which state bound to a `__Host-` challenge cookie + PKCE + nonce protects | - |
| Login CSRF (a link to someone else's account) | 6, 7 | The email-link page shows the account email (non-consuming peek) before Sign in | User attention |
| Email-link interception or prefetch | 7 | Token in the URL fragment (not sent to servers or prefetchers), stripped at once; 15-min TTL, single use; Mailgun tracking off; beacon excluded from `/account*` (Web Analytics rule) | Mailbox compromise = account compromise (as with any email sign-in) |
| Account takeover by linking a Google account with a non-authoritative email | 8 | Link by email only for `@gmail.com` or a Workspace `hd`. Otherwise an email link must be confirmed in the same browser that started the Google sign-in (challenge cookie + `challenge_id` match). `google_sub` is the identity key | - |
| WebAuthn challenge replay | 6 | Single-use server-side challenges bound to ceremony and user; `userVerification: 'required'`; exact origin and RP ID | - |
| Stream viewer scans the pairing QR | 9 | 2-min single-use code; browser Allow showing the device name and a 4-digit number that must match the phone; token issued only after Allow | A user who allows without checking |
| Pairing races (double claim or approve, late approval) | 9 | Every transition is one conditional UPDATE on state + expiry + browser | - |
| Device token leak | 9 | Generated on the phone; only its hash is sent at claim and stored in D1; afterwards it travels only as a bearer header or subprotocol entry, never in a URL; Keystore on Android; unpair revokes | Visible in devtools on the phone |
| Revocation vs a live peer-to-peer channel | 6, 9 | Revoke hook to the relay (best-effort) + browser-enforced leases (`GET /api/devices` every 5 min, 10-min hard deadline; ADR 0021) | Up to the lease window |
| Account enumeration | 6 | Identical 202 for every email-link request; no "user exists" responses | Timing (D1 write either way) |
| Email flood / quota abuse | 6, 7 | Per-IP rate limit (approximate, per location), 5 per email per hour, a global daily cap | Distributed abuse up to the cap |
| Privileged action after session theft | 6 | Adding a passkey or deleting the account needs a sign-in within 15 minutes | - |
| Data retention | - | Daily job deletes accounts idle for 1 year; account deletion cascades every row | - |

## Planned: Android companion (ADR 0021-0023, not implemented)

Accepted design, reviewed before any code exists. It adds server code: the
main Worker (accounts, ADR 0024) and a signaling relay Worker. It also adds
browser-local history and a phone app. This review is updated with evidence
when each phase ships.

| Threat | Planned mitigation |
|---|---|
| QR seen on a live stream and claimed first | Single-use, 2-minute code; the same 4-digit confirm number shown on phone and browser; explicit Allow bound to the claimed token hash |
| Cross-site WebSocket hijacking on `/api/relay` | Browser path requires the session cookie and the exact site Origin. Phone path uses a bearer token in the subprotocol, never in the URL |
| Forged internal identity headers | The main Worker strips client `X-Tbt-*` headers and `bearer.*` subprotocols. The relay Worker has no public route, only the binding |
| Hostile or oversized messages from a paired phone | Strict validators on both ends (unknown fields rejected, sizes bounded), 16 KB signaling cap, 8 MB chunk-reassembly cap. Consent settings (network voices, voice commands, microphone) are browser-only |
| Training data leaving the LAN | No STUN/TURN. LAN candidate filter (trickled and in-SDP). Selected-pair check where `getStats` shows an address (it often hides mDNS and peer-reflexive ones). No cloud fallback. Known limit: a VPN routing RFC 1918 space passes |
| Revoked phone keeps a live peer-to-peer channel | Revoke hook closes relay sockets and tells the browser. The browser re-checks `GET /api/devices` with a hard 10-minute lease |
| Two tabs fighting over the relay | One host tab via `navigator.locks`. A replaced socket closes with 4001 and does not reconnect |
| Past results readable on a shared computer | History is browser-local, has an on/off switch and delete one/all, and is never uploaded |
| Device token theft on the phone | Android Keystore-backed storage, `allowBackup=false`. The token never appears in a server response: the phone generates it and sends only its SHA-256 at claim. Status polling and the relay upgrade then send the token itself, over HTTPS/WSS only, and Workers logs never record `Authorization` or `Sec-WebSocket-Protocol` |
| Signaling path swaps DTLS fingerprints (main Worker or relay compromised) | Accepted: signaling runs on this site's own Workers inside the trust boundary. Data at rest is never stored. A compromise would allow a man-in-the-middle on the LAN link, so the deploy chain (signed releases, owner-approved production) is the control |

## Privacy review findings

Checked on 2026-11-14 against `apps/web/src` and a production `make build`:

| Check | Result |
|---|---|
| `localStorage`, `sessionStorage`, `indexedDB`, `serviceWorker`, `caches`, `document.cookie`, `sendBeacon` in `apps/web/src` and `apps/web/dist` | 2026-11-14: none found. Amended 2026-12-16 (ADR 0014): `localStorage` is used only by `app/setupStore.ts`, for the single key `tbt.setup.v1` holding device setup. A unit guard (`setupStore.test.ts`) fails if any other source file touches browser storage, and e2e (`drills.spec.ts`, `device.spec.ts`) asserts that after a completed session storage holds only that key, with only setup fields. No `sessionStorage`, `indexedDB`, service worker, caches, cookies or `sendBeacon` |
| Network calls in source | Only `fetch` of the same-origin, content-hashed `assets/core-<hash>.wasm` and `assets/<line>-<hash>.mp3` voice clips (ADR 0015; `connect-src 'self'`, so no CSP change; never inlined as `data:` URLs, checked by `scripts/check-dist.sh`), a `<script>` for same-origin `assets/wasm_exec-<hash>.js`, and `new WebSocket(url)` after the user clicks Connect (`gt7Client.ts`). Added 2026-12-22 (R-038): `POST /api/feedback`, same origin, only when the visitor presses Send (`features/feedback/client.ts`). No other `fetch`, `XMLHttpRequest` or `EventSource` |
| Third-party requests at runtime | From app code: none. On the production host Cloudflare injects its Web Analytics beacon (`static.cloudflareinsights.com` script, reports to `cloudflareinsights.com`; cookieless, page views and load timing, no session data; ADR 0009). The e2e specs assert that no third-party origins are requested, and the CSP blocks them (verified below) |
| Secrets in the bundle | None. The only `https://` strings in `dist/assets/*.js` are React error-docs and namespace URLs, plus two public research links rendered as `<a>`. `core.wasm` contains only `https://go.dev/doc/godebug` and no local paths |
| Tokens in URLs | None. The token is sent only as a WebSocket subprotocol entry. `checkUrl` rejects URLs that carry credentials (`protocol.test.ts`). Note: the token is visible in devtools (Sec-WebSocket-Protocol header) |
| Test hooks in production | `make test-e2e` fails if `__tbtTest` appears in `apps/web/dist`. Re-checked: 0 matches |
| Network TTS voices | Automatic voice choice uses only `localService` voices. Network voices are listed but disabled until the user ticks "Allow network voices" (saved with the device setup, ADR 0014; restored only if the user ticked it; cleared by Forget saved setup) because spoken summaries contain results. With no local voice, summaries stay silent and a notice is shown; countdown/alerts use the browser default (`announcer.test.ts`, `ControlsPanel.test.tsx`) |
| Voice privacy notice | Set up voice sheet (`VoicePanel` in `ControlsPanel.tsx`): notice and acknowledgement before enabling. Remote vs on-device status shown. Keys and buttons always work (`ControlsPanel.test.tsx`) |
| Clipboard | "Copy diagnostics report" writes device ids, mappings and the user agent to the clipboard, and only when the user clicks it. Nothing is sent anywhere |

## Response headers (`apps/web/public/_headers`)

Vite copies the file to the bundle root. Cloudflare Pages and Workers Static Assets read the
same format. Cloudflare applies every matching rule: `/x/*` is a prefix match, and a header
set by two rules is comma-joined, so `Cache-Control` is never set on `/*`.

| Header | Value / reason |
|---|---|
| CSP `script-src 'self' 'wasm-unsafe-eval' https://static.cloudflareinsights.com` | Go WASM needs `'wasm-unsafe-eval'` to compile. The Cloudflare origin is the Web Analytics beacon only (ADR 0009). `'unsafe-eval'` is **not** needed (verified). There are no inline scripts |
| CSP `style-src 'self'` | React's `style={}` goes through CSSOM, which CSP allows. Verified: 0 violations through the results graphs |
| CSP `img-src`/`font-src` `'self'`, `default-src 'none'`, `object-src 'none'`, `base-uri 'none'`, `form-action 'none'`, `frame-ancestors 'none'`, `manifest-src 'self'` | Lock-down |
| CSP `connect-src 'self' ws: wss:` | Trade-off: the collector URL is user-supplied and may be any LAN IP. CSP cannot express "private addresses only", so `ws://127.0.0.1:* ws://localhost:*` alone would break LAN use. HTTP(S) to third parties stays blocked. If LAN use is dropped, narrow this to `ws://127.0.0.1:* ws://localhost:*` |
| No `upgrade-insecure-requests` | It would rewrite `ws://127.0.0.1` to `wss://` and break the local collector |
| `X-Content-Type-Options: nosniff` | `core.wasm` must be served as `application/wasm`. Cloudflare does this by extension. `coreBridge` also falls back to buffered instantiate if a host sends the wrong type |
| `Referrer-Policy: no-referrer`, `Cross-Origin-Opener-Policy: same-origin` | No referrer leak to linked research pages. Isolates the browsing context |
| `Permissions-Policy` | `gamepad=(self)` and `microphone=(self)`. Camera, geolocation, USB, HID, serial, Bluetooth, MIDI, payment, display-capture, wake-lock and XR are off |
| Caching | `/assets/*` is `public, max-age=31536000, immutable`; it holds every content-hashed file, including `wasm_exec-<hash>.js` and `core-<hash>.wasm` (`apps/web/vite/wasmAssets.ts`). `/`, `/index.html` and `/version.json` are `no-cache`. Each `index.html` names, through its hashed app JS, exactly the runtime and core it was built with, so caching cannot mix versions. Revalidation alone would not guarantee that: a `no-cache` runtime and core could still update between page load and core fetch. A tab opened before a deploy keeps its own set; if a deploy removed those files, the core-load alert or boot message asks for a reload (`docs/architecture.md`) |

### CSP verification evidence

`tests/e2e/csp.spec.ts` serves the **production** `apps/web/dist` through a Playwright route.
It applies `_headers` the way Cloudflare does, with per-path rules and correct MIME types.
Run on 2026-11-14 (Linux, Playwright 1.65, headless):

| Test | Chromium | Firefox |
|---|---|---|
| App loads, Go core reports its version, session audio reaches `running`, 0 CSP violations, no console errors | pass | pass |
| `new WebSocket('ws://127.0.0.1:9/...')` is allowed by CSP. `fetch('https://example.com/')` is blocked, with exactly one `connect-src` violation | pass | pass |
| Control: the same CSP without `'wasm-unsafe-eval'` blocks the core, and the app shows the core-load alert | pass | pass |
| MOCK session to results graphs under CSP, 0 violations | pass | skipped (see below) |

WebKit could not launch on this host (missing system libraries). It runs in the CI matrix.
Since ADR 0013 (no MOCK source in the product) the session test drives a fake gamepad through the real
Gamepad adapter, and a new test loads the self-hosted fonts and opens/closes a `<dialog>` sheet with
0 violations. The table above records the earlier run; current results are in the CI e2e jobs.
The unit test `apps/web/src/app/headers.test.ts` checks the directives statically.

## Error recovery paths (spec 8)

| Failure | What the user gets | Audible | Recovery | Tests |
|---|---|---|---|---|
| No Gamepad API | Alert in Device > Pick input: use a current browser over HTTPS/localhost, or the GT7 collector | Start is refused aloud ("Cannot start. Brake not available from this source.") | Change browser or source | `DeviceView.test.tsx` |
| No device connected | "No gamepads detected" with steps: press a pedal (gesture gating), reconnect, check the OS | Same spoken refusal | Connect, then Detect/map | `DeviceView.test.tsx`, e2e `recovery.spec.ts` |
| Microphone denied | Mic status: allow in site settings or use keys/buttons | "Microphone denied. Use buttons." | Site settings. Keys/buttons always work | `ControlsPanel.test.tsx`, `services.test.ts` |
| Voice API unsupported | "Not supported in this browser. Use keys and buttons." | - (never enabled) | Keys/buttons | `ControlsPanel.test.tsx` |
| Speech service unreachable / mic error | Mic status text | "Voice service unreachable. Use buttons." / "Microphone error..." | Keys/buttons. Re-enable | `services.test.ts` (denied case; same transition code) |
| Audio suspended / interrupted / closed | Alert under "Enable session audio" saying which one | "Audio paused. Press enable audio." (spoken by speechSynthesis: Built-in clips need a running AudioContext, so they fall back) | Enable session audio, or reload if closed | `recovery.test.ts`, `services.test.ts` |
| Collector unreachable / refused / version mismatch | GT7 panel alert listing the likely causes | During a session: source-lost alert + speech | Auto-reconnect with backoff (non-fatal). Fix token/allowlist (fatal) | `protocol.test.ts`, `gt7Client*.test.ts` |
| Local-network permission denied | GT7 panel alert: site settings -> allow local network, reload | - (before session) | Site settings | `Gt7Panel.test.tsx` |
| Missing steering (GT7) | Capability table shows steering "no" with a reason. Starting a steering drill shows "Steering is not available... (the GT7 collector never provides steering). Pick a selection or drill without steering" | "Cannot start. Steering not available from this source." | Choose B, T, or a B/T drill | `recovery.test.ts`, `sessionRunner.test.ts` |
| WebAssembly unsupported, blocked or failed to fetch | Core status alert with cause and fix. The session section points to it. Diagnostics and audio check keep working | - (no session possible) | Retry (no reload), or reload / change browser | `WasmStatus.test.tsx`, e2e `recovery.spec.ts`, `csp.spec.ts` |
| Slow input (< 20 Hz, PROPOSED, matches the core's 50 ms smoothness limit) | Alert under the readout: keep the tab visible, close heavy apps, check the connection | - (not a loss. A real loss is audible via source-lost) | As stated | `recovery.test.ts`, `App.unavailable.test.tsx` |
| Offline / static file failed | JS failed: the static boot message in `index.html` stays ("check your connection and reload"). WASM failed: Retry as above | - | Reconnect and reload. No offline mode by design (no service worker) | e2e `recovery.spec.ts` |

## Known gaps

- **Trusted Types are not enforced.** `coreBridge` assigns `script.src` for `wasm_exec.js`.
  `require-trusted-types-for 'script'` would need a policy or a module import of the runtime.
  Low value while `script-src 'self'` is in place.
- **`connect-src ws: wss:` is broad** (trade-off above).
- **The collector security controls** (Origin allowlist, token, Host check, caps) live in
  gt7-telemetry-collector v0.3.0 (its ADR 0003). They are not verified from this app against
  a live collector; the trainer covers only its own side.
- **Headless Firefox on the agent host** delivered MOCK input at about 18 Hz idle and about
  1 Hz during a session. That is main-thread load, not the CSP. The new slow-input warning
  shows it, and the session-to-results CSP test is skipped on Firefox. Logged in
  `docs/validation-log.md`. Real-browser Firefox performance is unmeasured.
- HSTS and TLS settings are Cloudflare zone settings, not repository settings.
