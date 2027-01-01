# Release process

Requirements: R-031, R-032. Spec section 10. The spec's `main` is `master` (ADR 0001).

Production changes only through a protected `vX.Y.Z` tag on a tested `master`
commit. The bundle is built **once**, then checksummed, SBOM'd, signed and
attested, published as a GitHub Release, and those exact bytes are deployed.

## Before the tag

Run `make smoke-test` on the exact commit to be tagged, on our own machine: every browser test in
Chromium, Firefox and WebKit, then the production bundle. The release does not repeat it (ADR 0025).
Or start the `Smoke Test` workflow by hand on GitHub. Look at the trace of every flaky test.

## Flow (`.github/workflows/release.yml`)

| Job | Does | Token permissions |
|---|---|---|
| `verify-tag` | Tag matches `v[0-9]+.[0-9]+.[0-9]+` (no leading zeros); tag commit is an ancestor of `origin/master` (`git merge-base --is-ancestor`); `version` in `apps/web/package.json` and `apps/companion/package.json` equals the tag without `v`; a signing certificate fingerprint is committed. | `contents: read` |
| `gates` | No caches (setup-go/setup-node/golangci-lint caching off, Trivy DB fetched fresh): `make security setup lint test test-wasm`. No browser tests: those run before the tag, see below (ADR 0025). | `contents: read` |
| `build` | With `VERSION=X.Y.Z` (= `VITE_APP_VERSION`): `make build` **once** into `apps/web/dist`, then `cf build` in `deploy/` bundles the Worker (`apps/api`) with that directory copied unchanged as its assets into `deploy/.cloudflare/output/v1` (ADR 0020), gated by `scripts/check-build-output.sh`; `make test-dist` runs the hook-free Playwright gates (smoke, CSP, version, recovery; tests tagged `@hooks` excluded) against **that** directory (`E2E_DIST=dist` webServer, no rebuild, rejects `__tbtTest`); `make package verify-dist` packs that Build Output (refusing assets that differ from the tested `apps/web/dist`); `make scan-dist` runs blocking Trivy (vuln+secret, HIGH/CRITICAL) on the extracted tarball and `trivy sbom` on the web SBOM. Only then Cosign keyless `sign-blob --bundle` for tarball, both SBOMs and `checksums.txt`, `actions/attest-build-provenance` over `checksums.txt` subjects, `actions/attest-sbom` (web SBOM on the tarball; a separate attestation with a different predicate, not a duplicate of the provenance), then `scripts/verify-release.sh` against the workflow identity. Uploads `dist-release/`. | `contents: read`, `id-token: write`, `attestations: write` |
| `android` | The phone app (ADR 0022). `make android`: debug and minified release build, unit tests, lint, and `scripts/test-sign-apk.sh` with throwaway keys. `make android-sbom`: Syft list of the libraries in the release build plus the npm production dependencies, then a blocking Trivy scan. Hands on the **unsigned** APK. Runs npm and Gradle code, so it never sees the key. | `contents: read` |
| `android-sign` | Environment `android-signing` (tags `v*`, no reviewer). `scripts/sign-apk.sh` checks app id, version and that the APK is not debuggable, signs it, and refuses unless the certificate is the one in `apps/companion/android/release-cert.sha256`. Then Cosign, provenance and SBOM attestations, and `scripts/verify-release.sh --android`. | `contents: read`, `id-token: write`, `attestations: write` |
| `release` | Waits for `build` and `android-sign`, so all files are published together or none. Re-checks both checksum files, `gh release create vX.Y.Z` with all files. | `contents: write` |
| `preview` | Environment `preview` (tags `v*`, no reviewer). Downloads the **Release assets** (not the build artifact, not a rebuild), runs `scripts/verify-release.sh`, extracts, `scripts/deploy.sh --preview` uploads them (`--prebuilt`, with the Worker secrets as `--secrets-file`) as a Worker version with **no production traffic** behind Cloudflare Access (ADR 0010). The preview URL is the environment URL and is in the run summary. | `contents: read`, `attestations: read` |
| `deploy` | Environment `production` (required reviewer: review the preview first). Verifies the release assets again, then `scripts/deploy.sh --promote <version id> X.Y.Z <bundle dir>` checks the version tag and bundle, deploys the relay Worker (if the bundle has one), applies the database migrations, sets the retention cron, turns the public `workers.dev` route off (keeping version previews) and routes 100% of traffic to exactly the previewed version. Each step is read back before the next; the site itself is never uploaded again. | `contents: read`, `attestations: read` |

`scripts/deploy.sh [--dry-run] <bundle dir>` deploys the verified bundle with the
lockfile-pinned `cf` CLI (ADR 0008, ADR 0020) to the Worker `trail-braking-trainer`
(config: `deploy/cloudflare.config.ts`): static assets; code from
`apps/api` on `/api/*` and for requests that match no file (index.html for pages, an uncached
404 for `/assets/*`); custom domain `trail-braking-trainer.aru.sh`
(zone `aru.sh`, same account), no `workers.dev` route, version preview URLs on. It runs
`cf ... --prebuilt --no-provision` from the bundle root, so the uploaded Worker script is
the signed `bundle/index.js` byte for byte, and passes the secrets the bundle declares
(`MAILGUN_API_KEY`, `MAILGUN_DOMAIN`, `MAILGUN_API_BASE`, `FEEDBACK_TO`, and `ACCOUNTS_MODE` from
v0.3.0) as a 0600 `--secrets-file` (removed on exit; each required). It also applies the bundle's
migrations and sets its cron list. Pre-Worker bundles (v0.1.x, `index.html` at the root) deploy assets-only from
`deploy/assets-only/` for rollback. The Worker version is tagged `vX.Y.Z`. It refuses a
directory that is not a release bundle and requires `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID` (except `--dry-run`). cf telemetry is off. `make test-release`
dry-runs both bundle kinds and checks the secrets file with a stub `cf`.

Tests in `smoke`, `csp`, `version` or `recovery` specs that need the e2e
test hooks (`window.__tbtTest`) must carry `{ tag: '@hooks' }`, or
`make test-dist` fails on the production bundle.

Release files (`dist-release/` locally):

```text
trail-braking-trainer_X.Y.Z_web.tar.gz            bundle root trail-braking-trainer_X.Y.Z_web/: .cloudflare/output/v1/ (Worker + assets) + migrations/ (+ relay/ once the Worker binds it) + build-manifest.json
trail-braking-trainer_X.Y.Z_web.spdx.json         shipped components: production npm deps + Go core module
trail-braking-trainer_X.Y.Z_source.spdx.json      all npm (incl. dev), Go modules, GitHub Actions
checksums.txt                                     sha256 of the three files above
*.sigstore.json                                   Cosign bundles for all four files
trail-braking-trainer_X.Y.Z_android.apk           the signed phone app (+ _android.spdx.json, checksums_android.txt and their Cosign bundles)
```

`build-manifest.json` holds version, commit, build time (= commit time,
`SOURCE_DATE_EPOCH`), Go and Node versions, and every bundle file's sha256.
The tarball is reproducible: sorted entries, owner/group 0, mtime =
`SOURCE_DATE_EPOCH`, normalized modes, `gzip -n`. `make test-release` asserts
this plus the verifier's failure paths. Syft cannot read Go build info from
`core.wasm`, so the Go component comes from `core/go.mod`; the Go toolchain
version that compiled the WASM is in `build-manifest.json`.

Pinned tools: Syft 1.57.1 (`go install -ldflags "-X main.version=1.57.1"
github.com/anchore/syft/cmd/syft@v1.57.1`), Cosign v3.1.4 (via
`sigstore/cosign-installer` v4.1.4), Trivy v0.77.0, govulncheck v1.11.0,
osv-scanner v2.8.0, zizmor 1.33.1, golangci-lint v2.15.0.

## Cutting a release

```sh
# on master, after CI is green: bump "version" to X.Y.Z in apps/web and apps/companion package.json via PR, merge
git tag -s vX.Y.Z -m vX.Y.Z <master commit>
git push origin vX.Y.Z
# open the preview URL from the run summary (Cloudflare Access sign-in), then
# approve the production environment deployment when the deploy job waits
```

If a job fails for an outside reason (a download, a secret that was wrong and is now fixed), use
"Re-run failed jobs" on the same run. Nothing is public until `release`, and the tag stays valid.
If `release` itself failed after creating the GitHub Release, a re-run stops because it exists. Look at
what it holds first, then delete that Release (never the tag) and re-run. GitHub may refuse this for
immutable releases; then the fix ships as the next patch version.

Local dry run (unsigned): `make build package verify-dist VERSION=X.Y.Z`
(needs `syft`, `jq`, GNU `tar`).

## Required GitHub settings (owner)

The repository is public, so GitHub artifact attestations
(`actions/attest-build-provenance`, `actions/attest-sbom`, `gh attestation
verify`) are supported; no plan upgrade is needed.

1. **Tag ruleset** `v*` (target: tags): restrict creation, update and deletion
   to the owner/maintainers; block force pushes. Tags are immutable once pushed.
2. **Branch ruleset / protection** for `master`: require a PR, require signed
   commits, block force pushes and deletion, require status checks (strict, up to date):
   - `Lint, test and build` (Tests)
   - `Govulncheck`, `OSV-Scanner`, `Trivy filesystem`, `Zizmor GitHub Actions audit` (Security)
   - `Analyze (go)`, `Analyze (javascript-typescript)` (CodeQL)
   - `DCO`
   - `Android companion (debug APK, lint)` (Tests; required since ADR 0026)
3. **Environment** `production`: required reviewer (owner; leave "prevent
   self-review" off while there is a single maintainer); deployment branches
   and tags limited to tags `v*` and branch `master` (for `rollback.yml`).
4. **Environment secrets** on `preview` and `production` only (never repository-wide, never
   to fork PR jobs): `MAILGUN_API_KEY` (key scoped to the app-mail sending subdomain),
   `MAILGUN_DOMAIN` (that subdomain), `MAILGUN_API_BASE` (`https://api.mailgun.net` or
   `https://api.eu.mailgun.net`), `FEEDBACK_TO` (the owner's inbox), and `CLOUDFLARE_API_TOKEN` (minimum: Account > Workers Scripts: Edit; Account > D1: Edit; Zone aru.sh > Workers Routes: Edit + DNS: Edit for the custom domain; Account > Access: Apps and Policies: Read for the fail-closed preview check),
   `CLOUDFLARE_ACCOUNT_ID`. Environment **variable** on both: `ACCOUNTS_MODE` (`off`, `hidden` or `on`).
   `android-signing` (tags `v*` only, no reviewer) holds the two secrets of the app's key and nothing
   else: `ANDROID_KEYSTORE_BASE64` (the PKCS12 file, alias `tbt`) and `ANDROID_KEYSTORE_PASSWORD`.
5. Actions settings: workflow `GITHUB_TOKEN` default read-only; Actions may not
   create or approve PRs; immutable releases enabled if available.

## The app's signing key (owner)

Android installs an update only if it is signed with the same key, and nobody can reissue a lost one:
people would have to remove the app and pair again. The owner keeps the only copies, outside GitHub.

```sh
cd ~/tbt-android-key
R=arush-sal/trail-braking-trainer
base64 -w0 tbt-release.p12 | gh secret set ANDROID_KEYSTORE_BASE64 --env android-signing -R $R
tr -d '\n' < password.txt | gh secret set ANDROID_KEYSTORE_PASSWORD --env android-signing -R $R
# the public fingerprint, for apps/companion/android/release-cert.sha256
openssl pkcs12 -in tbt-release.p12 -passin file:password.txt -nokeys -clcerts | openssl x509 -noout -fingerprint -sha256 | sed 's/^.*=//'
```

## Google Play (later, run by the owner)

Not started. Before a first upload:

- Play takes an app bundle (`./gradlew bundleRelease`), not the APK.
- Give Play App Signing this same key. With a key made by Google, the Play app and the GitHub APK could
  not update each other.
- Remove the app's own update notice (`apps/companion/src/update.ts`): on Play, only Play may update an app.
- Declare in the Data safety form what `/privacy` says under "If you pair a phone". Privacy policy URL:
  `https://trail-braking-trainer.aru.sh/privacy`.
- Reviewers need a way past pairing: the app does nothing without a signed-in browser on the same network.
- Check Play's current rules for testers and target SDK at that time.

## Verifying a release

See README "Verifying a release". `scripts/verify-release.sh X.Y.Z DIR` does all
of it: `sha256sum -c`, `cosign verify-blob` with identity
`https://github.com/arush-sal/trail-braking-trainer/.github/workflows/release.yml@refs/tags/vX.Y.Z`
and issuer `https://token.actions.githubusercontent.com`, `gh attestation
verify` (provenance for all three files, SPDX SBOM predicate for the tarball,
signer workflow `release.yml`, source ref `refs/tags/vX.Y.Z`), then rejects
links, paths outside the bundle root, and any file missing from, extra to, or
differing from `build-manifest.json`.

## Rollback

Actions -> Rollback -> Run workflow (branch `master`), input `tag: vX.Y.Z` of an
earlier Release. It downloads that Release's assets, verifies them with
`scripts/verify-release.sh`, and redeploys via `scripts/deploy.sh` under the
`production` environment (same approval). No rebuild. With the current tag and another
`ACCOUNTS_MODE` it turns accounts off or on (`docs/accounts-deploy.md`). Shares the `production`
concurrency group with the release deploy job. Rolling back to v0.2.0 or earlier also brings back the
cached-HTML weakness fixed in v0.2.1 (ADR 0020 amendment).

To withdraw a bad release: roll back first, then mark the GitHub Release as
pre-release or delete its assets; never move or reuse a tag. Ship the fix as a
new patch version.

## Scanner finding exception policy

Release gates (source scans in `gates`, built-bundle + SBOM scans in `build`) block unreviewed HIGH/CRITICAL actionable findings (Trivy, OSV-Scanner,
govulncheck, CodeQL, zizmor). An exception is a reviewed PR that records, next
to the suppression (`.trivyignore`, `osv-scanner.toml`, zizmor `# zizmor: ignore[...]`,
CodeQL dismissal comment) and in this section's log:

- **False positive**: why the finding does not apply (code path unreachable,
  dev-only dependency not shipped, etc.), with evidence. No expiry; re-reviewed
  on dependency changes.
- **Accepted risk**: impact assessment, mitigation, owner, and an **expiry date**
  (max 90 days). Expired exceptions fail review and must be renewed or fixed.
- **Patch availability**: when no fix exists, link the upstream advisory/issue;
  upgrade within 7 days of a fix being released (Dependabot surfaces it).
  Prefer an override (see ADR 0004) to a suppression when a fixed version exists.

On pull requests OSV-Scanner fails only on findings the PR adds (ADR 0026). Known findings
fail the push and daily Security runs on master, and are fixed or excepted there.
Dependabot minor and patch updates merge on their own once the required checks pass. Majors and
GitHub Actions updates get the `needs-owner` label (ADR 0026).

Exception log: none.

## Applied repository settings (2026-11-14)

Applied by the orchestrator with owner approval: `master` protection (the
required checks above, linear history, no force-push/deletion; admins not
enforced so signed fast-forward merges remain possible), tag ruleset
`release tags v*` (no deletion/update/non-fast-forward; repository admins may
bypass), environment `production` (owner as required reviewer; branch
`master` and tags `v*`) with the two Cloudflare secrets, default workflow
token read-only, secret scanning + push protection, private vulnerability
reporting.

Actions policy (2026-11-14, owner request): "Allow arush-sal, and select
non-arush-sal, actions and reusable workflows" (`allowed_actions=selected`,
GitHub-owned allowed, verified creators not auto-allowed). Third-party
allowlist: `aquasecurity/setup-trivy@*`, `aquasecurity/trivy-action@*`,
`golangci/golangci-lint-action@*`, `sigstore/cosign-installer@*`,
`zizmorcore/zizmor-action@*`. Nested composite uses are GitHub-owned
(`actions/cache`, `actions/checkout`, `actions/attest`,
`github/codeql-action/upload-sarif`) or listed. A new third-party action
fails at startup until added via
`gh api -X PUT repos/arush-sal/trail-braking-trainer/actions/permissions/selected-actions`.
