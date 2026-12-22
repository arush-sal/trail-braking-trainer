#!/usr/bin/env bash
# Usage: scripts/check-build-output.sh OUT   (a cf Build Output directory: .../.cloudflare/output/v1)
# Fails unless OUT is the trail-braking-trainer Worker build (ADR 0020): config, Worker bundle and
# site assets with _headers present; code runs first only on /api/*; requests that match no file go
# to the Worker (so a missing asset is never index.html); the Worker script is not served as an asset;
# and the assets pass check-dist.sh.
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
out="${1:?usage: check-build-output.sh OUT}"
w="$out/workers/default"
for f in config.json workers/default/worker.config.json workers/default/bundle/index.js \
  workers/default/assets/index.html workers/default/assets/_headers; do
  [ -f "$out/$f" ] || { echo "build output $out lacks $f" >&2; exit 1; }
done
jq -e '.name == "trail-braking-trainer" and .assets.runWorkerFirst == ["/api/*"]
    and .assets.notFoundHandling == "none" and .env.ASSETS.type == "assets"' "$w/worker.config.json" >/dev/null ||
  { echo "build output $out is not the trail-braking-trainer Worker (code first on /api/* only, no index.html for missing assets)" >&2; exit 1; }
worker="$(sha256sum <"$w/bundle/index.js" | cut -d' ' -f1)"
hashes="$(cd "$w/assets" && find . -type f -print0 | xargs -0 -r sha256sum)"
if grep -q "^$worker " <<<"$hashes"; then
  echo "build output $out: the Worker script is served as an asset" >&2
  exit 1
fi
"$root/scripts/check-dist.sh" "$w/assets"
