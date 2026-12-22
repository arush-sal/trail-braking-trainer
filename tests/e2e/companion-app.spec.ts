import { expect, test, type Browser, type Page } from '@playwright/test';
import type { startStack } from '../../apps/api/src/test/stack';
import { driver, fakeGamepad, padSet, setupSession } from './input';

// The Android companion end to end (R-042, R-044..R-049; ADR 0021..0023): the phone app's own build in one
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

/** Signs in on the PC and pairs a phone with it, up to Connected. `before`: what the PC page needs before it loads. */
async function pair(browser: Browser, before?: (pc: Page) => Promise<void>) {
  const [pc, phone] = await Promise.all([browser.newContext(), browser.newContext({ viewport: { width: 390, height: 844 } })].map(async (c) => (await c).newPage())) as [Page, Page];
  const errors: string[] = [];
  for (const [who, p] of [['pc', pc], ['phone', phone]] as const) {
    p.on('pageerror', (e) => errors.push(`${who}: ${String(e)}`));
    p.on('console', (m) => { if (/Content Security Policy/i.test(m.text())) errors.push(`${who}: ${m.text()}`); });
  }

  await before?.(pc);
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
  return { pc, phone, errors };
}

test('scan, compare the number, Allow, drive a session from the phone, unpair', async ({ browser }) => {
  test.setTimeout(90_000);
  const { pc, phone, errors } = await pair(browser);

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

test('set up from the phone: controls, sound and drill, train, then read and delete the past session', async ({ browser }) => {
  test.setTimeout(120_000);
  const { pc, phone, errors } = await pair(browser, (p) => fakeGamepad(p));
  const setup = phone.getByRole('dialog', { name: 'Setup' });
  const tab = (name: string) => setup.getByRole('radio', { name, exact: true }).check({ force: true });
  await phone.getByRole('button', { name: 'Setup' }).click();

  // Controls: find the brake, then its range. The pad is the page's fake one; the reading on the phone is the PC's.
  await tab('Controls');
  const brake = setup.getByRole('region', { name: 'Brake' });
  await expect(brake.getByText('Not set')).toBeVisible();
  await brake.getByRole('button', { name: 'Detect' }).click();
  await expect(brake.getByText('Move only the brake.')).toBeVisible();
  await padSet(pc, 'axes', 2, 0.9);
  await expect(brake.getByText('Not calibrated')).toBeVisible();
  await padSet(pc, 'axes', 2, -0.8); // let go: the range starts from here
  await brake.getByRole('button', { name: 'Calibrate' }).click();
  await expect(brake.getByText('Press it all the way, then let go.')).toBeVisible();
  for (const v of [0.6, -0.8]) {
    await padSet(pc, 'axes', 2, v);
    await pc.waitForTimeout(200); // the page reads the pad every frame
  }
  await brake.getByRole('button', { name: 'Done' }).click();
  await expect(brake.getByText('Calibrated', { exact: true })).toBeVisible();
  const meter = brake.getByRole('meter', { name: 'Brake' });
  await expect(meter).toHaveAttribute('aria-valuetext', '0%');
  await padSet(pc, 'axes', 2, 0.6);
  await expect(meter).toHaveAttribute('aria-valuetext', '100%');
  await brake.getByRole('switch', { name: 'Invert' }).click();
  await expect(meter).toHaveAttribute('aria-valuetext', '0%');

  await tab('Sound');
  await setup.getByRole('slider', { name: 'Volume' }).fill('0.06');
  await expect(setup.getByText('20%')).toBeVisible();
  await setup.getByRole('switch', { name: 'Round summaries' }).click();

  // The drill: one from the list, then changed.
  await tab('Drill');
  for (const name of ['Brake sweep 0 to 100', '40% brake hold']) {
    const drill = setup.getByRole('radio', { name, exact: true });
    await drill.click({ force: true });
    await expect(drill).toBeChecked(); // once the PC has it
  }
  await setup.getByRole('button', { name: 'Adjust' }).click();
  const adjust = phone.getByRole('dialog', { name: 'Adjust drill' });
  await adjust.getByRole('spinbutton', { name: 'Rounds' }).fill('1');
  await adjust.getByRole('spinbutton', { name: 'Countdown (s)' }).fill('1');
  await adjust.getByLabel('Drill name').fill('From the phone');
  await adjust.getByRole('button', { name: 'Use this drill' }).click();
  await expect(setup.getByText('From the phone')).toBeVisible();
  await setup.getByRole('button', { name: 'Adjust' }).click(); // again, from what the PC has now
  await expect(adjust.getByLabel('Drill name')).toHaveValue('From the phone');
  await expect(adjust.getByRole('spinbutton', { name: 'Rounds' })).toHaveValue('1');
  await adjust.getByRole('button', { name: 'Back' }).click();
  await setup.getByRole('button', { name: 'Close' }).click();
  await expect(phone.getByRole('heading', { name: 'From the phone' })).toBeVisible();

  // All of it is on the PC, saved there like a change made there.
  const saved = await pc.evaluate(() => JSON.parse(localStorage.getItem('tbt.setup.v1')!));
  expect(saved).toMatchObject({ volume: 0.06, mappings: { brake: { invert: true, calibrated: true } } });

  await go(pc, 'Train'); // until here the PC showed its Account page
  await pc.getByRole('button', { name: 'Enable sound' }).click();
  await phone.getByRole('button', { name: 'Start' }).click();
  await expect.poll(state(pc), { timeout: 45_000 }).toBe('COMPLETE');

  // History lives on the PC; the phone reads it, and deletes there.
  await phone.getByRole('button', { name: 'History' }).click();
  await phone.getByRole('button', { name: /^From the phone/ }).click();
  const past = phone.getByRole('dialog', { name: 'From the phone' });
  await expect(past.getByRole('list', { name: 'Choose a round' })).toBeVisible();
  await expect(past.getByTestId('path-brake-actual').first()).toHaveAttribute('d', /^M/);
  await past.getByRole('button', { name: 'Delete' }).click();
  await past.getByRole('button', { name: 'Delete from your PC' }).click();
  await expect(phone.getByText('No sessions yet. They are saved on your PC.')).toBeVisible();
  await phone.reload();
  await phone.getByRole('button', { name: 'History' }).click({ timeout: 15_000 });
  await expect(phone.getByText('No sessions yet. They are saved on your PC.')).toBeVisible();
  expect(errors).toEqual([]);
});
