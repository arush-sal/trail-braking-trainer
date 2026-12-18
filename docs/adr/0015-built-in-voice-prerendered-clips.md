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
  piper-tts 1.9.2, numpy, imageio-ffmpeg (a pinned ffmpeg build) and
  faster-whisper 1.2.1. The voice is downloaded from `rhasspy/piper-voices` and
  the ASR model from `Systran/faster-whisper-small.en`, each at a pinned revision
  and checked against pinned sha256s. Settings: length_scale 1.0, noise_scale 0.667, noise_w 0.8.
  Per sentence: cut 30 ms after the last loud/voiced frame with a 20 ms fade,
  start 5 ms before onset with a 3 ms fade-in; 180 ms between sentences; 70 Hz
  high-pass; one static gain to -16 LUFS capped at -1.5 dBTP. MP3, mono,
  22,050 Hz (the model's rate), 64 kbps, with a LAME tag so browsers drop the
  encoder delay and clips start on time. MP3 because Safari's Opus decoding is
  reliable only from 17.4.
- **Every shipped take is checked for intelligibility.** Piper samples randomly
  and some takes are misheard by people (the owner heard one "Go!" as "boho").
  Each line is rendered 8 times (`VOICE_TAKES`); a local Whisper model
  (small.en, int8 on CPU, beam 5, temperature 0, no prompt) transcribes each
  encoded take exactly as it ships. A take passes only when the transcript
  equals the line after normalisation (case, punctuation, apostrophes, numbers
  0-99 as words, "can not" = "cannot", "checkered" = "chequered", and exact
  homophones two/too/to and brake/break, which no listener can tell apart);
  lines of one or two words (countdown, Go)
  also need Whisper's no-speech probability below 0.6 (its own default
  threshold), and countdown takes must be under 900 ms. The passing take closest
  to the median duration ships (typical delivery). With no passing take,
  16 more are tried (`VOICE_RETRY_TAKES`); if none passes the build fails and
  names the line, and nothing is replaced. The manifest records the chosen take,
  the takes tried and passed, and the transcript with its confidence; every take
  goes to `tools/voice/.cache/takes.json`.
- **Pronunciation overrides.** Some failures were real pronunciation problems,
  not ASR weakness: Cori says "lost" as /lˈɒst/, which the owner and the ASR
  both hear as "last" (0 of 24 takes passed for each standalone "... lost."
  line), and "Chequered" as /tʃˈɛkəd/, heard as "check at" or "checked".
  `tools/voice/pronounce.json` maps whole words to Piper phoneme input
  (`[[...]]`, eSpeak IPA) or a respelling, applied to the TTS input only; the
  manifest text, and so the app's match key, stays the original line, and the
  manifest records the TTS input (`tts`). "lost" -> `[[lˈɔːst]]` (about half the
  takes then pass), "Chequered" -> "Checkerred" (moves the stress; owner to
  judge by ear). `manifest.test.ts` checks every clip was rendered with the
  committed overrides. Takes are kept per TTS input, render settings and ASR
  settings (model, revision, hashes, decode options) in
  `tools/voice/.cache/takes/`, so a re-run renders only what is missing; each
  cached take records its own sha256 and is transcribed again if its bytes or
  the ASR settings differ. Model downloads are verified before they replace
  anything.
- **The Go call.** Every take of "Go!" with the exclamation risked sounding like
  "bow" or "boho", including the round-2 take the owner first pinned. Go lines
  are read without it, through whole-line TTS inputs in `pronounce.json`
  (`lines`): "Go" and "Go!" as `[[ɡɡˈəʊ]]` (a doubled /ɡ/ onset; Cori's lone
  "Go" onset was heard as "though" or "bye": "Go." passed 1 of 12 takes, the
  doubled onset 8 of 12), "Go, go!" as "Go, go", "Go now!" as "Go, now.". Go
  lines get 16 takes (`VOICE_GO_TAKES`); for the single word the passing take
  with the highest ASR confidence minus no-speech probability ships, not the
  median-length one.
- **Owner-pinned takes.** `tools/voice/pins.json` maps a line to a committed,
  owner-chosen recording in `tools/voice/pins/` (with its sha256), so re-renders
  never reselect it. A pinned line skips rendering and selection; a `.wav` is
  encoded like every other clip, a `.mp3` (a take from the take store) ships
  byte for byte. The manifest marks it `pinned` with the source sha256 and still
  stores its transcript. Pinned now: the Go calls, picked by the owner by ear
  from the numbered best passing takes: "Go!" and "Go" share one take
  (`pins/go.mp3`), plus "Go, go!" and "Go now!". (Two round-2 takes were pinned
  earlier, then unpinned by the owner in favour of the renders above.)
- **Clips are committed; CI never renders and has no Python.** Piper samples
  randomly, so renders differ run to run. `manifest.json` records text, file,
  duration, bytes and sha256 per clip, plus the model id, revision, sha256s and
  every render parameter. `manifest.test.ts` fails when a fixed line has no clip
  with the same text (a phrase changed without `make voice`), when a non-pinned
  clip's stored transcript does not match its text after the same
  normalisation, when a clip is stale, missing, altered or a stray file, when `pins.json`, the files in `tools/voice/pins/` and the manifest's pinned entries disagree (a changed pin fails), when the total exceeds 2 MB, the
  preload set exceeds 256 KB, or a countdown clip is 900 ms or longer.
- **Delivery:** clips are imported through `import.meta.glob(..., '?url')`, so
  they are content-hashed files under `/assets/` (immutable cache rule). Vite
  never inlines them (`assetsInlineLimit` excludes `.mp3`), and
  `scripts/check-dist.sh` fails a bundle containing `data:audio/` or missing
  a bad clip: for every manifest line it resolves the URL the built app JS
  references for that line's file (literal or through a variable; ambiguous
  references fail), and requires that file to exist with the line's sha256. A
  missing clip, a wrong URL or swapped payloads all fail. Vite emits identical
  clips once ("Go" and "Go!" share a take).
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
- **ASR check, build time only:** faster-whisper (MIT,
  https://github.com/SYSTRAN/faster-whisper/blob/master/LICENSE) on CTranslate2
  (MIT, https://github.com/OpenNMT/CTranslate2/blob/master/LICENSE). Model
  `Systran/faster-whisper-small.en` at revision
  d1d751a5f8271d482d14ca55d9e2deeebbae577f, card licence MIT (front matter
  `license: mit`, re-checked 2026-12-17:
  https://huggingface.co/Systran/faster-whisper-small.en/blob/d1d751a5f8271d482d14ca55d9e2deeebbae577f/README.md);
  a conversion of
  OpenAI Whisper small.en, whose code and weights OpenAI releases under MIT
  (https://github.com/openai/whisper/blob/main/LICENSE). The Hugging Face card of
  `openai/whisper-small.en` says Apache-2.0; both are permissive, and nothing of
  Whisper ships (only its pass/fail verdict and transcript in the manifest).

## Amendment: "Get ready" lead-in (2026-12-17)
Owner request: every round's countdown sounds like `[0.25-0.5 s pause] "Get ready"
[beat] "3" "2" "1" "Go!"`. The core is unchanged and its numbers are never
delayed: `sessionRunner` holds the round-1 core start back by `LEAD_IN_MS`
(375 ms pause + 900 ms Get ready slot + 500 ms beat; state PREPARE, the chip
shows Get ready) and, in later rounds, schedules Get ready to end 500 ms before
REST ends (a short rest starts it at once; one too short for it to end before
"3" leaves it out). Get ready is in the countdown category (the Countdown
toggle governs it), preloaded with the countdown clips, and in Screen reader
mode announced once by the stage chip status. The clip was rendered by
`render.py` (Cori, the same cleanup, Whisper check, 28 takes, 9 passed) on the
one new line and merged into the manifest: a full `make voice` without the take
cache would re-roll every other clip. `manifest.test.ts` checks it fits its slot.

## Amendment: "Get ready ... Set ... Go!" (2026-12-17)
Owner request, superseding the numbers above: the spoken countdown is
`[pause] "Get ready" [beat] "Set" "Go!"`. The numbers are no longer spoken; the
stage chip lights still show 3, 2, 1. Owner report: on Linux Chrome with
Bluetooth headphones Get ready and Go played but 3, 2, 1 were silent; the
Bluetooth keep-alive (ADR 0018) did not help and headless browsers cannot
reproduce it.
- **Set timing.** `sessionRunner` speaks Set on its own timer, never on the
  core's `countdown` events: on every entry into COUNTDOWN (round-1 lead-in,
  end of REST, restored source) it schedules Set at the countdown start +
  `countdownMs - 1000` (`SET_BEFORE_GO_MS`), where the final "1" used to be, so
  1 s before Go. Under 1 s of countdown: Set at the countdown start. Set never
  overlaps Get ready: the announcer starts a countdown line within 250 ms of
  being said or drops it, and the clip fits its 900 ms slot, so Get ready has
  surely ended 1150 ms after it was said. A Set due earlier waits until then if
  that is still at least 200 ms before Go (`SET_MIN_BEFORE_GO_MS`), otherwise
  it is dropped. A 0 s countdown has no Set. Set has one moment per countdown:
  any state change (pause, stop, source loss, skip, out-of-view pause) cancels a
  pending Set, a resume into COUNTDOWN reschedules it from the remaining
  countdown only if it has not fired yet, and only a fresh countdown (a new
  round or a restored source's restart) allows another. (Timing superseded by
  the amendment below; Go has the owner-pinned clips and variants.)
- **Clip.** `set.mp3` was rendered like Get ready: `render.py` on the one line
  (Cori, same cleanup, Whisper small.en check, 16 takes, 10 heard as "set",
  take 6 ships, 494 ms), merged into the manifest and index, and preloaded in
  place of 3, 2, 1. `manifest.test.ts` checks it ends before Go. The 1-60
  number clips stay in the manifest unused (no re-render; drop them when the
  next full `make voice` runs).
- **Countdown toggle and Screen reader.** Set is in the countdown category; in
  Screen reader mode the stage chip status announces the countdown once and
  the announcer does not repeat Set.
- **Delivery diagnostics.** The announcer reports `'dropped'` on its delivery
  tap (`__tbtTest.voicePaths` in the e2e build) for every line that never
  sounded (late past its deadline, `stopCountdown`, `stopNormal`, `cancel`,
  interrupted before it started) and for a clip that failed to load (its
  fallback is then reported too). The Vite dev server also logs
  `console.info('[voice]', text, path)` for every line played or dropped
  (`import.meta.env.DEV`, false in every `vite build` whatever `--mode`, so no
  bundle keeps it; `[voice]` is a check-dist marker). In headless Chromium the old number path dropped no number: every
  3, 2, 1 was delivered as a clip.

## Amendment: Set with the "2" light, Go! with the "1" light (2026-12-17)
Owner request: "Set-Go is at too short of an interval, set should come as 2 is
being displayed, and Go! with 1." Supersedes the Set and Go timing above (R-014,
R-016). For the default 3 s countdown, counted from the entry into COUNTDOWN:
Set at +1 s (the "2" light), Go! at +2 s (the "1" light), nothing at +3 s
(lights out). **"Go!" now comes 1 s before the round starts.** The start delay
the drill sees is still measured from lights out (the core's roundStarted), not
from Go!; the core, the lights and the drill timing are unchanged.
- **Timing.** Both cues run on the runner's own timer, the same mechanism Set
  already used (`GO_BEFORE_START_MS` = 1000, `SET_BEFORE_GO_MS` = 1000). Go is
  at `max(entry, countdownMs - 1000)`, Set 1 s before Go (at the entry if
  later). N = 2: Set at entry, Go +1 s. N = 1 (or any countdown under 2 s, where
  Set would not fit a 200 ms gap): no Set, Go at entry (or +N-1 s). N = 0: no
  Set, and Go on roundStarted since there is no countdown. N >= 4: silent until
  the "2" and "1" lights. A restored source's restart follows the same rule.
- **Guards.** Go has its own once-only flag (`goFired`) beside `setFired`: any
  state change cancels a pending cue, a resume into COUNTDOWN reschedules only
  what has not fired, and only a fresh countdown re-arms them. Set still waits
  for a possibly sounding Get ready (`readyUntil`) and is dropped if that leaves
  less than 200 ms before Go; Go always plays. Go keeps the owner-pinned clip
  variants and the countdown category (the Countdown toggle, and the single
  Screen reader announcement by the stage chip, are unchanged).
- **Chip.** The lights and the chip status are unchanged ("Countdown" while the
  lights run); nothing on screen claims Go happens at lights out.

## Amendment: "Get ready ... Go!", no Set (2026-12-17)
Owner request: "Remove the Set part. Get Ready, and Go is good." Supersedes
every Set rule above (R-014). The spoken countdown is
`[pause] "Get ready" [beat] ... "Go!"`; the "2" light is silent.
- **Go timing unchanged.** Runner-timed at countdown entry + (N - 1) s (the
  "1" light; at entry for N < 1 s), the `goFired`/`goPending` once-only guard,
  the 250 ms roundStarted fallback (`GO_FALLBACK_MAX_LATE_MS`), cancellation on
  any state change and rescheduling on resume are all as before. N = 0: Go on
  roundStarted.
- **Removed.** `setFired`, `readyUntil` (it only kept Set off a still-sounding
  Get ready; Go is at least 1 s after the countdown entry, and Get ready ends a
  beat before it), `SET_BEFORE_GO_MS`, `SET_MIN_BEFORE_GO_MS`,
  `SET_MIN_ON_RESUME_MS`, `phrases.set`, the "Set" fixed line, its preload
  entry, and `set.mp3` with its manifest and index entries. No other clip was
  re-rendered. `manifest.test.ts` (one clip per fixed line, no stray files)
  and check-dist still pass.
- **Evidence.** `sessionRunner.test.ts` (Go-only timelines for N = 0, 1, 2,
  2.5, 3, 5; resume, late transitions, delivery edge cases) and
  `tests/e2e/eyes-free.spec.ts` (exactly "Get ready, Go" each round, all clips,
  Go ~2 s after countdown entry for N = 3, nothing spoken in between).

## Amendment: session brief clips (2026-12-18)
The session brief of every preset drill (ADR 0019) is a fixed line, rendered
with `render.py` for these 18 lines only and merged into the manifest and
index. The ASR check now treats "%" as "percent" and "in to" as "into"
(spelling variants, applied to every line and transcript, mirrored in
`manifest.test.ts`). The total clip budget is raised from 2 MB to 3 MB (now
2.56 MB); briefs load on first use and are never preloaded.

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
