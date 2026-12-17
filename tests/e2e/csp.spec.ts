import { readFileSync, statSync } from 'node:fs';
import { WEBKIT_CSP } from './browsers';
import { fakeGamepad, mapFakeBrake, openCoreStatus, closeSettings, openDeviceSheet, setupSession } from './input';
import { extname, join, normalize } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

// Serves the PRODUCTION bundle (apps/web/dist, built by `make test-e2e`) with the headers from
// apps/web/public/_headers applied the way Cloudflare does (every matching rule; "/x/*" is a
// prefix), so the real CSP is enforced on the real bytes: app + Go WASM + Web Audio + results.
const DIST = join(process.cwd(), 'apps/web/dist'); // playwright runs from the repo root
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2', '.mp3': 'audio/mpeg', '.txt': 'text/plain; charset=utf-8',
};

function loadRules(): [string, Record<string, string>][] {
  const rules: [string, Record<string, string>][] = [];
  for (const line of readFileSync(join(DIST, '_headers'), 'utf8').split('\n')) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (!/^\s/.test(line)) rules.push([line.trim(), {}]);
    else {
      const i = line.indexOf(':');
      rules.at(-1)![1][line.slice(0, i).trim()] = line.slice(i + 1).trim();
    }
  }
  return rules;
}
const headersFor = (rules: ReturnType<typeof loadRules>, path: string) =>
  Object.assign({}, ...rules.filter(([p]) => (p.endsWith('/*') ? path.startsWith(p.slice(0, -1)) : path === p)).map(([, h]) => h)) as Record<string, string>;

async function serveDist(page: Page, tweakCsp: (csp: string) => string = (c) => c) {
  const rules = loadRules();
  await page.route(`http://localhost:${process.env.E2E_PORT ?? 4173}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    let file = join(DIST, normalize(path === '/' ? '/index.html' : path));
    try {
      if (!statSync(file).isFile()) throw new Error();
    } catch {
      file = join(DIST, 'index.html'); // SPA fallback, like Pages without a 404.html
    }
    const h = headersFor(rules, path);
    h['Content-Security-Policy'] = tweakCsp(h['Content-Security-Policy']!);
    return route.fulfill({ path: file, headers: { ...h, 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream' } });
  });
  await page.addInitScript(() => {
    const w = window as unknown as { __csp: string[] };
    w.__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => w.__csp.push(`${e.effectiveDirective} ${e.blockedURI}`));
  });
}
const violations = (page: Page) => page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);

test('production bundle loads under the _headers CSP: WASM core and audio run; only the intended requests are blocked', async ({ page, browserName }) => {
  test.skip(browserName === 'webkit', WEBKIT_CSP);
  const consoleErrors: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  await serveDist(page);
  const res = await page.goto('/train'); // deep link: SPA fallback serves index.html
  expect(res!.headers()['content-security-policy']).toContain("'wasm-unsafe-eval'");
  const sheet = await openCoreStatus(page); // the Change session <dialog> sheet, More options
  await expect(sheet.getByTestId('wasm-version')).toHaveText(/^(?!--$)(?!error)\S.*/, { timeout: 10_000 });
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Enable sound' }).click();
  await expect(page.getByTestId('session-audio')).toHaveText('running');
  await page.getByRole('button', { name: 'Disable sound' }).click(); // every enable has a disable
  await expect(page.getByTestId('session-audio')).toHaveText('off');
  await page.getByRole('button', { name: 'Enable sound' }).click();
  await expect(page.getByTestId('session-audio')).toHaveText('running');
  expect(await violations(page)).toEqual([]);

  // connect-src: a collector WebSocket on loopback is allowed (the connection itself fails: nothing listens);
  // a third-party HTTP request is blocked by the policy before it reaches the network.
  const probe = await page.evaluate(async () => {
    let ws = 'allowed';
    try { new WebSocket('ws://127.0.0.1:9/v1/inputs').close(); } catch (e) { ws = (e as Error).name; }
    const http = await fetch('https://example.com/').then(() => 'fetched', () => 'blocked');
    return { ws, http };
  });
  expect(probe).toEqual({ ws: 'allowed', http: 'blocked' });
  await expect.poll(() => violations(page)).toEqual(['connect-src https://example.com/']);
  expect(consoleErrors.filter((t) => !/example\.com|127\.0\.0\.1:9/.test(t))).toEqual([]);
});

test('a gamepad session runs to the results graphs under the CSP without violations', async ({ page, browserName }) => {
  // WebKit (WPE): not re-verified since the Firefox main-thread stall fix (announcer voice cache); see docs/validation-log.md.
  test.skip(browserName === 'webkit', 'session too slow in this headless WebKit setup (not re-verified)');
  test.setTimeout(60_000);
  // No test hooks in this bundle: a fake Gamepad drives the real Gamepad adapter (tests/e2e/input.ts).
  await fakeGamepad(page, { sweep: true });
  await serveDist(page);
  const clips: string[] = []; // Built-in voice clips (ADR 0015): fetched under connect-src 'self', decoded and played
  page.on('requestfinished', (r) => { if (r.url().endsWith('.mp3')) clips.push(new URL(r.url()).pathname); });
  await page.goto('/device');
  await mapFakeBrake(page);
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Train' }).click();
  await page.getByRole('button', { name: 'Enable sound' }).click();
  await setupSession(page, { rounds: 1, countdown: 0, roundLength: 2 }); // the Change session sheet opens and closes
  // The native More menu opens and closes (Esc returns focus to its button).
  const hero = page.getByRole('region', { name: 'Session', exact: true });
  await hero.getByRole('button', { name: 'More' }).click();
  await expect(page.getByRole('menu', { name: 'More commands' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('g');
  // The live chart renders (per-frame SVG attribute writes) and the gauges fill via CSSOM.
  await expect(page.locator('.train path.c-actual.c-b')).toHaveAttribute('d', /^M[\d.]+ [\d.]+L/, { timeout: 10_000 });
  await expect(page.locator('.train .c-playhead-label text')).toHaveText(/^\d+\.\d s$/);
  // Preload starts when the AudioContext reports running and fetches asynchronously, so wait for a
  // finished clip response instead of assuming it beat the chart (CI Firefox ran this in 2.3 s).
  await expect.poll(() => clips.length, { timeout: 10_000 }).toBeGreaterThan(0);
  expect(clips.every((c) => /^\/assets\/[\w-]+\.mp3$/.test(c))).toBe(true);
  expect(await violations(page)).toEqual([]);
  await page.getByRole('link', { name: 'open History' }).click({ timeout: 20_000 });
  const results = page.getByRole('region', { name: 'Session results' });
  await expect(results).toBeVisible({ timeout: 20_000 });
  // The last attempt is the completed one (on this host the fake pad can drop the first attempt as source lost).
  await results.getByRole('list', { name: 'Choose a round' }).getByRole('button').last().click();
  await expect(results.locator('path.c-actual').first()).toBeVisible();
  // Open every History disclosure (chart tools with the data table, More detail with a compare overlay):
  // React inline styles (CSSOM) are allowed by style-src 'self'.
  await results.getByText('Chart tools', { exact: true }).click();
  await results.getByRole('switch', { name: 'Data table' }).click();
  await expect(results.getByRole('table').first()).toBeVisible();
  await results.locator('details.hmore > summary').click();
  await results.getByRole('switch', { name: /Metric details/ }).click();
  await results.getByRole('checkbox', { name: 'Overlay round 1', exact: true }).check();
  await expect(results.getByTestId('overlay-path-r1')).toBeVisible();
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Main' }).click();
  await expect(page.getByRole('figure', { name: /live input/ })).toBeVisible(); // the fake gamepad is live
  await page.getByRole('button', { name: 'Pause live view' }).click();
  expect(await violations(page)).toEqual([]);
});

test('Device: Detect brake, Calibrate range and Stop on a fake gamepad; the gauge moves; every settings sheet opens without CSP violations', async ({ page, browserName }) => {
  test.skip(browserName === 'webkit', WEBKIT_CSP);
  await fakeGamepad(page, { sweep: true }); // axis 0 sweeps -1..1 (2 s sine): Detect sees it move
  await serveDist(page);
  await page.goto('/device');
  await expect(page.getByRole('heading', { name: 'Set up your rig', level: 1 })).toBeVisible();
  const card = page.getByRole('region', { name: 'Brake', exact: true });
  await expect(card.getByText('unmapped', { exact: true })).toBeVisible();
  await card.getByRole('button', { name: 'Detect brake' }).click();
  await expect(card.getByText('uncalibrated', { exact: true })).toBeVisible({ timeout: 5000 }); // mapped to the moved axis
  await card.getByRole('button', { name: 'Calibrate brake range' }).click();
  await expect(card.getByText('capturing', { exact: true })).toBeVisible();
  await expect(card.locator('.rbar__seen')).toBeVisible(); // capture progress on the range bar
  await page.waitForTimeout(2200); // one full sweep
  await card.getByRole('button', { name: 'Stop and save brake range' }).click();
  await expect(card.getByText('calibrated', { exact: true })).toBeVisible();
  // The gauge moves: the value and its CSSOM fill change while the axis sweeps.
  const value = page.getByTestId('norm-brake');
  const fill = () => card.locator('.pedal').evaluate((el) => getComputedStyle(el).getPropertyValue('--v'));
  const a = [await value.textContent(), await fill()];
  await expect.poll(async () => [await value.textContent(), await fill()]).not.toEqual(a);
  await expect(value).toHaveText(/^\d+%$/);
  await expect(page.getByRole('link', { name: /Pick input, done/ })).toBeVisible(); // live input
  await expect(page.getByRole('link', { name: /Calibrate, done/ })).toBeVisible();
  for (const [btn, title] of [['Check sound', 'Sound'], ['Customize keys', 'Keys'], ['Set up voice', 'Voice commands'], ['Change speech', 'Speech'], ['Diagnostics', 'Diagnostics']] as const) {
    const sheet = await openDeviceSheet(page, btn, title);
    if (title === 'Diagnostics') await expect(sheet.getByTestId('raw-axis-0')).toHaveText(/^-?\d\.\d{3}$/);
    if (title === 'Sound') { // tone style and beep sounds, with a Preview (synthesised: no fetch, no worklet)
      await sheet.getByRole('button', { name: 'Enable sound' }).click();
      await expect(sheet.getByText('Sound on', { exact: true })).toBeVisible();
      await sheet.getByRole('button', { name: 'Disable sound' }).click();
      await expect(sheet.getByText('Sound off', { exact: true })).toBeVisible();
      await sheet.getByRole('button', { name: 'Enable sound' }).click();
      await expect(sheet.getByText('Sound on', { exact: true })).toBeVisible();
      await sheet.getByLabel('Steering beep sound').selectOption('glass');
      await sheet.getByRole('button', { name: 'Preview steering' }).click();
      await expect(sheet.getByRole('group', { name: 'Tone style' })).toBeVisible();
    }
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    await expect(page.getByRole('button', { name: btn, exact: true })).toBeFocused();
  }
  await closeSettings(page); // Settings and each sheet above it opened with no CSP violation
  // More options (restyled tiles, cards, switches, sliders): the preview audio toggles on and off.
  await page.getByText('More options', { exact: true }).click();
  const pitch = page.getByRole('region', { name: 'Audio check' });
  await expect(pitch.getByRole('button', { name: 'Play preview tone' })).toBeDisabled();
  await pitch.getByRole('button', { name: 'Turn preview audio on' }).click();
  await expect(pitch.getByTestId('audio-state')).toHaveText('running');
  await pitch.getByRole('button', { name: 'Play preview tone' }).click();
  await pitch.getByRole('button', { name: 'Turn preview audio off' }).click();
  await expect(pitch.getByTestId('audio-state')).toHaveText('suspended');
  await expect(page.getByRole('region', { name: 'Sonification check' }).getByRole('switch', { name: 'Preview mute' })).toBeVisible();
  expect(await violations(page)).toEqual([]);
});

test('self-hosted fonts load and a <dialog> sheet opens and closes under the CSP without violations', async ({ page, browserName }) => {
  test.skip(browserName === 'webkit', WEBKIT_CSP);
  const fonts: { url: string; status: number; type: string }[] = [];
  page.on('response', (r) => { if (r.url().endsWith('.woff2')) fonts.push({ url: new URL(r.url()).pathname, status: r.status(), type: r.headers()['content-type'] ?? '' }); });
  await page.setViewportSize({ width: 390, height: 844 }); // the Menu sheet is the phone navigation
  await serveDist(page);
  await page.goto('/');
  const loaded = await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(['400 16px "Atkinson Hyperlegible"', 'italic 400 16px "Atkinson Hyperlegible"', '700 16px "Atkinson Hyperlegible"',
      '500 16px "Barlow Condensed"', '600 16px "Barlow Condensed"', '700 16px "Barlow Condensed"'].map((f) => document.fonts.load(f, '0123')));
    const w = (x: string) => ({ normal: '400', bold: '700' })[x] ?? x;
    return [...document.fonts].filter((f) => f.status === 'loaded').map((f) => `${f.family.replaceAll('"', '')} ${f.style} ${w(f.weight)}`).sort();
  });
  expect(loaded).toEqual([
    'Atkinson Hyperlegible italic 400', 'Atkinson Hyperlegible normal 400', 'Atkinson Hyperlegible normal 700',
    'Barlow Condensed normal 500', 'Barlow Condensed normal 600', 'Barlow Condensed normal 700',
  ].sort());
  expect(fonts.length).toBe(6);
  expect(fonts.every((f) => f.status === 200 && f.type === 'font/woff2' && f.url.startsWith('/assets/'))).toBe(true);

  const menu = page.getByRole('button', { name: 'Menu' });
  await menu.click();
  const sheet = page.getByRole('dialog', { name: 'Menu' });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole('link', { name: 'Device' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(menu).toBeFocused();
  await page.getByRole('button', { name: 'Menu' }).click();
  await page.getByRole('dialog', { name: 'Menu' }).getByRole('link', { name: 'Guide' }).click();
  await expect(page.getByRole('heading', { name: 'Guide', level: 1 })).toBeFocused();
  for (const s of ['Why it works', 'Common mistakes and fixes']) await page.getByText(s, { exact: true }).click();
  await expect(page.getByText('Snapping off the brake')).toBeVisible();
  expect(await violations(page)).toEqual([]);
});

test('control: without wasm-unsafe-eval the same CSP blocks the Go core and the app says so', async ({ page, browserName }) => {
  test.skip(browserName === 'webkit', WEBKIT_CSP);
  await serveDist(page, (c) => c.replace(" 'wasm-unsafe-eval'", ''));
  await page.goto('/train');
  await expect(page.getByTestId('wasm-status')).toHaveText('error', { timeout: 10_000 });
  await expect(page.getByRole('alert').first()).toContainText('The training core could not load');
  expect((await violations(page)).some((v) => v.startsWith('script-src') || v.startsWith('wasm'))).toBe(true);
});
