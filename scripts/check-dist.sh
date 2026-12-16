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
# Every Built-in voice clip in the manifest ships under assets/, matched by content (sha256): Vite emits
# identical clips once, under the first importer's name. VOICE_MANIFEST overrides the manifest
# (scripts/test-release.sh uses a synthetic one).
manifest="${VOICE_MANIFEST:-$root/apps/web/src/audio/voice/cori/manifest.json}"
have="$(find "$dist/assets" -maxdepth 1 -name '*.mp3' -exec sha256sum {} + 2>/dev/null | cut -d' ' -f1 || true)"
missing="$(node -e '
  const [m, have] = [JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")), new Set(process.argv[2].split("\n"))];
  console.log(m.clips.filter((c) => !have.has(c.sha256)).map((c) => c.file).join(" "));
' "$manifest" "$have")"
if [ -n "$missing" ]; then
  echo "bundle $dist is missing voice clips: $missing" >&2
  exit 1
fi
