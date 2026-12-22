import { describe, expect, it } from 'vitest';
import { isTouchFirst, TOUCH_FIRST_QUERY } from './touch';

const mm = (match: boolean) => (q: string) => ({ matches: q === TOUCH_FIRST_QUERY && match });

describe('isTouchFirst', () => {
  it('is true only for a touch-first device (no hover, coarse pointer)', () => {
    expect(TOUCH_FIRST_QUERY).toBe('(hover: none) and (pointer: coarse)');
    expect(isTouchFirst(mm(true))).toBe(true);
    expect(isTouchFirst(mm(false))).toBe(false); // e.g. a touchscreen laptop: its primary pointer is fine and hovers
  });

  it('is false without matchMedia', () => {
    expect(isTouchFirst(undefined)).toBe(false);
  });
});
