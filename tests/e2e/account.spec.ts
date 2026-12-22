import { createHash, randomBytes } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type { startStack } from '../../apps/api/src/test/stack';

// Optional accounts (R-040..R-043) end to end: the real Worker in workerd, a real D1, the built site
// under its production CSP. Chromium only: WebKit refuses Secure cookies on http://localhost, and
// virtual passkeys need CDP.
test.skip(({ browserName }) => browserName !== 'chromium', 'needs Secure cookies on localhost and CDP');
test.describe.configure({ mode: 'serial' });

let stack: Awaited<ReturnType<typeof startStack>>;
test.beforeAll(async () => { stack = await (await import('../../apps/api/src/test/stack')).startStack(); });
test.afterAll(async () => { await stack?.close(); });
test.beforeEach(async () => {
  stack.mails.length = 0;
  for (const t of ['users', 'email_links', 'email_sends', 'auth_challenges']) await stack.db.prepare(`DELETE FROM ${t}`).run();
});

const region = (page: Page, name: string) => page.getByRole('region', { name, exact: true });

async function signIn(page: Page, email = 'driver@example.com') {
  await page.goto(`${stack.origin}/account`);
  await page.getByRole('textbox', { name: 'Email' }).fill(email);
  await page.getByRole('button', { name: 'Email me a link' }).click();
  await expect(page.getByText('Check your email.')).toBeVisible();
  await page.goto(stack.mails.at(-1)!.link);
  await expect(page).toHaveURL(`${stack.origin}/account/email`); // the token left the address at once
  await expect(page.getByText(email, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  await expect(page).toHaveURL(`${stack.origin}/account`);
}

/** Plays the phone app against the real API. */
async function phoneClaim(page: Page, code: string) {
  const token = randomBytes(32).toString('base64url');
  const tokenHash = createHash('sha256').update(token).digest('base64url');
  const res = await page.request.post(`${stack.origin}/api/pair/claim`, { data: { code, deviceName: 'Pixel 9', tokenHash } });
  expect(res.status()).toBe(200);
  const status = async () => ((await (await page.request.post(`${stack.origin}/api/pair/status`, { headers: { Authorization: `Bearer ${token}` } })).json()) as { state?: string }).state;
  return { confirm: ((await res.json()) as { confirm: string }).confirm, status };
}

test('email link: sign in, stay signed in after a reload, sign out; no CSP or script errors', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (/Content Security Policy/i.test(m.text())) errors.push(m.text()); });
  await signIn(page);
  await page.goto(stack.origin); // signed in here before, so any page knows the account
  await page.getByRole('banner').getByRole('link', { name: 'Account' }).click();
  await expect(page.getByText('driver@example.com', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('link', { name: 'Continue with Google' })).toBeVisible();
  await page.goto(stack.mails[0].link);
  await expect(page.getByRole('alert')).toContainText('expired or was already used');
  expect(errors).toEqual([]);
});

test('Google: a Gmail account signs in; another address must confirm by email first', async ({ page }) => {
  stack.googleUser.claims = {};
  await page.goto(`${stack.origin}/account`);
  await page.getByRole('link', { name: 'Continue with Google' }).click();
  await expect(page.getByText('racer@gmail.com', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();

  stack.googleUser.claims = { sub: 'g-corp', email: 'me@corp.test' };
  await page.getByRole('link', { name: 'Continue with Google' }).click();
  await expect(page.getByText('Open the link in this browser')).toBeVisible();
  await page.goto(stack.mails.at(-1)!.link);
  await expect(page.getByText('Finish signing in with Google as')).toBeVisible();
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('me@corp.test', { exact: true })).toBeVisible();
});

test('passkey: add one, sign out, sign in with it, remove it', async ({ page }) => {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  await signIn(page);
  await page.getByRole('button', { name: 'Add a passkey' }).click();
  const keys = region(page, 'Passkeys');
  await expect(keys.getByText('Not used yet')).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByRole('button', { name: 'Use a passkey' }).click();
  await expect(page.getByText('driver@example.com', { exact: true })).toBeVisible();
  await expect(keys.getByText(/Last used/)).toBeVisible();
  await keys.getByRole('button', { name: /Remove passkey/ }).click();
  await expect(keys.getByRole('listitem')).toHaveCount(0);
});

test('pair a phone: QR, matching number, Allow, then unpair', async ({ page }) => {
  await signIn(page);
  const started = page.waitForResponse('**/api/pair/start');
  await page.getByRole('button', { name: 'Pair a phone' }).click();
  const { code } = (await (await started).json()) as { code: string };
  const sheet = page.getByRole('dialog', { name: 'Pair a phone' });
  await expect(sheet.getByRole('img', { name: 'Pairing QR code' })).toBeVisible();
  const phone = await phoneClaim(page, code);
  await expect(sheet.getByText('Pixel 9')).toBeVisible();
  await expect(sheet.getByText(phone.confirm, { exact: true })).toBeVisible();
  expect(await phone.status()).toBe('pending');
  await sheet.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(sheet.getByRole('status')).toHaveText('Pixel 9 is paired.');
  expect(await phone.status()).toBe('active');
  await sheet.getByRole('button', { name: 'Done' }).click();
  await page.getByRole('button', { name: 'Unpair Pixel 9' }).click();
  await expect(page.getByRole('button', { name: 'Unpair Pixel 9' })).toHaveCount(0);
  expect(await phone.status()).toBeUndefined();
});

test('delete the account: an old sign-in must sign in again, then the typed email deletes it', async ({ page }) => {
  await signIn(page);
  const open = async () => {
    await page.getByText('Delete account').first().click();
    await page.getByRole('textbox', { name: /to confirm/ }).fill('driver@example.com');
    await page.getByRole('button', { name: 'Delete account' }).click();
  };
  await stack.db.prepare('UPDATE web_sessions SET created_at = created_at - 3600000').run();
  await open();
  await expect(page.getByText('sign in again to do that')).toBeVisible();
  await page.getByRole('button', { name: 'Sign in again' }).click();
  await signIn(page);
  await open();
  await expect(page.getByRole('link', { name: 'Continue with Google' })).toBeVisible();
  expect(await stack.db.prepare('SELECT count(*) AS n FROM users').first()).toEqual({ n: 0 });
});
