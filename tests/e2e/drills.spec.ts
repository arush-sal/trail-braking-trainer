import { expect, test, type Page } from '@playwright/test';
import { FIREFOX_PW_CRASH } from './browsers';
import { driver, setupSession, type SessionOptions, expectOnlySetupAndHistoryStored } from './input';

// Phase 4 "done when": hold, full-range sweep, progressive and multi-stage guided sessions run end
// to end with the test input driver (tests/e2e/input.ts) following the target, and the results graph actual vs desired for every
// selected channel with numeric accuracy; self-paced timing and freeform accuracy are N/A.
// Runs against the e2e-mode bundle (`make test-e2e`).
type Hook = { snapshot: () => { state: string } | null };
declare global {
  interface Window { __tbtTest?: Hook }
}

function trackOrigins(page: Page) {
  const origins = new Set<string>();
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (u.protocol.startsWith('http')) origins.add(u.hostname);
  });
  return () => [...origins].filter((h) => h !== 'localhost' && h !== '127.0.0.1');
}

const go = (page: Page, view: string) => page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: view }).click();
const state = (page: Page) => () => page.evaluate(() => window.__tbtTest!.snapshot()?.state);

/** follow: the driver tracks the drill target exactly (noise 0) plus `offset` (fraction of travel). */
async function begin(page: Page, follow: boolean, offset = 0) {
  await page.goto('/device');
  await driver(page, 'start', follow ? { follow: true, noise: 0, offset } : {});
  await go(page, 'Train');
}

async function run(page: Page, o: SessionOptions = {}) {
  await setupSession(page, { rounds: 1, countdown: 0, ...o }); // fails on a drill alert (other alerts, e.g. slow input, are environment warnings)
  await expect(page.getByRole('region', { name: 'Session', exact: true }).getByRole('button', { name: /^Start/ })).not.toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('g');
  await expect.poll(state(page), { timeout: 40_000 }).toBe('COMPLETE'); // the spoken brief opens a guided session
  await page.getByRole('link', { name: 'open History' }).click();
  return openResults(page);
}

/** History: the results region with More detail (all metrics) open. */
async function openResults(page: Page) {
  const results = page.getByRole('region', { name: 'Session results' });
  await expect(results).toBeVisible();
  const more = results.locator('details.hmore');
  if (!(await more.evaluate((d: HTMLDetailsElement) => d.open))) await more.locator('summary').click();
  return results;
}

const metricSection = (page: Page, title: string) =>
  page.getByRole('region', { name: 'Session results' }).locator('section', { has: page.getByRole('heading', { name: title, exact: true }) });
/** The round list buttons (the round chooser), in attempt order. */
const roundButtons = (page: Page) => page.getByRole('region', { name: 'Session results' }).getByRole('list', { name: 'Choose a round' }).getByRole('button');

/** Numeric value of a metric row in the given results column (0 = first round/attempt). */
async function metric(page: Page, title: string, row: RegExp, col = 0): Promise<number> {
  const cell = metricSection(page, title).getByRole('row', { name: row }).getByRole('cell').nth(col);
  await expect(cell).toHaveText(/^-?\d+(\.\d+)? pp/);
  return parseFloat((await cell.textContent())!);
}
const mae = (a: string) => new RegExp(`^Mean absolute error.*\\(${a}\\)`);
const bias = (a: string) => new RegExp(`^Bias.*\\(${a}\\)`);

const TIMED: { id: string; type: string; controls: string[] }[] = [
  { id: 'hold-brake-40', type: 'hold', controls: ['brake'] },
  { id: 'sweep-brake-up', type: 'sweep', controls: ['brake'] },
  { id: 'prog-smooth', type: 'progressive', controls: ['brake'] },
  { id: 'stage-direct', type: 'multistage', controls: ['brake', 'steering', 'throttle'] },
];

for (const d of TIMED) {
  test(`timed ${d.type} (${d.id}): completes and graphs desired vs actual for every selected channel`, async ({ page }) => {
    test.setTimeout(60_000);
    const foreign = trackOrigins(page);
    await begin(page, true);
    await run(page, { guided: true, drill: d.id });
    for (const a of d.controls) {
      await expect(page.getByTestId(`path-${a}-desired`).first()).toHaveAttribute('d', /^M[\d.]/);
      await expect(page.getByTestId(`path-${a}-actual`).first()).toHaveAttribute('d', /^M[\d.]/);
    }
    // The driver tracks the target exactly, so every selected channel must be accurate (not just numeric).
    for (const a of d.controls) expect(await metric(page, 'Accuracy', mae(a)), `${a} MAE`).toBeLessThan(5);
    expect(foreign()).toEqual([]);
    await expectOnlySetupAndHistoryStored(page); // storage: device setup and the history database only
  });
}

test('a finished session is saved in this browser: it survives a reload, opens, and Delete all removes it (R-049)', async ({ page }) => {
  test.setTimeout(60_000);
  await begin(page, true);
  await run(page, { guided: true, drill: 'hold-brake-40' });
  const past = page.getByRole('list', { name: 'Past sessions' });
  await expect(past.getByRole('listitem')).toHaveCount(1);
  await page.reload(); // the current results are gone; the saved session stays
  await expect(past.getByRole('listitem')).toHaveCount(1);
  await past.getByRole('listitem').first().locator('summary').click();
  await expect(past.getByRole('region', { name: /^Results, / })).toBeVisible();
  await page.getByRole('button', { name: 'Delete all' }).click();
  await page.getByRole('group', { name: 'Delete all history' }).getByRole('button', { name: 'Delete all' }).click();
  await expect(past.getByRole('listitem')).toHaveCount(0);
  await expectOnlySetupAndHistoryStored(page);
});

test('a constant +10 pp driver offset is measured as ~10 pp mean error with a positive bias', async ({ page }) => {
  test.setTimeout(60_000);
  await begin(page, true, 0.1);
  await run(page, { guided: true, drill: 'hold-brake-40' });
  const m = await metric(page, 'Accuracy', mae('brake'));
  expect(m).toBeGreaterThan(8);
  expect(m).toBeLessThan(12);
  expect(await metric(page, 'Accuracy', bias('brake'))).toBeGreaterThan(8);
});

test('a source gap mid-round marks that attempt invalid; the retried attempt is scored', async ({ page, browserName }) => {
  test.skip(browserName === 'firefox', FIREFOX_PW_CRASH);
  test.setTimeout(60_000);
  await begin(page, true);
  await setupSession(page, { guided: true, drill: 'hold-brake-40', rounds: 1, countdown: 0 });
  await page.keyboard.press('g');
  await expect.poll(state(page), { timeout: 20_000 }).toBe('ACTIVE');
  await page.waitForTimeout(1000);
  await driver(page, 'stop'); // on Train: leaving it would pause the session (ADR 0013)
  await expect.poll(state(page)).toBe('SOURCE_LOST');
  await driver(page, 'start');
  await expect.poll(state(page), { timeout: 40_000 }).toBe('COMPLETE'); // the spoken brief opens a guided session
  await go(page, 'History');
  await openResults(page);
  const rounds = roundButtons(page);
  // Under CPU load a further >500 ms frame gap can invalidate a retry too; every attempt but the last must be invalid.
  const outcomes = await rounds.evaluateAll((bs) => bs.map((b) => b.getAttribute('data-outcome')));
  const labels = await rounds.allTextContents();
  expect(outcomes[0]).toBe('invalidSourceLost');
  expect(labels[0]).toMatch(/^R1\.1 \(round 1, attempt 1\), source lost/);
  expect(outcomes.slice(0, -1).every((o) => o === 'invalidSourceLost')).toBe(true);
  expect(outcomes.at(-1)).toBe('completedTimed');
  expect(labels.at(-1)).toMatch(/^R1\.\d \(round 1, attempt \d\), completed/);
  expect(await metric(page, 'Accuracy', mae('brake'), labels.length - 1)).toBeLessThan(5); // only the completed attempt is scored
});

test('self-paced hold completes automatically and reports timing as N/A', async ({ page }) => {
  test.setTimeout(60_000);
  const foreign = trackOrigins(page);
  await begin(page, true);
  await run(page, { guided: true, drill: 'hold-brake-40-sp' });
  await expect(metricSection(page, 'Timing').getByRole('cell').first()).toHaveText(/^N\/A/);
  expect(foreign()).toEqual([]);
});

test('freeform session reports accuracy as N/A', async ({ page }) => {
  test.setTimeout(60_000);
  const foreign = trackOrigins(page);
  await begin(page, false);
  await run(page, { roundLength: 2 });
  await expect(page.getByTestId('path-brake-actual').first()).toHaveAttribute('d', /^M[\d.]/);
  await expect(metricSection(page, 'Accuracy').getByRole('cell').first()).toHaveText(/^N\/A/);
  expect(foreign()).toEqual([]);
});

test('debrief: choosing round 2 redraws the chart; an applied suggestion changes only the next session setup', async ({ page }) => {
  test.setTimeout(90_000);
  await begin(page, true);
  // Two exact rounds: every within-tolerance > 0.95, so the core suggests the next difficulty preset.
  await run(page, { guided: true, drill: 'hold-brake-40', rounds: 2, rest: 0 });
  const results = page.getByRole('region', { name: 'Session results' });
  const rounds = roundButtons(page);
  await expect(rounds).toHaveCount(2);
  await expect(rounds.first()).toHaveAttribute('aria-current', 'true');
  const actual = results.getByTestId('path-brake-actual').first();
  const before = await actual.getAttribute('d');
  await rounds.nth(1).click();
  await expect(rounds.nth(1)).toHaveAttribute('aria-current', 'true');
  await expect(results.getByRole('heading', { name: /^R2\.1/ })).toBeVisible();
  await expect(actual).not.toHaveAttribute('d', before!);
  await expect(actual).toHaveAttribute('d', /^M[\d.]/);

  const card = results.getByRole('article').filter({ has: page.getByRole('button', { name: /^Appl(y|ied) to next session$/ }) });
  await expect(results.getByRole('alertdialog')).toHaveCount(0); // the confirm is closed by default
  await card.getByRole('button', { name: 'Apply to next session' }).click();
  const confirm = card.getByRole('alertdialog');
  const text = (await confirm.locator('.confirm__title').textContent())!;
  const [, from, to] = text.match(/^Change difficulty from "(\w+)" to "(\w+)" for the next session\?$/)!;
  expect(to).not.toBe(from);
  await confirm.getByRole('button', { name: 'Confirm apply' }).click();
  await expect(card.getByRole('button', { name: 'Applied to next session' })).toBeVisible();

  await go(page, 'Train');
  await page.getByRole('button', { name: 'Change session' }).click();
  const sheet = page.getByRole('dialog', { name: 'Session' });
  await sheet.getByText('Customize drill parameters', { exact: true }).click();
  await expect(sheet.getByLabel('Difficulty')).toHaveValue(to!);
  await page.keyboard.press('Escape');
  await go(page, 'History'); // the finished session's results are untouched
  await expect(roundButtons(page)).toHaveCount(2);
});
