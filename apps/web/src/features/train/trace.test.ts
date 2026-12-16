import { describe, expect, it } from 'vitest';
import type { InputFrame, Measurement } from '../../input/types';
import type { Snapshot } from '../../wasm/sessionBridge';
import { createTrace } from './trace';

const m = (v: number | null): Measurement => (v === null ? { available: false, rawValue: null, rawUnit: 'none', normalized: null } : { available: true, rawValue: v, rawUnit: 'normalized', normalized: v });
const frame = (b: number | null, s: number | null = null, t: number | null = 0, gap = false): InputFrame => ({
  schemaVersion: 1, source: 'gamepad', sourceId: 'x', sequence: 0, receivedMonoMs: 0,
  brake: m(b), steering: m(s), throttle: m(t), quality: { gap, stale: false, calibrated: false },
});
const snap = (state: Snapshot['state'], elapsedMs?: number, target?: Partial<Record<'brake' | 'steering' | 'throttle', number>>, round = 1): Snapshot => ({
  apiVersion: 1, state, round, rounds: 3, roundsDone: round - 1, elapsedMs, ...(target ? { target: { phase: 0, values: target, terminal: null, done: false } } : {}),
});

describe('trace buffer', () => {
  it('records ACTIVE samples at the core elapsed time with the snapshot target', () => {
    const tr = createTrace();
    tr.step(snap('COUNTDOWN'), frame(0.1));
    tr.step(snap('ACTIVE', 0, { brake: 0.6 }), frame(0.55));
    tr.step(snap('ACTIVE', 16, { brake: 0.6 }), frame(0.58));
    expect(tr.t).toEqual([0, 16]);
    expect(tr.actual.brake).toEqual([0.55, 0.58]);
    expect(tr.target.brake).toEqual([0.6, 0.6]);
    expect(tr.last()).toMatchObject({ t: 16, actual: { brake: 0.58 }, target: { brake: 0.6 } });
  });

  it('ignores a repeated time (no duplicate points)', () => {
    const tr = createTrace();
    tr.step(snap('ACTIVE', 10), frame(0.1));
    tr.step(snap('ACTIVE', 10), frame(0.2));
    expect(tr.t).toEqual([10]);
    expect(tr.actual.brake).toEqual([0.1]);
  });

  it('resets per round: entering COUNTDOWN or PREPARE starts a fresh trace', () => {
    const tr = createTrace();
    tr.step(snap('ACTIVE', 10), frame(0.1));
    tr.step(snap('REST'), frame(0.1));
    expect(tr.t).toEqual([10]); // the finished round stays visible during rest
    const v = tr.version;
    tr.step(snap('COUNTDOWN', undefined, undefined, 2), frame(0.1));
    expect(tr.t).toEqual([]);
    expect(tr.version).toBeGreaterThan(v);
    tr.step(snap('ACTIVE', 10), frame(0.1));
    tr.step(snap('PREPARE'), frame(0.1));
    expect(tr.t).toEqual([]);
  });

  it('a source gap is a null point (breaks the line), never 0', () => {
    const tr = createTrace();
    tr.step(snap('ACTIVE', 0), frame(0.4));
    tr.step(snap('ACTIVE', 16), null); // stale / no frame
    tr.step(snap('ACTIVE', 32), frame(0.4, null, 0, true)); // gap-flagged frame
    tr.step(snap('ACTIVE', 48), frame(0.5));
    expect(tr.actual.brake).toEqual([0.4, null, null, 0.5]);
    expect(tr.actual.steering).toEqual([null, null, null, null]); // unavailable channel
  });

  it('freezes while paused or lost: no points, the version stays', () => {
    const tr = createTrace();
    tr.step(snap('ACTIVE', 100), frame(0.4));
    const v = tr.version;
    tr.step(snap('PAUSED', 100), frame(0.9));
    tr.step(snap('SOURCE_LOST'), null);
    expect(tr.t).toEqual([100]);
    expect(tr.version).toBe(v);
  });

  it('is bounded: halves resolution when full but keeps gaps and the newest point', () => {
    const tr = createTrace({ cap: 8 });
    for (let i = 0; i < 20; i++) tr.step(snap('ACTIVE', i * 10), i === 5 ? null : frame(i / 100));
    expect(tr.t.length).toBeLessThanOrEqual(8);
    expect(tr.t.at(-1)).toBe(190);
    expect(tr.t[0]).toBe(0);
    expect(tr.t.every((t, i) => i === 0 || t > tr.t[i - 1]!)).toBe(true);
  });

  it('countdown 0: a new round is detected from the round number (PREPARE/COUNTDOWN are never published)', () => {
    const tr = createTrace();
    tr.step(snap('ACTIVE', 0, undefined, 1), frame(0.1));
    tr.step(snap('ACTIVE', 4000, undefined, 1), frame(0.1));
    tr.step(snap('REST', undefined, undefined, 1), frame(0.1));
    tr.step(snap('ACTIVE', 16, undefined, 2), frame(0.2)); // REST -> COUNTDOWN(0) -> ACTIVE in one step
    expect(tr.t).toEqual([16]);
    expect(tr.actual.brake).toEqual([0.2]);
  });

  it('a restarted session or retried attempt in the same round resets (roundStarted event, or time going back)', () => {
    const tr = createTrace();
    tr.step(snap('ACTIVE', 0), frame(0.1));
    tr.step(snap('ACTIVE', 3000), frame(0.1));
    tr.step(snap('ACTIVE', 3016), frame(0.3), [{ kind: 'roundStarted', atMs: 1, round: 1 }]); // fresh attempt that already ran 3 s cannot happen, but the event wins
    expect(tr.t).toEqual([3016]);
    tr.step(snap('ACTIVE', 10), frame(0.4)); // a new session started at round 1 again: time went back
    expect(tr.t).toEqual([10]);
    expect(tr.actual.brake).toEqual([0.4]);
  });

  it('compaction never bridges a recorded gap, even when every other sample is a gap', () => {
    const tr = createTrace({ cap: 8 });
    for (let n = 0; n < 40; n++) {
      tr.step(snap('ACTIVE', n * 10), n % 2 ? null : frame(n / 100));
      const b = tr.actual.brake;
      expect(tr.t.length).toBeLessThanOrEqual(8);
      for (let i = 1; i < b.length; i++) expect(b[i] !== null && b[i - 1] !== null, `step ${n}: points ${i - 1},${i} would be joined`).toBe(false);
    }
    expect(tr.t.at(-1)).toBe(390);
  });

  it('clear() empties it (a new session)', () => {
    const tr = createTrace();
    tr.step(snap('ACTIVE', 1), frame(0.1));
    tr.clear();
    expect(tr.t).toEqual([]);
    expect(tr.last()).toBeNull();
  });
});
