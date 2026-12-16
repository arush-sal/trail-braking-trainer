import { describe, expect, it } from 'vitest';
import { createLiveRegion } from './liveRegion';

describe('screen reader live region', () => {
  it('polite by default, assertive for critical lines; repeats are new nodes; bounded', () => {
    const live = createLiveRegion();
    expect(document.querySelector('[aria-live]')).toBeNull(); // created on first use
    for (const t of ['Paused.', 'Paused.', 'a', 'b']) live(t, false);
    live('Input source lost.', true);
    const polite = document.querySelector('[aria-live="polite"]')!, assertive = document.querySelector('[aria-live="assertive"]')!;
    expect([...polite.children].map((c) => c.textContent)).toEqual(['Paused.', 'a', 'b']);
    expect(assertive.textContent).toBe('Input source lost.');
    expect(polite.className).toBe('sr-only');
  });
});
