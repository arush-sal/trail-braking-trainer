// Every spoken line whose words are fixed (no run-time numbers or names), from the same phrase
// functions the app speaks with. These are pre-rendered as Built-in voice clips (ADR 0015,
// tools/voice). Changing a phrase here without re-rendering (`make voice`) fails manifest.test.ts.
import type { Axis } from '../../input/types';
import { COMMANDS } from '../../controls/dispatcher';
import { commandFailed } from '../../app/recovery';
import { BANK, type Args, type BankKey } from './bank';
import * as say from './phrases';

/** Highest countdown second with a clip (the session form allows up to 60 s; longer drills fall back). */
export const COUNTDOWN_MAX = 60;
/** Engineer variants that take no arguments. Fragments (mega) are rendered for later stitching. */
const ENGINEER_STATIC = ['go', 'sessionDone', 'sourceLost', 'sourceRestored', 'stopped', 'paused', 'resumed', 'mega', 'goodSession', 'allClean'] as const satisfies readonly BankKey[];
const MIC: say.MicState[] = ['idle', 'listening', 'denied', 'unsupported', 'error', 'network'];
const AXES: Axis[] = ['brake', 'steering', 'throttle'];
const axes: (Axis | undefined)[] = [undefined, ...AXES];

/** Every variant of a bank entry, with the same arguments. */
const all = (k: BankKey, a: Args = {}) => (BANK[k] as readonly ((a: Args) => string)[]).map((f) => f(a));

const countdown = Array.from({ length: COUNTDOWN_MAX }, (_, i) => say.countdown(COUNTDOWN_MAX - i));
const lines = [
  ...countdown, say.countdown(0),
  say.paused(), say.resumed(), say.stopped(),
  ...axes.flatMap((a) => [say.sourceLost(a), say.sourceRestored(a)]),
  ...MIC.map(say.micState), say.confirmStop(), say.audioSuspended(), say.speechTest(),
  ...COMMANDS.flatMap((c) => [
    say.commandRejected(c), ...all('rejected', { cmd: c }),
    commandFailed(c, 'no live input source'), ...AXES.map((a) => commandFailed(c, `controls: ${a}: not available`)),
  ]),
  ...ENGINEER_STATIC.flatMap((k) => all(k)),
];
export const FIXED_LINES: readonly string[] = [...new Set(lines)];

/**
 * Fetched and decoded as soon as audio is unlocked and never evicted (kept under 100 KB): the
 * countdown, every Go, the source-loss alert in every wording and the Plain restored/stopped lines,
 * and the stop confirmation. Everything else loads on first use.
 */
export const PRELOAD_LINES: readonly string[] = [
  '3', '2', '1', say.countdown(0), ...all('go'),
  say.sourceLost(), ...all('sourceLost'), say.sourceRestored(), say.stopped(), say.confirmStop(),
];
