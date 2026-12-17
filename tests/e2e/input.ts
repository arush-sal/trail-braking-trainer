// Test inputs (ADR 0013). The product has no MOCK source:
// - e2e-mode bundle: window.__tbtTest.driver feeds synthetic frames through the app's single
//   ingestion boundary, labelled as a test source (src/testing/driver.ts);
// - production bundle (no hooks): a fake Gamepad injected before load drives the REAL Gamepad
//   adapter path. Neither is evidence about real hardware (docs/validation-log.md).
import { expect, type Page } from '@playwright/test';

export type DriverOptions = { follow?: boolean; offset?: number; noise?: number };
type Driver = { start(o?: DriverOptions): void; stop(): void; set(o: DriverOptions): void; injectOverlap(): void };
type Win = { __tbtTest?: { driver?: Driver }; __fakePad: { axes: number[]; buttons: number[]; sweep: boolean } };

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
    w.__fakePad = { axes: initial, buttons: Array(std ? 17 : 4).fill(0), sweep: sw };
    const pad = () => ({
      id: 'Test pad (Vendor: 1234 Product: 5678)', index: 0, connected: true, mapping: std ? 'standard' : '', timestamp: rest ? t0 : performance.now(),
      axes: w.__fakePad.sweep ? [Math.sin(performance.now() / 318), ...w.__fakePad.axes.slice(1)] : [...w.__fakePad.axes],
      buttons: w.__fakePad.buttons.map((v) => ({ value: v, pressed: v > 0.5, touched: v > 0 })),
      vibrationActuator: null,
    });
    Object.defineProperty(Navigator.prototype, 'getGamepads', { configurable: true, value: () => [pad(), null, null, null] });
  }, [axes, sweep, resting, standard] as const);
}

/** Set the fake pad's button or axis value (fakeGamepad must be installed). */
export async function padSet(page: Page, kind: 'buttons' | 'axes', index: number, value: number) {
  await page.evaluate(([k, i, v]) => { (window as unknown as Win).__fakePad[k as 'buttons' | 'axes'][i as number] = v as number; }, [kind, index, value] as const);
}

/** Press and release a fake pad button, held long enough for the poll to see both edges. */
export async function padPress(page: Page, index: number) {
  await padSet(page, 'buttons', index, 1);
  await page.waitForTimeout(120);
  await padSet(page, 'buttons', index, 0);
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

/** R-027: browser storage holds at most the saved device setup, never results, traces, metrics or drills. */
export async function expectOnlySetupStored(page: Page) {
  const s = await page.evaluate(() => ({
    local: Object.fromEntries(Object.keys(localStorage).map((k) => [k, localStorage.getItem(k)])),
    session: sessionStorage.length, cookies: document.cookie,
  }));
  expect(Object.keys(s.local).filter((k) => k !== 'tbt.setup.v1')).toEqual([]);
  expect([s.session, s.cookies]).toEqual([0, '']);
  const saved = s.local['tbt.setup.v1'];
  if (saved) expect(Object.keys(JSON.parse(saved)).sort()).toEqual(['buttons', 'keys', 'mappings', 'source', 'speech', 'tones', 'v', 'volume']);
}
