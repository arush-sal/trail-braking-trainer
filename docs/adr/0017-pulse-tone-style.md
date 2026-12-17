# 0017. Pulse is the default tone style; only the primary input beeps

- Status: accepted
- Date: 2026-12-17
- Requirements: R-005, R-011, R-012, R-014

## Context
The owner listened to the tones prototype and approved a "Pulse" style: beeps
whose repetition rate carries the input, in place of continuous tones.

## Decision
- **Two tone styles** (Settings > Sound > Tone style): Pulse (default) and
  Classic continuous (today's sound, unchanged). Saved in `tbt.setup.v1` as an
  optional `tones` key; setups saved before it load as Pulse with the defaults.
- **Mapping.** Timed guided drills (both the Dual and Deviation choices) use
  mapping B: Classic deviation as beeps. That means the same error-to-rate
  formula (`deviationRate`), the higher pitch over the target and the lower
  pitch under it, and a steady tone inside tolerance. While Pulse is the style,
  the Change session sheet says the Guided audio choice is for Classic
  continuous only. The choice still works for Classic continuous. Self-paced drills keep
  the end-state cue, played as beeps. Freeform uses mapping A, where the rate
  follows the input value.
- **Primary only, no overlap (R-011).** Only the primary channel (the newest
  engaged input, `snapshot.primary`) beeps. When another channel becomes
  primary, its beeps start at once:
  - beeps scheduled ahead for the old channel are cancelled;
  - a beep still sounding fades out in 5 ms before the first new beep.

  There is one position bed (primary only) and one steady tone. A
  "Position tone under beeps" switch (Settings > Sound, saved as `tones.bed`)
  turns the bed on. It is off by default (see the amendment below). Alerts keep
  their own bus and may sound over the beeps.
- **Scheduling.** Beeps are placed on the AudioContext clock with a 60 ms
  lookahead, driven by the existing update loop (never setInterval). Latency
  mitigations:
  - the next beep is recomputed from the live rate;
  - big rate jumps bypass smoothing;
  - an over/under flip retriggers at once;
  - entering tolerance cancels the beeps already scheduled and brings up the
    steady tone within 20 ms;
  - at every rate, a beep ends at least 10 ms before the next one starts. When
    the rate speeds up mid-beep (for example a long 1.5 Hz gate), the sounding
    beep fades out in 5 ms.
- **Sounds.** Brake uses Classic gate, steering Wood tick and throttle Engine
  pop. Each channel can pick any palette sound and preview it. A new preview
  replaces the one playing. stop(), silence() and any style or sound change
  cancel it as well. All sounds are
  synthesised (oscillators, filters and a generated noise buffer), so there
  are no fetches, worklets or CSP changes.
- **Level.** The pulse output is trimmed to match the level of Classic
  continuous deviation on the same scene. Offline renders of this engine
  measured -20.1 LUFS for both. A peak limiter now sits before the output, for
  both styles. Ducking, stop() and silence() apply to the pulses: the last two
  cancel future beeps and fade within 15 ms.

## Amendment: position tone off by default (2026-12-17)
Owner request: the "Position tone under beeps" switch (the Pulse bed) defaults
to OFF (R-010, R-014).
- **Default and saved setups.** `DEFAULT_TONES.bed`, `PulseVoice.bed` and
  setupStore's fill-in for a missing `tones.bed` are all `false`. A setup saved
  with `bed: true` is honoured: the user chose it explicitly. A setup with no
  `bed` key loads as off. Trade-off: the old default saved nothing (the bed was
  on), so earlier users also fall back to off. That is intended.
- **What is lost.** Without the bed, direction and level feedback between beeps
  comes from the beeps alone (rate and over/under pitch), plus the steady
  in-tolerance tone. This is the owner's choice; the switch turns the bed back
  on.
- **Loudness re-check.** The Pulse trim was matched with the bed on. Offline
  renders of this engine (OfflineAudioContext in Chromium, mapping B on the
  brake-release scene at +15 pp, default volume, 10 s, ffmpeg ebur128 integrated
  loudness) measured bed on -26.0 LUFS, Classic continuous -25.9 LUFS, and
  **bed off -30.5 LUFS, 4.5 LU quieter**. That exceeds the 3 LU tolerance, so
  with the bed off the beeps are raised by the measured gap (`BED_OFF_GAIN` =
  +4.5 dB, `PulseVoice`). Re-measured: bed off -26.0 LUFS (true peak -20.6
  dBFS), bed on unchanged at -26.0 LUFS. The absolute numbers differ from the
  -20.1 LUFS above (different render setup); the comparison within one setup
  is what counts. Perception remains unverified until a listening test is
  recorded in `docs/validation-log.md`.

## Amendment: silence on target (2026-12-17)
Owner request: "When user hits the target input range the brake beep tone
should stop" (R-005, R-010, R-014). This supersedes the steady in-tolerance
tone of mapping B above.
- **What plays.** In timed guided drills (Dual and Deviation choices) the
  primary channel is **silent** inside tolerance: no beeps and no steady tone.
  Outside tolerance it beeps as before (rate by error, higher pitch over, lower
  under). This applies to whichever channel is primary (brake, steering or
  throttle), not only brake.
- **Edge.** The planner's existing hysteresis decides "inside": it is entered
  at the tolerance and left at 1.25 x tolerance, so jitter at the edge never
  flickers between silence and beeps.
- **Fade.** Entering tolerance cancels every beep scheduled ahead and fades a
  sounding beep out in 5 ms (well within 20 ms). The steady oscillator stays at
  0.
- **Unchanged.** Classic continuous keeps its steady in-tolerance tone.
  Self-paced drills keep the end-state cue, including its steady tone inside
  tolerance. Freeform (mapping A) is unchanged. The position bed, if the user
  turned it on, keeps playing under the silence; by default it is off, so on
  target the session is quiet.
- **Honesty (R-005).** Silence must never stand for lost input. Source loss
  does not depend on the beeps: the core reports SOURCE_LOST, which plays the
  source-lost alert on its own bus (outside the duck), speaks "Input source
  lost" at critical priority, shows the Train alert line and is announced in the
  live region. Overlap and fluctuation alerts also keep their bus. An unusable
  frame (gap/stale) is never sonified, and silence (no frames) becomes SOURCE_LOST
  in the core within `maxFrameGapMs`. Tests: `pulse.test.ts`, `engine.test.ts`
  ("on target ... alerts still play").
- **Trade-off.** On target there is no positive confirmation sound (the steady
  tone was one). With the bed off the user hears silence on target and beeps
  off target. Perception is unverified until a listening test is recorded in
  `docs/validation-log.md`.

## Consequences
- The Dual/Deviation choice no longer changes what Pulse plays. It still
  selects Classic continuous behaviour.
- All constants are PROPOSED. Nothing about how the sounds are perceived is
  verified until a listening test is recorded in docs/validation-log.md.
