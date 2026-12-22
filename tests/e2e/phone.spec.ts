import { devices, expect, test } from '@playwright/test';

// Phone mode (R-039): touch-first devices get Main + Feedback only and never fetch the training
// core. Device emulation (isMobile) is Chromium-only in Playwright.
const CORE = /\/(core-[^/]*\.wasm|wasm_exec[^/]*\.js)(\?|$)/;
const DESKTOP = 'Training needs a desktop browser with a wheel, pedals or controller.';

test.describe('phone', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'isMobile emulation is Chromium-only');
  test.use({ ...devices['Pixel 7'] });

  test('phone deep links render Main without core', async ({ page }) => {
    const fetched: string[] = [];
    page.on('request', (r) => { if (CORE.test(new URL(r.url()).pathname)) fetched.push(r.url()); });
    await page.addInitScript(() => localStorage.setItem('tbt.setup.v1', '{"v":1}')); // a saved setup changes nothing
    for (const path of ['/', '/train', '/history', '/device']) {
      await page.goto(path);
      await expect(page.getByText(DESKTOP)).toBeVisible();
      await expect(page.getByRole('navigation', { name: 'Primary' })).toHaveCount(0);
    }
    await page.goto('/feedback');
    await expect(page.getByRole('heading', { name: 'Feedback', level: 1 })).toBeVisible();
    await page.waitForLoadState('networkidle');
    expect(fetched).toEqual([]);
  });

  test('Show the full site loads the app', async ({ page }) => {
    await page.goto('/guide');
    await page.getByRole('link', { name: 'Show the full site' }).click();
    await expect(page).toHaveURL(/\/guide\?full=1$/);
    await expect(page.getByRole('navigation', { name: 'Primary' })).toBeVisible();
  });
});

test.describe('touch laptop', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'touch emulation checked on Chromium');
  test.use({ hasTouch: true, isMobile: false });

  test('touch laptop gets full site', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('navigation', { name: 'Primary' })).toBeVisible();
    await expect(page.getByText(DESKTOP)).toHaveCount(0);
  });
});
