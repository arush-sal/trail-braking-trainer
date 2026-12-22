#!/usr/bin/env bash
# Cloudflare Workers deploys with the cf CLI (ADR 0008, ADR 0010, ADR 0020). Never builds.
#
#   scripts/deploy.sh [--dry-run] BUNDLE_DIR
#       Upload and deploy an extracted, verified release bundle in one step (rollback).
#   scripts/deploy.sh --preview [--dry-run] BUNDLE_DIR
#       Upload the bundle as a new Worker version WITHOUT routing traffic to it. Prints
#       version_id=, preview_url= and alias_url= (also appended to $GITHUB_OUTPUT when set).
#       Refuses to upload unless a Cloudflare Access application protects the Worker's
#       preview URLs (fail closed).
#   scripts/deploy.sh --promote VERSION_ID X.Y.Z
#       Route 100% of traffic to an uploaded version, after checking it is tagged vX.Y.Z. First turns
#       the public workers.dev route off (keeping version previews), since version uploads and
#       deployments never apply that trigger setting, and fails unless Cloudflare reports it off.
#
# Worker bundles (v0.2.0+) hold a cf Build Output in .cloudflare/output/v1 and upload it from the
# bundle root with --prebuilt (the signed bytes, unchanged) plus a 0600 --secrets-file built from
# MAILGUN_API_KEY, MAILGUN_DOMAIN, MAILGUN_API_BASE and FEEDBACK_TO (all required except with
# --dry-run; the file is removed on exit). Assets-only bundles (v0.1.x: index.html at the root)
# deploy from deploy/assets-only, for rollback.
# Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID (not for --dry-run). CF_BIN overrides the
# cf executable (tests).
set -euo pipefail
export CF_SEND_TELEMETRY=false DO_NOT_TRACK=1

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
worker=trail-braking-trainer
api=https://api.cloudflare.com/client/v4
cf="${CF_BIN:-$root/node_modules/.bin/cf}"
secrets=""

need_creds() {
  : "${CLOUDFLARE_API_TOKEN:?deploy.sh: CLOUDFLARE_API_TOKEN not set}"
  : "${CLOUDFLARE_ACCOUNT_ID:?deploy.sh: CLOUDFLARE_ACCOUNT_ID not set}"
}
cfapi() { # path -> JSON result (fails on success=false)
  curl -fsS -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" "$api/accounts/$CLOUDFLARE_ACCOUNT_ID/$1" |
    jq -e 'if .success then .result else error("Cloudflare API: \(.errors)") end'
}
bundle() { # dir -> sets site (absolute dir) and kind (worker | assets); exits unless it is a release bundle
  local d=$1 o=$1/.cloudflare/output/v1/workers/default
  if [[ -f $d/build-manifest.json && -f $o/bundle/index.js && -f $o/assets/index.html ]] &&
    compgen -G "$o/assets/assets/core-*.wasm" >/dev/null; then
    kind=worker
  elif [[ -f $d/build-manifest.json && -f $d/index.html ]] && compgen -G "$d/assets/core-*.wasm" >/dev/null; then
    kind=assets
  else
    echo "deploy.sh: $d is not a release bundle (build-manifest.json plus a Worker Build Output or index.html, assets/core-*.wasm)" >&2
    exit 2
  fi
  site="$(cd "$d" && pwd)"
}
secrets_file() { # -> secrets: a 0600 JSON file (mktemp) with the Worker secrets from the environment
  local k
  for k in MAILGUN_API_KEY MAILGUN_DOMAIN MAILGUN_API_BASE FEEDBACK_TO; do
    [[ -n ${!k:-} ]] || { echo "deploy.sh: $k not set" >&2; exit 1; }
  done
  secrets="$(mktemp)"
  trap 'rm -f "$secrets"' EXIT
  jq -n '$ENV | {MAILGUN_API_KEY, MAILGUN_DOMAIN, MAILGUN_API_BASE, FEEDBACK_TO}' >"$secrets"
}
# Access apps JSON, preview domain, Worker tag -> exit 0 if an app protects the preview URLs:
# either a self-hosted app on the wildcard domain, or the dashboard's "preview_worker" destination.
access_covers() {
  jq -e --arg d "$2" --arg t "$3" 'any(.[]; .domain == $d or any(.self_hosted_domains[]?; . == $d)
    or any(.destinations[]?; .type == "preview_worker" and .worker_id == $t))' <<<"$1" >/dev/null
}
cfpost() { # path, JSON body -> JSON result (fails on success=false)
  curl -fsS -X POST -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" -H 'Content-Type: application/json' \
    --data "$2" "$api/accounts/$CLOUDFLARE_ACCOUNT_ID/$1" |
    jq -e 'if .success then .result else error("Cloudflare API: \(.errors)") end'
}
# Worker subdomain settings JSON -> exit 0 only if workers.dev is off and version previews are on.
subdomain_ok() { jq -e '.enabled == false and .previews_enabled == true' <<<"$1" >/dev/null; }
manifest_version() { node -p 'require(process.argv[1]).version' "$1/build-manifest.json"; }

mode=deploy
case ${1:-} in
  --access-check) access_covers "$2" "$3" "$4"; exit ;; # test hook for the predicate
  --subdomain-check) subdomain_ok "$2"; exit ;;          # test hook for the predicate
  --preview) mode=preview; shift ;;
  --promote) mode=promote; shift ;;
esac

if [[ $mode == promote ]]; then
  id=${1:-} version=${2:-}
  [[ $id =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]] || { echo "deploy.sh: invalid version id '$id'" >&2; exit 2; }
  [[ $version =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] || { echo "deploy.sh: invalid version '$version'" >&2; exit 2; }
  need_creds
  tag="$(cfapi "workers/scripts/$worker/versions/$id" | jq -r '.metadata.annotations["workers/tag"] // .annotations["workers/tag"] // empty')"
  [[ $tag == "v$version" ]] || { echo "deploy.sh: version $id is tagged '$tag', expected v$version" >&2; exit 1; }
  cfpost "workers/scripts/$worker/subdomain" '{"enabled":false,"previews_enabled":true}' >/dev/null
  subdomain_ok "$(cfapi "workers/scripts/$worker/subdomain")" ||
    { echo "deploy.sh: workers.dev route of $worker is still on (or previews off); refusing to promote" >&2; exit 1; }
  cd "$root/deploy/assets-only" # an API call: no Worker config needs loading
  exec "$cf" workers deployments create --worker "$worker" --strategy percentage \
    --versions "[{\"version_id\":\"$id\",\"percentage\":100}]"
fi

dry=()
if [[ ${1:-} == --dry-run ]]; then dry=(--dry-run); shift; fi
bundle "${1:?usage: scripts/deploy.sh [--preview] [--dry-run] BUNDLE_DIR}"
((${#dry[@]})) || need_creds
[[ $kind == worker ]] && ((${#dry[@]} == 0)) && secrets_file # fail before any network call
version="$(manifest_version "$site")"
upload=(--tag "v$version")
[[ -n $secrets ]] && upload+=(--secrets-file "$secrets")

if [[ $mode == deploy ]]; then
  if [[ $kind == worker ]]; then
    cd "$site"
    "$cf" deploy --prebuilt --no-provision "${dry[@]}" "${upload[@]}" --message "release v$version"
  else
    cd "$root/deploy/assets-only"
    "$cf" deploy "$site" "${dry[@]}" "${upload[@]}" --message "release v$version"
  fi
  exit
fi

# --preview
alias="v${version//./-}"
if ((${#dry[@]} == 0)); then
  sub="$(cfapi workers/subdomain | jq -r .subdomain)"
  domain="*-$worker.$sub.workers.dev"
  tag="$(cfapi workers/scripts | jq -r --arg w "$worker" '.[] | select(.id == $w) | .tag')"
  access_covers "$(cfapi access/apps)" "$domain" "$tag" ||
    { echo "deploy.sh: no Cloudflare Access application protects $domain; refusing to publish a preview" >&2; exit 1; }
fi
if [[ $kind == worker ]]; then
  cd "$site"
  src=(--prebuilt)
else
  cd "$root/deploy/assets-only"
  src=("$site")
fi
out="$("$cf" workers versions create "${src[@]}" "${dry[@]}" "${upload[@]}" \
  --message "release v$version (preview)" --preview-alias "$alias" 2>&1)" || { echo "$out" >&2; exit 1; }
echo "$out"
((${#dry[@]} == 0)) || exit 0
id="$(sed -n 's/.*Worker Version ID: *\([0-9a-f-]\{36\}\).*/\1/p' <<<"$out" | head -1)"
url="$(sed -n 's/.*Version Preview URL: *\(https:[^ ]*\).*/\1/p' <<<"$out" | head -1)"
aurl="$(sed -n 's/.*Version Preview Alias URL: *\(https:[^ ]*\).*/\1/p' <<<"$out" | head -1)"
[[ -n $id && -n $url ]] || { echo "deploy.sh: could not read version id / preview URL from cf output" >&2; exit 1; }
printf 'version_id=%s\npreview_url=%s\nalias_url=%s\n' "$id" "$url" "$aurl" | tee -a "${GITHUB_OUTPUT:-/dev/null}"
