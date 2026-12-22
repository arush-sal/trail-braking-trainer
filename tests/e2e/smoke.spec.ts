import { expect, test } from '@playwright/test';
import { closeSettings, fakeGamepad, mapFakeBrake, openCoreStatus, openSettings } from './input';

// Runs on the e2e-mode bundle and, via `make test-dist`, on the production bundle (no hooks):
// input comes from a fake Gamepad through the real Gamepad adapter.
test('app loads, gamepad input reads live, WASM core reports a version, no third-party requests', async ({ page }) => {
  const origins = new Set<string>();
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (u.protocol.startsWith('http')) origins.add(u.hostname);
  });
  await fakeGamepad(page);

  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Brake release, trained by ear.', level: 1 })).toBeVisible();
  await expect(page.getByRole('figure', { name: /^Illustration/ })).toBeVisible(); // no live input yet: no readings
  await expect(page.getByText(/Pre-release:/)).toHaveCount(0); // no banner; the note lives in Settings
  const settings = await openSettings(page);
  await settings.getByText('About this build', { exact: true }).click();
  const about = settings.getByTestId('about-build');
  await expect(about).toBeVisible();
  await expect(about).toContainText('Tested so far on a few setups only (see Tested with in the Guide)');
  await expect(about).toContainText('not yet verified with a live PS5');
  await expect(about).toContainText('GT7 steering is unavailable');
  await expect(about).toContainText('Finished sessions are saved in this browser and never uploaded');
  await closeSettings(page);
  await expect(page.getByTestId('source-pill')).toHaveAttribute('aria-label', 'Input: Direct Device, no input'); // a pad with nothing mapped has no usable value yet
  await expect(page.getByText(/\bMOCK\b/)).toHaveCount(0);

  await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Device' }).click();
  await expect(page).toHaveURL(/\/device$/);
  await page.getByRole('button', { name: 'Change input' }).click();
  await expect(page.getByRole('radio', { name: 'Direct Device' })).toBeChecked(); // the default source
  await mapFakeBrake(page);
  await expect(page.getByTestId('source-pill')).toHaveAttribute('aria-label', 'Input: Direct Device, connected'); // mapped: live values
  const device = page.getByRole('region', { name: 'Set up your rig' });
  await expect(device.getByTestId('norm-brake')).toHaveText('50%'); // the Brake card's gauge value
  await expect(page.getByTestId('rate')).toHaveText(/^[1-9]\d* Hz$/);
  // With live input, Main's hero switches from the illustration to the real readout.
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Main' }).click();
  await expect(page.getByRole('figure', { name: /live input/ }).getByText('50%')).toBeVisible();
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Train' }).click();
  await expect(page.getByRole('heading', { name: 'Train', level: 1 })).toBeFocused();

  // Core (WASM) status sits under Change session > More options once the core is ready.
  const sheet = await openCoreStatus(page);
  const version = sheet.getByTestId('wasm-version');
  await expect(version).toHaveText(/^(?!--$)(?!error)\S.*/, { timeout: 10_000 });

  await page.getByRole('button', { name: 'Run overhead benchmark' }).click();
  await expect(page.getByTestId('wasm-bench')).toContainText('mean');
  console.log(await page.getByTestId('wasm-bench').textContent(), '| load:', await page.getByText(/ ms$/).first().textContent());

  expect([...origins].filter((h) => h !== 'localhost' && h !== '127.0.0.1')).toEqual([]);
});

// Sharing and discovery files (R-039) are real files with real types, not the SPA's index.html.
test('robots.txt, favicon and social card are served as files', async ({ request }) => {
  for (const [path, type] of [['/robots.txt', 'text/plain'], ['/favicon.svg', 'image/svg+xml'], ['/favicon.ico', 'icon'], ['/favicon-32.png', 'image/png'], ['/apple-touch-icon.png', 'image/png'], ['/social-card.png', 'image/png']] as const) {
    const r = await request.get(path);
    expect(r.status(), path).toBe(200);
    expect(r.headers()['content-type'], path).toContain(type);
  }
  expect(await (await request.get('/robots.txt')).text()).toContain('Disallow: /api/');
});
