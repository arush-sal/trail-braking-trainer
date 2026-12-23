import { describe, expect, it } from 'vitest';
import { isTouchFirst, thisDevice, TOUCH_FIRST_QUERY } from './touch';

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

describe('thisDevice', () => {
  const X = 'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0';
  it.each([
    ['an Android phone', true, `Mozilla/5.0 (Linux; Android 10; K) ${X} Mobile Safari/537.36`, 'android'],
    ['an Android tablet asking for the desktop site', true, `Mozilla/5.0 (X11; Linux x86_64) ${X} Safari/537.36`, 'android'],
    ['an iPhone', true, 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15', 'touch'],
    ['an iPad', true, 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15', 'touch'],
    ['a Linux PC', false, `Mozilla/5.0 (X11; Linux x86_64) ${X} Safari/537.36`, 'computer'],
  ])('%s', (_, touch, ua, device) => expect(thisDevice(touch, ua)).toBe(device));
});
