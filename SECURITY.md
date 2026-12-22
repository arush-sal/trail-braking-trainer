# Security policy

## Reporting a vulnerability

Report it privately through GitHub private vulnerability reporting:
<https://github.com/arush-sal/trail-braking-trainer/security/advisories/new>
(repository **Security** tab, then **Report a vulnerability**). Do not open a public issue or
pull request for a security problem.

Please include the affected version (the footer shows it, as does `version.json`), the
browser and OS, steps to reproduce, and the impact. You will get an acknowledgement and
follow-up through the advisory. Fixes ship in a new signed release (`docs/release-process.md`).

## Supported versions

Only the latest release is supported.

## Scope

In scope: this repository's web bundle (React/TypeScript and the Go WASM core), the site's
`/api/*` Worker (`apps/api`), the `_headers` security headers, and the CI/release workflows.

Out of scope: the GT7 telemetry collector (a separate repository, which needs its own
report), browser vendors' speech services, and Cloudflare or GitHub themselves.

## Design summary

Training runs entirely in the browser and needs no server. Session telemetry and results are
never uploaded by the app: finished sessions are kept only in the browser's own IndexedDB (on by
default, with an off switch and delete; ADR 0023), and device setup in its `localStorage`. The one server endpoint is `POST /api/feedback`, used only when a visitor sends
the feedback form: the Worker mails the report through Mailgun and stores nothing. Other network
traffic is same-origin assets, a user-initiated WebSocket to the GT7 collector, and, on the
production site, Cloudflare Web Analytics (page-load metrics). Voice commands and network voices
are opt-in, and the app warns that the browser may process audio or text remotely. Threat model, privacy review and header
rationale: `docs/security.md`. To verify a release: README, "Verifying a release".
