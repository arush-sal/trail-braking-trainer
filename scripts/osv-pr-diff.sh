#!/usr/bin/env bash
# Pull-request gate for OSV-Scanner: fail only on findings the PR adds (ADR 0026).
# Usage: osv-pr-diff.sh BASE_JSON BASE_ROOT HEAD_JSON HEAD_ROOT
#   *_JSON  osv-scanner v2 `scan source --format json` reports of the PR base and head trees
#   *_ROOT  the directory each tree was scanned in (stripped from lockfile paths)
# A head finding is new unless the base has the same lockfile, ecosystem and package with an
# advisory sharing any id or alias (a bump that stays vulnerable to it is not new).
# Exit: 0 nothing new, 1 new findings (listed), 2 unreadable report (fail closed).
set -euo pipefail

if (($# != 4)); then
  echo "usage: $0 BASE_JSON BASE_ROOT HEAD_JSON HEAD_ROOT" >&2
  exit 2
fi
base=$1 broot=${2%/} head=$3 hroot=${4%/}

for f in "$base" "$head"; do
  if ! jq -e '.results | type == "array"' "$f" >/dev/null 2>&1; then
    echo "::error::unreadable osv-scanner report: $f" >&2
    exit 2
  fi
done

# One finding per line: path, ecosystem, name@version, id, then id+aliases as a JSON array.
findings() {
  jq -c --arg root "$2/" '.results[]
    | (.source.path | ltrimstr($root)) as $p
    | .packages[] | .package as $k
    | .vulnerabilities[]
    | {p: $p, e: $k.ecosystem, n: $k.name, v: $k.version, id: .id, all: ([.id] + (.aliases // []))}' "$1"
}

new=$(jq -rs --slurpfile b <(findings "$base" "$broot") '
  map(. as $h | select(any($b[]; .p == $h.p and .e == $h.e and .n == $h.n
    and any(.all[]; . as $x | $h.all | index($x))) | not))
  | .[] | "\(.p) \(.e) \(.n)@\(.v) \(.id)"' <(findings "$head" "$hroot"))
known=$(findings "$head" "$hroot" | wc -l)

if [[ -n $new ]]; then
  echo "New vulnerabilities in this pull request:"
  echo "$new"
  exit 1
fi
if ((known > 0)); then
  echo "::warning::No new vulnerabilities. $known known finding(s) are already on the base branch: the push and daily runs report them there."
else
  echo "No vulnerabilities."
fi
