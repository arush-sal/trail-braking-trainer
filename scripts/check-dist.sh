#!/usr/bin/env bash
# Usage: scripts/check-dist.sh [DIST]   (default apps/web/dist)
# Fails if the bundle contains test-only code: the e2e hook or the synthetic input driver
# (markers in scripts/test-only-markers.txt; fixed strings that survive minification).
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
dist="${1:-$root/apps/web/dist}"
[ -d "$dist" ] || { echo "no bundle at $dist" >&2; exit 1; }
markers="$(grep -v '^#' "$root/scripts/test-only-markers.txt" | sed '/^$/d')"
if hits="$(grep -rlF -e "$markers" "$dist")"; then
  echo "bundle $dist contains test-only code (test hooks or the test input driver):" >&2
  echo "$hits" >&2
  exit 1
fi
# Built-in voice clips must ship as same-origin files (ADR 0015): a data: URL would be blocked by
# connect-src 'self' and bloat the JS.
if hits="$(grep -rlE 'data:audio/' "$dist")"; then
  echo "bundle $dist inlines audio as data: URLs (voice clips must stay files):" >&2
  echo "$hits" >&2
  exit 1
fi
