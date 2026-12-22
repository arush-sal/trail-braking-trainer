import { devices, expect, test } from '@playwright/test';

// Phone mode (R-039): touch-first devices get Main + the PHONE_PAGES allowlist only and never fetch
// the training core. Device emulation (isMobile) is Chromium-only in Playwright.
const CORE = /\/(core-[^/]*\.wasm|wasm_exec[^/]*\.js)(\?|$)/;
const DESKTOP = 'Training needs a desktop browser with a wheel, pedals or controller.';
// Pixel 7 without defaultBrowserType (which cannot be set inside a describe group).
const { viewport, userAgent, deviceScaleFactor } = devices['Pixel 7'];
const PHONE = { viewport, userAgent, deviceScaleFactor, isMobile: true, hasTouch: true };

test.describe('phone', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'isMobile emulation is Chromium-only');
  test.use(PHONE);

  test('phone deep links render Main without core', async ({ page }) => {
    const fetched: string[] = [];
    page.on('request', (r) => { if (CORE.test(new URL(r.url()).pathname)) fetched.push(r.url()); });
    // A real saved setup, made by the full app: switch the input source once.
    await page.goto('/device?full=1');
    await page.getByRole('button', { name: 'Change input' }).click();
    await page.getByRole('radio', { name: 'GT7 collector' }).check();
    await expect.poll(() => page.evaluate(() => localStorage.getItem('tbt.setup.v1'))).toContain('"source":"gt7"');
    await expect.poll(() => fetched.length).toBeGreaterThan(0); // the full app does load the core: the pattern matches
    fetched.length = 0;

    for (const path of ['/', '/train', '/history', '/device', '/guide']) {
      await page.goto(path);
      await expect(page.getByText(DESKTOP)).toBeVisible();
      await expect(page.getByRole('button', { name: 'Menu' })).toHaveCount(0);
    }
    for (const path of ['/feedback', '/feedback?kind=hardware']) { // every PHONE_PAGES entry
      await page.goto(path);
      await expect(page.getByRole('heading', { name: 'Feedback', level: 1 })).toBeVisible();
    }
    await expect(page.getByRole('radio', { name: 'Hardware report' })).toBeChecked();
    await page.waitForLoadState('networkidle');
    expect(fetched).toEqual([]);
  });

  test('Show the full site loads the app, keeping the query', async ({ page }) => {
    await page.goto('/feedback?kind=hardware');
    await page.getByRole('link', { name: 'Show the full site' }).click();
    await expect(page).toHaveURL(/\/feedback\?kind=hardware&full=1$/);
    await expect(page.getByRole('button', { name: 'Menu' })).toBeVisible(); // narrow screen: the nav lives in the menu
  });
});

// A touchscreen laptop keeps the full site because its primary pointer (trackpad/mouse) is fine and
// hovers, so the phone query does not match (unit test: src/phone/isPhone.test.ts). Playwright cannot
// emulate that: hasTouch makes touch the primary pointer. Here: a desktop never gets the phone shell.
test('desktop gets the full site', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('navigation', { name: 'Primary' })).toBeVisible();
  await expect(page.getByText(DESKTOP)).toHaveCount(0);
});
