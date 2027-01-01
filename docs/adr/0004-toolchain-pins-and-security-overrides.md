# 0004. Toolchain pins and security overrides

- Status: accepted
- Date: 2026-11-14
- Requirements: R-030, R-031

## Context
Owner rule: always latest toolchains and dependencies. Initial scans found
GO-2026-6859 (stdlib `net/http`, fixed in Go 1.27.4) and GHSA-g3hv-75wg-m249
(`minimatch` 10.2.6 via eslint/typescript-eslint, fixed in 11.0.1).
typescript-eslint 8.72.2 (latest) supports TypeScript `<6.1`, but TypeScript
7.0.2 is latest.

## Decision
- `core/go.mod`: `go 1.27.4`. Node `26.13.1` (LTS) in `.node-version`. (Superseded by the 2026-12-13 update below.)
- Root `package.json` `overrides.minimatch = 11.0.1`. (Superseded below.)
- `apps/web` depends on TypeScript 7.0.2 (`tsc` typecheck). The root pins
  TypeScript 6.0.3 for typescript-eslint's peer range (`<6.1`), so lint
  parses with TS 6 (2026-11-14: replaced the former `typescript7` npm alias,
  Dependabot PR #1).

## Consequences
- Drop the root TypeScript 6 pin and the minimatch override once upstream
  typescript-eslint/eslint support them (Dependabot will surface updates).
- Lint parses with TS 6 semantics; typecheck enforces TS 7.
- npm deps pinned exactly (`.npmrc` `save-exact=true`); `engines.npm` =
  npm bundled with the pinned Node, enforced by `engine-strict=true`.

## Update 2026-12-13
Dependabot PRs #15, #16, #19, #20, #21 all failed security scans because new
advisories landed after they were opened (not because of their own changes):
GO-2026-7038 (stdlib `encoding/json`, fixed in Go 1.27.5), GHSA-ghv9-86vm-4v8m,
GHSA-m6qr-m48x-3xhh, GHSA-w3gc-668g-rf8f (`cross-spawn` < 7.1.1),
GHSA-cf2h-pxjq-68xw, GHSA-c859-jr93-m5j4 (`minimatch` < 11.0.8; our own
override pinned 11.0.1), and `ws`/`miniflare` via `cf` < 1.1.0. All are
fixable, so no scanner exceptions were added. Consolidated in one PR:
- `go 1.27.5`; Node `26.15.0` / npm `11.21.3` (bundled) in `.node-version`
  and `engines`.
- `overrides.minimatch = 11.0.13`; `cross-spawn` 7.1.2; `cf` 1.1.0;
  eslint 10.17.0; typescript-eslint 8.75.0 (still TS `<6.1`, so the TS 6
  root pin stays).
- The lockfile is regenerated with `--legacy-peer-deps` because a fresh
  resolve rejects the workspace's TS 7 against typescript-eslint's peer range.
  The resulting layout is the same as before (TS 6 hoisted at the root, TS 7
  under `apps/web`), and a plain `npm ci` installs it cleanly. Future lockfile
  regenerations need the same flag until typescript-eslint accepts TS 7; do not
  set `legacy-peer-deps` in `.npmrc`, which would hide real peer conflicts.

## Update 2027-01-01
OSV-Scanner reported 12 findings on master, all in dev-only transitive npm packages and all fixable:
`minimatch` 11.0.13, `@isaacs/nonrecursive-glob-match` 1.1.0, `glob` 15.0.9, `tar` 8.1.12, and
`ws` 8.23.1/8.23.2. Once Dependabot auto-merge was in place (ADR 0026), its PRs fixed `tar` (#95),
`glob` (#96), the root and relay `ws` (#91), and the `minimatch` override in `package.json` (#89).
No scanner exceptions were added. Three findings were left for a hand fix:
- **`minimatch`:** #89 raised `overrides.minimatch` to 11.0.33, but the lockfile still resolved
  11.0.13, and `npm ci` and CI accepted the mismatch. The lockfile now resolves 11.0.33, with
  `brace-expansion` 5.1.6. Dependabot doesn't regenerate the lockfile for an override bump, so the
  daily OSV run on master is what catches this.
- **`ws`:** miniflare and `@cloudflare/vite-plugin` pin `ws` to exactly 8.23.1, even in their
  latest releases. `overrides.ws = "$ws"` makes them share the root's 8.23.4. Drop the override
  once they move past 8.23.3.
- **`@isaacs/nonrecursive-glob-match`:** now 1.1.15, within minimatch's range.
