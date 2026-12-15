import { expect, test, type Page } from '@playwright/test';
import { driver } from './input';

// Overlay and shortcut policy (ADR 0013) and the 390 px command bar. e2e-mode bundle (test driver).
type Hook = { snapshot: () => { state: string } | null };
declare global {
  interface Window { __tbtTest?: Hook }
}
const state = (page: Page) => () => page.evaluate(() => window.__tbtTest!.snapshot()?.state);

test('one Esc closes the Menu sheet only (the session keeps running); the next Esc stops it; the phone bar pauses', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/train');
  // Self-paced hold with the driver 0.3 above target: the round never auto-completes.
  await driver(page, 'start', { follow: true, offset: 0.3 });
  await page.getByRole('radio', { name: 'Guided' }).click({ timeout: 15_000 });
  await page.getByRole('combobox', { name: /^Drill/ }).selectOption({ label: 'Self-paced 40% brake hold (self-paced, B)' });
  await page.getByLabel('Countdown (s)').fill('0');
  await expect(page.getByRole('region', { name: 'Session', exact: true }).getByRole('alert')).toHaveCount(0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('g');
  await expect.poll(state(page), { timeout: 10_000 }).toBe('ACTIVE');

  const bar = page.getByRole('group', { name: 'Session commands' });
  await expect(bar).toBeVisible();
  await bar.getByRole('button', { name: 'Pause' }).click();
  await expect.poll(state(page)).toBe('PAUSED');
  await bar.getByRole('button', { name: 'Resume' }).click();
  await expect.poll(state(page)).toBe('ACTIVE');

  const menu = page.getByRole('button', { name: 'Menu' });
  await menu.click();
  await expect(page.getByRole('dialog', { name: 'Menu' })).toBeVisible();
  await page.keyboard.press('g'); // shortcuts are suppressed inside the sheet
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Menu' })).toHaveCount(0);
  await expect(menu).toBeFocused();
  expect(await state(page)()).toBe('ACTIVE');

  await page.keyboard.press('Escape'); // focus is back on the Menu button; Esc is not a button activation key
  await expect.poll(state(page)).toBe('ABORTED');
  await expect(bar).toHaveCount(0); // the bar only shows while a session runs
});
