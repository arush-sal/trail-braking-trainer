#!/usr/bin/env bash
# Cloudflare Workers deploys with the cf CLI (ADR 0008, ADR 0010, ADR 0020). Never builds.
#
#   scripts/deploy.sh [--dry-run] BUNDLE_DIR
#       Upload and deploy an extracted, verified release bundle in one step (rollback). The same
#       tag with another ACCOUNTS_MODE turns accounts off or on without a new release.
#   scripts/deploy.sh --preview [--dry-run] BUNDLE_DIR
#       Upload the bundle as a new Worker version WITHOUT routing traffic to it, changing nothing
#       else. Prints version_id=, preview_url=, alias_url= and accounts_mode= (also appended to
#       $GITHUB_OUTPUT when set). Refuses to upload unless a Cloudflare Access application protects
#       the Worker's preview URLs (fail closed).
#   scripts/deploy.sh --promote VERSION_ID X.Y.Z BUNDLE_DIR
#       Release an uploaded version tagged vX.Y.Z, from its own verified bundle. In order, each step
#       confirmed before the next: relay Worker, database migrations, retention cron, the public
#       workers.dev route off, 100% of traffic. Promoting a version never applies a cron or route by itself.
#       PREVIEWED_ACCOUNTS_MODE (the preview's accounts_mode) must equal ACCOUNTS_MODE.
#   scripts/deploy.sh --relay BUNDLE_DIR
#       Deploy only the companion relay Worker. Needed once, before the first preview that binds it.
#
# Worker bundles (v0.2.0+) hold a cf Build Output in .cloudflare/output/v1 and upload it from the
# bundle root with --prebuilt (the signed bytes, unchanged) plus a 0600 --secrets-file (removed on
# exit) holding exactly the secrets that bundle declares, from the environment: MAILGUN_API_KEY,
# MAILGUN_DOMAIN, MAILGUN_API_BASE, FEEDBACK_TO and, from v0.3.0, ACCOUNTS_MODE (off, hidden or on; not
# secret, but this is the one value cf takes at upload). All are required except with --dry-run.
# Bundles may also hold migrations/ and relay/. Assets-only bundles (v0.1.x: index.html at the
# root) deploy from deploy/assets-only, for rollback.
# Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID (not for --dry-run). CF_BIN overrides the
# cf executable (tests).
set -euo pipefail
export CF_SEND_TELEMETRY=false DO_NOT_TRACK=1

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
worker=trail-braking-trainer
api=https://api.cloudflare.com/client/v4
cf="${CF_BIN:-$root/node_modules/.bin/cf}"
secrets=""

die() { echo "deploy.sh: $*" >&2; exit 1; }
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
  # Checked once here: later reads (which secrets, is there a database) must not mistake an error for "none".
  [[ $kind != worker ]] || config -e '.env | type == "object"' >/dev/null 2>&1 || die "unreadable Worker config in $d"
}
config() { jq -r "$@" "$site/.cloudflare/output/v1/workers/default/worker.config.json"; } # jq filter over the bundle's Worker config
secrets_file() { # -> secrets: a 0600 JSON file (mktemp) with the values this bundle declares, from the environment
  local k names
  names="$(config '.env | to_entries[] | select(.value.type == "secret") | .key')" && [[ -n $names ]] ||
    die "the bundle's Worker declares no secrets"
  mapfile -t names <<<"$names"
  for k in "${names[@]}"; do
    [[ -n ${!k:-} ]] || die "$k not set"
    [[ $k != ACCOUNTS_MODE || ${!k} =~ ^(off|hidden|on)$ ]] || die "ACCOUNTS_MODE must be off, hidden or on"
  done
  secrets="$(mktemp)"
  trap 'rm -f "$secrets"' EXIT
  jq -n '$ENV | with_entries(select(.key | IN($ARGS.positional[])))' --args "${names[@]}" >"$secrets"
}
# Access apps JSON, preview domain, Worker tag -> exit 0 if an app protects the preview URLs:
# either a self-hosted app on the wildcard domain, or the dashboard's "preview_worker" destination.
access_covers() {
  jq -e --arg d "$2" --arg t "$3" 'any(.[]; .domain == $d or any(.self_hosted_domains[]?; . == $d)
    or any(.destinations[]?; .type == "preview_worker" and .worker_id == $t))' <<<"$1" >/dev/null
}
cfsend() { # method, path, JSON body -> JSON result (fails on success=false)
  curl -fsS -X "$1" -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" -H 'Content-Type: application/json' \
    --data "$3" "$api/accounts/$CLOUDFLARE_ACCOUNT_ID/$2" |
    jq -e 'if .success then .result else error("Cloudflare API: \(.errors)") end'
}
crons() { # -> the bundle's cron list as the API takes it; [] for bundles without one
  if [[ $kind == worker ]]; then config '[.triggers[]? | select(.type == "scheduled") | {cron: .schedule}] | tojson'; else echo '[]'; fi
}
check_cron() { # fails unless production has exactly the bundle's crons
  local have
  have="$(cfapi "workers/scripts/$worker/schedules")" && jq -e --argjson want "$(crons)" \
    '([.schedules[].cron] | sort) == ([$want[].cron] | sort)' <<<"$have" >/dev/null
}
set_cron() { cfsend PUT "workers/scripts/$worker/schedules" "$(crons)" >/dev/null && check_cron; }
migrate() { # applies the bundle's migrations and confirms that none is pending
  local db pending; db="$(config .env.DB.id)"
  (cd "$root/deploy/assets-only" && "$cf" d1 migrations apply "$db" --dir "$site/migrations") || return 1
  pending="$(cd "$root/deploy/assets-only" && "$cf" d1 migrations list "$db" --dir "$site/migrations")" || return 1
  jq -e 'length == 0' <<<"$pending" >/dev/null || { echo "deploy.sh: migrations still pending: $pending" >&2; return 1; }
}
deploy_relay() { # deploys the bundle's relay Worker and confirms that it has no public address
  (cd "$site/relay" && "$cf" deploy --prebuilt --no-provision --tag "v$version" --message "release v$version (relay)") ||
    { echo "deploy.sh: the relay was not deployed" >&2; return 1; }
  cfapi "workers/scripts/$worker-relay/subdomain" | jq -e '.enabled == false and .previews_enabled == false' >/dev/null ||
    { echo "deploy.sh: the relay has a public address" >&2; return 1; }
}
has() { [[ $kind == worker ]] && [[ "$(config ".env | has(\"$1\")")" == true ]]; } # binding name
check_parts() { # the bundle holds everything its Worker binds, with production settings
  "$root/scripts/check-build-output.sh" "$site/.cloudflare/output/v1" >&2 || exit 1
  if has DB; then
    [[ "$(config .env.DB.id)" != 00000000-* ]] || die "the accounts database id is a placeholder"
    compgen -G "$site/migrations/*.sql" >/dev/null || die "the bundle has a database but no migrations"
  fi
  if has RELAY; then
    [[ -d $site/relay ]] || die "the bundle binds the relay but has no relay build"
    "$root/scripts/check-build-output.sh" --relay "$site/relay/.cloudflare/output/v1" || exit 1
  fi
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
  --relay) mode=relay; shift ;;
esac

if [[ $mode == promote ]]; then
  id=${1:-} version=${2:-}
  [[ $id =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]] || { echo "deploy.sh: invalid version id '$id'" >&2; exit 2; }
  [[ $version =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] || { echo "deploy.sh: invalid version '$version'" >&2; exit 2; }
  need_creds
  bundle "${3:?usage: scripts/deploy.sh --promote VERSION_ID X.Y.Z BUNDLE_DIR}"
  [[ $kind == worker ]] || die "only Worker bundles are promoted"
  [[ "$(manifest_version "$site")" == "$version" ]] || die "bundle is v$(manifest_version "$site"), expected v$version"
  check_parts
  if has ACCOUNTS_MODE; then
    [[ -n ${ACCOUNTS_MODE:-} ]] || die "ACCOUNTS_MODE not set"
    [[ ${PREVIEWED_ACCOUNTS_MODE:-} == "$ACCOUNTS_MODE" ]] ||
      die "previewed with ACCOUNTS_MODE=${PREVIEWED_ACCOUNTS_MODE:-}, but production has ACCOUNTS_MODE=$ACCOUNTS_MODE"
  fi
  tag="$(cfapi "workers/scripts/$worker/versions/$id" | jq -r '.metadata.annotations["workers/tag"] // .annotations["workers/tag"] // empty')"
  [[ $tag == "v$version" ]] || { echo "deploy.sh: version $id is tagged '$tag', expected v$version" >&2; exit 1; }
  if has DB; then
    cfapi "d1/database/$(config .env.DB.id)" >/dev/null || die "cannot reach the accounts database (the token needs Account > D1 > D1 Edit); nothing changed"
  fi
  live() { cfapi "workers/scripts/$worker/deployments" | jq -er '.deployments[0].versions | if length == 1 then .[0].version_id else "a split of \(length)" end'; }
  traffic() { # -> which version visitors get, read from Cloudflare (a retry may find this one already live)
    local v
    if ! v="$(live)"; then echo "could not read which version is live"
    elif [[ $v == "$id" ]]; then echo "v$version is already live"
    else echo "the site still runs version $v"; fi
  }
  if has RELAY; then deploy_relay || die "stopped at the relay: the database is unchanged; $(traffic)"; fi
  if has DB; then migrate || die "stopped at the database: some database migrations may be applied; $(traffic)"; fi
  set_cron || die "stopped at the retention cron: production does not have the cron this release needs; $(traffic)"
  cfsend POST "workers/scripts/$worker/subdomain" '{"enabled":false,"previews_enabled":true}' >/dev/null || die "could not turn workers.dev off; $(traffic)"
  subdomain_ok "$(cfapi "workers/scripts/$worker/subdomain")" ||
    { echo "deploy.sh: workers.dev route of $worker is still on (or previews off); refusing to promote" >&2; exit 1; }
  cd "$root/deploy/assets-only" # an API call: no Worker config needs loading
  "$cf" workers deployments create --worker "$worker" --strategy percentage \
    --versions "[{\"version_id\":\"$id\",\"percentage\":100}]" || echo "deploy.sh: cf reported an error, checking which version is live" >&2
  [[ "$(live)" == "$id" ]] || die "routing traffic failed: $(traffic)"
  check_cron || die "v$version is live, but its retention cron is missing: run this job again"
  exit
fi

dry=()
if [[ ${1:-} == --dry-run ]]; then dry=(--dry-run); shift; fi
bundle "${1:?usage: scripts/deploy.sh [--preview] [--dry-run] BUNDLE_DIR}"
((${#dry[@]})) || need_creds
[[ $kind == worker && $mode != relay ]] && ((${#dry[@]} == 0)) && secrets_file # fail before any network call
version="$(manifest_version "$site")"
if [[ $mode == relay ]]; then
  has RELAY && [[ -d $site/relay ]] || die "v$version has no relay"
  ((${#dry[@]} == 0)) || die "--relay has no dry run"
  "$root/scripts/check-build-output.sh" --relay "$site/relay/.cloudflare/output/v1"
  deploy_relay || exit 1
  exit
fi
upload=(--tag "v$version")
[[ -n $secrets ]] && upload+=(--secrets-file "$secrets")

if [[ $mode == deploy ]]; then
  if ((${#dry[@]} == 0)) && has DB; then migrate || die "some database migrations may be applied; the site is unchanged"; fi
  if [[ $kind == worker ]]; then
    cd "$site"
    "$cf" deploy --prebuilt --no-provision "${dry[@]}" "${upload[@]}" --message "release v$version"
  else
    cd "$root/deploy/assets-only"
    "$cf" deploy "$site" "${dry[@]}" "${upload[@]}" --message "release v$version"
  fi
  ((${#dry[@]})) || set_cron || die "v$version is live, but its cron list is wrong: run this again"
  exit
fi

# --preview
alias="v${version//./-}"
if ((${#dry[@]} == 0)); then
  sub="$(cfapi workers/subdomain | jq -r .subdomain)"
  domain="*-$worker.$sub.workers.dev"
  scripts="$(cfapi workers/scripts)"
  tag="$(jq -r --arg w "$worker" '.[] | select(.id == $w) | .tag' <<<"$scripts")"
  access_covers "$(cfapi access/apps)" "$domain" "$tag" ||
    { echo "deploy.sh: no Cloudflare Access application protects $domain; refusing to publish a preview" >&2; exit 1; }
  if has RELAY; then
    jq -e --arg w "$worker-relay" 'any(.[]; .id == $w)' <<<"$scripts" >/dev/null ||
      die "$worker-relay is not deployed yet, and this release binds it (deploy it once with --relay)"
  fi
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
has ACCOUNTS_MODE && echo "accounts_mode=$ACCOUNTS_MODE" | tee -a "${GITHUB_OUTPUT:-/dev/null}"
exit 0
