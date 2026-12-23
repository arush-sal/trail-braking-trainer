import { createHash, randomBytes } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type { startStack } from '../../apps/api/src/test/stack';

// Optional accounts (R-040..R-043) end to end: the real Worker in workerd, a real D1, the built site
// under its production CSP. Chromium only: WebKit refuses Secure cookies on http://localhost.
test.skip(({ browserName }) => browserName !== 'chromium', 'needs Secure cookies on localhost');
test.describe.configure({ mode: 'serial' });

let stack: Awaited<ReturnType<typeof startStack>>;
test.beforeAll(async () => { stack = await (await import('../../apps/api/src/test/stack')).startStack(); });
test.afterAll(async () => { await stack?.close(); });
test.beforeEach(async () => {
  stack.mails.length = 0;
  for (const t of ['users', 'email_links', 'email_sends']) await stack.db.prepare(`DELETE FROM ${t}`).run();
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
  await page.getByRole('button', { name: 'Continue signing in' }).click();
  await expect(page).toHaveURL(`${stack.origin}/device`);
  await expect(hint(page)).toBeVisible();
}
const hint = (page: Page) => page.getByRole('complementary', { name: 'Pair your phone' });
const openAccount = (page: Page) => page.getByRole('banner').getByRole('link', { name: 'Account' }).click();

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
  await openAccount(page);
  await expect(page.getByText('driver@example.com', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: 'Email me a link' })).toBeVisible();
  await page.goto(stack.mails[0].link);
  await expect(page.getByRole('alert')).toContainText('expired or was already used');
  expect(errors).toEqual([]);
});

test('the analytics script is not allowed on the pages whose links carry codes', async ({ request }) => {
  const headers = async (path: string) => (await request.get(`${stack.origin}${path}`)).headers();
  expect((await headers('/train'))['content-security-policy']).toContain('cloudflareinsights.com');
  for (const path of ['/account', '/account/email', '/pair']) {
    const h = await headers(path);
    expect(h['content-security-policy'], path).toContain("script-src 'self' 'wasm-unsafe-eval';");
    expect(h['content-security-policy'], path).not.toContain('cloudflareinsights');
    expect(h['cache-control'], path).toContain('no-transform');
  }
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
  await expect(hint(page)).toHaveCount(0); // done: nothing left to suggest
  await openAccount(page);
  await page.getByRole('button', { name: 'Unpair Pixel 9' }).click();
  await expect(page.getByRole('button', { name: 'Unpair Pixel 9' })).toHaveCount(0);
  expect(await phone.status()).toBeUndefined();
});

test('delete the account: an old sign-in must sign in again, then the typed email deletes it', async ({ page }) => {
  await signIn(page);
  const open = async () => {
    await openAccount(page);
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
  await expect(page.getByRole('button', { name: 'Email me a link' })).toBeVisible();
  expect(await stack.db.prepare('SELECT count(*) AS n FROM users').first()).toEqual({ n: 0 });
});
