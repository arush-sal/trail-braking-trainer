#!/usr/bin/env bash
# Assertions for osv-pr-diff.sh (run: make test-osv-pr-diff; part of make test).
# Fixtures follow osv-scanner v2 `--format json`: results[].source.path, packages[].package, packages[].vulnerabilities[].
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
diff="$root/scripts/osv-pr-diff.sh"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
fails=0
ok() { echo "ok   $*"; }
bad() { echo "FAIL $*" >&2; fails=$((fails + 1)); }

# report <file> <root> [path name version id aliases-csv]...: one osv-scanner JSON report.
report() {
  local out=$1 r=$2; shift 2
  local rows='[]'
  while (($#)); do
    rows=$(jq -c --arg p "$r/$1" --arg n "$2" --arg v "$3" --arg id "$4" --arg al "$5" \
      '. + [{p: $p, n: $n, v: $v, id: $id, al: ($al | split(",") | map(select(. != "")))}]' <<<"$rows")
    shift 5
  done
  jq -n --argjson rows "$rows" '{results: ($rows | group_by(.p) | map({
    source: {path: .[0].p, type: "lockfile"},
    packages: (group_by(.n + "@" + .v) | map({
      package: {name: .[0].n, version: .[0].v, ecosystem: "npm"},
      vulnerabilities: map({id: .id, aliases: .al})
    }))
  }))}' >"$out"
}

# check <desc> <want-exit> <want-fragment|-> base.json head.json
check() {
  local desc=$1 want=$2 frag=$3 got=0 out
  out="$("$diff" "$4" /b "$5" /h 2>&1)" || got=$?
  if [[ $got != "$want" ]]; then bad "$desc: exit $got, want $want: $out"; return; fi
  if [[ $frag != - && $out != *"$frag"* ]]; then bad "$desc: missing '$frag' in: $out"; return; fi
  ok "$desc"
}

report "$tmp/base.json" /b package-lock.json ws 8.23.1 GHSA-aaaa CVE-1 package-lock.json tar 8.1.12 GHSA-bbbb ""

report "$tmp/same.json" /h package-lock.json ws 8.23.1 GHSA-aaaa CVE-1 package-lock.json tar 8.1.12 GHSA-bbbb ""
check "same findings as the base pass" 0 - "$tmp/base.json" "$tmp/same.json"

report "$tmp/fixed.json" /h package-lock.json tar 8.1.12 GHSA-bbbb ""
check "a fixed finding passes" 0 - "$tmp/base.json" "$tmp/fixed.json"

report "$tmp/bump.json" /h package-lock.json ws 8.23.2 GHSA-aaaa CVE-1 package-lock.json tar 8.1.12 GHSA-bbbb ""
check "a bump that stays vulnerable to the same advisory passes" 0 - "$tmp/base.json" "$tmp/bump.json"

report "$tmp/alias.json" /h package-lock.json ws 8.23.1 CVE-1 GHSA-aaaa package-lock.json tar 8.1.12 GHSA-bbbb ""
check "the same advisory under an alias id passes" 0 - "$tmp/base.json" "$tmp/alias.json"

report "$tmp/newid.json" /h package-lock.json ws 8.23.1 GHSA-aaaa CVE-1 package-lock.json ws 8.23.1 GHSA-cccc "" \
  package-lock.json tar 8.1.12 GHSA-bbbb ""
check "a new advisory on a known package fails" 1 "package-lock.json npm ws@8.23.1 GHSA-cccc" "$tmp/base.json" "$tmp/newid.json"

report "$tmp/newpkg.json" /h package-lock.json ws 8.23.1 GHSA-aaaa CVE-1 package-lock.json tar 8.1.12 GHSA-bbbb "" \
  package-lock.json glob 15.0.9 GHSA-aaaa ""
check "a known advisory on a newly vulnerable package fails" 1 "glob@15.0.9 GHSA-aaaa" "$tmp/base.json" "$tmp/newpkg.json"

report "$tmp/newfile.json" /h package-lock.json ws 8.23.1 GHSA-aaaa CVE-1 package-lock.json tar 8.1.12 GHSA-bbbb "" \
  apps/x/package-lock.json ws 8.23.1 GHSA-aaaa CVE-1
check "a known finding in another lockfile fails" 1 "apps/x/package-lock.json npm ws@8.23.1 GHSA-aaaa" "$tmp/base.json" "$tmp/newfile.json"

echo '{"results": []}' >"$tmp/clean.json"
check "a clean head passes" 0 - "$tmp/base.json" "$tmp/clean.json"
check "a clean base with a clean head passes" 0 - "$tmp/clean.json" "$tmp/clean.json"
check "pre-existing findings are reported, not failed" 0 "2 known" "$tmp/base.json" "$tmp/same.json"

echo 'not json' >"$tmp/broken.json"
check "an unreadable head report fails closed" 2 - "$tmp/base.json" "$tmp/broken.json"
echo '{"error": "x"}' >"$tmp/shape.json"
check "a report without results fails closed" 2 - "$tmp/shape.json" "$tmp/same.json"
check "a missing report fails closed" 2 - "$tmp/base.json" "$tmp/nope.json"

((fails == 0)) || { echo "$fails failure(s)" >&2; exit 1; }
