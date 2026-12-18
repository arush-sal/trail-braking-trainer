// Every spoken line whose words are fixed (no run-time numbers or names), from the same phrase
// functions the app speaks with. These are pre-rendered as Built-in voice clips (ADR 0015,
// tools/voice). Changing a phrase here without re-rendering (`make voice`) fails manifest.test.ts.
import type { Axis } from '../../input/types';
import { COMMANDS } from '../../controls/dispatcher';
import { commandFailed } from '../../app/recovery';
import { BANK, type Args, type BankKey } from './bank';
import * as say from './phrases';
import { PRESETS } from '../../features/drills/presets';
import { brief } from '../../features/train/instruction';

/** Highest countdown second with a clip (the session form allows up to 60 s; longer drills fall back). */
export const COUNTDOWN_MAX = 60;
/** The session brief of every preset drill (custom or edited drills use the system voice). The only fixed lines with digits besides the countdown. */
export const BRIEF_LINES: readonly string[] = [...new Set(PRESETS.map((p) => brief(p.def)).filter((t): t is string => t !== null))];
/** Engineer variants that take no arguments. Clause fragments never spoken alone (mega) wait for Phase 2 stitching. */
const ENGINEER_STATIC = ['go', 'sessionDone', 'sourceLost', 'sourceRestored', 'stopped', 'paused', 'resumed', 'goodSession', 'allClean'] as const satisfies readonly BankKey[];
const MIC: say.MicState[] = ['idle', 'listening', 'denied', 'unsupported', 'error', 'network'];
const AXES: Axis[] = ['brake', 'steering', 'throttle'];
const axes: (Axis | undefined)[] = [undefined, ...AXES];

/** Every variant of a bank entry, with the same arguments. */
const all = (k: BankKey, a: Args = {}) => (BANK[k] as readonly ((a: Args) => string)[]).map((f) => f(a));

const countdown = Array.from({ length: COUNTDOWN_MAX }, (_, i) => say.countdown(COUNTDOWN_MAX - i));
const lines = [
  say.getReady(), ...countdown, say.countdown(0),
  say.paused(), say.resumed(), say.stopped(),
  ...axes.flatMap((a) => [say.sourceLost(a), say.sourceRestored(a)]),
  ...MIC.map(say.micState), say.confirmStop(), say.audioSuspended(), say.speechTest(),
  ...COMMANDS.flatMap((c) => [
    say.commandRejected(c), ...all('rejected', { cmd: c }),
    commandFailed(c, 'no live input source'), ...AXES.map((a) => commandFailed(c, `controls: ${a}: not available`)),
  ]),
  ...ENGINEER_STATIC.flatMap((k) => all(k)),
  ...BRIEF_LINES,
];
export const FIXED_LINES: readonly string[] = [...new Set(lines)];

/**
 * Fetched and decoded as soon as audio is unlocked and never evicted: Get ready, every Go,
 * every wording (Engineer and Plain) of source lost, restored and stopped, and the stop
 * confirmation (about 140 KB). Everything else loads on first use.
 */
export const PRELOAD_LINES: readonly string[] = [
  say.getReady(), say.countdown(0), ...all('go'),
  say.sourceLost(), ...all('sourceLost'), say.sourceRestored(), ...all('sourceRestored'), say.stopped(), ...all('stopped'),
  say.confirmStop(),
];

/**
 * Lines the Train view already announces to screen readers in its own regions (StageChip status:
 * stage changes and countdown; TrainView alert: input lost). Screen reader mode does not repeat
 * them while that view is shown. The countdown category (Get ready and Go) is matched by category.
 */
export const STAGE_ANNOUNCED: ReadonlySet<string> = new Set([
  ...axes.flatMap((a) => [say.sourceLost(a)]), ...all('sourceLost'),
  say.paused(), ...all('paused'), say.resumed(), ...all('resumed'), say.stopped(), ...all('stopped'),
]);
