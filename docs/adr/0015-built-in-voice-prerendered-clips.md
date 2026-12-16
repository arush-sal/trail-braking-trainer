# 0015. Built-in voice: pre-rendered Piper (Cori) clips for fixed lines

- Status: accepted
- Date: 2026-12-16
- Requirements: R-005, R-018, R-026, R-027

## Context
All speech went through the browser's speechSynthesis. Quality depends on the
voices installed (Linux Chromium often has only eSpeak), start latency varies,
and a countdown interrupting itself was "barely said". The owner wants the
app's own natural voice. A research spike (round 1: Kokoro, Piper, sherpa-onnx,
KittenTTS; round 2: Piper voices by ear) chose Piper `en_GB-cori-high` with a
per-sentence clean-up that removes an exhaled "sigh" at the end of each
sentence. Male voices were dropped; female only.

## Decision
- **Phase 1: pre-rendered clips for every fixed line.** `FIXED_LINES`
  (`apps/web/src/audio/speech/fixed.ts`) enumerates every line with no run-time
  numbers or names, built from the same phrase functions the app speaks with:
  countdown 1-60 and every Go, pause/resume/stop, source lost/restored (with and
  without each of the 3 axis names), mic states, stop confirmation, audio
  suspended, command rejections and failures per command, the Test voice line,
  and the static Engineer sentences. 146 clips, 1.27 MB. Clause fragments that
  are never spoken on their own (the "mega" praise) wait for Phase 2 stitching.
- **Rendering is dev-only** (`make voice`, `tools/voice/render.py`): a venv from
  `tools/voice/requirements.txt` (exact versions, `--require-hashes`):
  piper-tts 1.9.2, numpy, imageio-ffmpeg (a pinned ffmpeg build). The model is
  downloaded from `rhasspy/piper-voices` at a pinned revision and checked against
  pinned sha256s. Settings: length_scale 1.0, noise_scale 0.667, noise_w 0.8.
  Per sentence: cut 30 ms after the last loud/voiced frame with a 20 ms fade,
  start 5 ms before onset with a 3 ms fade-in; 180 ms between sentences; 70 Hz
  high-pass; one static gain to -16 LUFS capped at -1.5 dBTP. MP3, mono,
  22,050 Hz (the model's rate), 48 kbps, with a LAME tag so browsers drop the
  encoder delay and clips start on time. MP3 because Safari's Opus decoding is
  reliable only from 17.4.
- **Clips are committed; CI never renders and has no Python.** Piper samples
  randomly, so renders differ run to run. `manifest.json` records text, file,
  duration, bytes and sha256 per clip, plus the model id, revision, sha256s and
  every render parameter. `manifest.test.ts` fails when a fixed line has no clip
  with the same text (a phrase changed without `make voice`), when a clip is
  stale, missing, altered or a stray file, when the total exceeds 2 MB, the
  preload set exceeds 192 KB, or a countdown clip is 1 s or longer.
- **Delivery:** clips are imported through `import.meta.glob(..., '?url')`, so
  they are content-hashed files under `/assets/` (immutable cache rule). Vite
  never inlines them (`assetsInlineLimit` excludes `.mp3`), and
  `scripts/check-dist.sh` fails a bundle containing `data:audio/` or missing
  any clip named in the runtime index (`assets/<name>-<hash>.mp3`).
  They are fetched with `fetch()` and decoded with `decodeAudioData`, which
  `connect-src 'self'` already allows: **no CSP or deploy change.** The runtime
  imports only a small text-to-file index (`index.json`), not the manifest.
- **Playback** (`audio/voice/clips.ts`, `audio/speech/announcer.ts`): in the
  Built-in mode, a line whose text exactly matches a clip plays on the session
  AudioContext, straight to the output (not ducked; like speechSynthesis, not
  affected by the session volume or mute). The announcer contract is unchanged:
  one queue, priority and interrupt rules, category toggles, onStart/onEnd
  (ducking, voice-command suppression), the radio blip before summaries.
  Prosody does not apply to clips. An interrupting line replaces a playing clip
  with a 15 ms fade (the countdown never drops a number; each countdown clip is
  under 1 s). Countdown 3/2/1, every Go, every wording (Engineer and Plain) of
  source lost, restored and stopped, and the stop confirmation (about 160 KB)
  are decoded when audio is unlocked and never evicted; other clips load on
  first use (cache of 32). A clip still loading is awaited at most 150 ms
  (countdown), 500 ms (critical) or 1.5 s, then speechSynthesis speaks the
  line. Lines with numbers or names use speechSynthesis as before (en-GB, local
  voices unless network voices are allowed).
- **A clip line is never dropped.** When it cannot play as a clip (audio locked
  or suspended, fetch or decode failed), it falls back to speechSynthesis only
  if that needs no network voice the user has not allowed; otherwise it goes to
  the live region (assertive for critical lines). Without such a fallback voice
  a loading clip is awaited until it loads or fails (safety cap 15 s), and the
  queue waits for it.
- **Voice setting** (Settings, Change speech): **Built-in** (default) /
  **System voice** (speechSynthesis only, today's behaviour with the voice
  picker and network consent) / **Screen reader** (no speech audio; each line is
  added to a visually hidden `aria-live` region, polite, or assertive for
  critical lines). One source per message: while the Train view's stage chip is
  shown, it (and its input-lost alert) already announce the countdown, Go,
  pause/resume/stop and input lost, so those are not repeated. The voice style
  (Engineer/Plain) applies in every mode. Saved
  in `tbt.setup.v1` as `speech.mode` (optional key, so no version bump). A setup
  saved before this loads as Built-in, or as System voice if the user had chosen
  a voice by name.
- **Rejected: in-browser neural TTS.** Kokoro in Chromium WASM ran at a
  real-time factor of about 3 (a 7 s summary took 22-27 s), needs about 92 MB of
  model plus a 20.6 MB runtime (over Cloudflare's 25 MiB per-file limit without
  splitting) and 1.1-1.8 GB of browser memory, and ships an eSpeak NG build
  (GPL-3.0-or-later) in the bundle.

## Licences
- **Piper (piper1-gpl) is GPL-3.0-or-later.** It is a build-time tool only: it
  runs on the developer's machine through `make voice`, is never bundled, never
  shipped and never run in CI. Only its audio output (the MP3 clips) ships.
  Whether a GPL tool's output carries obligations was not reviewed by a lawyer;
  the GPL generally does not cover a program's output unless the output contains
  the program itself, which these audio files do not.
- **The Cori voice is public domain:** the Piper model card for
  `en_GB-cori-high` lists the dataset (LibriVox recordings) as public domain and
  the model as trained from scratch. Recorded in `NOTICE` and in the manifest.
- ffmpeg (imageio-ffmpeg's build) is likewise used only at build time.

## Consequences
- Lines with numbers (round and session summaries, Engineer cues with "about N",
  the exercise intro with drill name and counts, countdown above 60) still use
  speechSynthesis in Built-in mode, so two voices are heard in a session.
  Phase 3 may stitch pre-rendered sentences with their numbers.
- Changing any fixed phrase requires `make voice` (Python 3.12+, network) and
  committing the re-rendered clips.
- Clip naturalness and Safari/iOS/Firefox decoding are unverified on real
  devices (`docs/validation-log.md`).

## Evidence / validation
- Unit: `fixed.test.ts`, `manifest.test.ts`, `clips.test.ts`,
  `announcer.test.ts` (clip vs fallback, countdown replacement without drops,
  preload, ducking, interrupt and priority, Screen reader, System voice),
  `liveRegion.test.ts`, `setupStore.test.ts` and `services.test.ts`
  (persistence, migration), `ControlsPanel.test.tsx`, `summaries.test.ts`.
- e2e: `eyes-free.spec.ts` (countdown and Go delivered as clips with no
  speechSynthesis call for them, Chromium), `csp.spec.ts` (clips fetched from
  `/assets/` and played under the production CSP with no violations).
