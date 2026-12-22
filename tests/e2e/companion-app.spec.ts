import { expect, test, type Page } from '@playwright/test';
import type { startStack } from '../../apps/api/src/test/stack';
import { driver, setupSession } from './input';

// The Android companion end to end (R-042, R-044..R-046, R-048; ADR 0021, 0022): the phone app's own build in one
// browser context, the trainer in another, with the real API, database and relay in workerd and a real
// WebRTC link between the two. Missing here: a phone, its camera, Android, and a real network.
test.skip(({ browserName }) => browserName !== 'chromium', 'both ends ship in Chromium; Secure cookies on localhost');
test.describe.configure({ mode: 'serial' });

let stack: Awaited<ReturnType<typeof startStack>>;
test.beforeAll(async () => { stack = await (await import('../../apps/api/src/test/stack')).startStack(undefined, true); });
test.afterAll(async () => { await stack?.close(); });

async function signIn(page: Page) {
  await page.goto(`${stack.origin}/account`);
  await page.getByRole('textbox', { name: 'Email' }).fill('driver@example.com');
  await page.getByRole('button', { name: 'Email me a link' }).click();
  await expect(page.getByText('Check your email.')).toBeVisible();
  await page.goto(stack.mails.at(-1)!.link);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
}
const go = (page: Page, view: string) => page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: view }).click();
const state = (page: Page) => () => page.evaluate(() => (window as unknown as { __tbtTest: { snapshot(): { state: string } | null } }).__tbtTest.snapshot()?.state);

test('scan, compare the number, Allow, drive a session from the phone, unpair', async ({ browser }) => {
  test.setTimeout(90_000);
  const [pc, phone] = await Promise.all([browser.newContext(), browser.newContext({ viewport: { width: 390, height: 844 } })].map(async (c) => (await c).newPage())) as [Page, Page];
  const errors: string[] = [];
  for (const [who, p] of [['pc', pc], ['phone', phone]] as const) {
    p.on('pageerror', (e) => errors.push(`${who}: ${String(e)}`));
    p.on('console', (m) => { if (/Content Security Policy/i.test(m.text())) errors.push(`${who}: ${m.text()}`); });
  }

  await signIn(pc);
  const started = pc.waitForResponse((r) => r.url().endsWith('/api/pair/start'));
  await pc.getByRole('button', { name: 'Pair a phone' }).click();
  const { code } = (await (await started).json()) as { code: string };
  await expect(pc.getByRole('img', { name: 'Pairing QR code' })).toBeVisible();

  await phone.exposeFunction('__tbtScan', () => `${stack.origin}/pair#c=${code}`);
  await phone.goto(`${stack.origin}/__phone/`);
  await phone.getByRole('button', { name: 'Scan code' }).click();
  const sheet = pc.getByRole('dialog', { name: 'Pair a phone' });
  await expect(sheet.getByText('Does your phone show this number?')).toBeVisible();
  const pin = (await sheet.locator('.pair__pin').textContent())!;
  expect(pin).toMatch(/^\d{4}$/);
  await expect(phone.getByText(pin, { exact: true })).toBeVisible(); // the same number on both
  await sheet.getByRole('button', { name: 'Allow', exact: true }).click();
  await sheet.getByRole('button', { name: 'Done' }).click();
  await expect(phone.getByText('Connected', { exact: true })).toBeVisible({ timeout: 15_000 });

  // The sound is still locked on the PC: the phone says so instead of offering a Start that fails.
  await expect(phone.getByText('Click Enable sound on your PC.')).toBeVisible();
  await go(pc, 'Device');
  await driver(pc, 'start', { follow: true, noise: 0 });
  await go(pc, 'Train');
  await setupSession(pc, { guided: true, drill: 'hold-brake-40', rounds: 2, countdown: 1 });
  await pc.getByRole('button', { name: 'Enable sound' }).click();
  await go(pc, 'Guide'); // the driver is reading; Start from the phone brings Train back

  await phone.getByRole('button', { name: 'Start' }).click();
  await expect(pc).toHaveURL(`${stack.origin}/train`);
  await expect.poll(state(pc), { timeout: 30_000 }).toBe('ACTIVE');
  await expect(phone.getByRole('status').filter({ hasText: 'Practising, round 1 of 2.' })).toHaveCount(1);
  await phone.getByRole('button', { name: 'Pause' }).click();
  await expect.poll(state(pc)).toBe('PAUSED');
  await phone.getByRole('button', { name: 'Resume' }).click();
  await expect.poll(state(pc)).not.toBe('PAUSED');

  // The second screen: the brake follows the PC's input and target, then the round's numbers while resting.
  const brake = phone.getByRole('meter', { name: 'Brake' });
  await expect(brake).toHaveAttribute('aria-valuetext', '40%, target 40%', { timeout: 15_000 });
  const last = phone.getByRole('group', { name: 'Round 1' });
  await expect(last).toBeVisible({ timeout: 30_000 });
  await expect(last).toContainText('Brake error');
  await expect(phone.getByText(/^Rest \d+ s$/).first()).toBeAttached();
  await phone.getByRole('button', { name: 'Stop' }).click();
  await phone.getByRole('button', { name: 'Stop session' }).click();
  await expect.poll(state(pc)).toBe('ABORTED');

  // The same results on both, and still there after the app restarts (still paired, it connects by itself).
  await go(pc, 'History');
  const rounds = (p: Page) => p.getByRole('list', { name: 'Choose a round' }).first();
  await expect(rounds(pc)).toContainText('pp');
  const path = (p: Page) => p.getByTestId('path-brake-actual').first();
  for (const restart of [false, true]) {
    if (restart) await phone.reload();
    await phone.getByRole('button', { name: 'Results' }).click({ timeout: 15_000 });
    await expect(rounds(phone)).toHaveText(await rounds(pc).textContent() ?? '');
    await expect(path(phone)).toHaveAttribute('d', /^M/);
  }
  await phone.getByRole('button', { name: 'Close' }).click();
  await expect(phone.getByText('Connected', { exact: true })).toBeVisible();

  await phone.getByRole('button', { name: 'Settings' }).click();
  await phone.getByRole('button', { name: 'Unpair', exact: true }).click();
  await phone.getByRole('button', { name: 'Unpair this phone' }).click();
  await expect(phone.getByRole('button', { name: 'Scan code' })).toBeVisible();
  await pc.goto(`${stack.origin}/account`);
  await expect(pc.getByRole('button', { name: 'Pair a phone' })).toBeVisible();
  await expect(pc.getByRole('button', { name: /^Unpair / })).toHaveCount(0); // gone from the account too
  expect(errors).toEqual([]);
});
