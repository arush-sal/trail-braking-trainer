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
 * brake mapping; with `sweep`, axis 0 moves smoothly (a 2 s sine) so traces have shape.
 */
export async function fakeGamepad(page: Page, { axes = [0, 0, 0, 0], sweep = false } = {}) {
  await page.addInitScript(([initial, sw]) => {
    const w = window as unknown as Win;
    w.__fakePad = { axes: initial, buttons: [0, 0, 0, 0], sweep: sw };
    const pad = () => ({
      id: 'Test pad (Vendor: 1234 Product: 5678)', index: 0, connected: true, mapping: '', timestamp: performance.now(),
      axes: w.__fakePad.sweep ? [Math.sin(performance.now() / 318), ...w.__fakePad.axes.slice(1)] : [...w.__fakePad.axes],
      buttons: w.__fakePad.buttons.map((v) => ({ value: v, pressed: v > 0.5, touched: v > 0 })),
      vibrationActuator: null,
    });
    Object.defineProperty(Navigator.prototype, 'getGamepads', { configurable: true, value: () => [pad(), null, null, null] });
  }, [axes, sweep] as const);
}

/** On Device (Gamepad / wheel source): map Brake to axis 0 of the fake pad and wait for a live reading. */
export async function mapFakeBrake(page: Page) {
  const brake = page.getByLabel('Brake device');
  await expect(brake.locator('option')).toHaveCount(2);
  await brake.selectOption({ index: 1 });
  await expect(page.getByTestId('norm-brake')).toHaveText(/^\d+%$/);
}
