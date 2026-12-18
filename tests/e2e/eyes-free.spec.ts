import { expect, test, type Page } from '@playwright/test';
import { FIREFOX_VOICE_DOM } from './browsers';
import { closeSettings, driver, fakeGamepad, mapFakeBrake, openDeviceSheet, setupSession } from './input';

// Phase 3 "done when": a synthetic input (the e2e test driver, tests/e2e/input.ts) completes a multi-round session eyes-free; overlap alerts
// immediately and the session continues; commands work from the keyboard without visible controls.
// Runs against the e2e-mode bundle (`make test-e2e`), the only build that carries window.__tbtTest.
type Hook = {
  phrases: string[];
  voicePaths: { text: string; path: 'clip' | 'synth' | 'live' | 'dropped' }[];
  alerts: { kind: string; latencyMs: number; scheduled: boolean }[];
  events: { kind: string; to?: string; outcome?: string }[];
  snapshot: () => { state: string } | null;
  audio: () => { state: string; updates: number; alertsScheduled: number; style: string; now: number; pulses: Beep[] };
};
type Beep = { ch: string; t: number; end: number; freq: number };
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

/** Screen-based setup (allowed by the spec), then focus is dropped: from here on only keys. */
async function setup(page: Page, drill: string, rounds: number, followOffset = 0, countdown = 1) {
  await page.goto('/device');
  await driver(page, 'start', { follow: true, offset: followOffset });
  // Playwright's Firefox (speech-dispatcher) and WebKit builds on Linux report no local voice, so
  // spoken summaries are withheld by design until the user consents to network voices. Consent
  // there so the summary assertions run; Chromium keeps the default (local voices only).
  if (page.context().browser()?.browserType().name() !== 'chromium') {
    const sheet = await openDeviceSheet(page, 'Change speech', 'Speech');
    await sheet.getByRole('checkbox', { name: /Allow network voices/ }).check();
    await page.keyboard.press('Escape');
    await closeSettings(page);
  }
  await go(page, 'Train');
  await setupSession(page, { guided: true, drill: { label: drill }, rounds, rest: 1, countdown }); // fails on a drill alert
  await page.getByRole('button', { name: 'Enable sound' }).click();
  await expect(page.getByTestId('session-audio')).toHaveText('running');
  await expect(page.getByRole('button', { name: 'Enable sound' })).toHaveCount(0); // running: only a subtle state
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
}

/** A graded Engineer round line carries a measured cue: a number with its unit, or praise backed by the error thresholds. */
const GRADED_CUE = /\d+(\.\d)? (over|under|off|seconds?|percent)\b|\bdown (from|to) \d|\bmega\b|\bclean\b/i;
const go = (page: Page, view: string) => page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: view }).click();
const state = (page: Page) => () => page.evaluate(() => window.__tbtTest!.snapshot()?.state);
const hook = (page: Page) => page.evaluate(() => ({ ...window.__tbtTest!, audio: window.__tbtTest!.audio() }));

test('eyes-free guided session: keyboard start, overlap alert, session completes', async ({ page, browserName }) => {
  test.skip(browserName === 'firefox', FIREFOX_VOICE_DOM);
  test.setTimeout(60_000);
  const foreign = trackOrigins(page);
  await setup(page, 'Full trail brake (timed, B+S+T)', 2, 0, 3);

  await page.keyboard.press('g');
  await expect.poll(state(page), { timeout: 30_000 }).toBe('ACTIVE'); // facts, the two-sentence brief (~11 s clip), then Get ready and Go
  await page.waitForTimeout(1500); // into round 1
  const updatesBefore = (await hook(page)).audio.updates;
  await driver(page, 'injectOverlap'); // from Train: leaving it pauses the session (ADR 0013)
  await expect.poll(state(page), { timeout: 30_000 }).toBe('COMPLETE');

  const t = await hook(page);
  // Continuous audio was actually scheduled on a running AudioContext throughout the session.
  expect(t.audio.state).toBe('running');
  expect(t.audio.updates).toBeGreaterThan(updatesBefore + 100);
  // Exactly one overlap alert for one episode, scheduled on the AudioContext within 100 ms of the overlapping frame.
  expect(t.events.filter((e) => e.kind === 'overlapOnset')).toHaveLength(1);
  const overlap = t.alerts.filter((a) => a.kind === 'overlap');
  expect(overlap).toHaveLength(1);
  expect(overlap[0]!.scheduled).toBe(true);
  expect(overlap[0]!.latencyMs).toBeLessThan(100);
  expect(t.alerts.every((a) => a.scheduled)).toBe(true);
  expect(t.audio.alertsScheduled).toBe(t.alerts.length);
  // The overlap did not abort or invalidate the round.
  expect(t.events.filter((e) => e.kind === 'roundEnded').map((e) => e.outcome)).toEqual(['completedTimed', 'completedTimed']);
  expect(t.events.filter((e) => e.kind === 'stateChanged' && (e.to === 'ABORTED' || e.to === 'SOURCE_LOST'))).toEqual([]);
  expect(t.alerts.map((a) => a.kind)).toEqual(expect.arrayContaining(['round-start', 'round-end', 'session-complete']));
  // Spoken cues were issued (browser speech output itself is not verified here). The default
  // Engineer voice style varies its wording (random seed per page), so the facts are asserted:
  // each graded round leads with one measured cue (a number backs corrections, praise needs none);
  // the metric dump stays on screen.
  expect(t.phrases[0]).toContain('Full trail brake. 2 rounds. 1 second rest.');
  // Then the session brief from the drill's phases, before the first Get ready, and never again.
  const BRIEF = 'Hold the brake at 70 percent, then ease off to zero as you steer in to 50 percent. Unwind the steering as you squeeze the throttle to 80 percent, then hold the throttle.';
  expect(t.phrases.slice(1, 4).map((p) => p.replace(/^Go\b.*/, 'Go'))).toEqual([BRIEF, 'Get ready', 'Go']);
  expect(t.phrases.filter((p) => p === BRIEF)).toHaveLength(1);
  // Every round's countdown is exactly Get ready, Go (countdown 3 s; owner: no Set); no number is spoken. Timing: the "every countdown" test.
  const spokenCountdown = t.phrases.filter((p) => /^(Get ready|Set|\d+|Go\b.*)$/.test(p)).map((p) => p.replace(/^Go\b.*/, 'Go'));
  expect(spokenCountdown).toEqual(['Get ready', 'Go', 'Get ready', 'Go']);
  // Each round summary is a graded line (not the outcome-only fallback): it carries a measured cue.
  for (const n of [1, 2]) {
    const line = t.phrases.find((p) => new RegExp(`\\bround ${n}\\b`, 'i').test(p) && !/session/i.test(p));
    expect(line, `round ${n} summary`).toMatch(GRADED_CUE);
  }
  expect(t.phrases.filter((p) => /mean error|spread of|within|consistent/i.test(p))).toEqual([]);
  const end = t.phrases.at(-1)!;
  expect(end).toMatch(/session/i);
  expect(end).toMatch(/\bround [12]\b/i); // best round named (two graded rounds)
  expect(end).toMatch(/spread (between rounds )?about \d+(\.\d)? points?/i); // round-to-round spread, in points
  expect(end).not.toMatch(/completed/); // both rounds completed: no counts in Engineer
  expect(t.phrases.filter((p) => p.length > 250)).toEqual([]); // spoken feedback stays short enough to hear
  expect(t.phrases.join(' ')).not.toMatch(/overlap/i);

  expect(foreign()).toEqual([]);
});

test('Built-in voice: Get ready and Go play as pre-rendered clips, never through speechSynthesis', async ({ page, browserName }) => {
  test.skip(browserName === 'firefox', FIREFOX_VOICE_DOM);
  test.setTimeout(60_000);
  await page.addInitScript(() => {
    const w = window as unknown as { __synthSaid: string[] };
    w.__synthSaid = [];
    const speak = speechSynthesis.speak.bind(speechSynthesis);
    speechSynthesis.speak = (u: SpeechSynthesisUtterance) => { w.__synthSaid.push(u.text); speak(u); };
  });
  const clipRequests: string[] = [];
  page.on('response', (r) => { if (r.url().endsWith('.mp3')) clipRequests.push(`${r.status()} ${new URL(r.url()).pathname}`); });
  await setup(page, '40% brake hold (timed, B)', 1, 0, 3);
  await page.keyboard.press('g');
  await expect.poll(state(page), { timeout: 10_000 }).toBe('ACTIVE');
  await expect.poll(() => page.evaluate(() => window.__tbtTest!.voicePaths.some((p) => /^Go\b/.test(p.text)))).toBe(true);
  const t = await hook(page);
  const synthSaid = await page.evaluate(() => (window as unknown as { __synthSaid: string[] }).__synthSaid);
  // The phrase tap still records the exact text; the path field says how it was delivered.
  expect(t.phrases).toEqual(expect.arrayContaining(['Get ready', expect.stringMatching(/^Go\b/)]));
  expect(t.phrases).not.toContain('Set');
  const countdown = t.voicePaths.filter((p) => /^(Get ready|Set|\d+|Go\b.*)$/.test(p.text));
  expect(countdown.map((p) => `${p.text.replace(/^Go\b.*/, 'Go')}:${p.path}`)).toEqual(['Get ready:clip', 'Go:clip']); // countdown 3 s
  expect(synthSaid.filter((x) => /^(Get ready|Set|\d+|Go\b.*)$/.test(x))).toEqual([]);
  // Hashed same-origin files (never data: URLs).
  expect(clipRequests.length).toBeGreaterThan(0);
  expect(clipRequests.every((r) => /^200 \/assets\/[\w-]+\.mp3$/.test(r))).toBe(true);
});

test('every countdown is Get ready, Go: no numbers spoken, the core still counts 3, 2, 1', async ({ page, browserName }) => {
  test.skip(browserName === 'firefox', FIREFOX_VOICE_DOM);
  test.setTimeout(60_000);
  // Page-side stopwatch: when each countdown phrase was issued and when the core entered COUNTDOWN / ACTIVE (5 ms resolution).
  await page.addInitScript(() => {
    const w = window as unknown as { __marks: { what: string; t: number }[] };
    w.__marks = [];
    let said = 0;
    let last = '';
    setInterval(() => {
      const h = (window as unknown as { __tbtTest?: { phrases: string[]; snapshot: () => { state: string } | null } }).__tbtTest;
      if (!h) return;
      for (; said < h.phrases.length; said++) w.__marks.push({ what: h.phrases[said]!.replace(/^Go\b.*/, 'Go'), t: performance.now() });
      const st = h.snapshot()?.state ?? '';
      if (st !== last) w.__marks.push({ what: `state:${st}`, t: performance.now() });
      last = st;
    }, 5);
  });
  await setup(page, '40% brake hold (timed, B)', 1, 0, 3);
  await page.keyboard.press('g');
  await expect.poll(state(page), { timeout: 10_000 }).toBe('ACTIVE');
  await expect.poll(() => page.evaluate(() => window.__tbtTest!.phrases.some((p) => /^Go\b/.test(p)))).toBe(true);
  const t = await hook(page);
  expect(t.phrases[0]).toContain('40% brake hold.');
  // The brief, then the whole spoken countdown, in order, with nothing between them and no number anywhere.
  const lead = t.phrases.slice(1, 4).map((p) => p.replace(/^Go\b.*/, 'Go'));
  expect(lead).toEqual(['Hold the brake at 40 percent.', 'Get ready', 'Go']);
  expect(t.voicePaths.find((p) => p.text === 'Hold the brake at 40 percent.')?.path).toBe('clip'); // the pre-rendered Cori clip
  expect(t.phrases.filter((p) => /^\d+$/.test(p))).toEqual([]);
  expect(t.phrases.filter((p) => p === 'Get ready' || p === 'Set')).toEqual(['Get ready']); // never a Set
  // The core still counts 3, 2, 1 (the chip lights); Go comes from the app's own timer.
  expect(t.events.filter((e) => e.kind === 'countdown')).toHaveLength(3);
  const paths = t.voicePaths.filter((p) => /^(Get ready|Set|\d+|Go\b.*)$/.test(p.text)).map((p) => `${p.text.replace(/^Go\b.*/, 'Go')}:${p.path}`);
  expect(paths).toEqual(['Get ready:clip', 'Go:clip']); // nothing dropped
  // Timing (countdown 3 s): nothing with the "2" light, Go with the "1" light (~2 s after COUNTDOWN), nothing at lights out (~3 s).
  const marks = await page.evaluate(() => (window as unknown as { __marks: { what: string; t: number }[] }).__marks);
  const at = (what: string, from = 0) => marks.filter((m) => m.t >= from && m.what === what)[0]?.t ?? NaN;
  for (const entry of marks.filter((m) => m.what === 'state:COUNTDOWN')) {
    const goT = at('Go', entry.t);
    const lightsOut = at('state:ACTIVE', entry.t);
    expect(goT - entry.t, 'Go ~2 s after countdown entry').toBeGreaterThan(1850);
    expect(goT - entry.t).toBeLessThan(2150);
    expect(marks.filter((m) => m.t >= entry.t && m.t < goT && !m.what.startsWith('state:')), 'nothing spoken between entry and Go').toEqual([]);
    expect(lightsOut - goT, 'Go ~1 s before lights out').toBeGreaterThan(850);
    expect(lightsOut - goT).toBeLessThan(1150);
  }
  expect(marks.filter((m) => m.what === 'state:COUNTDOWN')).toHaveLength(1);
});

test('a resting gamepad under main-thread jank is never lost: Get ready, Go once each, all clips', async ({ page, browserName }) => {
  test.skip(browserName === 'firefox', FIREFOX_VOICE_DOM);
  test.setTimeout(60_000);
  // The real Gamepad adapter path: a connected pedal at rest (timestamp frozen, value constant), and
  // 60 ms long tasks every 250 ms during the lead-in and countdown only, so polls run late there (once
  // flagged as gaps and reported as source loss). Stopped at ACTIVE: no stall can reach the core's limit there.
  await fakeGamepad(page, { axes: [-0.4, 0, 0, 0], resting: true });
  await page.goto('/device');
  await mapFakeBrake(page);
  await page.waitForTimeout(3000); // seconds with no new device timestamp
  await go(page, 'Train');
  await setupSession(page, { rounds: 1, countdown: 3, roundLength: 4 });
  await page.getByRole('button', { name: 'Enable sound' }).click();
  await expect(page.getByTestId('session-audio')).toHaveText('running');
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.evaluate(() => {
    const id = setInterval(() => {
      const st = window.__tbtTest!.snapshot()?.state;
      if (st !== 'IDLE' && st !== 'PREPARE' && st !== 'COUNTDOWN') return clearInterval(id);
      if (st === 'IDLE') return; // until Start lands
      const end = performance.now() + 60;
      while (performance.now() < end); // a main-thread long task
    }, 250);
  });
  await page.keyboard.press('g');
  await expect.poll(state(page), { timeout: 15_000 }).toBe('ACTIVE');
  await page.waitForTimeout(2000); // into the round
  const t = await hook(page);
  expect(t.events.filter((e) => e.kind === 'stateChanged' && e.to === 'SOURCE_LOST')).toEqual([]);
  expect(t.phrases.filter((p) => /lost|restored/i.test(p))).toEqual([]);
  const lead = t.voicePaths.filter((p) => /^(Get ready|Set|\d+|Go\b.*)$/.test(p.text)).map((p) => `${p.text.replace(/^Go\b.*/, 'Go')}:${p.path}`);
  expect(lead).toEqual(['Get ready:clip', 'Go:clip']);
  // Genuine loss still lands quickly: unplug the pad.
  await page.evaluate(() => Object.defineProperty(Navigator.prototype, 'getGamepads', { configurable: true, value: () => [null, null, null, null] }));
  await expect.poll(state(page), { timeout: 1000 }).toBe('SOURCE_LOST');
});

test('keyboard-only commands: pause, resume, complete (self-paced), skip, stop', async ({ page, browserName }) => {
  test.skip(browserName === 'firefox', FIREFOX_VOICE_DOM); // passes alone (2/2), flaky under 4 workers (1/3)
  test.setTimeout(60_000);
  const foreign = trackOrigins(page);
  // The driver holds 0.3 above the 40% target, so auto-completion never fires; rounds end by command only.
  await setup(page, 'Self-paced 40% brake hold (self-paced, B)', 3, 0.3);
  const s = state(page);

  await page.keyboard.press('g');
  await expect.poll(s, { timeout: 10_000 }).toBe('ACTIVE');
  await page.waitForTimeout(1000); // into round 1: enough of the attempt for a graded summary (never rely on poll timing)
  await page.keyboard.press('Space');
  await expect.poll(s).toBe('PAUSED');
  await page.keyboard.press('Space');
  await expect.poll(s).toBe('ACTIVE');
  await page.keyboard.press('Enter'); // complete round 1
  await expect.poll(s).toBe('REST');
  await expect.poll(s, { timeout: 10_000 }).toBe('ACTIVE');
  await page.keyboard.press('s'); // skip round 2
  await expect.poll(s).toBe('REST');
  await expect.poll(s, { timeout: 10_000 }).toBe('ACTIVE');
  await page.keyboard.press('Escape'); // stop in round 3
  await expect.poll(s).toBe('ABORTED');

  const t = await hook(page);
  expect(t.events.filter((e) => e.kind === 'roundEnded').map((e) => e.outcome)).toEqual(['completedManual', 'skipped', 'aborted']);
  expect(t.phrases).toEqual(expect.arrayContaining([
    expect.stringMatching(/^Paused\./), expect.stringMatching(/^Resumed\./),
    expect.stringMatching(new RegExp(`^(?=.*\\bround 1\\b)(?!.*skip)(?=.*(${GRADED_CUE.source}))`, 'i')), expect.stringMatching(/\bround 2\b.*skip|skip.*\bround 2\b/i), expect.stringMatching(/^Session stopped\./),
  ]));
  expect(t.phrases.filter((p) => p.startsWith('Cannot'))).toEqual([]);
  expect(foreign()).toEqual([]);
});

test('source loss mid-round invalidates the attempt (never completedTimed), is audible, and the round is retried', async ({ page, browserName }) => {
  test.skip(browserName === 'firefox', FIREFOX_VOICE_DOM);
  test.setTimeout(60_000);
  const foreign = trackOrigins(page);
  await setup(page, '40% brake hold (timed, B)', 1);
  const s = state(page);

  await page.keyboard.press('g');
  await expect.poll(s, { timeout: 10_000 }).toBe('ACTIVE');
  await page.waitForTimeout(1000);
  await driver(page, 'stop'); // the source goes silent (Train stays shown: leaving it would pause)
  await expect.poll(s).toBe('SOURCE_LOST');
  let t = await hook(page);
  expect(t.events.filter((e) => e.kind === 'roundEnded').map((e) => e.outcome)).toEqual(['invalidSourceLost']);
  expect(t.alerts.filter((a) => a.kind === 'source-lost' && a.scheduled)).toHaveLength(1);
  expect(t.phrases).toEqual(expect.arrayContaining([expect.stringMatching(/^Input source lost\./)]));

  await driver(page, 'start'); // source back: same round again
  await expect.poll(s, { timeout: 20_000 }).toBe('COMPLETE');
  t = await hook(page);
  expect(t.events.filter((e) => e.kind === 'roundEnded').map((e) => e.outcome)).toEqual(['invalidSourceLost', 'completedTimed']);
  expect(t.phrases).toEqual(expect.arrayContaining([expect.stringMatching(/^Input source restored\./)]));
  expect(foreign()).toEqual([]);
});

/** Poll the pulse log (a 2 s window) for `ms`, merging every beep seen; only the primary channel ever beeps. */
async function collectPulses(page: Page, ms: number, until?: (b: Beep[]) => boolean) {
  const seen = new Map<string, Beep>();
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    for (const b of await page.evaluate(() => window.__tbtTest!.audio().pulses)) seen.set(`${b.ch}@${b.t.toFixed(4)}`, b); // a cut beep keeps its key, its end shrinks
    if (until?.([...seen.values()])) break;
    await page.waitForTimeout(200);
  }
  return [...seen.values()].sort((a, b) => a.t - b.t);
}

test('Pulse (default): a guided drill followed at +15 pp schedules brake beeps at the high pitch, at the Classic deviation rate', async ({ page, browserName }) => {
  test.skip(browserName === 'firefox', FIREFOX_VOICE_DOM);
  test.setTimeout(60_000);
  await setup(page, '40% brake hold (timed, B)', 1, 0.15, 0);
  expect((await hook(page)).audio.style).toBe('pulse');
  await page.keyboard.press('g');
  await expect.poll(state(page), { timeout: 10_000 }).toBe('ACTIVE');
  await page.waitForTimeout(1500); // the target holds at 40%: the driver sits 15 pp over it
  const beeps = (await collectPulses(page, 1500)).slice(-6);
  expect(beeps.length).toBeGreaterThanOrEqual(4);
  expect(beeps.every((b) => b.ch === 'brake')).toBe(true);
  expect(beeps.every((b) => b.freq === 784)).toBe(true); // over the target: the high pitch
  // Classic deviation's formula (plan.ts deviationRate): 1.5 + 8.5 * (|error| - tolerance) / 30 pp, ~4.3 Hz at a 5 pp tolerance.
  const tol = await page.evaluate(() => (window.__tbtTest!.snapshot() as unknown as { tolerance: { brake: number } }).tolerance.brake);
  const hz = 1.5 + 8.5 * Math.min(1, Math.max(0, (0.15 - tol) / 0.3));
  const gaps = beeps.slice(1).map((b, i) => b.t - beeps[i]!.t).sort((a, b) => a - b);
  const median = gaps[Math.floor(gaps.length / 2)]!;
  expect(median * hz, `median gap ${median.toFixed(3)} s vs ${hz.toFixed(2)} Hz (tolerance ${tol})`).toBeGreaterThan(0.75); // driver noise +-2 pp
  expect(median * hz).toBeLessThan(1.25);
});

test('Pulse: in a B+S drill the beeps move from brake to steering when steering becomes primary, never overlapping', async ({ page, browserName }) => {
  test.skip(browserName === 'firefox', FIREFOX_VOICE_DOM);
  test.setTimeout(60_000);
  await setup(page, 'Brake release into steering (timed, B+S)', 1, 0.15, 0);
  await page.keyboard.press('g');
  await expect.poll(state(page), { timeout: 10_000 }).toBe('ACTIVE');
  const beeps = await collectPulses(page, 8000, (b) => b.filter((x) => x.ch === 'steering').length >= 4);
  const first = beeps.findIndex((b) => b.ch === 'steering');
  expect(beeps.slice(0, first).some((b) => b.ch === 'brake')).toBe(true);
  expect(beeps.slice(first).every((b) => b.ch === 'steering')).toBe(true); // the newer input took over; brake stopped
  for (let i = 1; i < beeps.length; i++) {
    const [a, b] = [beeps[i - 1]!, beeps[i]!];
    if (a.ch !== b.ch) expect(a.end, 'handover envelopes overlap').toBeLessThanOrEqual(b.t);
  }
});
