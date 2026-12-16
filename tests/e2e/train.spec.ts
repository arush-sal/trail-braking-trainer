import { expect, test, type Page } from '@playwright/test';
import { driver, setupSession, type DriverOptions } from './input';

// Train view (Cockpit v3 Phase B): the fused stage chip, the live chart, the Change session sheet and
// pause. e2e-mode bundle: the test driver feeds frames through the app's single ingestion boundary.
type Hook = { snapshot: () => { state: string } | null };
declare global {
  interface Window { __tbtTest?: Hook }
}
const state = (page: Page) => () => page.evaluate(() => window.__tbtTest!.snapshot()?.state);
const hero = (page: Page) => page.getByRole('region', { name: 'Session', exact: true });
const chip = (page: Page) => page.locator('.train .stage');

async function start(page: Page, o: Parameters<typeof setupSession>[1], driverOpts: DriverOptions = { follow: true, noise: 0 }) {
  await page.goto('/train');
  await driver(page, 'start', driverOpts);
  await setupSession(page, o);
  await expect(chip(page)).toBeHidden(); // idle: no stage chip
  await expect(hero(page)).toContainText("Press Start when you're ready");
  await page.keyboard.press('g');
}

test('countdown shows the light sequence and numeral, then "Practising" with the drill instruction', async ({ page }) => {
  test.setTimeout(60_000);
  await start(page, { guided: true, drill: 'stage-bs', rounds: 1, countdown: 3 });
  await expect(chip(page)).toHaveAttribute('data-stage', 'countdown');
  await expect(chip(page).locator('.stage__group')).toHaveCount(3);
  await expect(chip(page).locator('.stage__n')).toHaveText(/^[123]$/);
  await expect(chip(page).locator('.stage__group.is-lit').first()).toBeVisible();
  await expect(hero(page).locator('.instruction')).toHaveText('Get ready: hold brake 60%');
  await expect(page.getByRole('status').filter({ hasText: /^Countdown, [123]$/ })).toHaveCount(1); // one polite stage status
  await expect(chip(page)).toHaveAttribute('data-stage', 'active', { timeout: 6000 });
  await expect(chip(page)).toHaveText(/Practising/);
  await expect(hero(page)).toContainText('Round 1 of 1');
  await expect(hero(page).locator('.instruction')).toHaveText('Hold brake 60%');
  await expect(hero(page).locator('.next')).toHaveText('Next: release brake 60 to 0 while steering to +50 at 1.5 s');
  await expect(hero(page).locator('.instruction')).toHaveText('Release brake 60 to 0 while steering to +50', { timeout: 4000 });
});

test('the chart draws the dashed target and the solid actual, with a playhead and riding labels', async ({ page }) => {
  test.setTimeout(60_000);
  await start(page, { guided: true, drill: 'stage-bs', rounds: 3, countdown: 0 });
  const svg = page.getByRole('img', { name: /Target vs actual, brake and steering/ }); // the static layer
  const live = page.locator('.chartp__plot svg.chart--live'); // per-frame layer (aria-hidden)
  for (const c of ['c-b', 'c-s']) {
    await expect(svg.locator(`path.c-target.${c}`)).toHaveAttribute('d', /^M[\d.]+ [\d.]+L/);
    await expect(live.locator(`path.c-actual.${c}`)).toHaveAttribute('d', /^M[\d.]+ [\d.]+L/, { timeout: 5000 });
  }
  await expect(svg.locator('.c-band')).toHaveCount(2);
  await expect(live.locator('.c-playhead-label text')).toHaveText(/^\d\.\d s$/);
  await expect(live.locator('.c-label--b text')).toHaveText(/^B \d+ \/ \d+$/);
  await expect(page.locator('.chartp__head .readout__v')).toHaveText(/^[+-]?\d+ pp$/);
  await expect(page.locator('.chartp__head .leds')).toBeVisible();
  // Chart details: a text alternative (legend + values table).
  await page.getByText('Chart details', { exact: true }).click();
  await expect(page.getByRole('region', { name: 'Values table' }).getByRole('rowheader', { name: 'B target' })).toBeVisible();
});

test('Esc in the Change session sheet closes the sheet only; the session keeps running', async ({ page }) => {
  test.setTimeout(60_000);
  // Self-paced hold with the driver 0.3 above target: the round never auto-completes.
  await start(page, { guided: true, drill: 'hold-brake-40-sp', countdown: 0 }, { follow: true, noise: 0.01, offset: 0.3 });
  await expect.poll(state(page), { timeout: 10_000 }).toBe('ACTIVE');
  await expect(hero(page).locator('.instruction')).toHaveText('Reach brake 40% and hold');
  await page.getByRole('button', { name: 'Change session' }).click();
  const sheet = page.getByRole('dialog', { name: 'Session' });
  await expect(sheet).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Change session' })).toBeFocused();
  await page.waitForTimeout(300);
  expect(await state(page)()).toBe('ACTIVE');
  // The More menu: Esc closes it and never stops the session either.
  await hero(page).getByRole('button', { name: 'More' }).click();
  await expect(page.getByRole('menuitem', { name: /Start/ })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: /Resume/ })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(hero(page).getByRole('button', { name: 'More' })).toBeFocused();
  await page.waitForTimeout(300);
  expect(await state(page)()).toBe('ACTIVE');
});

test('pause freezes the values, the trace and the playhead', async ({ page }) => {
  test.setTimeout(60_000);
  await start(page, { guided: true, drill: 'sweep-brake-up', rounds: 1, countdown: 0 }); // brake moves continuously
  await expect.poll(state(page), { timeout: 10_000 }).toBe('ACTIVE');
  await page.waitForTimeout(1000);
  await hero(page).getByRole('button', { name: /^Pause/ }).click();
  await expect.poll(state(page)).toBe('PAUSED');
  await expect(chip(page)).toHaveAttribute('data-stage', 'paused');
  await expect(hero(page).getByRole('button', { name: /^Resume/ })).toBeVisible();
  await page.waitForTimeout(300);
  const read = () => page.evaluate(() => ({
    value: document.querySelector('.train .irow[data-ch="brake"] .irow__v')!.textContent,
    d: document.querySelector('.train path.c-actual.c-b')!.getAttribute('d'),
    head: document.querySelector('.train .c-playhead-label text')!.textContent,
    dev: document.querySelector('.train .chartp__head .readout__v')?.textContent ?? null,
  }));
  const a = await read();
  expect(a.dev).toMatch(/^[+-]?\d+ pp$/); // the deviation readout stays, frozen
  await driver(page, 'set', { offset: 0.2 }); // the input keeps changing underneath
  await page.waitForTimeout(800);
  expect(await read()).toEqual(a);
  await hero(page).getByRole('button', { name: /^Resume/ }).click();
  await expect.poll(state(page)).toBe('ACTIVE');
  await expect.poll(async () => (await read()).head).not.toBe(a.head);
});

test('P opens and closes the Change session sheet (also from inside it); it is not a session command', async ({ page }) => {
  await page.goto('/train');
  const btn = page.getByRole('button', { name: /^Change session/ });
  await expect(btn).toHaveAttribute('aria-keyshortcuts', 'P');
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('p');
  const sheet = page.getByRole('dialog', { name: 'Session' });
  await expect(sheet).toBeVisible();
  await page.keyboard.press('p'); // focus is inside the sheet (its first button)
  await expect(sheet).toHaveCount(0); // focus goes back where it was when P opened it
  // Typing a "p" into a field never toggles it.
  await btn.click();
  await sheet.getByLabel('Rounds', { exact: true }).press('p');
  await expect(sheet).toBeVisible();
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => window.__tbtTest!.snapshot()?.state ?? 'IDLE')).toBe('IDLE');
});
