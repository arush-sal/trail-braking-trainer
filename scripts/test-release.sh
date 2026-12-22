#!/usr/bin/env bash
# Assertions for package-release.sh / verify-release.sh / deploy.sh (run: make test-release).
# Uses a synthetic dist and cf Build Output (ADR 0020), so it needs neither a web build nor syft/cosign.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
V=9.8.7
name="trail-braking-trainer_${V}"
fails=0
ok() { echo "ok   $*"; }
bad() { echo "FAIL $*" >&2; fails=$((fails + 1)); }
expect_fail() { # desc, expected stderr fragment, cmd...
  local desc=$1 frag=$2; shift 2
  if out="$("$@" 2>&1)"; then bad "$desc: succeeded"; return; fi
  if [[ $out == *"$frag"* ]]; then ok "$desc"; else bad "$desc: missing '$frag' in: $out"; fi
}

# The voice-clip completeness gate in check-dist.sh reads this index (the real one names ~150 clips).
export VOICE_MANIFEST="$tmp/voice-manifest.json"
echo '{"clips": []}' >"$VOICE_MANIFEST"
mkdir -p "$tmp/dist/assets"
echo '<html></html>' >"$tmp/dist/index.html"
echo 'console.log(1)' >"$tmp/dist/assets/app.js"
printf '\0asm' >"$tmp/dist/assets/core-0123456789abcdef.wasm"
printf '/*\n  X-Content-Type-Options: nosniff\n' >"$tmp/dist/_headers"
# Synthetic cf Build Output: the Worker plus a copy of the dist above as its assets.
BO="$tmp/build/.cloudflare/output/v1"
w="$BO/workers/default"
mkdir -p "$w/bundle" && cp -R "$tmp/dist" "$w/assets"
echo '{"producer":{"name":"@cloudflare/vite-plugin","version":"2.2.2"},"buildContext":{"isPreview":false,"mode":"production"}}' >"$BO/config.json"
cat >"$w/worker.config.json" <<'JSON'
{"name":"trail-braking-trainer","compatibilityDate":"2026-11-01","assets":{"notFoundHandling":"none","runWorkerFirst":["/api/*"]},"workersDev":false,"previewUrls":true,
"triggers":[{"type":"scheduled","schedule":"17 3 * * *"}],
"env":{"ASSETS":{"type":"assets"},"APP_VERSION":{"type":"text","value":"9.8.7"},"SITE_ORIGIN":{"type":"text","value":"https://trail-braking-trainer.aru.sh"},
"DB":{"type":"d1","id":"0a1b2c3d-0000-4000-8000-000000000001"},"RELAY":{"type":"durable-object","worker":"trail-braking-trainer-relay","exportName":"Relay"},
"RL_EMAIL":{"type":"rate-limit","namespace":"1003","simple":{"limit":5,"period":60}},"RL_PAIR":{"type":"rate-limit","namespace":"1004","simple":{"limit":120,"period":60}},
"ACCOUNTS_MODE":{"type":"secret"},
"MAILGUN_API_KEY":{"type":"secret"},"MAILGUN_DOMAIN":{"type":"secret"},"MAILGUN_API_BASE":{"type":"secret"},"FEEDBACK_TO":{"type":"secret"}},
"manifest":{"type":"partial","mainModule":"index.js","modules":{}}}
JSON
echo 'export default { fetch: () => new Response("api") };' >"$w/bundle/index.js"
RB="$tmp/relay-build/.cloudflare/output/v1"
mkdir -p "$RB/workers/default/bundle" "$tmp/migrations" && cp "$BO/config.json" "$RB/"
echo '{"name":"trail-braking-trainer-relay","compatibilityDate":"2026-11-01","workersDev":false,"previewUrls":false,"exports":{"Relay":{"type":"durable-object","storage":"sqlite"}},"manifest":{"type":"partial","mainModule":"index.js","modules":{}}}' >"$RB/workers/default/worker.config.json"
echo 'export class Relay {} export default { fetch: () => new Response(null, { status: 404 }) };' >"$RB/workers/default/bundle/index.js"
echo 'CREATE TABLE users (id TEXT PRIMARY KEY);' >"$tmp/migrations/0001_init.sql"
export RELAY_OUTPUT="$RB" MIGRATIONS="$tmp/migrations"

pkg() { # outdir
  mkdir -p "$1"
  echo '{"spdxVersion":"SPDX-2.3"}' >"$1/${name}_web.spdx.json"
  echo '{"spdxVersion":"SPDX-2.3"}' >"$1/${name}_source.spdx.json"
  DIST="$tmp/dist" BUILD_OUTPUT="$BO" "$root/scripts/package-release.sh" "$V" "$1" >/dev/null
}

pkg "$tmp/a"
touch -d '2001-01-01' "$w/assets/index.html" "$w/bundle/index.js" # mtime must not leak into the archive
pkg "$tmp/b"
tb="${name}_web.tar.gz"
if cmp -s "$tmp/a/$tb" "$tmp/b/$tb"; then ok "tarball reproducible"; else bad "tarball differs between builds"; fi

listing="$(tar -tvzf "$tmp/a/$tb" --numeric-owner)"
if ! grep -qv ' 0/0 ' <<<"$listing"; then ok "owner 0/0"; else bad "non-root owner: $listing"; fi
names="$(tar -tzf "$tmp/a/$tb")"
if [[ $names == "$(LC_ALL=C sort <<<"$names")" ]]; then ok "sorted entries"; else bad "unsorted: $names"; fi
if ! grep -qv "^${name}_web/" <<<"$names"; then ok "single bundle root"; else bad "entry outside root: $names"; fi
epoch="$(git -C "$root" log -1 --format=%ct)"
mt="$(tar -xOzf "$tmp/a/$tb" "${name}_web/build-manifest.json" | jq -r '.build_time')"
[[ $mt == "$(date -u -d "@$epoch" +%Y-%m-%dT%H:%M:%SZ)" ]] && ok "build_time = commit time" || bad "build_time $mt"
m="$(tar -xOzf "$tmp/a/$tb" "${name}_web/build-manifest.json")"
jq -e --arg v "$V" --arg c "$(git -C "$root" rev-parse HEAD)" \
  '.version == $v and .commit == $c and (.go | length > 0) and (.node | length > 0)
   and ([.files[].path] == [".cloudflare/output/v1/config.json",
     ".cloudflare/output/v1/workers/default/assets/_headers",
     ".cloudflare/output/v1/workers/default/assets/assets/app.js",
     ".cloudflare/output/v1/workers/default/assets/assets/core-0123456789abcdef.wasm",
     ".cloudflare/output/v1/workers/default/assets/index.html",
     ".cloudflare/output/v1/workers/default/bundle/index.js",
     ".cloudflare/output/v1/workers/default/worker.config.json",
     "migrations/0001_init.sql",
     "relay/.cloudflare/output/v1/config.json",
     "relay/.cloudflare/output/v1/workers/default/bundle/index.js",
     "relay/.cloudflare/output/v1/workers/default/worker.config.json"])
   and (.files[0].sha256 | test("^[0-9a-f]{64}$"))' <<<"$m" >/dev/null &&
  ok "manifest fields" || bad "manifest: $m"
[[ "$(od -An -tx1 -j4 -N4 "$tmp/a/$tb" | tr -d ' ')" == 00000000 ]] && ok "gzip -n (no mtime)" || bad "gzip mtime set"
for f in "$tb" "${name}_web.spdx.json" "${name}_source.spdx.json"; do
  grep -q "  $f\$" "$tmp/a/checksums.txt" || bad "checksums.txt lacks $f"
done

verify() { "$root/scripts/verify-release.sh" --local "$@"; }
verify "$V" "$tmp/a" >/dev/null && ok "verify --local passes" || bad "verify --local failed on good release"

expect_fail "bad version arg" "invalid version" verify '1.0;rm' "$tmp/a"
cp -r "$tmp/a" "$tmp/c" && rm "$tmp/c/${name}_web.spdx.json"
expect_fail "missing file" "missing ${name}_web.spdx.json" verify "$V" "$tmp/c"
cp -r "$tmp/a" "$tmp/d" && echo x >>"$tmp/d/${name}_source.spdx.json"
expect_fail "bad checksum" "checksum mismatch" verify "$V" "$tmp/d"
cp -r "$tmp/a" "$tmp/e" && sed -i "/$tb/d" "$tmp/e/checksums.txt"
expect_fail "checksums.txt omits tarball" "checksums.txt lacks $tb" verify "$V" "$tmp/e"

# Tampered bundle with recomputed checksums: manifest must catch it.
mkdir "$tmp/x" && tar -xzf "$tmp/a/$tb" -C "$tmp/x"
echo evil >>"$tmp/x/${name}_web/.cloudflare/output/v1/workers/default/assets/assets/app.js"
cp -r "$tmp/a" "$tmp/f" && tar -czf "$tmp/f/$tb" -C "$tmp/x" "${name}_web"
(cd "$tmp/f" && sha256sum "$tb" "${name}_web.spdx.json" "${name}_source.spdx.json" >checksums.txt)
expect_fail "tampered bundle file" "manifest mismatch" verify "$V" "$tmp/f"
mkdir "$tmp/xw" && tar -xzf "$tmp/a/$tb" -C "$tmp/xw"
echo 'fetch("https://evil.example")' >>"$tmp/xw/${name}_web/.cloudflare/output/v1/workers/default/bundle/index.js"
cp -r "$tmp/a" "$tmp/fw" && tar -czf "$tmp/fw/$tb" -C "$tmp/xw" "${name}_web"
(cd "$tmp/fw" && sha256sum "$tb" "${name}_web.spdx.json" "${name}_source.spdx.json" >checksums.txt)
expect_fail "tampered Worker script" "manifest mismatch" verify "$V" "$tmp/fw"
mkdir "$tmp/y" && tar -xzf "$tmp/a/$tb" -C "$tmp/y" && echo extra >"$tmp/y/${name}_web/extra.js"
cp -r "$tmp/a" "$tmp/g" && tar -czf "$tmp/g/$tb" -C "$tmp/y" "${name}_web"
(cd "$tmp/g" && sha256sum "$tb" "${name}_web.spdx.json" "${name}_source.spdx.json" >checksums.txt)
expect_fail "unlisted bundle file" "manifest mismatch" verify "$V" "$tmp/g"
expect_fail "version mismatch" "missing trail-braking-trainer_1.2.3_web.tar.gz" verify 1.2.3 "$tmp/a"
# Root whose name only matches the version with '.' as a regex wildcard (9X8Y7 vs 9.8.7).
mkdir "$tmp/z" && cp -r "$tmp/x/${name}_web" "$tmp/z/trail-braking-trainer_9X8Y7_web"
cp -r "$tmp/a" "$tmp/h" && tar -czf "$tmp/h/$tb" -C "$tmp/z" trail-braking-trainer_9X8Y7_web
(cd "$tmp/h" && sha256sum "$tb" "${name}_web.spdx.json" "${name}_source.spdx.json" >checksums.txt)
expect_fail "malformed bundle root" "entries outside ${name}_web/" verify "$V" "$tmp/h"

# Test-only code gate (ADR 0013): check-dist.sh and packaging refuse a bundle carrying test hooks or the driver.
"$root/scripts/check-dist.sh" "$tmp/dist" >/dev/null && ok "check-dist: clean bundle passes" || bad "check-dist rejected a clean bundle"
while IFS= read -r marker; do
  [[ -z $marker || $marker == \#* ]] && continue
  rm -rf "$tmp/t" && cp -r "$tmp/dist" "$tmp/t" && printf 'x="%s"\n' "$marker" >>"$tmp/t/assets/app.js"
  expect_fail "check-dist rejects $marker" "test-only code" "$root/scripts/check-dist.sh" "$tmp/t"
done <"$root/scripts/test-only-markers.txt"
rm -rf "$tmp/t" && cp -r "$tmp/dist" "$tmp/t" && echo 'u="data:audio/mpeg;base64,SUQz"' >>"$tmp/t/assets/app.js"
expect_fail "check-dist rejects a voice clip inlined as a data: URL" "inlines audio" "$root/scripts/check-dist.sh" "$tmp/t"
# Every manifest clip resolves, through the URL the built JS references for its file, to a file in the
# bundle whose sha256 is that line's (ADR 0015). Vite emits identical clips once ("Go" and "Go!" share
# a take), and minified JS refers to an asset URL directly or through a variable.
printf 'go-take' >"$tmp/go.mp3"; printf 'go-go-take' >"$tmp/go-go.mp3"
sha() { sha256sum "$1" | cut -d' ' -f1; }
printf '{"clips": [{"text": "Go", "file": "go.mp3", "sha256": "%s"}, {"text": "Go!", "file": "go-2.mp3", "sha256": "%s"}, {"text": "Go, go!", "file": "go-go.mp3", "sha256": "%s"}]}\n' \
  "$(sha "$tmp/go.mp3")" "$(sha "$tmp/go.mp3")" "$(sha "$tmp/go-go.mp3")" >"$tmp/vm.json"
voice_bundle() { # js mapping, then the asset files: name=source pairs
  rm -rf "$tmp/t" && cp -r "$tmp/dist" "$tmp/t" && printf '%s\n' "$1" >>"$tmp/t/assets/app.js"; shift
  for f in "$@"; do cp "$tmp/${f#*=}" "$tmp/t/assets/${f%%=*}"; done
}
GOOD_JS='const a=`/assets/go-AbC_12-x.mp3`;f=Object.assign({"./cori/go.mp3":a,"./cori/go-2.mp3":a,"./cori/go-go.mp3":"/assets/go-go-Zz9_0-yQ.mp3"})'
cd_check() { VOICE_MANIFEST="$tmp/vm.json" "$root/scripts/check-dist.sh" "$tmp/t"; }
voice_bundle "$GOOD_JS" go-AbC_12-x.mp3=go.mp3 go-go-Zz9_0-yQ.mp3=go-go.mp3
cd_check >/dev/null && ok "check-dist: every voice clip resolves to its own content (shared take, variable or literal URL)" || bad "check-dist rejected a bundle with every clip"
voice_bundle "$GOOD_JS" go-go-Zz9_0-yQ.mp3=go-go.mp3
expect_fail "check-dist rejects a referenced voice clip missing from the bundle" "go.mp3 (Go): /assets/go-AbC_12-x.mp3 is not in the bundle" cd_check
voice_bundle "$GOOD_JS" go-AbC_12-x.mp3=go-go.mp3 go-go-Zz9_0-yQ.mp3=go.mp3
expect_fail "check-dist rejects swapped voice clip payloads" "go-go.mp3 (Go, go!): /assets/go-go-Zz9_0-yQ.mp3 has the wrong content" cd_check
voice_bundle "${GOOD_JS/go-go-Zz9_0-yQ.mp3/go-AbC_12-x.mp3}" go-AbC_12-x.mp3=go.mp3 go-go-Zz9_0-yQ.mp3=go-go.mp3
expect_fail "check-dist rejects a voice clip served under another clip's URL" "go-go.mp3 (Go, go!): /assets/go-AbC_12-x.mp3 has the wrong content" cd_check
voice_bundle "${GOOD_JS/go-go-Zz9_0-yQ.mp3/go-go-NoSuch1.mp3}" go-AbC_12-x.mp3=go.mp3 go-go-Zz9_0-yQ.mp3=go-go.mp3
expect_fail "check-dist rejects a voice clip URL that points nowhere" "go-go.mp3 (Go, go!): /assets/go-go-NoSuch1.mp3 is not in the bundle" cd_check
voice_bundle 'const a=`/assets/go-AbC_12-x.mp3`;f=Object.assign({"./cori/go.mp3":a,"./cori/go-2.mp3":a})' go-AbC_12-x.mp3=go.mp3 go-go-Zz9_0-yQ.mp3=go-go.mp3
expect_fail "check-dist rejects a manifest clip the JS never references" "go-go.mp3 (Go, go!): not referenced by the app JS" cd_check
voice_bundle "$GOOD_JS;function g(){const a=\`/assets/go-go-Zz9_0-yQ.mp3\`}" go-AbC_12-x.mp3=go.mp3 go-go-Zz9_0-yQ.mp3=go-go.mp3
expect_fail "check-dist fails closed on an ambiguous URL variable" "go.mp3 (Go): ambiguous URL" cd_check
rm -rf "$tmp/t" && cp -r "$tmp/dist" "$tmp/t" && echo 'w.__tbtTest=h' >>"$tmp/t/assets/app.js"
mkdir -p "$tmp/p" && cp "$tmp/a/${name}_web.spdx.json" "$tmp/a/${name}_source.spdx.json" "$tmp/p/"
expect_fail "package refuses a bundle with test hooks" "test-only code" env DIST="$tmp/t" BUILD_OUTPUT="$BO" "$root/scripts/package-release.sh" "$V" "$tmp/p"

# Build Output gate (ADR 0020): packaged assets are byte-identical to the tested dist; the Worker
# script is never served; security headers ship; it is this Worker with /api/* routed to code.
bo() { rm -rf "$tmp/bo" && cp -R "$tmp/build" "$tmp/bo" && echo "$tmp/bo/.cloudflare/output/v1"; }
"$root/scripts/check-build-output.sh" "$BO" >/dev/null && ok "check-build-output: clean output passes" || bad "check-build-output rejected a clean output"
o="$(bo)"; echo changed >>"$o/workers/default/assets/index.html"
expect_fail "package refuses assets that differ from the tested dist" "differ from" env DIST="$tmp/dist" BUILD_OUTPUT="$o" "$root/scripts/package-release.sh" "$V" "$tmp/p"
o="$(bo)"; cp "$o/workers/default/bundle/index.js" "$o/workers/default/assets/worker.js"
expect_fail "check-build-output rejects a served Worker script" "Worker script is served as an asset" "$root/scripts/check-build-output.sh" "$o"
o="$(bo)"; rm "$o/workers/default/assets/_headers"
expect_fail "check-build-output requires _headers" "lacks workers/default/assets/_headers" "$root/scripts/check-build-output.sh" "$o"
o="$(bo)"; rm "$o/workers/default/bundle/index.js"
expect_fail "check-build-output requires the Worker" "lacks workers/default/bundle/index.js" "$root/scripts/check-build-output.sh" "$o"
o="$(bo)"; jq '.name = "other" ' "$o/workers/default/worker.config.json" >"$tmp/wc" && mv "$tmp/wc" "$o/workers/default/worker.config.json"
expect_fail "check-build-output rejects another Worker" "not the trail-braking-trainer Worker" "$root/scripts/check-build-output.sh" "$o"
o="$(bo)"; jq '.assets.notFoundHandling = "single-page-application"' "$o/workers/default/worker.config.json" >"$tmp/wc" && mv "$tmp/wc" "$o/workers/default/worker.config.json"
expect_fail "check-build-output rejects index.html for missing assets" "not the trail-braking-trainer Worker" "$root/scripts/check-build-output.sh" "$o"
o="$(bo)"; jq '.assets.runWorkerFirst = true' "$o/workers/default/worker.config.json" >"$tmp/wc" && mv "$tmp/wc" "$o/workers/default/worker.config.json"
expect_fail "check-build-output rejects code on every path" "not the trail-braking-trainer Worker" "$root/scripts/check-build-output.sh" "$o"
# Accounts and relay gates (ADR 0020 amendment, v0.3.0).
edit_cfg() { jq "$2" "$1/workers/default/worker.config.json" >"$tmp/wc" && mv "$tmp/wc" "$1/workers/default/worker.config.json"; }
gate_rejects() { # desc, message fragment, jq edit
  o="$(bo)"; edit_cfg "$o" "$3"; expect_fail "$1" "$2" "$root/scripts/check-build-output.sh" "$o"
}
gate_rejects "gate: accounts need the sign-in mail limit" "RL_EMAIL" 'del(.env.RL_EMAIL)'
gate_rejects "gate: accounts need the pairing limit" "RL_PAIR" 'del(.env.RL_PAIR)'
gate_rejects "gate: accounts answer only on the production origin" "SITE_ORIGIN" '.env.SITE_ORIGIN.value = "http://localhost"'
gate_rejects "gate: accounts need the retention cron" "daily cron" 'del(.triggers)'
gate_rejects "gate: ACCOUNTS_MODE is set at upload, not baked in" "ACCOUNTS_MODE" '.env.ACCOUNTS_MODE = {type:"text",value:"on"}'
o="$(bo)"; edit_cfg "$o" '.env.DB.id = "00000000-0000-0000-0000-000000000000"'
"$root/scripts/check-build-output.sh" "$o" >/dev/null && ok "gate: a build with the placeholder database id is allowed" || bad "gate: placeholder id blocks ordinary builds"
expect_fail "package refuses the placeholder database id" "placeholder" env DIST="$tmp/dist" BUILD_OUTPUT="$o" "$root/scripts/package-release.sh" "$V" "$tmp/p"
expect_fail "package refuses a bound relay that was not built" "relay" env DIST="$tmp/dist" BUILD_OUTPUT="$BO" RELAY_OUTPUT="$tmp/none" "$root/scripts/package-release.sh" "$V" "$tmp/p"
expect_fail "package refuses a database without migrations" "migrations" env DIST="$tmp/dist" BUILD_OUTPUT="$BO" MIGRATIONS="$tmp/none" "$root/scripts/package-release.sh" "$V" "$tmp/p"
for bad_relay in '.previewUrls = true' '.workersDev = true' '.name = "x"' 'del(.exports)'; do
  rm -rf "$tmp/rb" && cp -R "$RB" "$tmp/rb" && edit_cfg "$tmp/rb" "$bad_relay"
  expect_fail "gate: relay rejected with $bad_relay" "is not the private relay Worker" "$root/scripts/check-build-output.sh" --relay "$tmp/rb"
done

if mk=$(make -s -C "$root" -n build 2>&1) && grep -q "check-dist.sh" <<<"$mk" && grep -q "check-build-output.sh" <<<"$mk"; then ok "make build runs the gates"; else bad "make build does not run check-dist.sh and check-build-output.sh"; fi

# Signature mode needs the bundles before calling cosign.
expect_fail "missing sigstore bundle" "missing $tb.sigstore.json" "$root/scripts/verify-release.sh" "$V" "$tmp/a"

# deploy.sh: refuses non-bundles and missing credentials; dry-runs a real bundle.
expect_fail "deploy non-bundle" "is not a release bundle" "$root/scripts/deploy.sh" "$tmp/a"
mkdir -p "$tmp/site" && tar -xzf "$tmp/a/$tb" -C "$tmp/site" --no-same-owner
site="$tmp/site/${tb%.tar.gz}"
expect_fail "deploy without token" "CLOUDFLARE_API_TOKEN not set" env -u CLOUDFLARE_API_TOKEN "$root/scripts/deploy.sh" "$site"
if out=$(env -u CLOUDFLARE_API_TOKEN "$root/scripts/deploy.sh" --dry-run "$site" 2>&1) && grep -q "dry-run: exiting now" <<<"$out"; then
  ok "deploy dry-run"
else
  bad "deploy dry-run: $out"
fi

# Preview (upload a version, no traffic change) and promote (route 100% to a reviewed version).
expect_fail "preview non-bundle" "is not a release bundle" "$root/scripts/deploy.sh" --preview "$tmp/a"
if out=$(env -u CLOUDFLARE_API_TOKEN "$root/scripts/deploy.sh" --preview --dry-run "$site" 2>&1) && grep -q "dry-run: exiting now" <<<"$out"; then
  ok "preview dry-run"
else
  bad "preview dry-run: $out"
fi
expect_fail "promote bad version id" "invalid version id" "$root/scripts/deploy.sh" --promote 'x;rm' 9.8.7
expect_fail "promote bad version" "invalid version" "$root/scripts/deploy.sh" --promote 0123abcd-0000-4000-8000-000000000000 '1.0;rm'
expect_fail "promote without token" "CLOUDFLARE_API_TOKEN not set" env -u CLOUDFLARE_API_TOKEN "$root/scripts/deploy.sh" --promote 0123abcd-0000-4000-8000-000000000000 9.8.7

# Pre-Worker (v0.1.x) bundles roll back through the assets-only path (ADR 0020).
mkdir -p "$tmp/legacy/assets" && cp "$tmp/dist/index.html" "$tmp/legacy/" && cp "$tmp/dist/assets/core-0123456789abcdef.wasm" "$tmp/legacy/assets/"
echo '{"version":"0.1.2","files":[]}' >"$tmp/legacy/build-manifest.json"
if out=$(env -u CLOUDFLARE_API_TOKEN "$root/scripts/deploy.sh" --dry-run "$tmp/legacy" 2>&1) && grep -q "dry-run: exiting now" <<<"$out"; then
  ok "deploy dry-run of an assets-only (v0.1.x) bundle"
else
  bad "assets-only dry-run: $out"
fi

# Worker secrets: required for every real Worker upload, passed as a 0600 file that is removed after.
creds=(CLOUDFLARE_API_TOKEN=t CLOUDFLARE_ACCOUNT_ID=a)
secrets=(MAILGUN_API_KEY=k MAILGUN_DOMAIN=mg.example.com MAILGUN_API_BASE=https://api.mailgun.net FEEDBACK_TO=o@example.com)
accounts=(ACCOUNTS_MODE=on PREVIEWED_ACCOUNTS_MODE=on)
unset_secrets=(-u MAILGUN_API_KEY -u MAILGUN_DOMAIN -u MAILGUN_API_BASE -u FEEDBACK_TO -u ACCOUNTS_MODE -u PREVIEWED_ACCOUNTS_MODE)
expect_fail "preview without a Worker secret" "MAILGUN_API_KEY not set" env "${unset_secrets[@]}" "${creds[@]}" "${accounts[@]}" "${secrets[@]:1}" "$root/scripts/deploy.sh" --preview "$site"
expect_fail "deploy without a Worker secret" "FEEDBACK_TO not set" env "${unset_secrets[@]}" "${creds[@]}" "${accounts[@]}" "${secrets[@]:0:3}" "$root/scripts/deploy.sh" "$site"
expect_fail "deploy without ACCOUNTS_MODE" "ACCOUNTS_MODE not set" env "${unset_secrets[@]}" "${creds[@]}" "${secrets[@]}" "$root/scripts/deploy.sh" "$site"
expect_fail "deploy with a bad ACCOUNTS_MODE" "must be off, hidden or on" env "${unset_secrets[@]}" "${creds[@]}" "${secrets[@]}" ACCOUNTS_MODE=true "$root/scripts/deploy.sh" "$site"
# Access gate predicate: a domain-based app or a dashboard "preview_worker" app for this Worker.
gate() { "$root/scripts/deploy.sh" --access-check "$1" "$2" "$3"; }
D='*-trail-braking-trainer.sub.workers.dev'
gate '[{"domain":"*-trail-braking-trainer.sub.workers.dev"}]' "$D" tag1 && ok "access: domain app" || bad "access: domain app"
gate '[{"domain":null,"destinations":[{"type":"preview_worker","worker_id":"tag1"}]}]' "$D" tag1 && ok "access: preview_worker app" || bad "access: preview_worker app"
gate '[{"domain":null,"destinations":[{"type":"preview_worker","worker_id":"other"}]},{"domain":"x.aru.sh/admin"}]' "$D" tag1 && bad "access: other worker accepted" || ok "access: other worker rejected"
gate '[]' "$D" tag1 && bad "access: none accepted" || ok "access: none rejected"

# Deploy, preview, promote and rollback end to end against a stub cf and a stub Cloudflare API (curl
# on PATH). Both append to one ordered log ($seq). STUB_FAIL=<regex> breaks the matching step.
mkdir -p "$tmp/bin"
cat >"$tmp/cf-stub" <<'STUB'
#!/usr/bin/env bash
at=main; [[ $PWD == */relay ]] && at=relay; [[ $PWD == */assets-only ]] && at=tool
line="cf@$at $*"
for ((i = 1; i <= $#; i++)); do
  [[ ${!i} == --secrets-file ]] || continue
  j=$((i + 1)); f=${!j}; line="${line/ $f/ FILE}"
  { echo "$f"; stat -c %a "$f"; jq -c . "$f"; } >"$STUB_DIR/secrets"
done
echo "$line" >>"$STUB_DIR/seq"
[[ -z ${STUB_FAIL:-} || ! $line =~ $STUB_FAIL ]] || { echo "stub: broken on purpose" >&2; exit 1; }
case " $* " in
  *" versions create "*)
    echo "Worker Version ID: 0123abcd-0000-4000-8000-000000000000"
    echo "Version Preview URL: https://0123abcd-trail-braking-trainer.sub.workers.dev"
    echo "Version Preview Alias URL: https://v9-8-7-trail-braking-trainer.sub.workers.dev" ;;
  *" deployments create "*) echo 0123abcd-0000-4000-8000-000000000000 >"$STUB_DIR/live" ;;
  *" migrations list "*) echo "${STUB_PENDING:-[]}" ;;
esac
STUB
cat >"$tmp/bin/curl" <<'STUB'
#!/usr/bin/env bash
url="" method=GET data=""
for ((i = 1; i <= $#; i++)); do
  j=$((i + 1))
  case ${!i} in https://*) url=${!i} ;; -X) method=${!j} ;; --data) data=${!j} ;; esac
done
path=${url#*/accounts/a/}
echo "api $method $path${data:+ $data}" >>"$STUB_DIR/seq"
[[ -z ${STUB_FAIL:-} || ! "api $method $path" =~ $STUB_FAIL ]] || { echo "stub: HTTP 500" >&2; exit 22; }
r() { printf '{"success":true,"result":%s}\n' "$1"; }
m=workers/scripts/trail-braking-trainer
default_scripts='[{"id":"trail-braking-trainer","tag":"tag1"},{"id":"trail-braking-trainer-relay","tag":"tag2"}]'
default_access='[{"domain":"*-trail-braking-trainer.sub.workers.dev"}]'
case "$method $path" in
  "GET workers/subdomain") r '{"subdomain":"sub"}' ;;
  "GET workers/scripts") r "${STUB_SCRIPTS:-$default_scripts}" ;;
  "GET access/apps") r "${STUB_ACCESS:-$default_access}" ;;
  "GET $m/versions/"*) r "{\"metadata\":{\"annotations\":{\"workers/tag\":\"${STUB_TAG:-v9.8.7}\"}}}" ;;
  "POST $m/subdomain") r '{}' ;;
  "GET $m/subdomain") r "{\"enabled\":${STUB_MAIN_PUBLIC:-false},\"previews_enabled\":true}" ;;
  "GET $m-relay/subdomain") r "{\"enabled\":false,\"previews_enabled\":${STUB_RELAY_PUBLIC:-false}}" ;;
  "GET d1/database/"*) r '{"name":"accounts"}' ;;
  "PUT $m/schedules") echo "$data" >"$STUB_DIR/crons"; r '{}' ;;
  "GET $m/deployments") r "{\"deployments\":[{\"versions\":[{\"version_id\":\"${STUB_LIVE:-$(cat "$STUB_DIR/live")}\",\"percentage\":100}]}]}" ;;
  "GET $m/schedules") if [[ -n ${STUB_NO_CRON:-} ]]; then r '{"schedules":[]}'; else r "{\"schedules\":$(cat "$STUB_DIR/crons")}"; fi ;;
  *) echo "unexpected $method $path" >&2; exit 22 ;;
esac
STUB
chmod +x "$tmp/cf-stub" "$tmp/bin/curl"
export STUB_DIR="$tmp/stub"
seq="$STUB_DIR/seq"
VID=0123abcd-0000-4000-8000-000000000000
OLD=99999999-0000-4000-8000-000000000000 # the version production runs before a promote
DB=0a1b2c3d-0000-4000-8000-000000000001
M=workers/scripts/trail-braking-trainer
run() { # [VAR=value...] deploy.sh args... -> out, rc; fresh logs, and a cron already set in production
  local env=(); while [[ ${1:-} == *=* && ${1:-} != --* ]]; do env+=("$1"); shift; done
  rm -rf "$STUB_DIR" && mkdir -p "$STUB_DIR" && echo '[{"cron":"9 9 * * *"}]' >"$STUB_DIR/crons" && echo "$OLD" >"$STUB_DIR/live" && : >"$seq"
  rc=0; out="$(env "${unset_secrets[@]}" "${creds[@]}" "${secrets[@]}" "${accounts[@]}" PATH="$tmp/bin:$PATH" CF_BIN="$tmp/cf-stub" "${env[@]}" "$root/scripts/deploy.sh" "$@" 2>&1)" || rc=$?
}
passes() { ((rc == 0)) && ok "$1" || bad "$1 (rc $rc): $out | $(tr '\n' ';' <"$seq")"; }
steps() { # desc, expected full sequence
  if ((rc == 0)) && [[ "$(cat "$seq")" == "$2" ]]; then ok "$1"; else bad "$1 (rc $rc): $out"; diff <(echo "$2") "$seq" >&2 || true; fi
}
stops() { # desc, message fragment, regex that must NOT appear in the log
  if ((rc != 0)) && [[ $out == *"$2"* ]] && ! grep -qE -- "$3" "$seq"; then ok "$1"; else bad "$1 (rc $rc): $out | $(tr '\n' ';' <"$seq")"; fi
}
ROUTE='workers deployments create|cf@main deploy' # anything that sends production traffic to new code
MSG="--message release v9.8.7"
MIGRATE="cf@tool d1 migrations apply $DB --dir $site/migrations
cf@tool d1 migrations list $DB --dir $site/migrations"
CRON="api PUT $M/schedules [{\"cron\":\"17 3 * * *\"}]
api GET $M/schedules"

# Preview: Access gate, relay present, prebuilt upload with exactly the declared secrets, nothing else.
run --preview "$site"
steps "preview: checks Access and the relay, uploads once, changes nothing in production" "api GET workers/subdomain
api GET workers/scripts
api GET access/apps
cf@main workers versions create --prebuilt --tag v9.8.7 --secrets-file FILE $MSG (preview) --preview-alias v9-8-7"
{ read -r f; read -r fmode; read -r fjson; } <"$STUB_DIR/secrets"
if [[ $fmode == 600 && ! -e $f ]] && jq -e 'keys == ["ACCOUNTS_MODE","FEEDBACK_TO","MAILGUN_API_BASE","MAILGUN_API_KEY","MAILGUN_DOMAIN"]
  and .ACCOUNTS_MODE == "on"' <<<"$fjson" >/dev/null; then ok "preview: 0600 secrets file with every declared value, removed afterwards"; else bad "secrets file: $fmode $fjson"; fi
for l in "version_id=$VID" preview_url=https://0123abcd-trail-braking-trainer.sub.workers.dev alias_url=https://v9-8-7-trail-braking-trainer.sub.workers.dev accounts_mode=on; do
  grep -qx "$l" <<<"$out" && ok "preview: outputs ${l%%=*}" || bad "preview output lacks $l: $out"
done
run STUB_ACCESS='[]' --preview "$site"; stops "preview: refuses without an Access app, before any upload" "no Cloudflare Access application protects" '^cf'
run STUB_SCRIPTS='[{"id":"trail-braking-trainer","tag":"tag1"}]' --preview "$site"
stops "preview: says the relay must be deployed first, before any upload" "trail-braking-trainer-relay is not deployed yet" '^cf'

# Promote: relay, database, cron, then traffic; each step is confirmed before the next.
run --promote "$VID" 9.8.7 "$site"
steps "promote: relay -> migrations -> cron -> traffic, each read back" "api GET $M/versions/$VID
api GET d1/database/$DB
cf@relay deploy --prebuilt --no-provision --tag v9.8.7 $MSG (relay)
api GET $M-relay/subdomain
$MIGRATE
$CRON
api POST $M/subdomain {\"enabled\":false,\"previews_enabled\":true}
api GET $M/subdomain
cf@tool workers deployments create --worker trail-braking-trainer --strategy percentage --versions [{\"version_id\":\"$VID\",\"percentage\":100}]
api GET $M/deployments
api GET $M/schedules"
CHANGES='^cf|PUT|POST'
run STUB_TAG=v1.0.0 --promote "$VID" 9.8.7 "$site"; stops "promote: refuses a version with another tag, changing nothing" "is tagged 'v1.0.0', expected v9.8.7" "$CHANGES"
run --promote "$VID" 9.8.8 "$site"; stops "promote: refuses another release's bundle, changing nothing" "bundle is v9.8.7, expected v9.8.8" "$CHANGES"
run ACCOUNTS_MODE=off --promote "$VID" 9.8.7 "$site"; stops "promote: refuses when the previewed accounts mode is not production's" "previewed with ACCOUNTS_MODE=on" "$CHANGES"
run ACCOUNTS_MODE= --promote "$VID" 9.8.7 "$site"; stops "promote: needs production's ACCOUNTS_MODE" "ACCOUNTS_MODE" "$CHANGES"
run STUB_FAIL='api GET d1' --promote "$VID" 9.8.7 "$site"; stops "promote: stops before any change when the database is unreachable" "D1 Edit" "$CHANGES"
run --promote "$VID" 9.8.7; stops "promote: needs the bundle" "usage" "$CHANGES"
variant() { rm -rf "$tmp/v" && cp -R "$site" "$tmp/v" && edit_cfg "$tmp/v/.cloudflare/output/v1" "$1"; }
variant '.env.DB.id = "00000000-0000-0000-0000-000000000000"'
run --promote "$VID" 9.8.7 "$tmp/v"; stops "promote: refuses the placeholder database, changing nothing" "placeholder" "$CHANGES"
variant 'del(.env.RL_PAIR)'
run --promote "$VID" 9.8.7 "$tmp/v"; stops "promote: refuses a build without a rate limit, changing nothing" "RL_PAIR" "$CHANGES"
variant '.'; rm -rf "$tmp/v/relay"
run --promote "$VID" 9.8.7 "$tmp/v"; stops "promote: refuses a bound relay missing from the bundle" "relay" "$CHANGES"
# Failures between steps: traffic never moves, and the message says what was left behind.
run STUB_FAIL='cf@relay deploy' --promote "$VID" 9.8.7 "$site"; stops "promote: relay deploy fails" "the database is unchanged; the site still runs version $OLD" "$ROUTE|migrations|PUT"
run STUB_RELAY_PUBLIC=true --promote "$VID" 9.8.7 "$site"; stops "promote: relay with a public address" "public address" "$ROUTE|migrations|PUT"
run STUB_FAIL='migrations apply' --promote "$VID" 9.8.7 "$site"; stops "promote: a migration fails" "some database migrations may be applied; the site still runs version $OLD" "$ROUTE|PUT"
run STUB_PENDING='[{"Name":"0001_init.sql"}]' --promote "$VID" 9.8.7 "$site"; stops "promote: migrations still pending after apply" "still pending" "$ROUTE|PUT"
run STUB_NO_CRON=1 --promote "$VID" 9.8.7 "$site"; stops "promote: the cron is missing after it was set" "cron" "$ROUTE"
run STUB_MAIN_PUBLIC=true --promote "$VID" 9.8.7 "$site"; stops "promote: workers.dev still on" "still on" "$ROUTE"
run STUB_FAIL='deployments create' --promote "$VID" 9.8.7 "$site"; stops "promote: routing traffic fails" "the site still runs version $OLD" 'nothing-to-exclude'
run STUB_FAIL='deployments create' STUB_LIVE="$VID" --promote "$VID" 9.8.7 "$site"; passes "promote: cf reports an error but the version is live"
run STUB_LIVE="$OLD" --promote "$VID" 9.8.7 "$site"; stops "promote: cf reports success but the old version is live" "the site still runs version $OLD" 'nothing-to-exclude'
run STUB_FAIL='deployments' --promote "$VID" 9.8.7 "$site"; stops "promote: never guesses which version is live" "could not read which version is live" 'nothing-to-exclude'
run STUB_FAIL='migrations apply' STUB_LIVE="$VID" --promote "$VID" 9.8.7 "$site"; stops "promote: a retry knows the version is already live" "v9.8.7 is already live" "$ROUTE|PUT"

# An unreadable Worker config must never look like "no secrets, no database".
rm -rf "$tmp/v" && cp -R "$site" "$tmp/v" && echo '{' >"$tmp/v/.cloudflare/output/v1/workers/default/worker.config.json"
run "$tmp/v"; stops "deploy: refuses an unreadable Worker config" "unreadable Worker config" '.'
run --preview "$tmp/v"; stops "preview: refuses an unreadable Worker config" "unreadable Worker config" '.'
variant '.env |= with_entries(select(.value.type != "secret"))'
run "$tmp/v"; stops "deploy: refuses a Worker that declares no secrets" "declares no secrets" '.'

# Rollback / redeploy. Same tag with ACCOUNTS_MODE=off is the accounts off switch: same bytes, nothing
# pending in the database, the retention cron stays.
run ACCOUNTS_MODE=off PREVIEWED_ACCOUNTS_MODE= "$site"
steps "redeploy the current tag: migrations (none pending), deploy, cron kept, relay untouched" "$MIGRATE
cf@main deploy --prebuilt --no-provision --tag v9.8.7 --secrets-file FILE $MSG
$CRON"
sed -n 3p "$STUB_DIR/secrets" | jq -e '.ACCOUNTS_MODE == "off"' >/dev/null && ok "turn accounts off: the new mode is uploaded with the same bundle" || bad "off switch: $(cat "$STUB_DIR/secrets")"
run STUB_NO_CRON=1 "$site"; [[ $rc != 0 && $out == *cron* ]] && ok "redeploy: reports a missing cron" || bad "redeploy without cron: $out"
# A v0.2.x bundle: Worker and feedback secrets only. Its cron list is empty, so a leftover cron is cleared.
rm -rf "$tmp/v02" && cp -R "$site" "$tmp/v02" && rm -rf "$tmp/v02/relay" "$tmp/v02/migrations"
edit_cfg "$tmp/v02/.cloudflare/output/v1" 'del(.triggers, .env.DB, .env.RELAY, .env.RL_EMAIL, .env.RL_PAIR, .env.SITE_ORIGIN, .env.ACCOUNTS_MODE)'
run ACCOUNTS_MODE= PREVIEWED_ACCOUNTS_MODE= "$tmp/v02"
steps "rollback to v0.2.x: no accounts settings needed, no migrations, leftover cron cleared" "cf@main deploy --prebuilt --no-provision --tag v9.8.7 --secrets-file FILE $MSG
api PUT $M/schedules []
api GET $M/schedules"
sed -n 3p "$STUB_DIR/secrets" | jq -e 'keys == ["FEEDBACK_TO","MAILGUN_API_BASE","MAILGUN_API_KEY","MAILGUN_DOMAIN"]' >/dev/null && ok "rollback to v0.2.x: uploads only the secrets that bundle declares" || bad "v0.2.x secrets: $(cat "$STUB_DIR/secrets")"
run MAILGUN_API_KEY= "$tmp/legacy"
steps "rollback to v0.1.x: assets-only, no secrets, leftover cron cleared" "cf@tool deploy $(cd "$tmp/legacy" && pwd) --tag v0.1.2 --message release v0.1.2
api PUT $M/schedules []
api GET $M/schedules"
# One-time relay bootstrap (owner-approved): the relay alone, from a verified bundle.
run --relay "$site"
steps "relay: deploys only the relay and confirms it has no public address" "cf@relay deploy --prebuilt --no-provision --tag v9.8.7 $MSG (relay)
api GET $M-relay/subdomain"
run --relay "$tmp/v02"; stops "relay: refuses a bundle without one" "no relay" '.'

# Promote turns the public workers.dev route off (a trigger setting that version uploads and
# deployments never apply) and fails closed unless Cloudflare reports it off with previews on.
sub() { "$root/scripts/deploy.sh" --subdomain-check "$1"; }
sub '{"enabled":false,"previews_enabled":true}' && ok "subdomain: off with previews" || bad "subdomain: off with previews rejected"
sub '{"enabled":true,"previews_enabled":true}' && bad "subdomain: workers.dev on accepted" || ok "subdomain: workers.dev on rejected"
sub '{"enabled":false,"previews_enabled":false}' && bad "subdomain: previews off accepted" || ok "subdomain: previews off rejected"
sub 'null' && bad "subdomain: empty answer accepted" || ok "subdomain: empty answer rejected"

((fails == 0)) && echo "release tests passed" || { echo "$fails release test(s) failed" >&2; exit 1; }
