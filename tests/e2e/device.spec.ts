import { expect, test, type Page } from '@playwright/test';
import { driver, expectOnlySetupAndHistoryStored, fakeGamepad, closeSettings, mapFakeBrake, openDeviceSheet, openSettings, padPress, padSet, setupSession } from './input';

// Device view (Cockpit v3 Phase C) with the session: Esc in a Device sheet closes only the sheet,
// and a key learned in the Customize keys sheet drives the session. e2e-mode bundle (test driver).
type Hook = { snapshot: () => { state: string } | null };
declare global {
  interface Window { __tbtTest?: Hook }
}
const state = (page: Page) => () => page.evaluate(() => window.__tbtTest!.snapshot()?.state);
const RUNNING = ['PREPARE', 'COUNTDOWN', 'ACTIVE', 'REST', 'PAUSED'];
const go = (page: Page, view: string) => page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: view }).click();

test('Esc in a Settings sheet closes the sheet and never stops a running session', { tag: '@hooks' }, async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto('/train');
  await driver(page, 'start', { follow: true, noise: 0 });
  await setupSession(page, { rounds: 3, rest: 5, countdown: 0, roundLength: 20 });
  await page.keyboard.press('g');
  await expect.poll(state(page), { timeout: 10_000 }).toMatch(/^(ACTIVE|REST)$/);
  // Settings works from Train with the session running.
  for (const [btn, title] of [['Customize keys', 'Keys'], ['Set up voice', 'Voice commands']] as const) {
    const sheet = await openDeviceSheet(page, btn, title);
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible(); // Esc closed only the top sheet
    await expect(page.getByRole('button', { name: btn, exact: true })).toBeFocused();
    expect(RUNNING).toContain(await state(page)()); // a round may end into REST on a slow engine; never stopped
  }
  await closeSettings(page);
  await expect(page.getByRole('banner').getByRole('button', { name: 'Settings' })).toBeFocused();
  expect(RUNNING).toContain(await state(page)());
  // Outside any overlay, Esc is the Stop shortcut again.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('Escape');
  await expect.poll(state(page)).toBe('ABORTED');
});

test('the Calibrate cards stay the same height, whatever is mapped, side by side or in two rows', async ({ page }) => {
  await fakeGamepad(page);
  await page.goto('/device');
  const same = async (width: number) => {
    await page.setViewportSize({ width, height: 900 });
    const h = await page.locator('.chcard').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().height)));
    expect(new Set(h).size, `${width} px wide: ${h.join(', ')}`).toBe(1);
  };
  for (const w of [1366, 1000]) await same(w);
  await mapFakeBrake(page); // the brake card grows: range bar, Calibrate, Invert
  for (const w of [1366, 1000]) await same(w);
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
  await expect(page.getByRole('dialog', { name: 'Settings' }).getByText(/^G start, K start, Space pause\/resume/)).toBeVisible(); // the Keys row follows
  await closeSettings(page);
  await go(page, 'Train');
  await setupSession(page, { rounds: 1, countdown: 0, roundLength: 20 });
  expect(await state(page)()).toBe('IDLE');
  await page.keyboard.press('k');
  await expect.poll(state(page), { timeout: 10_000 }).toMatch(/^(ACTIVE|COMPLETE)$/); // started by K (a slow engine may already be done)
});

test('Settings > Sound: Test tone and Yes in the sheet tick Device step 3; the row summary follows', async ({ page }) => {
  await page.goto('/device');
  await driver(page, 'start', { follow: true, noise: 0 });
  const settings = await openSettings(page);
  await expect(settings.getByText('Sound locked. Press Check sound.')).toBeVisible();
  await settings.getByRole('button', { name: 'Check sound', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: 'Sound' });
  await sheet.getByRole('button', { name: 'Test tone' }).click();
  const yes = sheet.getByRole('group', { name: 'Did you hear the tone?' }).getByRole('button', { name: 'Yes, I heard it' });
  await expect(yes).toBeFocused();
  await yes.click();
  await expect(sheet.getByText('Sound checked.')).toBeFocused();
  await page.keyboard.press('Escape'); // only the Sound sheet closes
  await expect(sheet).toHaveCount(0);
  await expect(settings.getByText(/Sound on, volume \d+%\. Tone confirmed\./)).toBeVisible();
  await expect(settings.getByRole('button', { name: 'Check sound', exact: true })).toBeFocused();
  await closeSettings(page);
  await expect(page.getByRole('link', { name: 'Check sound, done' })).toBeVisible();
});

test('Check sound: Enable sound, Test tone, "Yes, I heard it" ticks step 3; Go to Train lands on /train', { tag: '@hooks' }, async ({ page }) => {
  await page.goto('/device');
  await driver(page, 'start', { follow: true, noise: 0 }); // test input: steps 1 and 2 done
  await expect(page.getByRole('link', { name: 'Pick input, done' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Calibrate, done' })).toBeVisible();
  const snd = page.getByRole('region', { name: 'Check sound', exact: true });
  await snd.getByRole('button', { name: 'Enable sound' }).click();
  await expect(snd.getByText('Sound on')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Check sound', exact: true })).toBeVisible(); // running audio alone is not done
  await snd.getByRole('button', { name: 'Test tone' }).click();
  const yes = snd.getByRole('group', { name: 'Did you hear the tone?' }).getByRole('button', { name: 'Yes, I heard it' });
  await expect(yes).toBeFocused();
  await yes.click();
  await expect(page.getByRole('link', { name: 'Check sound, done' })).toBeVisible();
  const done = snd.getByRole('region', { name: "You're set up." });
  await expect(done.getByRole('heading', { name: "You're set up." })).toBeFocused();
  await expect(done).toContainText('Setup is saved in this browser.');
  await done.getByRole('link', { name: 'Go to Train' }).click();
  await expect(page).toHaveURL(/\/train$/);
  await expect(page.getByRole('heading', { name: 'Train', level: 1 })).toBeVisible();
});

test('saved setup: calibration and a learned key survive a reload; Forget saved setup and reload resets them', async ({ page }) => {
  test.setTimeout(60_000);
  await fakeGamepad(page, { sweep: true }); // the same fake pad is present after each reload
  await page.goto('/device');
  const card = page.getByRole('region', { name: 'Brake', exact: true });
  await card.getByRole('button', { name: 'Detect brake' }).click();
  await expect(card.getByText('uncalibrated', { exact: true })).toBeVisible({ timeout: 5000 });
  await card.getByRole('button', { name: 'Calibrate brake range' }).click();
  await page.waitForTimeout(2200); // one full sweep
  await card.getByRole('button', { name: 'Stop and save brake range' }).click();
  await expect(card.getByText('calibrated', { exact: true })).toBeVisible();
  const sheet = await openDeviceSheet(page, 'Customize keys', 'Keys');
  await sheet.getByRole('button', { name: 'Learn key for Start' }).click();
  await page.keyboard.press('k');
  await expect(sheet.getByText('Bound KeyK.')).toBeVisible();
  await page.keyboard.press('Escape');
  await closeSettings(page);
  await expect.poll(() => page.evaluate(() => localStorage.getItem('tbt.setup.v1'))).toContain('KeyK');
  await expectOnlySetupAndHistoryStored(page);

  await page.reload();
  await expect(card.getByText('calibrated', { exact: true })).toBeVisible(); // restored once the pad is seen
  await expect(page.getByTestId('norm-brake')).toHaveText(/^\d+%$/);
  await expect(page.getByRole('link', { name: 'Calibrate, done' })).toBeVisible();
  await openSettings(page);
  await expect(page.getByRole('dialog', { name: 'Settings' }).getByText(/^G start, K start, Space pause\/resume/)).toBeVisible();
  await closeSettings(page);
  await expect(page.getByRole('link', { name: 'Check sound', exact: true })).toBeVisible(); // sound is re-confirmed each visit

  await openSettings(page);
  await page.getByRole('button', { name: 'Forget saved setup' }).click();
  await page.getByRole('group', { name: 'Forget saved setup' }).getByRole('button', { name: 'Forget' }).click();
  await closeSettings(page);
  await expect(card.getByText('unmapped', { exact: true })).toBeVisible();
  await page.reload();
  await expect(card.getByText('unmapped', { exact: true })).toBeVisible();
  await openSettings(page);
  await expect(page.getByRole('dialog', { name: 'Settings' }).getByText(/^G start, Space pause\/resume/)).toBeVisible();
  await closeSettings(page);
  expect(await page.evaluate(() => localStorage.getItem('tbt.setup.v1'))).toBeNull();
});

test('Settings > Sound: a channel beep sound and the tone style persist across reload', async ({ page }) => {
  await page.goto('/device');
  const settings = await openSettings(page);
  await expect(settings.getByText(/Pulse: brake classic, steering wood, throttle engine\./)).toBeVisible();
  await settings.getByRole('button', { name: 'Check sound', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: 'Sound' });
  await sheet.getByLabel('Throttle beep sound').selectOption('click');
  await sheet.getByRole('button', { name: 'Preview throttle' }).click(); // the click also enables sound
  await expect(sheet.getByText('Sound on')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(settings.getByText(/Pulse: brake classic, steering wood, throttle click\./)).toBeVisible();
  await page.waitForTimeout(500); // debounced save
  await page.reload();
  const again = await openSettings(page);
  await expect(again.getByText(/Pulse: brake classic, steering wood, throttle click\./)).toBeVisible();
  await again.getByRole('button', { name: 'Check sound', exact: true }).click();
  const sheet2 = page.getByRole('dialog', { name: 'Sound' });
  await expect(sheet2.getByLabel('Throttle beep sound')).toHaveValue('click');
  await sheet2.getByRole('radio', { name: 'Classic continuous' }).check();
  await expect(sheet2.getByLabel('Throttle beep sound')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(again.getByText(/Classic continuous tones\./)).toBeVisible();
});

// Controller navigation (R-018, R-003): a fake standard-mapping pad. L1/R1 = buttons 4/5, D-pad down = 13.
const current = (page: Page) => page.getByRole('navigation', { name: 'Primary' }).locator('[aria-current="page"]');
const scrollY = (page: Page) => page.evaluate(() => window.scrollY);

test('controller: R1 goes Main > Device > Train, L1 back; focus moves to the heading', async ({ page }) => {
  await fakeGamepad(page, { standard: true });
  await page.goto('/');
  await padPress(page, 5);
  await expect(current(page)).toHaveText('Device');
  await expect(page.locator('main > .view:not([hidden]) > h1')).toBeFocused();
  await padPress(page, 5);
  await expect(current(page)).toHaveText('Train');
  await expect(page).toHaveURL(/\/train$/);
  await padPress(page, 4);
  await expect(current(page)).toHaveText('Device');
});

test('controller: R1 does nothing while a session is running', { tag: '@hooks' }, async ({ page }) => {
  test.setTimeout(60_000);
  await fakeGamepad(page, { standard: true });
  await page.goto('/train');
  await driver(page, 'start', { follow: true, noise: 0 });
  await setupSession(page, { rounds: 3, rest: 5, countdown: 0, roundLength: 20 });
  await page.keyboard.press('g');
  await expect.poll(state(page), { timeout: 10_000 }).toMatch(/^(ACTIVE|REST)$/);
  await padPress(page, 5);
  await expect(current(page)).toHaveText('Train');
  expect(RUNNING).toContain(await state(page)());
});

test('controller: a stick pushed down scrolls the page', async ({ page }) => {
  await fakeGamepad(page, { standard: true });
  await page.goto('/guide');
  expect(await scrollY(page)).toBe(0);
  await padSet(page, 'axes', 3, 1); // right stick down
  await expect.poll(() => scrollY(page)).toBeGreaterThan(100);
  await padSet(page, 'axes', 3, 0);
});

test('controller: with steering on the left stick X, the left stick does not scroll and the D-pad does', async ({ page }) => {
  await fakeGamepad(page, { standard: true });
  await page.goto('/device');
  const card = page.getByRole('region', { name: 'Steering', exact: true });
  await card.locator('summary', { hasText: 'Advanced' }).click();
  await card.getByLabel('Steering device').selectOption({ index: 1 }); // axis 0 of the fake pad
  await go(page, 'Guide');
  await padSet(page, 'axes', 1, 1); // left stick down
  await page.waitForTimeout(500);
  expect(await scrollY(page)).toBe(0);
  await padSet(page, 'axes', 1, 0);
  await padPress(page, 13); // D-pad down
  await expect.poll(() => scrollY(page)).toBeGreaterThan(50);
});

test('controller: right/left move focus through Device; A presses it; B closes the sub-sheet, then Settings', async ({ page }) => {
  test.setTimeout(90_000);
  await fakeGamepad(page, { standard: true });
  await page.goto('/');
  await padPress(page, 5); // R1: Device, heading focused
  await expect(current(page)).toHaveText('Device');
  const focused = () => page.evaluate(() => {
    const e = document.activeElement as HTMLElement | null;
    return e ? `${e.tagName}:${(e.getAttribute('aria-label') ?? e.textContent ?? '').trim()}` : '';
  });
  await padPress(page, 15);
  const first = await focused();
  await padPress(page, 15);
  const second = await focused();
  expect(second).not.toBe(first);
  await padPress(page, 14);
  expect(await focused()).toBe(first);
  await expect(page.locator('main > .view:not([hidden])').locator(':focus-visible')).toHaveCount(1); // the focus ring shows
  const focusTo = async (label: string) => {
    for (let i = 0; i < 40 && (await focused()) !== `BUTTON:${label}`; i++) await padPress(page, 15);
    expect(await focused()).toBe(`BUTTON:${label}`);
  };
  await focusTo('Open Settings');
  await padPress(page, 0); // A
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await expect(settings).toBeVisible();
  await focusTo('Customize keys');
  await padPress(page, 0);
  const keys = page.getByRole('dialog', { name: 'Keys' });
  await expect(keys).toBeVisible();
  await padPress(page, 1); // B
  await expect(keys).toHaveCount(0);
  await expect(settings).toBeVisible(); // one sheet at a time
  await padPress(page, 1);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('controller: during a session B closes Settings and never stops it; A and focus moves outside a sheet do nothing', { tag: '@hooks' }, async ({ page }) => {
  test.setTimeout(60_000);
  await fakeGamepad(page, { standard: true });
  await page.goto('/train');
  await driver(page, 'start', { follow: true, noise: 0 });
  await setupSession(page, { rounds: 3, rest: 5, countdown: 0, roundLength: 20 });
  await page.keyboard.press('g');
  await expect.poll(state(page), { timeout: 10_000 }).toMatch(/^(ACTIVE|REST)$/);
  const before = await page.evaluate(() => document.activeElement?.tagName);
  await padPress(page, 15); await padPress(page, 0);
  expect(await page.evaluate(() => document.activeElement?.tagName)).toBe(before);
  await openSettings(page);
  await padPress(page, 1);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await padPress(page, 1);
  expect(RUNNING).toContain(await state(page)());
});
