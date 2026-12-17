// Data-driven spoken coaching: at most ONE cue per round, derived only from that round's measured
// metrics (and earlier rounds of the same session for "better" and streaks). N/A metrics never
// produce a cue. Pure: wording lives in bank.ts.
import type { Axis } from '../../input/types';
import type { Metric, RoundResult, SessionResults } from '../../wasm/sessionBridge';

/**
 * PROPOSED, unvalidated thresholds (like the drill presets): starting points to tune from real
 * sessions, not coaching standards. Units follow the core metrics: pp = percentage points of full
 * travel, s = seconds, fraction = 0..1.
 */
export const COACH = {
  /** Every axis's mean absolute error at or below this: "mega". */
  megaMaePp: 2,
  /** Worst axis's mean absolute error at or below this: "clean" (also what a streak counts). */
  cleanMaePp: 5,
  /** |bias| at or above this, and at least biasShare of the axis's error, gives a heavy/light cue. */
  biasPp: 3,
  biasShare: 0.5,
  /** |start delay| at or above this gives a late/early cue. */
  startS: 0.25,
  /** Worst-axis error drop vs the previous completed round, absolute and relative, for "better". */
  improvePp: 1,
  improveRel: 0.15,
  /** In-tolerance fraction below this gives an "outside" cue. */
  lowWithin: 0.5,
  /** Clean completed rounds in a row needed for a streak cue. */
  streakMin: 3,
} as const;

export type CueKind = 'mega' | 'clean' | 'streak' | 'better' | 'heavy' | 'light' | 'late' | 'early' | 'outside';
/** value is the measured number backing the cue (bias pp, start delay s, clean-round error pp); from/to back "better". */
export type Cue = { kind: CueKind; praise: boolean; axis?: Axis; n?: number; pct?: number; value?: number; from?: number; to?: number };

const AXES: Axis[] = ['brake', 'steering', 'throttle'];
export type Stat = { axis: Axis; mae: number; bias?: number; within?: number; start?: number };

const val = (list: Metric[], ids: string[], a: Axis) => {
  const m = list.find((x) => x.axis === a && ids.includes(x.id));
  return m && m.applicable && m.value != null ? m.value : undefined;
};
const completed = (r: RoundResult) => r.outcome.startsWith('completed');
function stats(r: RoundResult): Stat[] {
  const out: Stat[] = [];
  for (const axis of AXES) {
    const mae = val(r.accuracy, ['accuracy.mae', 'accuracy.shapeMae'], axis);
    if (mae === undefined) continue;
    out.push({
      axis, mae,
      bias: val(r.accuracy, ['accuracy.bias', 'accuracy.shapeBias'], axis),
      within: val(r.accuracy, ['accuracy.withinTolerance', 'accuracy.shapeWithinTolerance'], axis),
      start: val(r.timing, ['timing.startDelay'], axis),
    });
  }
  return out;
}
const worst = (s: Stat[]) => s.reduce((w, x) => (x.mae > w.mae ? x : w));
const isClean = (s: Stat[]) => s.length > 0 && worst(s).mae <= COACH.cleanMaePp;

/** Latest attempt per round, in session order. */
function latestRounds(res: SessionResults): RoundResult[] {
  const by = new Map<number, RoundResult>();
  for (const r of res.rounds) by.set(r.round, r);
  return [...by.values()];
}

/** Bias or timing correction for a graded round, ignoring praise. */
function correction(s: Stat[]): Cue | null {
  // Pedals only: steering is a provisional signed scale (ADR 0003) whose direction is not
  // validated, so a steering bias is never turned into "over/under" or "left/right" advice.
  const pedals = s.filter((x) => x.axis !== 'steering');
  const w = pedals.length ? worst(pedals) : null;
  if (w && w.bias !== undefined && Math.abs(w.bias) >= COACH.biasPp && Math.abs(w.bias) >= COACH.biasShare * w.mae)
    return { kind: w.bias > 0 ? 'heavy' : 'light', axis: w.axis, praise: false, value: w.bias };
  const t = s.filter((x) => x.start !== undefined).sort((a, b) => Math.abs(b.start!) - Math.abs(a.start!))[0];
  if (t && Math.abs(t.start!) >= COACH.startS) return { kind: t.start! > 0 ? 'late' : 'early', axis: t.axis, praise: false, value: t.start };
  return null;
}

/** Per-axis measured stats of a round's latest attempt; empty unless it completed with accuracy data. */
export function roundStats(res: SessionResults, round: number): Stat[] {
  const r = latestRounds(res).find((x) => x.round === round);
  return r && completed(r) ? stats(r) : [];
}

export function roundCue(res: SessionResults, round: number): Cue | null {
  const rounds = latestRounds(res);
  const i = rounds.findIndex((r) => r.round === round);
  const r = rounds[i];
  if (!r || !completed(r)) return null;
  const s = stats(r);
  if (!s.length) return null;
  if (isClean(s)) {
    let streak = 0;
    for (let j = i; j >= 0; j--) {
      const p = rounds[j]!;
      if (p.outcome === 'invalidSourceLost' || p.outcome === 'retried') continue; // a redo of the same round follows
      if (!completed(p) || !isClean(stats(p))) break;
      streak++;
    }
    if (streak >= COACH.streakMin) return { kind: 'streak', n: streak, praise: true };
    return s.every((x) => x.mae <= COACH.megaMaePp) ? { kind: 'mega', praise: true } : { kind: 'clean', praise: true, value: worst(s).mae };
  }
  const c = correction(s);
  if (c) return c;
  const prev = rounds.slice(0, i).reverse().find((p) => completed(p) && stats(p).length);
  if (prev) {
    const before = worst(stats(prev)).mae, now = worst(s).mae;
    if (before - now >= COACH.improvePp && (before - now) / before >= COACH.improveRel) return { kind: 'better', praise: true, from: before, to: now };
  }
  const low = s.filter((x) => x.within !== undefined && x.within < COACH.lowWithin).sort((a, b) => a.within! - b.within!)[0];
  if (low) return { kind: 'outside', axis: low.axis, pct: Math.round(low.within! * 100), praise: false };
  return null;
}

/** Session close: best completed round (lowest worst-axis error) and one takeaway, when the data supports it. */
/** count = rounds the takeaway cue was seen in. */
export function sessionTakeaway(res: SessionResults): { best?: number; cue?: Cue; count?: number } {
  const graded = latestRounds(res).filter(completed).map((r) => ({ r, s: stats(r) })).filter((x) => x.s.length);
  if (graded.length < 2) return {};
  const best = graded.reduce((b, x) => (worst(x.s).mae < worst(b.s).mae ? x : b)).r.round;
  // "Clean every round" only when no round went ungraded (skipped, invalid, aborted, unmeasured).
  if (graded.length === latestRounds(res).length && graded.every((x) => isClean(x.s))) return { best, count: graded.length, cue: { kind: 'clean', praise: true } };
  const counts = new Map<string, { cue: Cue; n: number }>();
  for (const { s } of graded) {
    const c = isClean(s) ? null : correction(s);
    if (!c) continue;
    const k = `${c.kind}:${c.axis}`;
    counts.set(k, { cue: counts.get(k)?.cue ?? c, n: (counts.get(k)?.n ?? 0) + 1 });
  }
  const top = [...counts.values()].reduce<{ cue: Cue; n: number } | null>((t, x) => (!t || x.n > t.n ? x : t), null);
  return top && top.n >= 2 ? { best, count: top.n, cue: top.cue } : { best };
}
