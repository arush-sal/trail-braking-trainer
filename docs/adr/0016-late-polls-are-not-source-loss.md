# 0016. A late gamepad poll is not a lost source

- Status: accepted
- Date: 2026-12-17
- Requirements: R-003, R-005, R-016, R-018

## Context
The owner heard the countdown cut off and re-run after "Get ready". With a
connected fake gamepad on the dev server the session flapped between lost and
restored. Every flap came after a poll that ran 50-90 ms after the previous one:

- the Gamepad adapter flagged `quality.gap` when the poll interval was over
  50 ms (about three rAF frames). That is tighter than the core's own frame-gap
  limit (`MaxFrameGapMs`, 100 ms). Main-thread long tasks of that length are
  normal (docs/performance.md measures up to 138 ms);
- the session runner treated any gap frame as a lost source in every state.
  In the round-1 lead-in it held the lead-in and said "Input source lost". In
  COUNTDOWN, REST or PAUSED it sent `sourceLost`. Three good frames later it
  restored and started the lead-in or countdown again. The loss and restore
  lines and the re-render then caused more long tasks, so it kept going.

A pedal at rest was not the cause. The adapter sends a frame on every poll
whatever `Gamepad.timestamp` says (unit test with a frozen timestamp for 5 s).

## Decision
- The adapter's default gap threshold is the core's `MaxFrameGapMs` (100 ms).
- In the runner, a gap frame never counts as a lost source, in any state. A
  source is lost when no frame arrives for 250 ms, a frame is stale, or a
  required channel is unavailable (unplugged). Gap frames are still never
  sonified. In ACTIVE the core still invalidates the attempt on a gap frame.
  That is the documented per-attempt data-quality policy.
- Built-in voice: a countdown line ("Get ready", numbers, Go) whose clip is
  still decoding now waits up to one beat (1 s) instead of 150 ms. A clip played
  late beats a robotic one, and the next number interrupts a stale one.
  speechSynthesis only takes a countdown line when the clip failed to load, the
  wait passed a full beat, or the AudioContext is not running. In the last case
  nothing else can be heard.

## Consequences
- Jank under 100 ms no longer touches a session. A stall of 100 ms or more in
  ACTIVE still invalidates that attempt, as the core's silence rule would
  anyway. Changing that limit would be a separate product decision.
- Unplugging or frames stopping is still detected within the 250 ms stale
  window (unit tests; e2e unplugs the fake pad and expects SOURCE_LOST within
  1 s).
- Real hardware is not verified by this change (docs/validation-log.md).
