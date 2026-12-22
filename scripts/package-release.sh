#!/usr/bin/env bash
# Usage: scripts/package-release.sh VERSION [OUT_DIR]   (default OUT_DIR: dist-release)
# Packs the cf Build Output BUILD_OUTPUT (default deploy/.cloudflare/output/v1: the Worker plus
# the site as its assets, ADR 0020) into a reproducible trail-braking-trainer_VERSION_web.tar.gz
# as .cloudflare/output/v1/ with build-manifest.json at the bundle root, then writes
# OUT_DIR/checksums.txt over the tarball and the two SBOMs (`make sbom` writes those first).
# The packaged assets must be byte-identical to DIST (default apps/web/dist), the bundle the
# browser gates tested. A Worker bound to the accounts database ships its migrations/ (MIGRATIONS,
# default apps/api/migrations); one bound to the relay ships the relay's own Build Output under relay/
# (RELAY_OUTPUT, default deploy/relay/.cloudflare/output/v1). Needs GNU tar, gzip, sha256sum, jq, git.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
version="${1:?usage: package-release.sh VERSION [OUT_DIR]}"
[[ $version =~ ^[0-9A-Za-z][0-9A-Za-z.+-]*$ ]] || { echo "invalid version: $version" >&2; exit 1; }
out="${2:-$root/dist-release}"
dist="${DIST:-$root/apps/web/dist}"
build="${BUILD_OUTPUT:-$root/deploy/.cloudflare/output/v1}"
[ -f "$dist/index.html" ] || { echo "no bundle at $dist (run make build)" >&2; exit 1; }
"$root/scripts/check-dist.sh" "$dist" # never package test hooks or the test input driver
"$root/scripts/check-build-output.sh" "$build"
diff -r "$dist" "$build/workers/default/assets" >/dev/null ||
  { echo "Build Output assets in $build differ from $dist (the tested bundle)" >&2; exit 1; }

cfg="$build/workers/default/worker.config.json"
migrations="${MIGRATIONS:-$root/apps/api/migrations}"
relay="${RELAY_OUTPUT:-$root/deploy/relay/.cloudflare/output/v1}"
has_db=false has_relay=false
if jq -e '.env.DB' "$cfg" >/dev/null; then
  has_db=true
  jq -e '.env.DB.id | test("^0{8}-") | not' "$cfg" >/dev/null || { echo "the accounts database id is a placeholder" >&2; exit 1; }
  compgen -G "$migrations/*.sql" >/dev/null || { echo "no database migrations in $migrations" >&2; exit 1; }
fi
if jq -e '.env.RELAY' "$cfg" >/dev/null; then
  has_relay=true
  [ -d "$relay" ] || { echo "the Worker binds the relay, but there is no relay build at $relay" >&2; exit 1; }
  "$root/scripts/check-build-output.sh" --relay "$relay"
fi

name="trail-braking-trainer_${version}"
bundle="${name}_web"
for f in "${name}_web.spdx.json" "${name}_source.spdx.json"; do
  [ -f "$out/$f" ] || { echo "missing $out/$f (run make sbom)" >&2; exit 1; }
done

export SOURCE_DATE_EPOCH="${SOURCE_DATE_EPOCH:-$(git -C "$root" log -1 --format=%ct)}"
export LC_ALL=C TZ=UTC
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
mkdir -p "$stage/$bundle/.cloudflare/output"
cp -R "$build" "$stage/$bundle/.cloudflare/output/v1"
if $has_db; then mkdir "$stage/$bundle/migrations" && cp "$migrations"/*.sql "$stage/$bundle/migrations/"; fi
if $has_relay; then mkdir -p "$stage/$bundle/relay/.cloudflare/output" && cp -R "$relay" "$stage/$bundle/relay/.cloudflare/output/v1"; fi

(cd "$stage/$bundle" && find . -type f -printf '%P\n' | sort | xargs -r -d '\n' sha256sum) |
  jq -Rn \
    --arg version "$version" \
    --arg commit "$(git -C "$root" rev-parse HEAD)" \
    --arg build_time "$(date -u -d "@$SOURCE_DATE_EPOCH" +%Y-%m-%dT%H:%M:%SZ)" \
    --arg go "$(go -C "$root/core" env GOVERSION)" \
    --arg node "$(node --version)" \
    '{version: $version, commit: $commit, build_time: $build_time, go: $go, node: $node,
      files: [inputs | capture("^(?<sha256>[0-9a-f]{64})  (?<path>.+)$")]}' \
    >"$stage/$bundle/build-manifest.json"

tar --sort=name --format=pax \
  --pax-option=exthdr.name=%d/PaxHeaders/%f,delete=atime,delete=ctime \
  --mtime="@$SOURCE_DATE_EPOCH" --owner=0 --group=0 --numeric-owner \
  --mode='u+rwX,go+rX,go-w' \
  -C "$stage" -cf - "$bundle" | gzip -n -9 >"$out/$bundle.tar.gz"

(cd "$out" && sha256sum "$bundle.tar.gz" "${name}_web.spdx.json" "${name}_source.spdx.json" >checksums.txt)
echo "$out/$bundle.tar.gz"
