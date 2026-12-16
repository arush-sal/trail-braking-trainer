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
# Every Built-in voice clip resolves, through the URL the built app JS references for its file
# ("./cori/<file>": URL, literal or via a variable), to a file in the bundle whose sha256 is that
# line's manifest entry: catches a missing clip, a wrong URL and swapped payloads. Vite emits
# identical clips once ("Go" and "Go!" share a take). Fails closed when a URL is ambiguous.
# VOICE_MANIFEST overrides the manifest (scripts/test-release.sh uses a synthetic one).
manifest="${VOICE_MANIFEST:-$root/apps/web/src/audio/voice/cori/manifest.json}"
if ! errors="$(node - "$manifest" "$dist" <<'JS'
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const [manifestPath, dist] = process.argv.slice(2);
const clips = JSON.parse(fs.readFileSync(manifestPath, 'utf8')).clips;
const assets = path.join(dist, 'assets');
const js = fs.readdirSync(assets).filter((f) => f.endsWith('.js')).map((f) => fs.readFileSync(path.join(assets, f), 'utf8')).join('\n');
const URL_RE = String.raw`(\/assets\/[\w-]+\.mp3)`;
const refs = new Map(); // file -> literal URL or variable name
for (const m of js.matchAll(new RegExp(String.raw`"\.\/cori\/([\w-]+\.mp3)"\s*:\s*(?:([\x60"'])${URL_RE}\2|([\w$]+))`, 'g'))) refs.set(m[1], m[3] ? { url: m[3] } : { id: m[4] });
const resolve = (id) => {
  const esc = id.replace(/\$/g, '\\$');
  const urls = new Set([...js.matchAll(new RegExp(String.raw`(?<![\w$.])${esc}\s*=\s*([\x60"'])${URL_RE}\1`, 'g'))].map((m) => m[2]));
  return urls.size === 1 ? { url: [...urls][0] } : { error: urls.size ? `ambiguous URL (${id} = ${[...urls].join(', ')})` : `no URL for ${id}` };
};
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const errors = [];
for (const c of clips) {
  const who = `${c.file} (${c.text})`;
  const ref = refs.get(c.file);
  if (!ref) { errors.push(`${who}: not referenced by the app JS`); continue; }
  const r = ref.url ? ref : resolve(ref.id);
  if (r.error) { errors.push(`${who}: ${r.error}`); continue; }
  const f = path.join(dist, r.url);
  if (!fs.existsSync(f)) errors.push(`${who}: ${r.url} is not in the bundle`);
  else if (sha(f) !== c.sha256) errors.push(`${who}: ${r.url} has the wrong content`);
}
console.log(errors.join('\n'));
JS
)"; then
  echo "voice clip check could not run" >&2
  exit 1
fi
if [ -n "$errors" ]; then
  echo "bundle $dist has bad voice clips:" >&2
  echo "$errors" >&2
  exit 1
fi
