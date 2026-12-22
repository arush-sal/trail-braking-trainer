#!/usr/bin/env bash
# Usage: scripts/check-build-output.sh [--relay] OUT   (a cf Build Output directory: .../.cloudflare/output/v1)
# Fails unless OUT is the trail-braking-trainer Worker build (ADR 0020): config, Worker bundle and
# site assets with _headers present; code runs first only on /api/*; requests that match no file go
# to the Worker (so a missing asset is never index.html); the Worker script is not served as an asset;
# and the assets pass check-dist.sh. A build with the accounts database (ADR 0024) must also carry
# its origin, rate limits and retention cron, and must take ACCOUNTS_MODE at upload.
# --relay checks the companion relay's build instead (ADR 0021): no public address of any kind.
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
relay=false
[[ ${1:-} == --relay ]] && { relay=true; shift; }
out="${1:?usage: check-build-output.sh [--relay] OUT}"
if $relay; then
  c="$out/workers/default/worker.config.json"
  [ -f "$out/workers/default/bundle/index.js" ] && jq -e '.name == "trail-braking-trainer-relay" and .workersDev == false
      and .previewUrls == false and ((.domains // []) == []) and ((.triggers // []) == [])
      and .exports.Relay.type == "durable-object"' "$c" >/dev/null ||
    { echo "build output $out is not the private relay Worker" >&2; exit 1; }
  exit
fi
w="$out/workers/default"
for f in config.json workers/default/worker.config.json workers/default/bundle/index.js \
  workers/default/assets/index.html workers/default/assets/_headers; do
  [ -f "$out/$f" ] || { echo "build output $out lacks $f" >&2; exit 1; }
done
jq -e '.name == "trail-braking-trainer" and .assets.runWorkerFirst == ["/api/*"]
    and .assets.notFoundHandling == "none" and .env.ASSETS.type == "assets"' "$w/worker.config.json" >/dev/null ||
  { echo "build output $out is not the trail-braking-trainer Worker (code first on /api/* only, no index.html for missing assets)" >&2; exit 1; }
if jq -e '.env.DB' "$w/worker.config.json" >/dev/null; then
  need() { jq -e "$1" "$w/worker.config.json" >/dev/null || { echo "build output $out: accounts need $2" >&2; exit 1; }; }
  need '.env.DB.type == "d1"' "DB to be a D1 database"
  need '.env.SITE_ORIGIN == {type: "text", value: "https://trail-braking-trainer.aru.sh"}' "SITE_ORIGIN to be the production origin"
  need '.env.RL_EMAIL.type == "rate-limit"' "the RL_EMAIL rate limit"
  need '.env.RL_PAIR.type == "rate-limit"' "the RL_PAIR rate limit"
  need '.env.ACCOUNTS_MODE.type == "secret"' "ACCOUNTS_MODE to be set at upload"
  need 'any(.triggers[]?; .type == "scheduled")' "the daily cron (retention)"
fi
worker="$(sha256sum <"$w/bundle/index.js" | cut -d' ' -f1)"
hashes="$(cd "$w/assets" && find . -type f -print0 | xargs -0 -r sha256sum)"
if grep -q "^$worker " <<<"$hashes"; then
  echo "build output $out: the Worker script is served as an asset" >&2
  exit 1
fi
"$root/scripts/check-dist.sh" "$w/assets"
