import { expect, test, type Page } from '@playwright/test';
import { noGamepad } from './input';

// The feedback page (R-038) against a mocked /api/feedback: the Worker is not part of the e2e
// preview server. No test hooks, so this also runs on the production bundle.
type Sent = { kind: string; message: string; email?: string; details?: Record<string, unknown>; website: string };
async function mockApi(page: Page, status: number) {
  const sent: Sent[] = [];
  await page.route('**/api/feedback', async (route) => {
    sent.push(route.request().postDataJSON() as Sent);
    await route.fulfill({ status, contentType: 'application/json', body: status === 202 ? '{"ok":true}' : '{"error":"x"}' });
  });
  return sent;
}
const view = (page: Page) => page.getByRole('region', { name: 'Feedback' });

test('footer link opens the feedback page, which sends a report with device details', async ({ page }) => {
  const sent = await mockApi(page, 202);
  await noGamepad(page);
  await page.goto('/');
  await expect(page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Feedback' })).toHaveCount(0);
  await page.getByRole('navigation', { name: 'Site' }).getByRole('link', { name: 'Feedback' }).click();
  await expect(page).toHaveURL(/\/feedback$/);
  await expect(page).toHaveTitle(/^Feedback - /);
  const v = view(page);
  await v.getByRole('textbox', { name: 'Message' }).fill('Brake reads 0% after calibration');
  await v.getByRole('textbox', { name: /Reply email/ }).fill('driver@example.com');
  await expect(v.getByText(/^App: /)).toBeVisible();
  await v.getByRole('button', { name: 'Send' }).click();
  await expect(v.getByRole('status')).toHaveText('Thanks. Your report was sent.');
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ kind: 'bug', message: 'Brake reads 0% after calibration', email: 'driver@example.com', website: '' });
  expect(sent[0].details).toMatchObject({ source: 'gamepad', devices: [] });
  expect(JSON.stringify(sent[0].details)).not.toMatch(/"axes":\[/); // counts only, never live values
});

test('a rate-limited report keeps the text and offers Copy report', async ({ page }) => {
  await mockApi(page, 429);
  await page.goto('/feedback');
  const v = view(page);
  // The error region is mounted from the start (so it is announced) but must not show an empty box.
  expect((await v.locator('[role="alert"]').boundingBox())?.height ?? 0).toBe(0);
  await v.getByRole('textbox', { name: 'Message' }).fill('Pedal jitter at rest');
  await v.getByRole('button', { name: 'Send' }).click();
  await expect(v.getByRole('alert')).toHaveText('Too many reports from here. Try again in a minute.');
  await expect(v.getByRole('textbox', { name: 'Message' })).toHaveValue('Pedal jitter at rest');
  await expect(v.getByRole('button', { name: 'Copy report' })).toBeVisible();
});

test('unticking Include these details sends none', async ({ page }) => {
  const sent = await mockApi(page, 202);
  await page.goto('/feedback');
  const v = view(page);
  await v.getByRole('checkbox', { name: 'Include these details' }).uncheck();
  await v.getByRole('textbox', { name: 'Message' }).fill('An idea');
  await v.getByRole('radio', { name: 'Idea' }).check();
  await v.getByRole('button', { name: 'Send' }).click();
  await expect(v.getByRole('status')).toBeVisible();
  expect(sent[0]).toEqual({ kind: 'idea', message: 'An idea', website: '' });
});

test('Report this device on Device opens a hardware report', async ({ page }) => {
  await page.goto('/device');
  await page.getByRole('link', { name: 'Report this device' }).click();
  await expect(page).toHaveURL(/\/feedback\?kind=hardware$/);
  await expect(view(page).getByRole('radio', { name: 'Hardware report' })).toBeChecked();
});
