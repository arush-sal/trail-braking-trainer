import { devices, expect, test } from '@playwright/test';

// Phones get the full site plus one dismissible hint (R-039, owner decision 2026-12-22). Device
// emulation (isMobile) is Chromium-only in Playwright. A touchscreen laptop is not touch-first
// (unit test: src/phone/touch.test.ts); Playwright's hasTouch cannot emulate one.
const HINT = 'Training works best on a desktop with a wheel and pedals.';
const { viewport, userAgent, deviceScaleFactor } = devices['Pixel 7'];

test.describe('phone', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'isMobile emulation is Chromium-only');
  test.use({ viewport, userAgent, deviceScaleFactor, isMobile: true, hasTouch: true });

  test('every page renders the full site on a phone, with a dismissible hint', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    for (const path of ['/', '/device', '/train', '/history', '/guide', '/feedback']) {
      await page.goto(path);
      await expect(page.getByRole('button', { name: 'Menu' })).toBeVisible(); // narrow screen: the nav lives in the menu
      await expect(page.getByRole('note').filter({ hasText: HINT })).toBeVisible();
    }
    // Still on /feedback: the message box keeps room for several lines on touch screens.
    expect((await page.getByRole('textbox', { name: 'Message' }).boundingBox())!.height).toBeGreaterThanOrEqual(140);
    await page.goto('/train');
    await page.getByRole('button', { name: 'Dismiss' }).click();
    await expect(page.getByText(HINT)).toHaveCount(0);
    await page.getByRole('button', { name: 'Menu' }).click();
    await page.getByRole('navigation', { name: 'Views (menu)' }).getByRole('link', { name: 'Device' }).click();
    await expect(page).toHaveURL(/\/device$/);
    await expect(page.getByText(HINT)).toHaveCount(0); // dismissed for this page load
    expect(errors).toEqual([]);
  });
});

test('desktop gets the full site without the hint', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('navigation', { name: 'Primary' })).toBeVisible();
  await expect(page.getByText(HINT)).toHaveCount(0);
});
