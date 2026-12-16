# 0016. A late gamepad poll is not a lost source; frame-gap limit 0.5 s

- Status: accepted
- Date: 2026-12-17
- Requirements: R-003, R-005, R-016, R-018

## Context
The owner heard the countdown cut off and re-run after "Get ready". With a
connected fake gamepad on the dev server the session flapped between lost and
restored. Every flap came after a poll that ran 50-90 ms after the previous one:

- the Gamepad adapter flagged `quality.gap` when the poll interval was over
  50 ms (about three rAF frames). Main-thread long tasks of that length are
  normal (docs/performance.md measures up to 138 ms in a session);
- the session runner treated any gap frame as a lost source in every state.
  In the round-1 lead-in it held the lead-in and said "Input source lost". In
  COUNTDOWN, REST or PAUSED it sent `sourceLost`. Three good frames later it
  restored and started the lead-in or countdown again. The loss and restore
  lines and the re-render then caused more long tasks, so it kept going. In
  ACTIVE the core invalidated the attempt on the same gap frames.

A pedal at rest was not the cause. The adapter sends a frame on every poll
whatever `Gamepad.timestamp` says (unit test with a frozen timestamp for 5 s).

## Decision
- **Frame-gap limit 0.5 s (owner decision).** The core's `MaxFrameGapMs`
  (`session.DefaultConfig` and `engine.DefaultCompletionConfig`) is 500 ms,
  up from a proposed 100 ms. The web app uses the same value
  (`MAX_FRAME_GAP_MS`) for:
  - the adapter's gap threshold;
  - the freshness window: the readout turns n/a and the runner declares loss
    after 500 ms with no frame;
  - so a frame the core still accepts is never shown as stale.
- In the runner, a gap frame never counts as a lost source, in any state. A
  source is lost when no frame arrives within the window, a frame is stale,
  or a required channel is unavailable (unplugged). Gap frames are still never
  sonified. In ACTIVE the core still invalidates the attempt on a gap frame.
- **Countdown speech is time-bound.** A countdown line ("Get ready", a
  number, Go) starts within 250 ms of being said or is dropped. A clip still
  decoding waits up to that deadline and is never handed to speechSynthesis
  late. Go may therefore sound up to 250 ms into ACTIVE, never later. A
  newer countdown line replaces an older one. Pause, stop, source loss or a
  held lead-in (any state change other than into COUNTDOWN or
  COUNTDOWN -> ACTIVE) drops queued and current countdown lines.
  speechSynthesis still takes a countdown line when its clip failed to load
  within the deadline, or the AudioContext is not running (nothing else can
  be heard then).

## Consequences
- Trade-off accepted by the owner:
  - up to 0.5 s of missing input no longer voids an attempt;
  - a hole up to 0.5 s no longer resets a self-paced completion hold;
  - input up to 0.5 s old still shows as live and can count toward scoring.

  Metrics still cover only the samples that arrived.
- Real loss is still caught. Unplugging is immediate: the next poll has the
  channel unavailable. Frames stopping is caught after 500 ms plus one bridge
  step. The e2e test unplugs the fake pad and expects SOURCE_LOST within 1 s.
- Real hardware is not verified by this change (docs/validation-log.md).
