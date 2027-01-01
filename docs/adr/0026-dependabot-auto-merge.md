# 0026. Dependabot PRs merge on their own; OSV blocks a PR only for what it adds

- Status: accepted (owner decision, 2027-01-01)
- Date: 2027-01-01
- Requirements: R-030, R-031

## Context

Every Dependabot PR needed a manual merge. Worse, a single advisory published against a package
already on master turned `OSV-Scanner` red on every open PR. That included PRs that don't touch
the package and PRs that fix some but not all of the advisories. In January 2027, PRs #89-#91 were
all blocked by advisories in transitive dev dependencies (ws, tar, glob, minimatch) that none of
them introduced. Dependabot can't update transitive npm packages, so nothing cleared the block
without a hand-made lockfile PR.

## Decision

- **Auto-merge** (`.github/workflows/dependabot-automerge.yml`):
  - **Who:** a Dependabot PR whose update type is `semver-minor` or `semver-patch` (the highest in
    a group), taken from `dependabot/fetch-metadata`. Every commit must be Dependabot's.
  - **What happens:** `gh pr merge --auto --squash --match-head-commit`. GitHub merges once
    master's required checks pass and signs the squash commit, as the signed-commit rule needs.
- **Left for the owner** with the `needs-owner` label, auto-merge off:
  - majors, and anything with an unknown update type;
  - GitHub Actions updates, which are run with `act` before they merge;
  - PRs carrying anyone else's commits.
- **Android:** `Android companion (debug APK, lint)` becomes a required check, so a Gradle or
  Capacitor bump can't auto-merge with the Android build broken.
- **ADR 0025 stands:** the full browser suite stays in the manual Smoke Test. Auto-merge waits for
  what PRs already run: unit tests, build, the Chromium phone link tests, lint, security scans,
  CodeQL and the Android build.
- **OSV on pull requests fails only on findings the PR adds** (`scripts/osv-pr-diff.sh`). The job
  scans the PR head and its base with the same scanner and compares them. A finding is new unless
  the base has the same lockfile, ecosystem and package with an advisory sharing any id or alias.
  A bump that stays vulnerable to the same advisory is therefore not new. An unreadable report or
  a scanner error fails the job. Known findings appear as a warning on the PR.
- **OSV on master still fails on any finding**, on push and now on a **daily** schedule (was
  weekly), so a new advisory shows up within a day. Trivy, govulncheck and zizmor stay full gates:
  Trivy also scans for secrets and misconfiguration, which a per-PR diff would weaken.

## Consequences

- Minor and patch updates need no owner action while CI is green. The owner sees a failing one as
  a red Dependabot PR, and a major or Actions update as `needs-owner`.
- Merges made with `GITHUB_TOKEN` start no `push` workflows, so master gets no Tests run right after
  an auto-merge. PR checks ran on the same change, and the release re-runs every gate on the tagged
  commit. A base that moved after the PR's checks is the remaining gap, the same as for owner merges
  with strict checks off.
- A new advisory on master turns the daily Security run red. The fix is a normal PR, or a reviewed
  `osv-scanner.toml` exception (release-process "Scanner finding exception policy"). It no longer
  blocks unrelated PRs meanwhile.
