import { expect, test } from '@playwright/test';

test('version.json is served and matches the footer', async ({ page, request }) => {
  const res = await request.get('/version.json');
  expect(res.ok()).toBe(true);
  const v = await res.json();
  expect(Object.keys(v).sort()).toEqual(['buildTime', 'commit', 'version']);
  expect(v.commit).toMatch(/^[0-9a-f]{40}$/);
  expect(new Date(v.buildTime).toString()).not.toBe('Invalid Date');

  for (const path of ['/', '/guide']) { // deep links are served by the SPA fallback; the footer is global
    await page.goto(path);
    await expect(page.getByTestId('app-version')).toHaveText(`Version ${v.version} (${v.commit.slice(0, 7)})`);
  }
});

test('the footer is at the bottom of the screen on a short page and after the content on a long one', async ({ page }) => {
  const foot = page.getByRole('contentinfo');
  const at = () => foot.evaluate((el) => ({ bottom: Math.round(el.getBoundingClientRect().bottom + scrollY), page: document.documentElement.scrollHeight, screen: innerHeight }));
  for (const [width, height] of [[1366, 1100], [390, 844]] as const) {
    await page.setViewportSize({ width, height });
    await page.goto('/pair');
    await expect(foot).toBeInViewport({ ratio: 1 });
    expect(await at(), `/pair ${width}`).toEqual({ bottom: height, page: height, screen: height }); // and nothing to scroll
    await page.goto('/privacy');
    await expect(page.getByRole('heading', { name: 'Training' })).toBeVisible();
    const long = await at();
    expect(long.bottom, `/privacy ${width}`).toBe(long.page);
    expect(long.page).toBeGreaterThan(height);
    await expect(foot).not.toBeInViewport({ ratio: 1 }); // not pinned over the text
  }
});
