import { expect, test } from '@playwright/test';
import { fakeGamepad, mapFakeBrake, noGamepad, openCoreStatus } from './input';


// Spec 8 error recovery paths that need a real browser. Runs against the e2e-mode bundle.
type Hook = { phrases: string[] };
declare global {
  interface Window { __tbtTest?: Hook }
}

test('core.wasm fails to load: actionable alert, then Retry recovers without a reload', async ({ page }) => {
  await page.route('**/assets/core-*.wasm', (r) => r.abort('internetdisconnected'));
  await fakeGamepad(page);
  await page.goto('/train');
  const alert = page.getByRole('region', { name: 'Core status' }).getByRole('alert');
  await expect(alert).toContainText('The training core could not load', { timeout: 10_000 });
  await expect(alert).toContainText('Retry');
  await expect(page.getByTestId('wasm-status')).toHaveText('error');
  await expect(page.getByText(/Sessions need the training core/)).toBeVisible();
  // Input diagnostics still work without the core.
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Device' }).click();
  await mapFakeBrake(page);
  await expect(page.getByRole('region', { name: 'Set up your rig' }).getByTestId('norm-brake')).toHaveText('50%');
  await expect(page.getByTestId('rate')).toHaveText(/^[1-9]\d* Hz$/);
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Train' }).click();

  await page.unroute('**/assets/core-*.wasm');
  await page.getByRole('button', { name: 'Retry loading core' }).click();
  await expect(page.getByRole('button', { name: 'Change session' })).toBeVisible({ timeout: 10_000 }); // session setup now available
  await expect(alert).toHaveCount(0);
  const sheet = await openCoreStatus(page);
  await expect(sheet.getByTestId('wasm-status')).toHaveText('ready');
});

test('app script fails to load (offline static resources): the boot message stays with a fix', async ({ page }) => {
  await page.route('**/assets/*.js', (r) => r.abort('internetdisconnected'));
  await page.goto('/');
  await expect(page.getByText(/If this message stays, the app's files did not load/)).toBeVisible();
  await expect(page.getByText(/Check your connection and reload the page/)).toBeVisible();
});

test('no gamepad connected: the source explains how to connect, and start is refused aloud with the reason', { tag: '@hooks' }, async ({ page, browserName }) => {
  await noGamepad(page);
  await page.goto('/device');
  await page.getByRole('button', { name: 'Change input' }).click();
  await expect(page.getByRole('radio', { name: /Direct Device/ })).toBeChecked(); // the default source
  await expect(page.getByText(/No gamepads detected/)).toBeVisible();
  await expect(page.getByText(/press a pedal or button/)).toBeVisible();
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Train' }).click();
  await expect(page.getByRole('button', { name: 'Change session' })).toBeVisible({ timeout: 15_000 }); // core ready
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('g');
  const why = /Brake is not available from the current source.*map that control under Calibrate on the Device page/;
  // A real rejection: the 6 s note under the commands plus a toast.
  await expect(page.getByRole('region', { name: 'Session', exact: true }).getByText(why)).toBeVisible();
  await expect(page.getByRole('list', { name: 'Messages' }).getByText(why)).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__tbtTest!.phrases)).toContain('Cannot start. Brake not available from this source.');
  await expect(page.locator('.train')).toHaveAttribute('data-state', 'idle');
  await expect(page.getByText("Press Start when you're ready")).toBeVisible();
});
