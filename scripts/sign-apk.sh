#!/usr/bin/env bash
# Usage: scripts/sign-apk.sh UNSIGNED.apk SBOM.json VERSION OUT_DIR   (ADR 0022; tested by test-sign-apk.sh)
# Signs the companion's release APK and leaves the three release files in OUT_DIR, or nothing at all:
#   trail-braking-trainer_VERSION_android.{apk,spdx.json} and checksums_android.txt
# Key, from the environment: ANDROID_KEYSTORE_BASE64 (PKCS12, alias tbt) and ANDROID_KEYSTORE_PASSWORD.
# The certificate must be the committed one (CERT_FILE): Android accepts an update only from the same key.
# Needs ANDROID_HOME (build-tools) and a JDK.
set -euo pipefail

usage="usage: sign-apk.sh UNSIGNED.apk SBOM.json VERSION OUT_DIR"
apk="${1:?$usage}" sbom="${2:?$usage}" version="${3:?$usage}" out="${4:?$usage}"
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cert_file="${CERT_FILE:-$root/apps/companion/android/release-cert.sha256}"
name="trail-braking-trainer_${version}_android"
die() { echo "sign-apk: $*" >&2; exit 1; }

want="$(tr -d ':[:space:]' 2>/dev/null <"$cert_file" | tr A-F a-f)" || true
[[ $want =~ ^[0-9a-f]{64}$ ]] || die "no certificate fingerprint in $cert_file"
[ -n "${ANDROID_KEYSTORE_BASE64:-}" ] || die "ANDROID_KEYSTORE_BASE64 is not set"
[ -n "${ANDROID_KEYSTORE_PASSWORD:-}" ] || die "ANDROID_KEYSTORE_PASSWORD is not set"
[ -s "$sbom" ] || die "no SBOM at $sbom"
# shellcheck disable=SC2012 # version directories only
tools="$(ls -d "${ANDROID_HOME:?}"/build-tools/* | grep -E '/[0-9.]+$' | sort -V | tail -1)"

# What is inside, before the key touches it.
badging="$("$tools/aapt2" dump badging "$apk")" || die "unreadable APK $apk"
field() { sed -n "s/^package:.* $1='\([^']*\)'.*/\1/p" <<<"$badging"; }
[[ "$(field name)" == sh.aru.trailbrakingtrainer ]] || die "the app id is '$(field name)'"
[[ "$(field versionName)" == "$version" ]] || die "versionName is '$(field versionName)', not '$version'"
! grep -q '^application-debuggable' <<<"$badging" || die "$apk is debuggable"

umask 077
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
base64 -d <<<"$ANDROID_KEYSTORE_BASE64" >"$tmp/key.p12" 2>/dev/null || die "ANDROID_KEYSTORE_BASE64 is not base64"
unset ANDROID_KEYSTORE_BASE64
# v2 is what Android 8 (minSdk 26) reads; v1 is only for older ones.
"$tools/apksigner" sign --ks "$tmp/key.p12" --ks-type PKCS12 --ks-key-alias tbt --ks-pass env:ANDROID_KEYSTORE_PASSWORD \
  --v1-signing-enabled false --v2-signing-enabled true --v3-signing-enabled true --v4-signing-enabled false \
  --out "$tmp/$name.apk" "$apk" || die "signing failed"
rm -f "$tmp/key.p12"

"$tools/zipalign" -c -P 16 4 "$tmp/$name.apk" >/dev/null || die "the APK is not aligned"
report="$("$tools/apksigner" verify --verbose --print-certs --min-sdk-version 26 "$tmp/$name.apk")" || die "the signature does not verify"
grep -qE '^Verified using v2 scheme.*: true$' <<<"$report" || die "no v2 signature"
have="$(grep -oE 'certificate SHA-256 digest: [0-9a-f]{64}' <<<"$report" | sort -u | sed 's/.* //')"
[[ $have == "$want" ]] || die "the certificate $have is not the committed one ($want)"

mkdir -p "$out"
cp "$sbom" "$tmp/$name.spdx.json"
(cd "$tmp" && sha256sum "$name.apk" "$name.spdx.json" >checksums_android.txt)
install -m 644 "$tmp/$name.apk" "$tmp/$name.spdx.json" "$tmp/checksums_android.txt" "$out/"
echo "signed $out/$name.apk with certificate $have"
