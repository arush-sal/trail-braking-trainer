import { expect, test, type Page } from '@playwright/test';
import { driver, setupSession, type DriverOptions } from './input';

// Train view (Cockpit v3 Phase B): the fused stage chip, the live chart, the Change session sheet and
// pause. e2e-mode bundle: the test driver feeds frames through the app's single ingestion boundary.
type Hook = {
  snapshot: () => { state: string } | null; phrases: string[]; voicePaths: { text: string; path: string }[];
  audio: () => { updates: number; alertsScheduled: number; pulses: unknown[] }; keepAlive: () => boolean;
};
declare global {
  interface Window { __tbtTest?: Hook }
}
const state = (page: Page) => () => page.evaluate(() => window.__tbtTest!.snapshot()?.state);
const hero = (page: Page) => page.getByRole('region', { name: 'Session', exact: true });
const chip = (page: Page) => page.locator('.train .stage');

async function start(page: Page, o: Parameters<typeof setupSession>[1], driverOpts: DriverOptions = { follow: true, noise: 0 }) {
  await page.goto('/train');
  await driver(page, 'start', driverOpts);
  await setupSession(page, o);
  await expect(chip(page)).toBeHidden(); // idle: no stage chip
  await expect(hero(page)).toContainText("Press Start when you're ready");
  await page.keyboard.press('g');
}

test('countdown shows the light sequence and numeral, then "Practising" with the drill instruction', async ({ page }) => {
  test.setTimeout(60_000);
  await start(page, { guided: true, drill: 'stage-bs', rounds: 1, countdown: 3 });
  await expect(chip(page)).toHaveAttribute('data-stage', 'prepare'); // the Get ready lead-in first
  await expect(chip(page)).toHaveText(/Get ready/);
  await expect(chip(page)).toHaveAttribute('data-stage', 'countdown', { timeout: 20_000 }); // after the spoken brief
  await expect(chip(page).locator('.stage__group')).toHaveCount(3);
  await expect(chip(page).locator('.stage__n')).toHaveText(/^[123]$/);
  await expect(chip(page).locator('.stage__group.is-lit').first()).toBeVisible();
  await expect(hero(page).locator('.instruction')).toHaveText('Get ready: hold brake 60%');
  await expect(page.getByRole('status').filter({ hasText: /^Countdown, [123]$/ })).toHaveCount(1); // one polite stage status
  await expect(chip(page)).toHaveAttribute('data-stage', 'active', { timeout: 6000 });
  await expect(chip(page)).toHaveText(/Practising/);
  await expect(hero(page)).toContainText('Round 1 of 1');
  await expect(hero(page).locator('.instruction')).toHaveText('Hold brake 60%');
  await expect(hero(page).locator('.next')).toHaveText('Next: release brake 60 to 0 while steering to +50 at 1.5 s');
  await expect(hero(page).locator('.instruction')).toHaveText('Release brake 60 to 0 while steering to +50', { timeout: 4000 });
});

test('Bluetooth keep-alive: sounding from Start through the lead-in and countdown, off when the session ends (ADR 0018)', async ({ page }) => {
  test.setTimeout(60_000);
  const keep = () => page.evaluate(() => window.__tbtTest!.keepAlive());
  await page.goto('/train');
  await driver(page, 'start', { follow: true, noise: 0 });
  await setupSession(page, { guided: true, drill: 'stage-bs', rounds: 1, countdown: 3 });
  await page.getByRole('button', { name: 'Enable sound' }).click();
  await expect(page.getByTestId('session-audio')).toHaveText('running');
  expect(await keep()).toBe(true); // the unlock gesture itself wakes the sink
  await expect.poll(keep, { timeout: 15_000 }).toBe(false); // no session, unlock window over: off
  await page.keyboard.press('g');
  await expect.poll(keep, { timeout: 1_000 }).toBe(true); // within the 375 ms pause, before Get ready
  const seen = new Set<string>();
  while ((await state(page)()) !== 'ACTIVE') {
    seen.add((await state(page)())!);
    expect(await keep()).toBe(true);
    await page.waitForTimeout(50);
  }
  expect([...seen]).toEqual(expect.arrayContaining(['PREPARE', 'COUNTDOWN']));
  expect(await keep()).toBe(true);
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect.poll(state(page)).toBe('ABORTED');
  await expect.poll(keep).toBe(false);
});

test('Disable sound: no tones, pulses, alerts, clips or keep-alive while off; Enable sound resumes them mid-session (ADR 0013)', async ({ page }) => {
  test.setTimeout(60_000);
  const audio = () => page.evaluate(() => {
    const h = window.__tbtTest!, a = h.audio();
    return { updates: a.updates, alerts: a.alertsScheduled, pulses: a.pulses.length, heard: h.voicePaths.filter((p) => p.path === 'clip' || p.path === 'synth').length, keep: h.keepAlive() };
  });
  await page.goto('/train');
  await driver(page, 'start', { follow: true, noise: 0 });
  await setupSession(page, { guided: true, drill: 'stage-bs', rounds: 3, countdown: 1 });
  await page.getByRole('button', { name: 'Enable sound' }).click();
  await expect(page.getByTestId('session-audio')).toHaveText('running');
  await hero(page).getByRole('button', { name: 'Disable sound' }).click();
  await expect(page.getByTestId('session-audio')).toHaveText('off');
  await expect(hero(page)).toContainText('Sound off');
  const off = await audio();
  expect(off.keep).toBe(false); // the unlock window is cut: a real off
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('g');
  await expect.poll(state(page), { timeout: 20_000 }).toBe('ACTIVE'); // Get ready, Go and round start: all silent
  await page.waitForTimeout(1500);
  expect(await audio()).toEqual(off); // nothing scheduled: no tone update, pulse, alert, clip or speech; no keep-alive
  await hero(page).getByRole('button', { name: 'Enable sound' }).click(); // a click: no new gesture needed
  await expect(page.getByTestId('session-audio')).toHaveText('running');
  await expect.poll(async () => (await audio()).updates).toBeGreaterThan(off.updates);
  expect((await audio()).keep).toBe(true); // the session is alive
  await expect.poll(async () => (await audio()).alerts, { timeout: 20_000 }).toBeGreaterThan(off.alerts); // a round end or start
  await expect.poll(async () => (await audio()).heard, { timeout: 20_000 }).toBeGreaterThan(off.heard); // a summary or the next Get ready
});

test('the chart draws the dashed target and the solid actual, with a playhead and riding labels', async ({ page }) => {
  test.setTimeout(60_000);
  await start(page, { guided: true, drill: 'stage-bs', rounds: 3, countdown: 0 });
  const svg = page.getByRole('img', { name: /Target vs actual, brake and steering/ }); // the static layer
  const live = page.locator('.chartp__plot svg.chart--live'); // per-frame layer (aria-hidden)
  for (const c of ['c-b', 'c-s']) {
    await expect(svg.locator(`path.c-target.${c}`)).toHaveAttribute('d', /^M[\d.]+ [\d.]+L/);
    await expect(live.locator(`path.c-actual.${c}`)).toHaveAttribute('d', /^M[\d.]+ [\d.]+L/, { timeout: 20_000 }); // after the spoken brief
  }
  await expect(svg.locator('.c-band')).toHaveCount(2);
  await expect(live.locator('.c-playhead-label text')).toHaveText(/^\d\.\d s$/);
  await expect(live.locator('.c-label--b text')).toHaveText(/^B \d+ \/ \d+$/);
  await expect(page.locator('.chartp__head .readout__v')).toHaveText(/^[+-]?\d+ pp$/);
  await expect(page.locator('.chartp__head .leds')).toBeVisible();
  // Chart details: a text alternative (legend + values table).
  await page.getByText('Chart details', { exact: true }).click();
  await expect(page.getByRole('region', { name: 'Values table' }).getByRole('rowheader', { name: 'B target' })).toBeVisible();
});

test('Esc in the Change session sheet closes the sheet only; the session keeps running', async ({ page }) => {
  test.setTimeout(60_000);
  // Self-paced hold with the driver 0.3 above target: the round never auto-completes.
  await start(page, { guided: true, drill: 'hold-brake-40-sp', countdown: 0 }, { follow: true, noise: 0.01, offset: 0.3 });
  await expect.poll(state(page), { timeout: 20_000 }).toBe('ACTIVE');
  await expect(hero(page).locator('.instruction')).toHaveText('Reach brake 40% and hold');
  await page.getByRole('button', { name: 'Change session' }).click();
  const sheet = page.getByRole('dialog', { name: 'Session' });
  await expect(sheet).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  // Focus returns to the setup line (not the button), so Space toggles pause instead of reopening the sheet (ADR 0013).
  await expect(page.locator('p.setline[tabindex="-1"]')).toBeFocused();
  await page.waitForTimeout(300);
  expect(await state(page)()).toBe('ACTIVE');
  // The More menu: Esc closes it and never stops the session either.
  await hero(page).getByRole('button', { name: 'More' }).click();
  await expect(page.getByRole('menuitem', { name: /Start/ })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: /Resume/ })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(hero(page).getByRole('button', { name: 'More' })).toBeFocused();
  await page.waitForTimeout(300);
  expect(await state(page)()).toBe('ACTIVE');
});

test('pause freezes the values, the trace and the playhead', async ({ page }) => {
  test.setTimeout(60_000);
  await start(page, { guided: true, drill: 'sweep-brake-up', rounds: 1, countdown: 0 }); // brake moves continuously
  await expect.poll(state(page), { timeout: 20_000 }).toBe('ACTIVE');
  await page.waitForTimeout(1000);
  await hero(page).getByRole('button', { name: /^Pause/ }).click();
  await expect.poll(state(page)).toBe('PAUSED');
  await expect(chip(page)).toHaveAttribute('data-stage', 'paused');
  await expect(hero(page).getByRole('button', { name: /^Resume/ })).toBeVisible();
  await page.waitForTimeout(300);
  const read = () => page.evaluate(() => ({
    value: document.querySelector('.train .irow[data-ch="brake"] .irow__v')!.textContent,
    d: document.querySelector('.train path.c-actual.c-b')!.getAttribute('d'),
    head: document.querySelector('.train .c-playhead-label text')!.textContent,
    dev: document.querySelector('.train .chartp__head .readout__v')?.textContent ?? null,
  }));
  const a = await read();
  expect(a.dev).toMatch(/^[+-]?\d+ pp$/); // the deviation readout stays, frozen
  await driver(page, 'set', { offset: 0.2 }); // the input keeps changing underneath
  await page.waitForTimeout(800);
  expect(await read()).toEqual(a);
  await hero(page).getByRole('button', { name: /^Resume/ }).click();
  await expect.poll(state(page)).toBe('ACTIVE');
  await expect.poll(async () => (await read()).head).not.toBe(a.head);
});

test('P opens and closes the Change session sheet (also from inside it); it is not a session command', async ({ page }) => {
  await page.goto('/train');
  const btn = page.getByRole('button', { name: /^Change session/ });
  await expect(btn).toHaveAttribute('aria-keyshortcuts', 'P');
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('p');
  const sheet = page.getByRole('dialog', { name: 'Session' });
  await expect(sheet).toBeVisible();
  await page.keyboard.press('p'); // focus is inside the sheet (its first button)
  await expect(sheet).toHaveCount(0); // focus goes back where it was when P opened it
  // Typing a "p" into a field never toggles it.
  await btn.click();
  await sheet.getByLabel('Rounds', { exact: true }).press('p');
  await expect(sheet).toBeVisible();
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => window.__tbtTest!.snapshot()?.state ?? 'IDLE')).toBe('IDLE');
});

test('after the Change session sheet closes, Space pauses and resumes (focus is on the setup line, not the button)', async ({ page }) => {
  test.setTimeout(60_000);
  // Driver 0.3 above target: the self-paced round never auto-completes while the test runs.
  await start(page, { guided: true, drill: 'hold-brake-40-sp', countdown: 0 }, { follow: true, noise: 0.01, offset: 0.3 });
  await expect.poll(state(page), { timeout: 15_000 }).toBe('ACTIVE');
  for (const close of ['Escape', 'Close'] as const) {
    await page.getByRole('button', { name: /^Change session/ }).click();
    const sheet = page.getByRole('dialog', { name: 'Session' });
    await expect(sheet).toBeVisible();
    if (close === 'Escape') await page.keyboard.press('Escape'); else await sheet.getByRole('button', { name: 'Close' }).click();
    await expect(sheet).toHaveCount(0);
    await expect(hero(page).locator('.setline')).toBeFocused();
    await page.keyboard.press('Space');
    await expect.poll(state(page)).toBe('PAUSED');
    await expect(page.getByRole('dialog', { name: 'Session' })).toHaveCount(0);
    await page.keyboard.press('Space');
    await expect.poll(state(page)).toBe('ACTIVE');
  }
});

test('Retry round from the paused hero: "Retrying round 1.", Get ready, a fresh countdown and attempt; History lists the retried one', async ({ page }) => {
  test.setTimeout(90_000);
  await start(page, { guided: true, drill: 'hold-brake-40', rounds: 1, countdown: 1 });
  await expect.poll(state(page), { timeout: 15_000 }).toBe('ACTIVE');
  await page.waitForTimeout(600);
  await hero(page).getByRole('button', { name: /^Pause/ }).click();
  await expect.poll(state(page)).toBe('PAUSED');
  const retry = hero(page).getByRole('button', { name: /^Retry round/ });
  await expect(retry).toHaveAttribute('aria-keyshortcuts', 'R');
  await expect(hero(page).getByRole('button', { name: /^Resume/ })).toBeVisible();
  await expect(hero(page).getByRole('button', { name: /^Stop/ })).toBeVisible();
  const said = await page.evaluate(() => window.__tbtTest!.phrases.length);
  await retry.click();
  await expect(chip(page)).toHaveAttribute('data-stage', 'prepare'); // the Get ready lead-in, not the paused hero
  await expect(chip(page)).toHaveText(/Get ready/);
  await expect(retry).toBeHidden();
  await expect(hero(page).getByRole('button', { name: /^Pause/ })).toBeVisible();
  await expect.poll(state(page), { timeout: 10_000 }).toBe('COUNTDOWN');
  await expect.poll(state(page), { timeout: 20_000 }).toBe('ACTIVE');
  const lines = await page.evaluate((n) => window.__tbtTest!.phrases.slice(n), said);
  expect(lines[0]).toMatch(/round 1\.$/); // "Retrying round 1." (Engineer varies the opener)
  expect(lines).toContain('Get ready');
  await expect.poll(state(page), { timeout: 30_000 }).toBe('COMPLETE');
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'History' }).click();
  const rounds = page.getByRole('region', { name: 'Session results' }).getByRole('list', { name: 'Choose a round' }).getByRole('button');
  await expect(rounds).toHaveCount(2);
  await expect(rounds.first()).toHaveAttribute('data-outcome', 'retried');
  await expect(rounds.first()).toHaveText(/^R1\.1 \(round 1, attempt 1\), retried/);
  await expect(rounds.last()).toHaveAttribute('data-outcome', 'completedTimed');
  await expect(page.getByText(/1 completed\./)).toBeVisible();
});

for (const [w, h] of [[390, 400], [1366, 657], [1440, 900]] as const) {
  test(`${w}x${h}: the chart does not move vertically from idle through the lead-in, countdown, active, paused and resumed`, async ({ page }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width: w, height: h });
    // Every animation frame: the chart's layout position (document, so scrolling does not count) and the core state.
    await page.addInitScript(() => {
      const out: { state: string; top: number }[] = [];
      (window as unknown as { __chartTops: typeof out }).__chartTops = out;
      const tick = () => {
        const c = document.querySelector('.chartp');
        const s = window.__tbtTest?.snapshot()?.state;
        if (c && s) out.push({ state: s, top: Math.round(c.getBoundingClientRect().top + scrollY) });
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    await start(page, { guided: true, drill: 'hold-brake-40', rounds: 1, countdown: 2 });
    await expect.poll(state(page), { timeout: 15_000 }).toBe('ACTIVE');
    await page.waitForTimeout(500);
    // Pause and resume from the on-screen commands (the hero keys; on phones the sticky command bar).
    const cmds = w > 640 ? hero(page) : page.getByRole('group', { name: 'Session commands' });
    await cmds.getByRole('button', { name: /^Pause/ }).click();
    await expect.poll(state(page)).toBe('PAUSED');
    await expect(hero(page).getByRole('button', { name: /^Retry round/ })).toHaveCount(w > 640 ? 1 : 0); // phones: in More
    await page.waitForTimeout(500);
    await cmds.getByRole('button', { name: /^Resume/ }).click();
    await expect.poll(state(page)).toBe('ACTIVE');
    await page.waitForTimeout(300);
    const tops = await page.evaluate(() => (window as unknown as { __chartTops: { state: string; top: number }[] }).__chartTops);
    const idle = tops.filter((t) => t.state === 'IDLE').at(-1)!.top; // after the setup sheet closed
    const seen = new Set(tops.map((t) => t.state));
    for (const st of ['PREPARE', 'COUNTDOWN', 'ACTIVE', 'PAUSED']) expect(seen, st).toContain(st);
    const moved = tops.filter((t) => t.state !== 'IDLE' && Math.abs(t.top - idle) > 4);
    expect(moved, `chart top at idle ${idle}`).toEqual([]);
  });
}

test('the chart leaving the view pauses training and stops the sound; no auto-resume; Space resumes', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 390, height: 400 }); // short phone (landscape-like): the chart can scroll fully away
  // Self-paced hold with the driver 0.3 above target: the round never auto-completes.
  await start(page, { guided: true, drill: 'hold-brake-40-sp', countdown: 0 }, { follow: true, noise: 0.01, offset: 0.3 });
  // The lead-in re-lays out the hero (keys give way to the stage chip): click once it has settled,
  // or the button moves between pointerdown and click on this short viewport.
  await expect(chip(page)).toHaveAttribute('data-stage', 'prepare');
  await page.getByRole('button', { name: 'Enable sound' }).click();
  await expect(page.getByTestId('session-audio')).toHaveText('running');
  await expect.poll(state(page), { timeout: 20_000 }).toBe('ACTIVE');
  const updates = () => page.evaluate(() => window.__tbtTest!.audio().updates);
  await expect.poll(updates).toBeGreaterThan(0); // tones are being scheduled
  // On this short viewport the hero (with the setup line on its sound row) fills the first screen: bring the
  // chart into view first. Coming into view never pauses.
  await page.evaluate(() => document.querySelector('.chartp')!.scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(400);
  expect(await state(page)()).toBe('ACTIVE');
  // A tiny scroll that leaves the chart mostly visible does not pause.
  await page.mouse.wheel(0, 40);
  await page.waitForTimeout(400);
  expect(await state(page)()).toBe('ACTIVE');
  const said = await page.evaluate(() => window.__tbtTest!.phrases.length);
  await page.evaluate(() => window.scrollTo(0, 0)); // back to the hero: the chart is entirely below the fold
  await expect.poll(state(page)).toBe('PAUSED');
  await page.waitForTimeout(200);
  const frozen = await updates();
  await page.waitForTimeout(800);
  expect(await updates()).toBe(frozen); // no tones scheduled while paused
  expect(await page.evaluate((n) => window.__tbtTest!.phrases.slice(n), said)).toHaveLength(1); // the pause is announced once
  await page.locator('.chartp').scrollIntoViewIfNeeded();
  await expect(hero(page).locator('.hero__outofview')).toHaveText('Paused: chart was out of view. Press Space to resume.');
  await expect(page.locator('.toast').filter({ hasText: 'chart was out of view' })).toHaveCount(1);
  await page.waitForTimeout(500);
  expect(await state(page)()).toBe('PAUSED'); // no auto-resume
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('Space');
  await expect.poll(state(page)).toBe('ACTIVE');
  await expect(hero(page).locator('.hero__outofview')).toHaveCount(0);
  await expect.poll(updates).toBeGreaterThan(frozen); // sound back
});

test('another view pauses training; a sheet over Train does not', async ({ page }) => {
  test.setTimeout(60_000);
  await start(page, { guided: true, drill: 'hold-brake-40-sp', countdown: 0 }, { follow: true, noise: 0.01, offset: 0.3 });
  await expect.poll(state(page), { timeout: 20_000 }).toBe('ACTIVE');
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
  await page.waitForTimeout(500);
  expect(await state(page)()).toBe('ACTIVE');
  await page.keyboard.press('Escape');
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Device' }).click();
  await expect.poll(state(page)).toBe('PAUSED');
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Train' }).click();
  await expect(hero(page).locator('.hero__outofview')).toBeVisible();
  await page.waitForTimeout(300);
  expect(await state(page)()).toBe('PAUSED');
});
