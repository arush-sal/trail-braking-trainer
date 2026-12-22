import { describe, expect, it } from 'vitest';
import { isPhone, PHONE_QUERY } from './isPhone';

const mm = (match: boolean) => (q: string) => ({ matches: q === PHONE_QUERY && match });

describe('isPhone', () => {
  it('is true only for a touch-first device (no hover, coarse pointer)', () => {
    expect(PHONE_QUERY).toBe('(hover: none) and (pointer: coarse)');
    expect(isPhone(mm(true), '')).toBe(true);
    expect(isPhone(mm(false), '')).toBe(false);
  });

  it('is false when the visitor asked for the full site (?full)', () => {
    expect(isPhone(mm(true), '?full=1')).toBe(false);
    expect(isPhone(mm(true), '?kind=bug&full')).toBe(false);
  });

  it('is false without matchMedia', () => {
    expect(isPhone(undefined, '')).toBe(false);
  });
});
