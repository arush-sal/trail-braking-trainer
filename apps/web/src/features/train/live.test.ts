import { describe, expect, it } from 'vitest';
import type { SessionEvent, Snapshot } from '../../wasm/sessionBridge';
import { INITIAL_CLOCK, deviation, ledStates, overlapOf, restLeft, stageClock, valuesTable, debriefMetrics } from './live';
import { fixture } from '../results/fixtures';

const snap = (s: Partial<Snapshot>): Snapshot => ({ apiVersion: 1, state: 'ACTIVE', round: 1, rounds: 1, roundsDone: 0, primary: 'brake', tolerance: { brake: 0.08 }, ...s });
const pt = (a: number | null, t: number | null) => ({ t: 1, actual: { brake: a, steering: null, throttle: null }, target: { brake: t, steering: null, throttle: null } });

describe('deviation', () => {
  it('signed pp of the primary channel, in or outside tolerance', () => {
    expect(deviation(snap({}), pt(0.63, 0.6))).toEqual({ pp: 3, inTol: true, axis: 'brake' });
    expect(deviation(snap({}), pt(0.5, 0.6))).toEqual({ pp: -10, inTol: false, axis: 'brake' });
  });
  it('none without a live target: idle, paused, freeform, self-paced, gaps', () => {
    expect(deviation(snap({ state: 'COUNTDOWN' }), pt(0.6, 0.6))).toBeNull();
    expect(deviation(snap({ state: 'PAUSED' }), pt(0.6, 0.6))).toBeNull();
    expect(deviation(snap({}), pt(0.6, null))).toBeNull();
    expect(deviation(snap({}), pt(null, 0.6))).toBeNull();
    expect(deviation(snap({ primary: undefined }), pt(0.6, 0.6))).toBeNull();
    expect(deviation(snap({}), null)).toBeNull();
  });
});

describe('ledStates', () => {
  it('dark without deviation or overlap', () => {
    expect(ledStates(null, false)).toEqual(Array(15).fill(''));
  });
  it('centre band for in tolerance, signed side otherwise', () => {
    const s = ledStates(0, false);
    expect(s.slice(6, 9)).toEqual(['g', 'g', 'g']);
    expect(s.filter(Boolean)).toHaveLength(3);
    const hi = ledStates(15, false);
    expect(hi[13]).toBe('r');
    expect(hi[0]).toBe('');
  });
  it('overlap: steady red on the 3 outer LEDs at each end', () => {
    const s = ledStates(null, true);
    expect([0, 1, 2, 12, 13, 14].map((i) => s[i])).toEqual(Array(6).fill('r'));
    expect(s.filter(Boolean)).toHaveLength(6);
  });
});

describe('overlapOf', () => {
  it('brake and throttle both at or above the threshold', () => {
    expect(overlapOf({ brake: 0.3, steering: null, throttle: 0.2 })).toBe(true);
    expect(overlapOf({ brake: 0.3, steering: null, throttle: 0.01 })).toBe(false);
    expect(overlapOf({ brake: null, steering: null, throttle: 0.5 })).toBe(false);
  });
});

describe('stage clock (countdown seconds, rest remaining)', () => {
  const ch = (from: string, to: string, atMs: number) => ({ kind: 'stateChanged', from, to, atMs }) as SessionEvent;
  it('counts the rest down from its start', () => {
    let c = stageClock(INITIAL_CLOCK, ch('ACTIVE', 'REST', 1000), 5000);
    expect(restLeft(c, 1000)).toBe(5);
    expect(restLeft(c, 2100)).toBe(4);
    c = stageClock(c, ch('REST', 'COUNTDOWN', 6000), 5000);
    expect(restLeft(c, 6000)).toBeNull();
  });
  it('a pause during rest keeps the remaining rest (the core does too)', () => {
    let c = stageClock(INITIAL_CLOCK, ch('ACTIVE', 'REST', 1000), 5000);
    c = stageClock(c, ch('REST', 'PAUSED', 3000), 5000); // 3 s left
    expect(restLeft(c, 9000)).toBe(3); // frozen while paused
    c = stageClock(c, ch('PAUSED', 'REST', 20000), 5000);
    expect(restLeft(c, 20000)).toBe(3);
    expect(restLeft(c, 21500)).toBe(2);
  });
  it('a pause outside rest does not invent a rest; countdown seconds come from the countdown events', () => {
    let c = stageClock(INITIAL_CLOCK, ch('ACTIVE', 'PAUSED', 1000), 5000);
    c = stageClock(c, ch('PAUSED', 'ACTIVE', 2000), 5000);
    expect(restLeft(c, 2000)).toBeNull();
    c = stageClock(c, ch('REST', 'COUNTDOWN', 3000), 5000);
    expect(c.countdown).toBeNull();
    c = stageClock(c, { kind: 'countdown', atMs: 3000, round: 2, remaining: 3 }, 5000);
    expect(c.countdown).toBe(3);
  });
});

describe('valuesTable (Chart details text alternative)', () => {
  const trace = (n: number, dt: number) => {
    const t = Array.from({ length: n }, (_, i) => i * dt);
    return { t, actual: { brake: t.map((x) => (x === 1000 ? null : x / 100000)), steering: t.map(() => null), throttle: t.map(() => null) } };
  };
  it('every 0.5 s for short rounds: target from the curve, you from the trace (n/a for gaps, - after now)', () => {
    const tab = valuesTable(trace(100, 16.7), { x: [0, 1000, 2000], values: { brake: [0.6, 0.6, 0] } }, ['brake'], 2000);
    expect(tab.cols).toEqual([0, 500, 1000, 1500, 2000]);
    expect(tab.rows[0]).toEqual(['B target', '60%', '60%', '60%', '60%', '0%']);
    expect(tab.rows[1]![0]).toBe('B you');
    expect(tab.rows[1]![1]).toBe('0%');
    expect(tab.rows[1]![5]).toBe('-'); // trace ends at 1653 ms
  });
  it('caps a long self-paced round to at most 50 time columns at a round step', () => {
    const tab = valuesTable(trace(60 * 60 * 5, 16.7), null, ['brake'], null); // ~5 min self-paced
    expect(tab.cols.length).toBeLessThanOrEqual(50);
    expect(tab.cols[1]! % 500).toBe(0);
    expect(tab.rows).toHaveLength(1);
    expect(tab.rows[0]!.length).toBe(tab.cols.length + 1);
  });
  it('empty without data', () => {
    expect(valuesTable({ t: [], actual: { brake: [], steering: [], throttle: [] } }, null, ['brake'], null)).toMatchObject({ cols: [], rows: [] });
  });
});

describe('debriefMetrics (rest debrief)', () => {
  it('the finished round: mean error, in tolerance and start delay, for the first channel with results', () => {
    const r = fixture();
    r.rounds[0]!.accuracy.push({ id: 'accuracy.withinTolerance', label: 'In tol', axis: 'brake', value: 0.97, unit: 'fraction', better: 'higher', applicable: true, formulaVersion: 'v1' });
    expect(debriefMetrics(r, 1, ['brake', 'throttle'])).toEqual([
      { label: 'Brake error', value: '4.2', unit: 'pp' },
      { label: 'In tolerance', value: '97', unit: '%' },
      { label: 'Start delay', value: '+120', unit: 'ms' },
    ]);
  });
  it('omits metrics that are not applicable (N/A is never shown as a number)', () => {
    expect(debriefMetrics(fixture(), 2, ['brake'])).toEqual([{ label: 'Brake error', value: '6.1', unit: 'pp' }]);
    expect(debriefMetrics(fixture(), 3, ['brake'])).toEqual([]); // invalid attempt: nothing measured
    expect(debriefMetrics(null, 1, ['brake'])).toEqual([]);
  });
});
