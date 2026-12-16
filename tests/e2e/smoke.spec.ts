import { expect, test } from '@playwright/test';
import { fakeGamepad, mapFakeBrake, openCoreStatus } from './input';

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
  await expect(page.getByText('Pre-release: hardware unverified; results stay in this tab only.')).toBeVisible();
  await expect(page.getByText(/\bMOCK\b/)).toHaveCount(0);

  await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Device' }).click();
  await expect(page).toHaveURL(/\/device$/);
  await page.getByRole('button', { name: 'Change input' }).click();
  await expect(page.getByRole('radio', { name: 'Gamepad / wheel' })).toBeChecked(); // the default source
  await mapFakeBrake(page);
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
