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
{"name":"trail-braking-trainer","compatibilityDate":"2026-11-01","assets":{"notFoundHandling":"none","runWorkerFirst":["/api/*"]},"workersDev":false,"previewUrls":true,"env":{"ASSETS":{"type":"assets"},"APP_VERSION":{"type":"text","value":"9.8.7"}},"manifest":{"type":"partial","mainModule":"index.js","modules":{}}}
JSON
echo 'export default { fetch: () => new Response("api") };' >"$w/bundle/index.js"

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
     ".cloudflare/output/v1/workers/default/worker.config.json"])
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
unset_secrets=(-u MAILGUN_API_KEY -u MAILGUN_DOMAIN -u MAILGUN_API_BASE -u FEEDBACK_TO)
expect_fail "preview without a Worker secret" "MAILGUN_API_KEY not set" env "${unset_secrets[@]}" "${creds[@]}" "${secrets[@]:1}" "$root/scripts/deploy.sh" --preview "$site"
expect_fail "deploy without a Worker secret" "FEEDBACK_TO not set" env "${unset_secrets[@]}" "${creds[@]}" "${secrets[@]:0:3}" "$root/scripts/deploy.sh" "$site"
cat >"$tmp/cf-stub" <<'STUB'
#!/usr/bin/env bash
# Records cwd and args; checks the secrets file while it exists.
{ echo "cwd=$PWD"; printf 'arg=%s\n' "$@"; } >"$CF_STUB_LOG"
for ((i = 1; i <= $#; i++)); do
  if [[ ${!i} == --secrets-file ]]; then j=$((i + 1)); f=${!j}; echo "file=$f" >>"$CF_STUB_LOG"
    echo "mode=$(stat -c %a "$f")" >>"$CF_STUB_LOG"; jq -c 'keys' "$f" >>"$CF_STUB_LOG"; fi
done
if [[ " $* " == *" versions create "* ]]; then
  echo "Worker Version ID: 0123abcd-0000-4000-8000-000000000000"
  echo "Version Preview URL: https://0123abcd-trail-braking-trainer.sub.workers.dev"
  echo "Version Preview Alias URL: https://v9-8-7-trail-braking-trainer.sub.workers.dev"
fi
STUB
chmod +x "$tmp/cf-stub"
log="$tmp/cf-stub.log"
if env "${creds[@]}" "${secrets[@]}" CF_BIN="$tmp/cf-stub" CF_STUB_LOG="$log" "$root/scripts/deploy.sh" "$site" >/dev/null 2>&1 &&
  grep -qx "cwd=$site" "$log" && grep -qx 'arg=--prebuilt' "$log" && grep -qx 'arg=--no-provision' "$log" &&
  grep -qx 'arg=v9.8.7' "$log" && grep -qx 'mode=600' "$log" &&
  grep -qx '\["FEEDBACK_TO","MAILGUN_API_BASE","MAILGUN_API_KEY","MAILGUN_DOMAIN"\]' "$log" &&
  f="$(sed -n 's/^file=//p' "$log")" && [[ -n $f && ! -e $f ]]; then
  ok "deploy: prebuilt from the bundle root with a 0600 secrets file, removed afterwards"
else
  bad "deploy secrets handling: $(cat "$log" 2>/dev/null)"
fi
if env "${unset_secrets[@]}" "${creds[@]}" CF_BIN="$tmp/cf-stub" CF_STUB_LOG="$log" "$root/scripts/deploy.sh" "$tmp/legacy" >/dev/null 2>&1 &&
  grep -qx "arg=$(cd "$tmp/legacy" && pwd)" "$log" && ! grep -q 'secrets-file\|prebuilt' "$log" && grep -q '^cwd=.*/deploy/assets-only$' "$log"; then
  ok "deploy: assets-only bundle needs no secrets and uses deploy/assets-only"
else
  bad "assets-only deploy: $(cat "$log" 2>/dev/null)"
fi

# Access gate predicate: a domain-based app or a dashboard "preview_worker" app for this Worker.
gate() { "$root/scripts/deploy.sh" --access-check "$1" "$2" "$3"; }
D='*-trail-braking-trainer.sub.workers.dev'
gate '[{"domain":"*-trail-braking-trainer.sub.workers.dev"}]' "$D" tag1 && ok "access: domain app" || bad "access: domain app"
gate '[{"domain":null,"destinations":[{"type":"preview_worker","worker_id":"tag1"}]}]' "$D" tag1 && ok "access: preview_worker app" || bad "access: preview_worker app"
gate '[{"domain":null,"destinations":[{"type":"preview_worker","worker_id":"other"}]},{"domain":"x.aru.sh/admin"}]' "$D" tag1 && bad "access: other worker accepted" || ok "access: other worker rejected"
gate '[]' "$D" tag1 && bad "access: none accepted" || ok "access: none rejected"

# Preview and promote end to end against stub cf and stub Cloudflare API (curl on PATH).
mkdir -p "$tmp/bin"
cat >"$tmp/bin/curl" <<'STUB'
#!/usr/bin/env bash
url="" method=GET
for ((i = 1; i <= $#; i++)); do
  case ${!i} in https://*) url=${!i} ;; -X) j=$((i + 1)); method=${!j} ;; esac
done
echo "$method ${url#*/accounts/a/}" >>"$CURL_STUB_LOG"
r() { printf '{"success":true,"result":%s}\n' "$1"; }
access=${CURL_STUB_ACCESS:-'[{"domain":"*-trail-braking-trainer.sub.workers.dev"}]'}
subdomain=${CURL_STUB_SUBDOMAIN:-'{"enabled":false,"previews_enabled":true}'}
case "$method $url" in
  "GET "*/workers/subdomain) r '{"subdomain":"sub"}' ;;
  "GET "*/workers/scripts) r '[{"id":"trail-braking-trainer","tag":"tag1"}]' ;;
  "GET "*/access/apps) r "$access" ;;
  "GET "*/workers/scripts/trail-braking-trainer/versions/*) r "{\"metadata\":{\"annotations\":{\"workers/tag\":\"${CURL_STUB_TAG:-v9.8.7}\"}}}" ;;
  "POST "*/workers/scripts/trail-braking-trainer/subdomain) r '{"enabled":false,"previews_enabled":true}' ;;
  "GET "*/workers/scripts/trail-braking-trainer/subdomain) r "$subdomain" ;;
  *) echo "unexpected $method $url" >&2; exit 22 ;;
esac
STUB
chmod +x "$tmp/bin/curl"
clog="$tmp/curl.log"
stubbed() { rm -f "$log" "$clog"; env "${creds[@]}" "${secrets[@]}" PATH="$tmp/bin:$PATH" CF_BIN="$tmp/cf-stub" CF_STUB_LOG="$log" CURL_STUB_LOG="$clog" "$@"; }
VID=0123abcd-0000-4000-8000-000000000000
if out=$(stubbed "$root/scripts/deploy.sh" --preview "$site" 2>&1) &&
  grep -qx "version_id=$VID" <<<"$out" && grep -qx 'preview_url=https://0123abcd-trail-braking-trainer.sub.workers.dev' <<<"$out" &&
  grep -qx 'alias_url=https://v9-8-7-trail-braking-trainer.sub.workers.dev' <<<"$out" &&
  grep -qx "cwd=$site" "$log" && grep -qx 'arg=versions' "$log" && grep -qx 'arg=--prebuilt' "$log" &&
  grep -qx 'arg=--preview-alias' "$log" && grep -qx 'arg=v9-8-7' "$log" && grep -qx 'mode=600' "$log" &&
  grep -qx 'GET access/apps' "$clog" && f="$(sed -n 's/^file=//p' "$log")" && [[ -n $f && ! -e $f ]]; then
  ok "preview: Access gate checked, prebuilt version uploaded with secrets, ids and URLs parsed"
else
  bad "preview end to end: $out $(cat "$log" "$clog" 2>/dev/null)"
fi
if ! out=$(CURL_STUB_ACCESS='[]' stubbed "$root/scripts/deploy.sh" --preview "$site" 2>&1) &&
  grep -q "no Cloudflare Access application protects" <<<"$out" && [[ ! -e $log ]]; then
  ok "preview: refuses without an Access app, before any upload"
else
  bad "preview without Access: $out"
fi
if out=$(stubbed "$root/scripts/deploy.sh" --promote "$VID" 9.8.7 2>&1) &&
  [[ "$(cat "$clog")" == "GET workers/scripts/trail-braking-trainer/versions/$VID"$'\n'"POST workers/scripts/trail-braking-trainer/subdomain"$'\n'"GET workers/scripts/trail-braking-trainer/subdomain" ]] &&
  grep -qx 'arg=deployments' "$log" && grep -Fqx "arg=[{\"version_id\":\"$VID\",\"percentage\":100}]" "$log"; then
  ok "promote: checks the tag, turns workers.dev off and verifies, then routes 100% to the version"
else
  bad "promote end to end: $out $(cat "$log" "$clog" 2>/dev/null)"
fi
if ! out=$(CURL_STUB_SUBDOMAIN='{"enabled":true,"previews_enabled":true}' stubbed "$root/scripts/deploy.sh" --promote "$VID" 9.8.7 2>&1) &&
  grep -q "still on" <<<"$out" && [[ ! -e $log ]]; then
  ok "promote: refuses while workers.dev is still on, before routing traffic"
else
  bad "promote with workers.dev on: $out"
fi
if ! out=$(CURL_STUB_TAG=v1.0.0 stubbed "$root/scripts/deploy.sh" --promote "$VID" 9.8.7 2>&1) &&
  grep -q "is tagged 'v1.0.0', expected v9.8.7" <<<"$out" && [[ ! -e $log ]] && ! grep -q POST "$clog"; then
  ok "promote: refuses a version with another tag, changing nothing"
else
  bad "promote with wrong tag: $out"
fi

# Promote turns the public workers.dev route off (a trigger setting that version uploads and
# deployments never apply) and fails closed unless Cloudflare reports it off with previews on.
sub() { "$root/scripts/deploy.sh" --subdomain-check "$1"; }
sub '{"enabled":false,"previews_enabled":true}' && ok "subdomain: off with previews" || bad "subdomain: off with previews rejected"
sub '{"enabled":true,"previews_enabled":true}' && bad "subdomain: workers.dev on accepted" || ok "subdomain: workers.dev on rejected"
sub '{"enabled":false,"previews_enabled":false}' && bad "subdomain: previews off accepted" || ok "subdomain: previews off rejected"
sub 'null' && bad "subdomain: empty answer accepted" || ok "subdomain: empty answer rejected"

((fails == 0)) && echo "release tests passed" || { echo "$fails release test(s) failed" >&2; exit 1; }
