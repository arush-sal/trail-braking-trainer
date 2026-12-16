import { describe, expect, it } from 'vitest';
import type { Snapshot } from '../../wasm/sessionBridge';
import { deviation, ledStates, overlapOf } from './live';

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
