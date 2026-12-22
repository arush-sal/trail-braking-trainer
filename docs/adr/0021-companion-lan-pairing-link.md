# 0021. Companion pairing link: LAN-only WebRTC with relay-Worker signaling

- Status: accepted; implemented on both ends (Phases 3 and 4), relay deployed on 2026-12-23. The whole flow ran on an Android 17 emulator; physical-phone and real Wi-Fi runs pending
- Date: 2026-12-22
- Requirements: R-044, R-045, R-046

## Context

The owner wants an Android companion app (ADR 0022) that pairs with a
signed-in browser session. The phone is a remote control, a setup surface and
a second screen, and it reads the browser's local history (ADR 0023). The
owner decided:

- The app has no login. It pairs with the account signed in on the browser.
  Accounts are user-management's ADR 0024.
- A phone controls only the browser it paired with.
- Phone and browser must be on the same local network.
- Training data never leaves the LAN.

A browser tab cannot accept incoming connections, so the two peers need a
meeting point. Three options were considered:

| Option | Verdict |
|---|---|
| Cloud relay for all traffic, plus a same-public-IP check | Rejected. Training data would transit Cloudflare, and the IP check is a heuristic: IPv4/IPv6 mismatches give false negatives and carrier-grade NAT gives false positives |
| Phone as a LAN server (browser connects to `ws://<phone-ip>`) | Rejected. An HTTPS page reaching a private-address `ws://` needs mixed-content and local-network permissions, the same unresolved problem as the GT7 collector (README, "HTTPS page to ws:// collector") |
| **WebRTC data channel restricted to LAN routes, with signaling through a Cloudflare Durable Object** | **Chosen** |

## Decision

### Signaling relay

**Placement.**
- The relay is a separate Worker, `trail-braking-trainer-relay` (workspace
  `apps/relay`), with one Durable Object class `Relay`.
- It has no public route (`workers_dev: false`, no domains).
- In `cf` config notation (`@cloudflare/config`), the relay declares
  `exports: { Relay: exports.durableObject({ storage: 'sqlite' }) }`, and the
  main Worker binds it as
  `RELAY: bindings.durableObject({ worker: 'trail-braking-trainer-relay', exportName: 'Relay' })`.
  There is no Wrangler-style migration tag.

Why separate: Cloudflare does not generate version preview URLs for a Worker
that implements a Durable Object class
(<https://developers.cloudflare.com/workers/versions-and-deployments/preview-urls/>),
and the preview-before-production flow (ADR 0010) needs them on the main
Worker.

**Auth.** Authentication happens in the main Worker's `/api/relay` upgrade
route (owned by user-management, next to `apps/api/src/auth/verify.ts`):

- **Browser:** `authBrowser` checks the session cookie and the exact site
  Origin. That is the cross-site WebSocket hijacking (CSWSH) defence.
- **Phone:** `authPhone` checks the device token. The token travels as a
  subprotocol, `Sec-WebSocket-Protocol: tbt.companion.v1, bearer.<base64url>`.
  This is the pattern Kubernetes uses: JS WebSocket cannot set
  `Authorization`, and secrets stay out of URLs (spec 4.3). The phone path
  does not check Origin.
- The route strips every client-sent `X-Tbt-*` header and every `bearer.*`
  subprotocol entry. It then adds `X-Tbt-Role`, `X-Tbt-User`,
  `X-Tbt-Browser`, `X-Tbt-Device` (phone) and `X-Tbt-Session` (browser), and
  forwards to `RELAY.get(idFromName(userId))`.
- The 101 response selects only `tbt.companion.v1`.
- `Sec-WebSocket-Protocol` carries a bearer token, so Workers logs, Logpush
  and observability must never record that header, and no code logs request
  headers on `/api/relay`.
- The relay needs no D1, secrets or vars.

**DO behaviour.**
- **Hibernation.** It uses the WebSocket Hibernation API. Socket identity
  (role, browserId, deviceId, webSessionId) is kept with
  `serializeAttachment` and rebuilt from `getWebSockets()`. State is
  otherwise ephemeral.
- **Routing.** It relays only `signal` messages (SDP or ICE candidate), only
  between a phone and the browser whose `browserId` is on that phone's device
  record. Each relayed message is stamped with the sender's `deviceId` and
  keeps the sender's `epoch` (the phone's connection attempt), so both ends
  ignore signals of an old attempt. The DO tells the browser when its phone
  goes online or offline, and phones when their browser does. A late close of
  a replaced socket is not reported.
- **Keepalive.** The runtime answers `ping` with `pong` without waking the DO.
  Both ends ping every 30 s and reconnect when an answer is missing.
- **Limits.**
  - 16 KB per message and a per-socket rate limit.
  - One socket per browser and per device. The newest replaces the old one,
    which is closed with code 4001 `replaced` and must not auto-reconnect.
  - Unknown messages close the socket.
- **Compatibility.** Signaling messages change additively only, because
  main-Worker preview versions bind the production relay. The relay rejects
  unknown fields, so a new field ships in the relay before any sender uses it.
- **Cleanup.** An alarm empties the DO's storage once every remembered
  revoked id has expired.

### LAN link

**Connection.**
- `new RTCPeerConnection({ iceServers: [] })`, so there are no STUN or TURN
  servers, and only host and peer-reflexive candidates exist.
- The phone creates the offer and the browser answers.
- One ordered, reliable data channel carries protocol `tbt.companion.v1`.
- DTLS fingerprints travel over authenticated signaling, so the channel is
  authenticated end to end only as far as the signaling path is trusted. The
  main Worker or the relay could swap fingerprints. Cloudflare and this code
  are inside the trust boundary for signaling, not for data at rest; nothing
  is stored.

**LAN enforcement:**
1. Both sides drop remote candidates, whether trickled or `a=candidate` lines
   inside an SDP, unless the address is `*.local`, RFC 1918, 169.254/16,
   fc00::/7 or fe80::/10. Global IPv6 and public IPv4 are dropped.
2. After connecting, the selected candidate pair is read from `getStats`. If
   the remote address is visible and outside those ranges, the connection is
   closed. App messages wait for this check, for at most 2 s when there is no
   answer; the check repeats every 30 s and when the pair changes.
3. Known limits:
   - A VPN that routes RFC 1918 space passes these checks. Tailscale's
     100.64/10 does not.
   - `getStats` hides remote mDNS and peer-reflexive addresses. A loopback
     test between two Chromium contexts reported an empty address for both
     ends, so the selected-pair check often sees nothing. The candidate filter
     plus `iceServers: []` is the real control. Phase 1 records what is
     visible between PC Chrome and the Android WebView.

**Framing.**
- Messages over 16 KB are chunked and reassembled, with an 8 MB cap (256 KB
  from the phone, which only sends commands and edits). A half-received
  message never expires: the channel is reliable, so after a stall the rest
  still comes. Senders
  honour `bufferedAmount`, and close the link when 32 MB waits unsent.
- Chrome's SCTP `maxMessageSize` is 262144 bytes: in the loopback test, a
  single 300 KB `send` threw a `TypeError`.
- Results never travel as one message. `sessionResults` carries metrics only.
  Each round's traces go as their own `roundTraces` message. A round holds up
  to 1000 display points per axis (`core/metrics` `MaxDisplayPoints`).
- Results and traces wait behind every other message, so a transfer never delays
  a snapshot, live values or the answer to a command. The browser sends one
  round's traces per 200 ms, rounded to 0.01 %, and stops when a new session
  starts. The phone shows the numbers at once and each chart as it arrives.
- `results(false)` strips only the full-resolution `traces`. The self-paced
  `shape` series stays at full resolution, so the browser downsamples it to
  `MaxDisplayPoints` before sending or saving it.

**Failure.** The phone retries with backoff while its relay socket is up.
After 15 s it shows "Can't reach your PC on this network". There is never a
cloud fallback. An open link does not need the relay: it survives a relay
redeploy or an internet outage, and the lease below still bounds a revoked
phone.

**mDNS fallback, only if the Phase 1 spike shows it is needed.** A local
Capacitor plugin returns the phone's Wi-Fi IPv4, and the app rewrites its own
`.local` candidates to it. One resolvable side is enough, because the other
side appears as a peer-reflexive candidate.

### Pairing

**Flow.** Server side is user-management's (ADR 0024), the phone side is the
companion's.
1. The signed-in browser shows a QR code:
   `${SITE_ORIGIN}/pair#c=<43-char base64url code>`. The code is single use
   and lasts 2 minutes.
2. The phone generates a 32-byte device token and claims the code with
   `SHA-256(token)`.
3. The server stores a random 4-digit confirm number with the claimed code
   and returns it to the phone; the browser shows the same number. The user
   checks that they match and clicks Allow.
4. Approval is one conditional update: the code is claimed, unexpired and
   belongs to this browser. It activates exactly the claimed token hash.
5. The token never appears in a server response.

The phone can end it itself: Unpair, and Cancel while pairing, call
`POST /api/pair/unpair` with the token, which deletes that device and revokes
it at the relay. Without an answer the phone forgets the token anyway and says
to also remove it from the account page on the PC.

Known limit: the phone stores its token only after Allow. If Android kills the
app while it waits and the user still clicks Allow, the account lists a phone
that no longer exists. Nobody holds its token. The user removes it on the
account page and pairs again.

**Safeguards.**
- Claim and status are rate-limited.
- Allow, Deny and revoke are guarded by an Origin check plus a JSON-only
  request body (CSRF defence).
- The app accepts only a QR with the exact origin, the `/pair` path and a
  43-character code.

### Revocation

- **Hook.** Device revoke, logout, "Remove browser" and account deletion call
  `/internal/revoke` on the user's relay DO, naming a `deviceId`,
  `webSessionId`, `browserId` or `all`. The DO closes the matching sockets
  and pushes `revoked` to the browser, which closes that peer connection.
  - A `deviceId` revoke reaches the browser even when that phone has no relay
    socket, because its LAN link may still be open. A browser that was offline
    itself drops the phone at its reconnect check.
  - The call stays fast: the caller times out after 2 s and only warns on
    failure.
  - The DO remembers revoked ids for 10 minutes, the lease window
    (`deviceId`, `webSessionId`, `browserId`, or `all` for the account).
    It refuses any later-forwarded upgrade whose `X-Tbt-Device`,
    `X-Tbt-Session` or `X-Tbt-Browser` matches. This closes the race where
    an upgrade authenticated just before a revoke reaches the DO after it.
- **Browser-enforced lease.** The hook is best-effort, and a peer-to-peer
  channel cannot be cut from the server. While a phone peer is connected, the
  host tab calls `GET /api/devices` every 5 minutes, on every `revoked` push,
  and on `visibilitychange`, `online`, wake from sleep and account change.
  - It drops a peer whose device is no longer active, and drops all peers on
    401 or 403.
  - The hard deadline is 10 minutes after the last successful check; network
    errors never extend it.
- **One host tab.** Only the tab holding the `navigator.locks` lock
  `tbt.companion.host` runs the relay socket and peer connections. A tab that
  loses the lock closes its peers.

## Consequences

- The site gains server code: the main Worker (ADR 0020/0024) plus this relay
  Worker. Signaling metadata (SDP, ICE candidates, online/offline) passes
  through Cloudflare in transit and is never stored. Training data,
  commands, results and history stay on the LAN.
- Pairing fails cleanly on guest or isolated Wi-Fi and on networks that block
  multicast; the owner accepted this.
- The companion is not testable on preview URLs: the preview origin fails the
  exact Origin check, which also means a preview cannot evict real sockets.
- **Chrome Local Network Access risk.** Chrome gates local-network requests
  behind a permission and plans to extend this to WebRTC
  (<https://developer.chrome.com/blog/local-network-access>). If it does,
  the first connection may show a permission prompt; the Guide and the error
  copy must cover it.
- **Deploy.** The relay deploys before the main Worker in the
  approval-gated job, through `scripts/deploy.sh` and `release.yml`. The `cf` CLI (1.1.0, `@cloudflare/config`) models this as
  `exports.durableObject({ storage: 'sqlite' })` on the relay and
  `bindings.durableObject({ worker, exportName })` on the main Worker.
  Throwaway `tbt-dev-*` Workers confirmed it live. While the relay does not exist,
  Cloudflare refuses every upload bound to it (error 10061), so it had a one-time,
  owner-approved first deployment of its own (2026-12-23, `docs/validation-log.md`). While `ACCOUNTS_MODE` is `off` (or unset), `/api/relay` and `/api/pair/*` return 404; `hidden` is the owner's dark-launch test on prod.

## Evidence / validation

**Phase 1 spike (2026-12-22): passed, emulated only.** Full row in
`docs/validation-log.md`.

- Setup: a throwaway Capacitor 9.2.0 app in Waydroid (Android 13, System
  WebView 111) and Chrome 159 on the same host, `iceServers: []`.
- It connected every run, with a median round trip of 3-4 ms.
- The WebView offers a raw-IP host candidate. Chrome's mDNS candidate is
  reached as peer-reflexive, so the `LanAddress` fallback is **not** built
  unless a physical phone needs it.
- The browser side's `getStats` shows the phone's address, so the
  selected-pair check is useful there.
- 1 MB in 16 KB chunks with backpressure arrived intact in about 1 s.
- A single over-limit message (300 KB) from the WebView did not throw but
  closed the data channel. So the link enforces its own size cap before
  `send` and treats a closed channel as "reconnect".
- Not yet covered: physical phone, real Wi-Fi (multicast, AP isolation),
  VPN/Tailscale, Wi-Fi change, guest Wi-Fi. These move to the Phase 7
  manual run.

**Planned automated tests:**
- Unit: candidate filter, chunking at the maximum session size, lease,
  host-tab election.
- Worker: auth, header stripping, routing, revoke, hibernation wake.
- Playwright: two contexts on loopback, with an e2e-build-only flag that
  admits 127.0.0.1 candidates.
