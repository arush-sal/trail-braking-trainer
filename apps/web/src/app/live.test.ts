import { describe, expect, it } from 'vitest';
import type { InputFrame, Measurement } from '../input/types';
import { isLive } from './live';

const m = (v: number | null): Measurement => ({ available: v !== null, rawValue: v, rawUnit: 'x', normalized: v });
const frame = (brake: number | null, stale = false): InputFrame => ({
  schemaVersion: 1, source: 'gt7', sourceId: 't', receivedMonoMs: 0, brake: m(brake), steering: m(null), throttle: m(null), quality: { gap: false, stale, calibrated: true },
});

describe('isLive (the header pill state)', () => {
  it('needs a frame with at least one available channel that is not marked stale', () => {
    expect(isLive(null)).toBe(false); // nothing inside the stale window
    expect(isLive(frame(0.4))).toBe(true);
    expect(isLive(frame(0))).toBe(true); // zero is a value, not "no input"
    expect(isLive(frame(null))).toBe(false); // a disconnected gamepad still emits empty frames
    expect(isLive(frame(0.4, true))).toBe(false); // a GT7 stale notice carries a fresh timestamp
  });
});
