#!/usr/bin/env bash
# Usage: scripts/test-sign-apk.sh UNSIGNED.apk DEBUG.apk   (run: make android)
# Signs the real release APK with throwaway keys and checks every way sign-apk.sh must refuse (ADR 0022).
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
apk="${1:?usage: test-sign-apk.sh UNSIGNED.apk DEBUG.apk}" debug="${2:?usage: test-sign-apk.sh UNSIGNED.apk DEBUG.apk}"
V="$(jq -r .version "$root/apps/companion/package.json")"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
fails=0
ok() { echo "ok   $*"; }
bad() { echo "FAIL $*" >&2; fails=$((fails + 1)); }

export ANDROID_KEYSTORE_PASSWORD='throw away "$1" pass'
key() { # file, alias -> certificate SHA-256 as keytool prints it
  keytool -genkeypair -keystore "$1" -storetype PKCS12 -alias "$2" -storepass:env ANDROID_KEYSTORE_PASSWORD \
    -keyalg EC -groupname secp256r1 -validity 30 -dname "CN=throwaway" 2>/dev/null
  keytool -list -v -keystore "$1" -alias "$2" -storepass:env ANDROID_KEYSTORE_PASSWORD 2>/dev/null | sed -n 's/^.*SHA256: //p'
}
key "$tmp/good.p12" tbt >"$tmp/cert"
key "$tmp/other.p12" tbt >/dev/null
key "$tmp/alias.p12" elsewhere >"$tmp/alias-cert"
echo '{"spdxVersion": "SPDX-2.3"}' >"$tmp/sbom.json"
export CERT_FILE="$tmp/cert"
ANDROID_KEYSTORE_BASE64="$(base64 -w0 "$tmp/good.p12")"
export ANDROID_KEYSTORE_BASE64
OUT=""
sign() { "$root/scripts/sign-apk.sh" "${1:-$apk}" "${SBOM:-$tmp/sbom.json}" "${2:-$V}" "$OUT"; }
refuses() { # desc, expected stderr fragment, cmd...
  local desc=$1 frag=$2 out; shift 2
  OUT="$(mktemp -d "$tmp/case.XXXXXX")"
  if out="$("$@" 2>&1)"; then bad "$desc: succeeded"; return; fi
  [[ $out == *"$frag"* ]] || { bad "$desc: missing '$frag' in: $out"; return; }
  if [ -n "$(ls -A "$OUT")" ]; then bad "$desc: left files behind: $(ls "$OUT")"; return; fi
  ok "$desc"
}

name="trail-braking-trainer_${V}_android"
OUT="$tmp/out"
if sign >"$tmp/log" 2>&1; then
  ok "signs the release APK"
  [[ "$(ls "$OUT" | xargs)" == "checksums_android.txt $name.apk $name.spdx.json" ]] && ok "release files" || bad "release files: $(ls "$OUT" | xargs)"
  verify() { "$root/scripts/verify-release.sh" --local --android "$V" "$1"; }
  verify "$OUT" >"$tmp/vlog" 2>&1 && ok "verify-release.sh accepts them" || bad "verify-release.sh: $(cat "$tmp/vlog")"
  rejected() { if verify "$2" >/dev/null 2>&1; then bad "verify-release.sh accepts $1"; else ok "verify-release.sh rejects $1"; fi; }
  cp -r "$OUT" "$tmp/changed"; echo x >>"$tmp/changed/$name.apk"; rejected "a changed APK" "$tmp/changed"
  cp -r "$OUT" "$tmp/sparse"; sed -i '/[.]apk$/d' "$tmp/sparse/checksums_android.txt"; rejected "checksums without the APK" "$tmp/sparse"
  mkdir "$tmp/partial"; cp "$OUT/$name.apk" "$OUT/checksums_android.txt" "$tmp/partial/"; rejected "a missing SBOM" "$tmp/partial"
else
  bad "signs the release APK: $(cat "$tmp/log")"
fi
grep -qF "$ANDROID_KEYSTORE_PASSWORD" "$tmp/log" && bad "the password is in the output" || ok "the password is not in the output"

ANDROID_KEYSTORE_BASE64="" refuses "no keystore" "ANDROID_KEYSTORE_BASE64 is not set" sign
ANDROID_KEYSTORE_PASSWORD="" refuses "no password" "ANDROID_KEYSTORE_PASSWORD is not set" sign
ANDROID_KEYSTORE_PASSWORD=wrong refuses "wrong password" "signing failed" sign
ANDROID_KEYSTORE_BASE64='not base64!' refuses "damaged keystore" "ANDROID_KEYSTORE_BASE64 is not base64" sign
ANDROID_KEYSTORE_BASE64="$(base64 -w0 "$tmp/other.p12")" refuses "another key" "is not the committed one" sign
ANDROID_KEYSTORE_BASE64="$(base64 -w0 "$tmp/alias.p12")" CERT_FILE="$tmp/alias-cert" refuses "another alias" "signing failed" sign
echo "to be added" >"$tmp/none"
CERT_FILE="$tmp/none" refuses "no fingerprint committed" "no certificate fingerprint" sign
CERT_FILE="$tmp/missing" refuses "no fingerprint file" "no certificate fingerprint" sign
refuses "another version" "versionName is '$V', not '9.8.7'" sign "$apk" 9.8.7
refuses "a debug build" "debuggable" sign "$debug"
SBOM="$tmp/missing" refuses "no SBOM" "no SBOM at" sign
# shellcheck disable=SC2012 # version directories only
aapt2="$(ls -d "$ANDROID_HOME"/build-tools/* | grep -E '/[0-9.]+$' | sort -V | tail -1)/aapt2"
# shellcheck disable=SC2012
jar="$(ls "$ANDROID_HOME"/platforms/android-*/android.jar | sort -V | tail -1)"
cat >"$tmp/AndroidManifest.xml" <<XML
<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="com.example.other"
  android:versionCode="1" android:versionName="$V"><application /></manifest>
XML
"$aapt2" link -I "$jar" --manifest "$tmp/AndroidManifest.xml" -o "$tmp/other.apk"
refuses "another app" "the app id is 'com.example.other'" sign "$tmp/other.apk"

((fails == 0)) || { echo "$fails failed" >&2; exit 1; }
echo "all passed"
