// Test inputs (ADR 0013). The product has no MOCK source:
// - e2e-mode bundle: window.__tbtTest.driver feeds synthetic frames through the app's single
//   ingestion boundary, labelled as a test source (src/testing/driver.ts);
// - production bundle (no hooks): a fake Gamepad injected before load drives the REAL Gamepad
//   adapter path. Neither is evidence about real hardware (docs/validation-log.md).
import { expect, type Page } from '@playwright/test';

export type DriverOptions = { follow?: boolean; offset?: number; noise?: number };
type Driver = { start(o?: DriverOptions): void; stop(): void; set(o: DriverOptions): void; injectOverlap(): void };
type Win = { __tbtTest?: { driver?: Driver }; __fakePad: { axes: number[]; buttons: number[]; sweep: boolean; reads: number; pulse: { index: number; seen: boolean } | null } };

/** e2e-mode only: wait for the driver (loaded by a dynamic import) and call it. */
export async function driver(page: Page, cmd: 'start' | 'stop' | 'set' | 'injectOverlap', o?: DriverOptions) {
  await page.waitForFunction(() => !!(window as unknown as Win).__tbtTest?.driver);
  await page.evaluate(([c, opts]) => {
    const d = (window as unknown as Win).__tbtTest!.driver!;
    (d[c as keyof Driver] as (x?: DriverOptions) => void)(opts as DriverOptions | undefined);
  }, [cmd, o] as const);
}

/**
 * Install a connected fake gamepad (call before page.goto). Axis 0 at 0 reads as 50% on a default
 * brake mapping; with `sweep`, axis 0 moves smoothly (a 2 s sine) so traces have shape. With `resting`,
 * the timestamp never changes (a pedal at rest on Chrome/Linux reports nothing new). With `standard`, it
 * reports the standard mapping and 17 buttons (L1/R1 = 4/5, D-pad 12-15).
 */
export async function fakeGamepad(page: Page, { axes = [0, 0, 0, 0], sweep = false, resting = false, standard = false } = {}) {
  await page.addInitScript(([initial, sw, rest, std]) => {
    const t0 = performance.now();
    const w = window as unknown as Win;
    w.__fakePad = { axes: initial, buttons: Array(std ? 17 : 4).fill(0), sweep: sw, reads: 0, pulse: null };
    // A press pulse is down until the command/navigation poll (a timer) has read it once, then up: one
    // poll sees the press whatever the engine's speed. Holding it for the test's round trips instead
    // can outlast the 400 ms auto-repeat delay on a slow engine. The training adapter reads the pad on
    // animation frames, so reads inside a frame callback do not count.
    let inFrame = false;
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb) => raf((t) => { inFrame = true; try { cb(t); } finally { inFrame = false; } });
    const tick = () => {
      const f = w.__fakePad;
      f.reads++;
      if (!f.pulse) return;
      if (f.pulse.seen) { f.buttons[f.pulse.index] = 0; f.pulse = null; return; }
      f.buttons[f.pulse.index] = 1;
      if (!inFrame) f.pulse.seen = true;
    };
    const pad = () => (tick(), {
      id: 'Test pad (Vendor: 1234 Product: 5678)', index: 0, connected: true, mapping: std ? 'standard' : '', timestamp: rest ? t0 : performance.now(),
      axes: w.__fakePad.sweep ? [Math.sin(performance.now() / 318), ...w.__fakePad.axes.slice(1)] : [...w.__fakePad.axes],
      buttons: w.__fakePad.buttons.map((v) => ({ value: v, pressed: v > 0.5, touched: v > 0 })),
      vibrationActuator: null,
    });
    Object.defineProperty(Navigator.prototype, 'getGamepads', { configurable: true, value: () => [pad(), null, null, null] });
  }, [axes, sweep, resting, standard] as const);
}

/** No gamepad, even when the machine running the tests has one plugged in (call before page.goto). */
export async function noGamepad(page: Page) {
  await page.addInitScript(() => { Object.defineProperty(Navigator.prototype, 'getGamepads', { configurable: true, value: () => [] }); });
}

/** Set the fake pad's button or axis value (fakeGamepad must be installed). */
export async function padSet(page: Page, kind: 'buttons' | 'axes', index: number, value: number) {
  await page.evaluate(([k, i, v]) => { (window as unknown as Win).__fakePad[k as 'buttons' | 'axes'][i as number] = v as number; }, [kind, index, value] as const);
}

/**
 * Wait until the app has read the fake pad a few more times. Presses wait on reads, not wall time:
 * a press made before the poll first sees the pad is (rightly) not a press, and a slow engine
 * (WebKit right after load) may not have polled yet.
 */
async function padRead(page: Page) {
  const n = await page.evaluate(() => (window as unknown as Win).__fakePad.reads);
  await page.waitForFunction((n0) => (window as unknown as Win).__fakePad.reads >= n0 + 4, n);
}

/** Press and release a fake pad button (a short pulse); the poll sees it up, down, then up again. */
export async function padPress(page: Page, index: number) {
  await padRead(page);
  await page.evaluate((i) => { (window as unknown as Win).__fakePad.pulse = { index: i, seen: false }; }, index);
  await page.waitForFunction(() => (window as unknown as Win).__fakePad.pulse === null);
  await padRead(page);
  await page.waitForTimeout(300); // past the navigation debounce
}

/** On Device (Direct Device source): map Brake to axis 0 of the fake pad (card > Advanced) and wait for a live reading. */
export async function mapFakeBrake(page: Page) {
  const card = page.getByRole('region', { name: 'Brake', exact: true });
  await card.locator('summary', { hasText: 'Advanced' }).click();
  const brake = card.getByLabel('Brake device');
  await expect(brake.locator('option')).toHaveCount(2);
  await brake.selectOption({ index: 1 });
  await expect(page.getByTestId('norm-brake')).toHaveText(/^\d+%$/);
  await card.locator('summary', { hasText: 'Advanced' }).click(); // fold it again
}

/** Open Settings from the header gear (any view) unless it is already open; returns the dialog. */
export async function openSettings(page: Page) {
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  if (!(await dialog.isVisible())) await page.getByRole('banner').getByRole('button', { name: 'Settings' }).click();
  await expect(dialog).toBeVisible();
  return dialog;
}

/** Open a settings sheet (Keys, Voice, Speech, Diagnostics) through Settings; returns its dialog. Settings stays open beneath it. */
export async function openDeviceSheet(page: Page, button: string, title: string) {
  const settings = await openSettings(page);
  await settings.getByRole('button', { name: button, exact: true }).click();
  const sheet = page.getByRole('dialog', { name: title });
  await expect(sheet).toBeVisible();
  return sheet;
}

/** Esc closes only the top sheet: close the sheet above, then Settings. */
export async function closeSettings(page: Page) {
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

export type SessionOptions = {
  guided?: boolean;
  /** Preset id (option value) or { label }. */
  drill?: string | { label: string };
  rounds?: number;
  rest?: number;
  countdown?: number;
  /** Freeform round length (s). */
  roundLength?: number;
};

/**
 * Train: set the next session up in the Change session sheet (countdown and round length sit under
 * More options), check the core accepted it, close the sheet with Esc and drop focus so later keys
 * go to the page shortcuts. The form lives outside the sheet, so it survives the close.
 */
export async function setupSession(page: Page, o: SessionOptions) {
  await page.getByRole('button', { name: 'Change session' }).click({ timeout: 15_000 });
  const sheet = page.getByRole('dialog', { name: 'Session' });
  if (o.guided) await sheet.getByText('Guided', { exact: true }).click();
  if (o.drill) await sheet.getByLabel('Drill', { exact: true }).selectOption(o.drill);
  if (o.rounds !== undefined) await sheet.getByLabel('Rounds', { exact: true }).fill(String(o.rounds));
  if (o.rest !== undefined) await sheet.getByLabel('Rest (s)', { exact: true }).fill(String(o.rest));
  if (o.countdown !== undefined || o.roundLength !== undefined) {
    await sheet.getByText('More options', { exact: true }).click();
    if (o.countdown !== undefined) await sheet.getByLabel('Countdown (s)', { exact: true }).fill(String(o.countdown));
    if (o.roundLength !== undefined) await sheet.getByLabel('Round length (s)', { exact: true }).fill(String(o.roundLength));
  }
  await expect(sheet.getByText('Checking drill...')).toHaveCount(0);
  await expect(sheet.getByRole('alert')).toHaveCount(0); // drill accepted by the core
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
}

/** Train: open Change session > More options, where Core (WASM) lives once the core is ready. Returns the sheet. */
export async function openCoreStatus(page: Page) {
  await page.getByRole('button', { name: 'Change session' }).click({ timeout: 15_000 });
  const sheet = page.getByRole('dialog', { name: 'Session' });
  await sheet.getByText('More options', { exact: true }).click();
  return sheet;
}

/** R-027 + ADR 0023: browser storage holds at most the saved device setup and the training history database. */
export async function expectOnlySetupAndHistoryStored(page: Page) {
  const s = await page.evaluate(() => ({
    local: Object.fromEntries(Object.keys(localStorage).map((k) => [k, localStorage.getItem(k)])),
    session: sessionStorage.length, cookies: document.cookie,
  }));
  expect(Object.keys(s.local).filter((k) => k !== 'tbt.setup.v1')).toEqual([]);
  expect([s.session, s.cookies]).toEqual([0, '']);
  const saved = s.local['tbt.setup.v1'];
  if (saved) expect(Object.keys(JSON.parse(saved)).sort()).toEqual(['buttons', 'keys', 'mappings', 'source', 'speech', 'tones', 'v', 'volume']);
  const dbs = await page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name));
  expect(dbs.filter((n) => n !== 'tbt.history.v1')).toEqual([]);
  if (!dbs.includes('tbt.history.v1')) return;
  // The history database holds only its three stores, and saved sessions never carry full-resolution traces.
  const h = await page.evaluate(() => new Promise<{ stores: string[]; withTraces: number }>((res, rej) => {
    const r = indexedDB.open('tbt.history.v1');
    r.onerror = () => rej(r.error);
    r.onsuccess = () => {
      const db = r.result;
      const stores = [...db.objectStoreNames].sort();
      const all = db.transaction('sessions').objectStore('sessions').getAll();
      all.onsuccess = () => {
        const withTraces = (all.result as { results: { rounds: { traces?: unknown }[] } }[])
          .filter((e) => e.results.rounds.some((x) => x.traces !== undefined)).length;
        db.close();
        res({ stores, withTraces });
      };
      all.onerror = () => rej(all.error);
    };
  }));
  expect(h).toEqual({ stores: ['meta', 'sessions', 'summaries'], withTraces: 0 });
}
