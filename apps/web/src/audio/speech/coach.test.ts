import { describe, expect, it } from 'vitest';
import { COACH, roundCue, roundStats, sessionTakeaway } from './coach';
import type { Axis } from '../../input/types';
import type { Metric, Outcome, RoundResult, SessionResults } from '../../wasm/sessionBridge';

const met = (id: string, axis: Axis | undefined, value: number | null, applicable = true): Metric => ({
  id, label: id, axis, value, unit: 'pp', better: 'lower', applicable, formulaVersion: 'v1',
});
type Ax = { mae?: number | null; bias?: number; within?: number; start?: number | null };
const round = (n: number, axes: Partial<Record<Axis, Ax>>, o: { outcome?: Outcome; attempt?: number; selfPaced?: boolean } = {}): RoundResult => {
  const acc: Metric[] = [];
  const tim: Metric[] = [];
  const sp = o.selfPaced ?? false;
  for (const [a, v] of Object.entries(axes) as [Axis, Ax][]) {
    if (v.mae !== undefined) acc.push(met(sp ? 'accuracy.shapeMae' : 'accuracy.mae', a, v.mae, v.mae !== null));
    if (v.bias !== undefined) acc.push(met(sp ? 'accuracy.shapeBias' : 'accuracy.bias', a, v.bias));
    if (v.within !== undefined) acc.push(met(sp ? 'accuracy.shapeWithinTolerance' : 'accuracy.withinTolerance', a, v.within));
    if (v.start !== undefined) tim.push(met('timing.startDelay', a, v.start, v.start !== null));
  }
  return { round: n, attempt: o.attempt ?? 1, outcome: o.outcome ?? 'completedTimed', selfPaced: sp, durationMs: 1000, phases: [], display: {}, accuracy: acc, smoothness: [], timing: tim };
};
const res = (rounds: RoundResult[], mode: SessionResults['mode'] = 'guided'): SessionResults => ({ apiVersion: 1, mode, rounds, consistency: [], recommendations: [] });

describe('coach thresholds', () => {
  it('are defined in one place', () => {
    expect(COACH).toMatchObject({ megaMaePp: 2, cleanMaePp: 5, biasPp: 3, startS: 0.25, improvePp: 1, lowWithin: 0.5, streakMin: 3 });
  });
});

describe('roundCue', () => {
  it('very low error on every axis -> mega; low -> clean', () => {
    expect(roundCue(res([round(1, { brake: { mae: 1.5 }, throttle: { mae: 1 } })]), 1)).toEqual({ kind: 'mega', praise: true });
    expect(roundCue(res([round(1, { brake: { mae: 4 }, throttle: { mae: 1 } })]), 1)).toEqual({ kind: 'clean', praise: true, value: 4 });
  });

  it('positive bias -> heavy, negative -> light, on the worst axis', () => {
    expect(roundCue(res([round(1, { brake: { mae: 9, bias: 7 }, throttle: { mae: 2, bias: -2 } })]), 1)).toEqual({ kind: 'heavy', axis: 'brake', praise: false, value: 7 });
    expect(roundCue(res([round(1, { brake: { mae: 9, bias: -6 } })]), 1)).toEqual({ kind: 'light', axis: 'brake', praise: false, value: -6 });
  });

  it('steering bias never gives a heavy/light cue (provisional signed scale, ADR 0003), either sign', () => {
    for (const bias of [7, -7]) {
      expect(roundCue(res([round(1, { steering: { mae: 9, bias } })]), 1)).toBeNull();
      // the pedal bias still counts when steering is the worst channel
      expect(roundCue(res([round(1, { steering: { mae: 12, bias }, brake: { mae: 8, bias: 6 } })]), 1)).toEqual({ kind: 'heavy', axis: 'brake', praise: false, value: 6 });
    }
  });

  it('bias that is small or does not dominate the error says nothing about bias', () => {
    expect(roundCue(res([round(1, { brake: { mae: 9, bias: 2 } })]), 1)).toBeNull();
    expect(roundCue(res([round(1, { brake: { mae: 12, bias: 4 } })]), 1)).toBeNull(); // 4 < 0.5 x 12
  });

  it('start delay -> late / early', () => {
    expect(roundCue(res([round(1, { brake: { mae: 8, bias: 0.5, start: 0.4 } })]), 1)).toEqual({ kind: 'late', axis: 'brake', praise: false, value: 0.4 });
    expect(roundCue(res([round(1, { brake: { mae: 8, start: -0.3 } })]), 1)).toEqual({ kind: 'early', axis: 'brake', praise: false, value: -0.3 });
    expect(roundCue(res([round(1, { brake: { mae: 8, start: 0.1 } })]), 1)).toBeNull();
  });

  it('improvement over the previous completed round -> better', () => {
    const r = res([round(1, { brake: { mae: 10 } }), round(2, { brake: { mae: 0 } }, { outcome: 'skipped' }), round(3, { brake: { mae: 7 } })]);
    expect(roundCue(r, 3)).toEqual({ kind: 'better', praise: true, from: 10, to: 7 });
    expect(roundCue(res([round(1, { brake: { mae: 10 } }), round(2, { brake: { mae: 9.5 } })]), 2)).toBeNull();
  });

  it('low in-tolerance fraction -> outside, with the measured percentage', () => {
    expect(roundCue(res([round(1, { brake: { mae: 8, within: 0.32 } })]), 1)).toEqual({ kind: 'outside', axis: 'brake', pct: 32, praise: false });
  });

  it('N/A metrics stay silent: freeform, self-paced timing, not-applicable accuracy, non-completed rounds', () => {
    expect(roundCue(res([round(1, {})], 'freeform'), 1)).toBeNull();
    expect(roundCue(res([round(1, { brake: { mae: null, start: null } })]), 1)).toBeNull();
    // self-paced: shape metrics are used, start delay N/A never produces a timing cue
    expect(roundCue(res([round(1, { brake: { mae: 8, start: null } }, { selfPaced: true })]), 1)).toBeNull();
    expect(roundCue(res([round(1, { brake: { mae: 1 } }, { selfPaced: true })]), 1)).toEqual({ kind: 'mega', praise: true });
    expect(roundCue(res([round(1, { brake: { mae: 1 } }, { outcome: 'skipped' })]), 1)).toBeNull();
    expect(roundCue(res([round(1, { brake: { mae: 1 } }, { outcome: 'invalidSourceLost' })]), 1)).toBeNull();
    expect(roundCue(res([]), 1)).toBeNull();
  });

  it('uses the latest attempt of a round', () => {
    const r = res([round(1, {}, { outcome: 'invalidSourceLost' }), round(1, { brake: { mae: 1 } }, { attempt: 2 })]);
    expect(roundCue(r, 1)).toEqual({ kind: 'mega', praise: true });
  });

  it('streaks: three clean completed rounds in a row; invalid attempts do not break it, skips and poor rounds do', () => {
    const clean = (n: number, extra: Partial<Parameters<typeof round>[2]> = {}) => round(n, { brake: { mae: 3 } }, extra);
    expect(roundCue(res([clean(1), clean(2)]), 2)).toEqual({ kind: 'clean', praise: true, value: 3 });
    expect(roundCue(res([clean(1), clean(2), clean(3)]), 3)).toEqual({ kind: 'streak', n: 3, praise: true });
    expect(roundCue(res([clean(1), clean(2), round(3, {}, { outcome: 'invalidSourceLost' }), clean(3, { attempt: 2 }), clean(4)]), 4)).toEqual({ kind: 'streak', n: 4, praise: true });
    expect(roundCue(res([clean(1), round(2, {}, { outcome: 'skipped' }), clean(3), clean(4)]), 4)).toEqual({ kind: 'clean', praise: true, value: 3 });
    expect(roundCue(res([clean(1), round(2, { brake: { mae: 9 } }), clean(3), clean(4)]), 4)).toEqual({ kind: 'clean', praise: true, value: 3 });
  });
});

describe('sessionTakeaway', () => {
  it('names the best round and the most frequent correction', () => {
    const r = res([
      round(1, { brake: { mae: 9, bias: 6 } }),
      round(2, { brake: { mae: 4 } }),
      round(3, { brake: { mae: 8, bias: 5 } }),
      round(4, { brake: { mae: 7, start: 0.5 } }),
    ]);
    expect(sessionTakeaway(r)).toEqual({ best: 2, count: 2, cue: { kind: 'heavy', axis: 'brake', praise: false, value: 6 } });
  });

  it('all clean -> clean takeaway; one completed round -> no best; no data -> nothing', () => {
    expect(sessionTakeaway(res([round(1, { brake: { mae: 3 } }), round(2, { brake: { mae: 1 } })]))).toEqual({ best: 2, count: 2, cue: { kind: 'clean', praise: true } });
    expect(sessionTakeaway(res([round(1, { brake: { mae: 9, bias: 6 } })]))).toEqual({});
    expect(sessionTakeaway(res([round(1, {}), round(2, {})], 'freeform'))).toEqual({});
  });

  it('the all-clean takeaway needs every round graded: a skipped or invalid round blocks it', () => {
    expect(sessionTakeaway(res([round(1, { brake: { mae: 3 } }), round(2, { brake: { mae: 1 } }), round(3, {}, { outcome: 'skipped' })]))).toEqual({ best: 2 });
    expect(sessionTakeaway(res([round(1, { brake: { mae: 3 } }), round(2, { brake: { mae: 1 } }), round(3, {}, { outcome: 'invalidSourceLost' })]))).toEqual({ best: 2 });
    // an invalid attempt that was retried and graded does not block it
    expect(sessionTakeaway(res([round(1, { brake: { mae: 3 } }), round(2, {}, { outcome: 'invalidSourceLost' }), round(2, { brake: { mae: 1 } }, { attempt: 2 })]))).toEqual({ best: 2, count: 2, cue: { kind: 'clean', praise: true } });
  });

  it('a correction seen only once is not a takeaway', () => {
    expect(sessionTakeaway(res([round(1, { brake: { mae: 9, bias: 6 } }), round(2, { brake: { mae: 8, start: 0.5 } })]))).toEqual({ best: 2 });
  });
});

describe('roundStats', () => {
  it('per-axis mean error of the latest completed attempt; empty when not graded', () => {
    expect(roundStats(res([round(1, { brake: { mae: 9 }, throttle: { mae: 1 } })]), 1).map((x) => [x.axis, x.mae])).toEqual([['brake', 9], ['throttle', 1]]);
    expect(roundStats(res([round(1, { brake: { mae: 9 } }, { outcome: 'skipped' })]), 1)).toEqual([]);
    expect(roundStats(res([]), 1)).toEqual([]);
  });
});
