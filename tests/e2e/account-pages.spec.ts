import { expect, test, type Page } from '@playwright/test';

// The account pages without a Worker (every browser): what shows when accounts are off, hidden or
// signed out, and that the trainer does not depend on them. account.spec.ts covers the real API.
const me = (page: Page, status: number, body: unknown) =>
  page.route('**/api/me', (r) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) }));
const header = (page: Page) => page.getByRole('banner');

test('accounts off: no Sign in link, training works, /account says so', async ({ page }) => {
  await me(page, 404, { error: 'not_found' });
  await page.goto('/train');
  await expect(page.getByRole('heading', { level: 1, name: 'Train' })).toBeVisible();
  await expect(header(page).getByRole('link', { name: 'Sign in' })).toHaveCount(0);
  await page.goto('/account');
  await expect(page.getByText("Accounts aren't available yet.")).toBeVisible();
});

test('hidden mode serves /account but the header does not announce it; public mode does', async ({ page }) => {
  await me(page, 401, { error: 'signed_out', mode: 'hidden' });
  await page.goto('/account');
  await expect(page.getByRole('link', { name: 'Continue with Google' })).toBeVisible();
  await expect(header(page).getByRole('link', { name: 'Sign in' })).toHaveCount(0);
  await page.unroute('**/api/me');
  await me(page, 401, { error: 'signed_out', mode: 'on' });
  await page.goto('/');
  await expect(header(page).getByRole('link', { name: 'Sign in' })).toBeVisible();
});

test('a pairing QR opened by a camera shows the app link and drops the code from the address', async ({ page }) => {
  await page.goto(`/pair#c=${'x'.repeat(43)}`);
  await expect(page.getByRole('link', { name: 'Get the Android app' })).toBeVisible();
  expect(new URL(page.url()).hash).toBe('');
});

test('the footer opens Privacy; no account page scrolls sideways on a phone', async ({ page }) => {
  await me(page, 401, { error: 'signed_out', mode: 'on' });
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Menu' }).click();
  await expect(page.getByRole('navigation', { name: 'Views (menu)' }).getByRole('link', { name: 'Sign in' })).toBeVisible();
  await page.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('navigation', { name: 'Site' }).getByRole('link', { name: 'Privacy' }).click();
  await expect(page).toHaveURL(/\/privacy$/);
  await expect(page.getByRole('heading', { name: 'If you make an account' })).toBeVisible();
  for (const path of ['/account', '/account/email', '/pair', '/privacy']) {
    const loaded = page.waitForResponse('**/api/me');
    await page.goto(path);
    await loaded;
    // The Menu sheet carries Sign in here; in the header it would push Menu off the screen.
    await expect(header(page).getByRole('button', { name: 'Menu' })).toBeInViewport({ ratio: 1 });
    await expect(header(page).getByRole('link', { name: 'Sign in' })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), path).toBeLessThanOrEqual(0);
  }
});
