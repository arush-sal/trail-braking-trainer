import { expect, test, type Page } from '@playwright/test';

// The account pages without a Worker (every browser): what shows when accounts are off, hidden or
// signed out, and that the trainer does not depend on them. account.spec.ts covers the real API.
const me = (page: Page, status: number, body: unknown) =>
  page.route('**/api/me', (r) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) }));
const header = (page: Page) => page.getByRole('banner');

test('accounts off: training works, and /account says so and drops the Sign in link', async ({ page }) => {
  await me(page, 404, { error: 'not_found' });
  await page.goto('/train');
  await expect(page.getByRole('heading', { level: 1, name: 'Train' })).toBeVisible();
  await page.goto('/account');
  await expect(page.getByText("Accounts aren't available yet.")).toBeVisible();
  await expect(header(page).getByRole('link', { name: 'Sign in' })).toHaveCount(0);
});

test('Sign in is announced on every page, and in the Menu on narrow screens', async ({ page }) => {
  await page.goto('/');
  await expect(header(page).getByRole('link', { name: 'Sign in' })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(header(page).getByRole('link', { name: 'Sign in' })).toBeHidden();
  await page.getByRole('button', { name: 'Menu' }).click();
  await expect(page.getByRole('navigation', { name: 'Views (menu)' }).getByRole('link', { name: 'Sign in' })).toBeVisible();
});

test('hidden mode serves /account and drops the Sign in link there', async ({ page }) => {
  await me(page, 401, { error: 'signed_out', mode: 'hidden' });
  await page.goto('/account');
  await expect(page.getByRole('button', { name: 'Email me a link' })).toBeVisible();
  await expect(header(page).getByRole('link', { name: 'Sign in' })).toHaveCount(0);
});

test('an ordinary visit makes no /api request; a signed-in one asks once for the account and its phones', async ({ page }) => {
  const calls: string[] = [];
  page.on('request', (r) => { const p = new URL(r.url()).pathname; if (p.startsWith('/api')) calls.push(p); });
  await me(page, 200, { email: 'driver@example.com', browsers: [] });
  for (const path of ['/', '/device', '/train', '/history', '/guide', '/feedback', '/pair', '/privacy']) {
    await page.goto(path);
    await expect(page.locator('main > .view:not([hidden]) > h1')).toBeVisible();
    await page.waitForLoadState('networkidle');
  }
  expect(calls).toEqual([]);
  await page.goto('/account');
  await expect(page.getByText('driver@example.com', { exact: true })).toBeVisible();
  calls.length = 0;
  await page.goto('/');
  await expect(page.getByTestId('brand-mark')).toBeVisible();
  await expect.poll(() => calls).toEqual(['/api/me', '/api/devices']); // the companion host (ADR 0021)
});

test('a pairing QR opened by a camera shows the app link and drops the code from the address', async ({ page }) => {
  await page.goto(`/pair#c=${'x'.repeat(43)}`);
  await expect(page.getByRole('link', { name: 'Get the Android app' })).toBeVisible();
  expect(new URL(page.url()).hash).toBe('');
});

test('the footer opens Privacy; no account page scrolls sideways on a phone', async ({ page }) => {
  await me(page, 200, { email: 'a-rather-long-address@example-racing-team.com', browsers: [] });
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto('/');
  await page.getByRole('navigation', { name: 'Site' }).getByRole('link', { name: 'Privacy' }).click();
  await expect(page).toHaveURL(/\/privacy$/);
  await expect(page.getByRole('heading', { name: 'Training' })).toBeVisible();
  await page.goto('/account');
  await expect(page.getByText(/a-rather-long/).first()).toBeVisible();
  for (const path of ['/account', '/account/email', '/pair', '/privacy']) {
    await page.goto(path);
    // Signed in, the Menu sheet carries Account; in the header it would push Menu off the screen.
    await page.getByRole('button', { name: 'Menu' }).click();
    await expect(page.getByRole('navigation', { name: 'Views (menu)' }).getByRole('link', { name: 'Account' })).toBeVisible();
    await page.getByRole('button', { name: 'Close' }).click();
    await expect(header(page).getByRole('button', { name: 'Menu' })).toBeInViewport({ ratio: 1 });
    await expect(header(page).getByRole('link', { name: 'Account' })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), path).toBeLessThanOrEqual(0);
  }
});
