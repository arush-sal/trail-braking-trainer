# 0025. Browser tests leave the release and get their own workflow, Smoke Test

- Status: accepted (owner decision, 2026-12-23)
- Date: 2026-12-23
- Requirements: R-031, R-032

## Context

The first v0.3.0 release run stopped on one of 75 browser tests: the page froze for more than 5
seconds while a controller stick scrolled it. The same commit had passed that test twice on GitHub and
did not freeze in 1,639 more loads. The run left no trace, so the cause is **unknown**: the test
machine, the browser, or a very rare freeze in our own page.

## Decision

- **Release:** the only browser tests left are `make test-dist`, about 10 short ones on the exact files
  that ship (page loads, CSP, version, recovery).
- **Pull requests and master (`Tests`):** only the two phone link specs, in Chromium.
  `companion.spec.ts` tests the WebRTC link itself (large result, reconnect). `companion-app.spec.ts` is
  the only one that runs app, site, API and relay together, and an installed app can't be fixed by a reload.
- **Everything else:** `make smoke-test` runs all browser tests in Chromium, Firefox and WebKit, then
  the production bundle. It runs mostly on our own machines. The GitHub workflow `Smoke Test` runs the
  same command plus the performance measurements, is started by hand and blocks nothing.
- **Retry and evidence:** on GitHub a failed browser test runs once more. If it then passes, the run
  goes on and shows a "Flaky browser test" warning. Every failed try keeps a Playwright trace in the
  run's artifacts.

## Consequences

- Nothing on GitHub catches a broken page by itself any more, beyond the checks above. So
  `make smoke-test` on the commit to be tagged is a step of the release checklist
  (`docs/release-process.md`).
- A retry gets past a rare freeze without explaining it. Each flaky warning needs a look at its trace.
- A Playwright trace shows that a page froze, not which code did it.
