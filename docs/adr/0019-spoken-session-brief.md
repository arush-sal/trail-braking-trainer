# 0019. Spoken session brief before a guided session

- Status: accepted
- Date: 2026-12-18
- Requirements: R-007, R-014, R-026

## Context
Owner request: "In guided session we should give a brief about what is
expected here via audio feedback." Until now a guided session opened with the
exercise facts ("Right then. 40% brake hold. 8 rounds. 5 seconds rest.") and
the round-1 Get ready interrupted that line 375 ms later.

## Decision
- **Text.** `brief(drill)` (`features/train/instruction.ts`) turns the drill's
  own phases into one to three short coaching sentences, for example "Hold the
  brake at 60 percent, then ease off to zero as you steer in to 50 percent,
  then hold the steering." Every number comes from a phase target; nothing is
  invented. A single-phase drill also says its curve ("fast at first, then
  gently"). A single-hold self-paced drill says "Reach 40 percent brake and
  hold it."; other self-paced drills end with "Take it at your own pace."
  A named phase is said by its name. Engineer and Plain styles use the same text.
- **Order and timing.** Facts line (unchanged), then the brief (announcer
  category `brief`), then Get ready. Round 1's lead-in waits until the
  announcer goes quiet, then Get ready starts `BRIEF_GAP_MS` (500 ms) later and
  the core start moves back with it. `BRIEF_MAX_MS` (20 s) caps the wait if the
  end is never reported. When the brief does not sound (switched off, sound
  off, Screen reader mode, freeform), the usual lead-in runs.
- **Cancellation.** The brief is part of the lead-in: pause, stop, source loss
  and leaving the view drop it with the countdown lines (`stopCountdown`), and
  a resumed or restored lead-in does not repeat it. Later rounds never repeat
  it. More > **Repeat brief** speaks it again while paused (including a held
  round-1 lead-in) or between rounds.
- **Voice.** The brief of every preset is a fixed line (`BRIEF_LINES` in
  `fixed.ts`), pre-rendered as a Cori clip with `tools/voice/render.py` (only
  these 18 lines, ASR-checked, merged into the manifest and index). A custom
  or edited drill whose brief has no clip uses the system voice. The ASR
  normalisation now treats "%" as "percent" and "in to" as "into" (spelling
  variants that sound the same); the clip budget is raised from 2 MB to 3 MB
  (2.56 MB now; clips still load on first use, none is preloaded).
- **Setting.** "Session brief" joins the spoken-feedback switches (Settings >
  Speech), on by default and saved in `tbt.setup.v1`; setups saved before it
  load with it on. Screen reader mode sends it to the live region.

## Consequences
- Round 1 starts a few seconds later in a guided session (facts plus brief).
- A wording change to `brief()` needs the preset clips re-rendered
  (`manifest.test.ts` fails otherwise).
- How the brief sounds to users is unverified until a listening test is
  recorded in `docs/validation-log.md`.

## Evidence / validation
- Unit: `instruction.test.ts` (brief texts, every preset uses only its own
  targets), `fixed.test.ts` and `manifest.test.ts` (one clip per preset brief,
  same text), `announcer.test.ts` (category, toggle, dropped with the
  countdown), `sessionRunner.test.ts` (lead-in waits for the brief, cap,
  switched off, Screen reader, pause/stop/loss/out of view, no repeat, Repeat
  brief), `TrainView.test.tsx` (menu item), `setupStore.test.ts` (migration).
- e2e: `eyes-free.spec.ts` (facts, brief, Get ready, Go in order; the brief
  plays as a clip).
