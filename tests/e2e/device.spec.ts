import { expect, test, type Page } from '@playwright/test';
import { driver, openDeviceSheet, setupSession } from './input';

// Device view (Cockpit v3 Phase C) with the session: Esc in a Device sheet closes only the sheet,
// and a key learned in the Customize keys sheet drives the session. e2e-mode bundle (test driver).
type Hook = { snapshot: () => { state: string } | null };
declare global {
  interface Window { __tbtTest?: Hook }
}
const state = (page: Page) => () => page.evaluate(() => window.__tbtTest!.snapshot()?.state);
const RUNNING = ['PREPARE', 'COUNTDOWN', 'ACTIVE', 'REST', 'PAUSED'];
const go = (page: Page, view: string) => page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: view }).click();

test('Esc in a Device sheet closes the sheet and never stops a running session', { tag: '@hooks' }, async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto('/train');
  await driver(page, 'start', { follow: true, noise: 0 });
  await setupSession(page, { rounds: 3, rest: 5, countdown: 0, roundLength: 20 });
  await page.keyboard.press('g');
  await expect.poll(state(page), { timeout: 10_000 }).toMatch(/^(ACTIVE|REST)$/);
  await go(page, 'Device');
  for (const [btn, title] of [['Customize keys', 'Keys'], ['Set up voice', 'Voice commands']] as const) {
    const sheet = await openDeviceSheet(page, btn, title);
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    expect(RUNNING).toContain(await state(page)()); // a round may end into REST on a slow engine; never stopped
  }
  // Outside any overlay, Esc is the Stop shortcut again.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('Escape');
  await expect.poll(state(page)).toBe('ABORTED');
});

test('a key learned in the Customize keys sheet starts the session', { tag: '@hooks' }, async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto('/device');
  await driver(page, 'start', { follow: true, noise: 0 });
  const sheet = await openDeviceSheet(page, 'Customize keys', 'Keys');
  await sheet.getByRole('button', { name: 'Learn key for Start' }).click();
  await expect(sheet.getByText('Press a key to bind for Start.')).toBeVisible();
  await page.keyboard.press('k');
  await expect(sheet.getByText('Bound KeyK.')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(page.getByText(/^G start, K start, Space pause\/resume/)).toBeVisible(); // the Keys row follows
  await go(page, 'Train');
  await setupSession(page, { rounds: 1, countdown: 0, roundLength: 20 });
  expect(await state(page)()).toBe('IDLE');
  await page.keyboard.press('k');
  await expect.poll(state(page), { timeout: 10_000 }).toMatch(/^(ACTIVE|COMPLETE)$/); // started by K (a slow engine may already be done)
});
