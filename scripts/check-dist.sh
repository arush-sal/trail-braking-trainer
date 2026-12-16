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
# Every Built-in voice clip in the runtime index ships as a content-hashed file (assets/<name>-<8-char hash>.mp3).
# VOICE_INDEX overrides the index (scripts/test-release.sh uses a synthetic one).
index="${VOICE_INDEX:-$root/apps/web/src/audio/voice/cori/index.json}"
shipped="$(ls "$dist/assets" 2>/dev/null || true)"
missing=""
for f in $(grep -oE '"[A-Za-z0-9-]+\.mp3"' "$index" | tr -d '"'); do
  grep -qxE "${f%.mp3}-[A-Za-z0-9_-]{8}\.mp3" <<<"$shipped" || missing+=" $f"
done
if [ -n "$missing" ]; then
  echo "bundle $dist is missing voice clips:$missing" >&2
  exit 1
fi
