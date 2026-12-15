// "Race engineer on team radio" phrase bank (voice style Engineer). Plain style uses phrases.ts.
// Outcome lines and alerts carry the same facts as Plain, with key words first for critical
// alerts. Graded rounds lead with one data-derived cue and its number; the full metric breakdown
// stays on screen and in Plain. Copy is flavour only: none of it claims the coaching is validated.
import type { Axis } from '../../input/types';
import { COACH, type Cue, type Stat } from './coach';

export type VoiceStyle = 'engineer' | 'plain';
export type Args = {
  n?: number; attempt?: number; cmd?: string; facts?: string; axis?: Axis; pct?: number;
  /** Pre-formatted numbers ("7", "0.4 seconds") and sentence parts. */
  num?: string; from?: string; to?: string; cue?: string; rest?: string; obs?: string; advice?: string;
};
type V = readonly ((a: Args) => string)[];

const head = (a: Args) => `round ${a.n}${(a.attempt ?? 1) > 1 ? `, attempt ${a.attempt}` : ''}`;
const Head = (a: Args) => 'R' + head(a).slice(1);
const ax = (a: Args) => a.axis ?? 'input';
const pedal = (a: Args) => a.axis !== 'steering';
const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);
const sp = (s?: string) => (s ? ` ${s}` : '');

export const BANK = {
  sessionStart: [(a) => `Radio check. ${a.facts}`, (a) => `Okay. ${a.facts} Settle in.`, (a) => `${a.facts} Here we go.`, (a) => `Right then. ${a.facts}`],
  go: [() => 'Go!', () => 'Go, go!', () => 'Go now!'],
  roundComplete: [(a) => `${Head(a)}, done.`, (a) => `${Head(a)} complete.`, (a) => `That's ${head(a)}.`, (a) => `${Head(a)} in the bag.`],
  roundSkipped: [(a) => `${Head(a)} skipped.`, (a) => `Skipping ${head(a)}.`, (a) => `${Head(a)} skipped, moving on.`],
  roundInvalid: [(a) => `${Head(a)} invalid. Input source lost.`, (a) => `${Head(a)} doesn't count. Input source lost.`, (a) => `${Head(a)} invalid, input source lost.`],
  sessionDone: [() => 'Session complete.', () => "That's the session.", () => 'Chequered flag. Session complete.', () => "And that's the session done."],
  best: [(a) => `Best was round ${a.n}.`, (a) => `Round ${a.n} was the pick.`, (a) => `Pick of the bunch, round ${a.n}.`],
  sourceLost: [() => 'Input source lost.', () => 'Input source lost. Check the device.', () => 'Input source lost. Check the connection.'],
  sourceRestored: [() => 'Input source restored.', () => 'Input source restored. Back with you.', () => 'Input source restored. Carry on.'],
  stopped: [() => 'Session stopped.', () => 'Session stopped. Standing down.', () => "Session stopped. That's it for now."],
  paused: [() => 'Paused.', () => 'Paused. Take your time.', () => 'Paused. Holding here.'],
  resumed: [() => 'Resumed.', () => 'Resumed. Back to it.', () => 'Resumed. Here we go.'],
  rejected: [(a) => `Cannot ${a.cmd} now.`, (a) => `Cannot ${a.cmd} right now.`, (a) => `Cannot ${a.cmd} at this point.`],
  // Engineer round line: lead with the cue (a fragment carrying its one headline number), then a
  // short word for the other channels. The structure varies, not only the opener.
  roundGraded: [
    (a) => `${Head(a)}. ${cap(a.cue!)}.${sp(a.rest)}`,
    (a) => `${Head(a)} done. ${cap(a.cue!)}.${sp(a.rest)}`,
    (a) => `${cap(a.cue!)}. That was ${head(a)}.${sp(a.rest)}`,
    (a) => `That's ${head(a)}. ${cap(a.cue!)}.${sp(a.rest)}`,
    (a) => `${Head(a)}, ${a.cue}.${sp(a.rest)}`,
  ],
  mega: [() => 'mega, right on the trace', () => 'mega lap, that', () => 'spot on, mega'],
  clean: [(a) => `clean, about ${a.num} off on average`, (a) => `nice and clean, within about ${a.num}`, (a) => `clean one, about ${a.num} off the trace`],
  streak: [(a) => `${a.n} clean in a row`, (a) => `${a.n} clean on the bounce`, (a) => `${a.n} clean rounds running`],
  better: [(a) => `better than last round, ${a.from} down to ${a.to}`, (a) => `step up, error down from ${a.from} to ${a.to}`, (a) => `better than last lap, from ${a.from} down to ${a.to}`],
  heavy: [
    (a) => (pedal(a) ? `heavy on the ${ax(a)}, about ${a.num} over the trace` : `steering about ${a.num} over the target`),
    (a) => (pedal(a) ? `a touch heavy on the ${ax(a)}, ${a.num} over` : `steering running ${a.num} over`),
    (a) => `too much ${ax(a)}, about ${a.num} over target`,
  ],
  light: [
    (a) => (pedal(a) ? `a touch light on the ${ax(a)}, about ${a.num} under the trace` : `steering about ${a.num} under the target`),
    (a) => `${ax(a)} coming in about ${a.num} under target`,
    (a) => `bit more ${ax(a)} needed, about ${a.num} under`,
  ],
  late: [(a) => `a beat late on the ${ax(a)}, ${a.num}`, (a) => `late in on the ${ax(a)} by ${a.num}`, (a) => `${ax(a)} came in ${a.num} late`],
  early: [(a) => `a touch early on the ${ax(a)}, ${a.num}`, (a) => `early in on the ${ax(a)} by ${a.num}`, (a) => `${ax(a)} came in ${a.num} early`],
  outside: [(a) => `${ax(a)} in the window only ${a.pct} percent of the time`, (a) => `only ${a.pct} percent inside the window on the ${ax(a)}`, (a) => `${ax(a)} in tolerance ${a.pct} percent of the time`],
  /** No cue fired: the worst channel's error is the headline. */
  headline: [(a) => `${ax(a)} about ${a.num} off the trace`, (a) => `${ax(a)} error about ${a.num}`, (a) => `${ax(a)} averaging ${a.num} off`],
  // Engineer session close.
  goodSession: [() => 'Good session.', () => 'Strong session.', () => 'Tidy session, that.'],
  allClean: [() => 'Clean every round.', () => 'Clean all session.', () => 'Every round clean.'],
  takeaway: [
    (a) => `${cap(a.obs!)}. ${cap(a.advice!)}.`,
    (a) => `${cap(a.obs!)}, so ${a.advice}.`,
    (a) => `Main thing: ${a.obs}. ${cap(a.advice!)}.`,
  ],
  bestAndTakeaway: [
    (a) => `Best was round ${a.n}, and ${a.obs}. ${cap(a.advice!)}.`,
    (a) => `Round ${a.n} was the pick, but ${a.obs}. ${cap(a.advice!)}.`,
    (a) => `Pick of the bunch was round ${a.n}. ${cap(a.obs!)}, so ${a.advice}.`,
  ],
  consistency: [(a) => `Consistent within about ${a.num}.`, (a) => `Round to round, within about ${a.num}.`, (a) => `Spread about ${a.num} between rounds.`],
} satisfies Record<string, V>;
export type BankKey = keyof typeof BANK;

// mulberry32: tiny seeded PRNG, so a fixed seed gives the exact same lines (tests, transcripts).
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Deterministic variant picker: seeded, never repeats the last-used variant of the same event. */
export function createPicker(seed: number) {
  const rand = rng(seed);
  const last = new Map<BankKey, number>();
  return (key: BankKey, a: Args): string => {
    const v: V = BANK[key];
    const prev = last.get(key);
    let i = Math.floor(rand() * (prev === undefined ? v.length : v.length - 1));
    if (prev !== undefined && i >= prev) i++;
    last.set(key, i);
    return v[i]!(a);
  };
}
export type Picker = ReturnType<typeof createPicker>;

/** Factual (Plain) wording of a cue. */
export function plainCue(c: Omit<Cue, 'praise'>): string {
  const A = cap(c.axis ?? 'input');
  switch (c.kind) {
    case 'mega': return `Mean error under ${COACH.megaMaePp} points.`;
    case 'clean': return `Mean error under ${COACH.cleanMaePp} points.`;
    case 'streak': return `${c.n} rounds in a row under ${COACH.cleanMaePp} points mean error.`;
    case 'better': return 'Lower error than last round.';
    case 'heavy': return `${A} above target on average.`;
    case 'light': return `${A} below target on average.`;
    case 'late': return `${A} started late.`;
    case 'early': return `${A} started early.`;
    case 'outside': return `${A} ${c.pct} percent within tolerance.`;
  }
}
/** Rounded for the ear: whole points from 2 up, one decimal below that. */
export const pts = (v: number) => { const a = Math.abs(v); return a >= 2 ? String(Math.round(a)) : String(Number(a.toFixed(1))); };
const unit = (t: string, u: string) => `${t} ${u}${t === '1' ? '' : 's'}`;
export const secs = (v: number) => unit(String(Number(Math.abs(v).toFixed(1))), 'second');

/** Engineer cue fragment with its one backing number, e.g. "heavy on the brake, about 7 over the trace". */
export function cueFragment(c: Omit<Cue, 'praise'>, pick: Picker): string {
  const k = c.kind;
  if (k === 'late' || k === 'early') return pick(k, { axis: c.axis, num: secs(c.value!) });
  if (k === 'heavy' || k === 'light' || k === 'clean') return pick(k, { axis: c.axis, num: pts(c.value!) });
  if (k === 'better') return pick(k, { from: pts(c.from!), to: pts(c.to!) });
  return pick(k, { n: c.n, pct: c.pct, axis: c.axis });
}

const MEGA_WORD = 'spot on', CLEAN_WORD = 'fine';
/**
 * Engineer round line: cue first with its headline number, then one word per other channel
 * ("throttle spot on"). Whole-round praise (mega, clean, streak, better) needs no channel words.
 * Returns null when nothing was measured (the caller falls back to the outcome line).
 */
export function engineerRound(pick: Picker, r: { n: number; attempt: number; cue: Cue | null; stats: Stat[] }): string | null {
  if (!r.stats.length) return null;
  const worst = r.stats.reduce((w, x) => (x.mae > w.mae ? x : w));
  const cue = r.cue ? cueFragment(r.cue, pick) : pick('headline', { axis: worst.axis, num: pts(worst.mae) });
  const focus = r.cue ? r.cue.axis : worst.axis;
  const others = r.cue?.praise ? [] : r.stats.filter((x) => x.axis !== focus);
  const word = (x: Stat) => (x.mae <= COACH.megaMaePp ? MEGA_WORD : x.mae <= COACH.cleanMaePp ? CLEAN_WORD : `about ${pts(x.mae)} off`);
  const rest = others.length ? cap(others.map((x) => `${x.axis} ${word(x)}`).join(', ')) + '.' : '';
  return pick('roundGraded', { n: r.n, attempt: r.attempt, cue, rest });
}

const times = (n: number) => (n === 2 ? 'twice' : `${n} times`);
/** What was seen and what to try, worded only from the measured cue (bias or start delay). */
function takeawayParts(c: Cue, count: number): { obs: string; advice: string } {
  const a = c.axis ?? 'input', st = a === 'steering';
  switch (c.kind) {
    case 'heavy': return { obs: `${st ? 'steering' : `the ${a}`} ran over the target ${times(count)}`, advice: st ? 'aim for a little less steering' : `aim a little lighter on the ${a}` };
    case 'light': return { obs: `${st ? 'steering' : `the ${a}`} ran under the target ${times(count)}`, advice: st ? 'aim for a little more steering' : `aim a little firmer on the ${a}` };
    case 'late': return { obs: `the ${a} came in late ${times(count)}`, advice: `get on the ${a} a touch sooner` };
    default: return { obs: `the ${a} came in early ${times(count)}`, advice: `wait a beat longer before the ${a}` };
  }
}

/** Engineer session close: closing line, best round, one takeaway, consistency, then what is on screen. */
export function engineerSession(pick: Picker, s: { counts?: string; best?: number; cue?: Cue; count?: number; spreadPp?: number; suggestions: number }): string {
  const clean = s.cue?.kind === 'clean';
  const out = [clean ? pick('goodSession', {}) : pick('sessionDone', {}), s.counts];
  if (clean) out.push(s.best !== undefined ? pick('best', { n: s.best }) : '', pick('allClean', {}));
  else if (s.cue) out.push(pick(s.best !== undefined ? 'bestAndTakeaway' : 'takeaway', { n: s.best, ...takeawayParts(s.cue, s.count ?? 2) }));
  else if (s.best !== undefined) out.push(pick('best', { n: s.best }));
  if (s.spreadPp !== undefined) out.push(pick('consistency', { num: unit(pts(s.spreadPp), 'point') }));
  if (s.suggestions) out.push(`${unit(String(s.suggestions), 'suggestion')} on screen.`);
  return out.filter(Boolean).join(' ');
}
