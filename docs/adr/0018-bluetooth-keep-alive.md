# 0018. Keep the audio output awake during a session (Bluetooth sink suspend)

- Status: accepted
- Date: 2026-12-17
- Requirements: R-005, R-016

## Context
On Linux Chrome with Bluetooth headphones the owner hears "Get ready" but the
countdown numbers ("3", "2", "1", 0.4-0.5 s clips) are silent or cut off.
Headless tests show every clip starting on time, so the clips are scheduled
correctly; the sound is lost after it leaves the page.

The likely cause is the output going to sleep during silence:
- Chrome stops or pauses its audio output stream when the graph renders only
  silence for a while;
- PipeWire/PulseAudio suspend an idle sink, and a Bluetooth A2DP sink takes
  roughly 0.3-1 s to wake up again.

The first few hundred ms of the next sound are swallowed while the sink wakes.
The lead-in and countdown have no guidance tones, so the output is silent right
before each number, and a short clip can disappear completely.

## Decision
- **Keep-alive signal** (`apps/web/src/audio/keepAlive.ts`): a 20 Hz sine at
  -80 dBFS (gain 1e-4). It is one oscillator and one gain node on the session
  AudioContext, connected straight to the destination. It bypasses the
  master, duck and alert bus, so volume, mute and ducking do not touch it.
  It is never digital zero, so silence detection does not treat it as
  silence. It uses plain nodes only: no worklet and no CSP change. It is not
  an alert or speech in the test hooks.
- **Rule:** it runs when all three hold:
  - the setting is on;
  - the AudioContext is `running`;
  - either a session is alive (core state not IDLE, COMPLETE or ABORTED), or
    there was an unlock or Test tone in the last 10 s.

  It follows every bridge step. PREPARE arrives on the first 60 Hz step after
  Start, well inside the 375 ms lead-in pause, so the pause also gives the
  sink time to wake. Pauses, including the out-of-view pause, keep it
  running. An unlock gesture (Enable sound, Test tone) starts it at once, so
  the first sound after unlocking has a chance.
- **Setting:** Settings > Sound > More options "Keep Bluetooth audio awake",
  default on. It is stored in the device setup as the optional `keepAwake`
  key, written only when off, so older setups load unchanged. Forget turns it
  back on.

## Consequences
- The output device stays active for the whole session. This uses a little
  more power on battery devices, and the OS treats the tab as playing audio.
  CPU cost is one oscillator.
- At -80 dBFS and 20 Hz the signal is far below hearing on any normal playback
  chain. A user with an unusual chain can turn it off.
- A sink that was already asleep before Start, or before the first Test tone,
  can still swallow the very first sound.
- UNVERIFIED on real Bluetooth hardware (docs/validation-log.md). If the
  owner still hears dropped numbers, the next steps are a longer lead-in
  pause, or keeping the signal running from unlock until the page is hidden.
