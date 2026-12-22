import { afterEach, describe, expect, it, vi } from 'vitest';
import { randomPin } from './crypto';

afterEach(() => vi.restoreAllMocks());

describe('randomPin', () => {
  it('redraws values past 9999 instead of folding them back (no modulo bias), and keeps leading zeros', () => {
    const draws = [10000, 0x3fff, 42];
    const spy = vi.spyOn(crypto, 'getRandomValues').mockImplementation((a) => {
      (a as Uint16Array)[0] = draws.shift()!;
      return a;
    });
    expect(randomPin()).toBe('0042');
    expect(spy).toHaveBeenCalledTimes(3);
  });

  it('is always four digits', () => {
    for (let i = 0; i < 2000; i++) expect(randomPin()).toMatch(/^\d{4}$/);
  });
});
