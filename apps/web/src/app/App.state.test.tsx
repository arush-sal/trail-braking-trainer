// State ownership (ADR 0013): every view stays mounted (hidden), so navigating between all five
// views and opening/closing a <dialog> sheet must not reset the input source, gamepad mappings,
// the GT7 socket, the session setup form or the results portal in History.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Snapshot } from '../wasm/sessionBridge';
import { fixture } from '../features/results/fixtures';

const ctl = vi.hoisted(() => ({
  snap: { apiVersion: 1, state: 'IDLE', round: 0, rounds: 0, roundsDone: 0 } as Snapshot,
  sockets: [] as { url: string; closed: boolean }[],
  results: null as ReturnType<typeof import('../features/results/fixtures').fixture> | null,
}));

vi.mock('../wasm/coreBridge', async (orig) => {
  const mod = await orig<typeof import('../wasm/coreBridge')>();
  return { ...mod, coreBridge: mod.createCoreBridge(() => Promise.resolve({ version: () => 'v-test', validateFrame: () => null, api: {} as never })) };
});
vi.mock('../wasm/sessionBridge', async (orig) => ({
  ...(await orig<typeof import('../wasm/sessionBridge')>()),
  createSessionBridge: () => ({
    presets: () => ({ apiVersion: 1, difficulties: {}, session: { rounds: 8, restMs: 5000, countdownMs: 3000, roundDurationMs: 10000 } }),
    validateDrill: () => ({ apiVersion: 1, events: [] }),
    results: () => ctl.results ?? fixture(),
    previewSamples: () => ({ apiVersion: 1, timed: true, xUnit: 'ms', x: [0, 1000], values: { brake: [0.4, 0.4] }, phases: [] }),
    subscribe: () => () => undefined,
    dispose: () => undefined,
  }),
}));
vi.mock('../features/session/sessionRunner', async (orig) => ({
  isPaused: (await orig<typeof import('../features/session/sessionRunner')>()).isPaused,
  createSessionRunner: () => ({
    configure: () => undefined,
    getSnapshot: () => ctl.snap,
    lastError: '',
    allowed: () => true,
    dispatcher: { dispatch: () => ({ ok: true }) },
    pushFrame: () => undefined,
    dispose: () => undefined,
  }),
}));

class FakeSocket extends EventTarget {
  readyState = 0;
  protocol = '';
  rec: { url: string; closed: boolean };
  constructor(url: string) {
    super();
    this.rec = { url, closed: false };
    ctl.sockets.push(this.rec);
  }
  send() {}
  close() { this.rec.closed = true; this.readyState = 3; }
}

const pad = { id: 'Fake pedals (Vendor: 1234 Product: 5678)', index: 0, connected: true, mapping: '', timestamp: 1, axes: [-1, 0, 0, 0], buttons: [{ value: 0, pressed: false }] };

let pads: (typeof pad)[] = [];
beforeEach(() => {
  pads = [pad];
  history.replaceState(null, '', '/');
  Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: () => pads });
  vi.stubGlobal('WebSocket', FakeSocket);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete (navigator as unknown as { getGamepads?: unknown }).getGamepads;
  ctl.sockets.length = 0;
  ctl.results = null;
  ctl.snap = { apiVersion: 1, state: 'IDLE', round: 0, rounds: 0, roundsDone: 0 };
  history.replaceState(null, '', '/');
});

const nav = () => within(screen.getByRole('navigation', { name: 'Primary' }));
const go = (name: string) => fireEvent.click(nav().getByRole('link', { name }));
const region = (name: string) => within(screen.getByRole('region', { name }));

/** Visit every view, then open and close the Menu sheet (a modal <dialog>). */
function tour(end: string) {
  for (const v of ['Main', 'Device', 'Train', 'History', 'Guide']) go(v);
  fireEvent.click(screen.getByRole('button', { name: 'Menu' }));
  const sheet = screen.getByRole('dialog', { name: 'Menu' });
  fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  go(end);
}

const openSettings = () => fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
const closeSettings = () => fireEvent.click(within(screen.getByRole('dialog', { name: 'Settings' })).getByRole('button', { name: 'Close' }));
/** Open Settings and, in turn, every sheet it holds (Keys, Voice, Speech, Diagnostics); then close Settings. */
function deviceSheets() {
  openSettings();
  for (const [open, title] of [['Check sound', 'Sound'], ['Customize keys', 'Keys'], ['Set up voice', 'Voice commands'], ['Change speech', 'Speech'], ['Diagnostics', 'Diagnostics']]) {
    fireEvent.click(screen.getByRole('button', { name: open! }));
    fireEvent.click(within(screen.getByRole('dialog', { name: title })).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog', { name: title })).toBeNull();
  }
  closeSettings();
  expect(screen.queryByRole('dialog')).toBeNull();
}
const changeInput = () => fireEvent.click(screen.getByRole('button', { name: /^(Change input|Done)$/ }));

async function renderApp() {
  const { App } = await import('./App');
  render(<App />);
}

it('input source and the header source pill survive navigation and the sheet', async () => {
  await renderApp();
  go('Device');
  changeInput();
  fireEvent.click(screen.getByRole('radio', { name: /GT7 collector/ }));
  tour('Device');
  deviceSheets();
  expect((screen.getByRole('radio', { name: /GT7 collector/ }) as HTMLInputElement).checked).toBe(true);
  expect(within(screen.getByRole('banner')).getByText(/GT7 collector/)).toBeTruthy();
}, 20_000);

it('gamepad adapter mappings survive navigation and the sheet', async () => {
  await renderApp();
  go('Device');
  const brake = await screen.findByLabelText('Brake device') as HTMLSelectElement;
  await waitFor(() => expect(brake.options.length).toBe(2)); // the fake pad was polled
  const key = brake.options[1]!.value;
  fireEvent.change(brake, { target: { value: key } });
  await waitFor(() => expect(brake.value).toBe(key)); // the panel refreshes from the adapter at 10 Hz
  fireEvent.click(await screen.findByRole('switch', { name: 'Invert brake' }));
  await waitFor(() => expect(screen.getByRole('switch', { name: 'Invert brake' }).getAttribute('aria-checked')).toBe('true'));
  tour('Device');
  deviceSheets();
  expect((screen.getByLabelText('Brake device') as HTMLSelectElement).value).toBe(key);
  expect(screen.getByRole('switch', { name: 'Invert brake' }).getAttribute('aria-checked')).toBe('true');
  // Switching to GT7 and back keeps the mapping too (one adapter for the page's lifetime).
  changeInput();
  fireEvent.click(screen.getByRole('radio', { name: /GT7 collector/ }));
  expect(screen.queryByLabelText('Brake device')).toBeNull();
  fireEvent.click(screen.getByRole('radio', { name: /Direct Device/ }));
  expect((screen.getByLabelText('Brake device') as HTMLSelectElement).value).toBe(key);
  expect(screen.getByRole('switch', { name: 'Invert brake' }).getAttribute('aria-checked')).toBe('true');
});

it('the GT7 socket stays open across navigation and the sheet', async () => {
  await renderApp();
  go('Device');
  changeInput();
  fireEvent.click(screen.getByRole('radio', { name: /GT7 collector/ }));
  fireEvent.change(screen.getByLabelText('Collector URL'), { target: { value: 'ws://127.0.0.1:9999/v1/inputs' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Connect' })); });
  await waitFor(() => expect(ctl.sockets).toHaveLength(1));
  tour('Device');
  deviceSheets();
  expect(ctl.sockets).toEqual([{ url: 'ws://127.0.0.1:9999/v1/inputs', closed: false }]);
  expect((screen.getByLabelText('Collector URL') as HTMLInputElement).value).toBe('ws://127.0.0.1:9999/v1/inputs');
});

it('learned keys survive navigation and the sheets, and the Keys summary follows them', async () => {
  await renderApp();
  go('Device');
  openSettings();
  fireEvent.click(screen.getByRole('button', { name: 'Customize keys' }));
  const sheet = within(screen.getByRole('dialog', { name: 'Keys' }));
  const learn = sheet.getByRole('button', { name: 'Learn key for Skip round' });
  learn.focus(); // learn is scoped to the overlay it started in
  fireEvent.click(learn);
  fireEvent.keyDown(learn, { code: 'KeyK' });
  expect(sheet.getByText('Bound KeyK.')).toBeTruthy();
  fireEvent.click(sheet.getByRole('button', { name: 'Close' }));
  closeSettings();
  tour('Device');
  deviceSheets();
  openSettings();
  expect(screen.getByText(/^G start, Space pause\/resume, Enter complete, S skip, K skip, R retry, Esc stop\.$/)).toBeTruthy();
});

const openSession = async () => fireEvent.click(await screen.findByRole('button', { name: /^Change session/ }, { timeout: 3000 }));
const closeSession = () => fireEvent.click(within(screen.getByRole('dialog', { name: 'Session' })).getByRole('button', { name: 'Close' }));

it('the session setup form survives navigation, the Menu sheet and closing/reopening the Change session sheet', async () => {
  history.replaceState(null, '', '/train');
  await renderApp();
  await openSession();
  fireEvent.click(screen.getByRole('radio', { name: 'Guided' }));
  fireEvent.change(screen.getByLabelText('Drill'), { target: { value: 'stage-bs' } });
  fireEvent.change(screen.getByLabelText('Rounds', { exact: true }), { target: { value: '3' } });
  fireEvent.click(screen.getByRole('switch', { name: 'Fluctuation alerts' }));
  closeSession();
  expect(screen.queryByRole('dialog')).toBeNull();
  tour('Train');
  await waitFor(() => expect(screen.getByText(/rounds,/).closest('.setline')!.textContent).toMatch(/^Brake release into steering: 3 rounds/));
  await openSession();
  expect((screen.getByRole('radio', { name: 'Guided' }) as HTMLInputElement).checked).toBe(true);
  expect((screen.getByLabelText('Drill') as HTMLSelectElement).value).toBe('stage-bs');
  expect((screen.getByLabelText('Rounds', { exact: true }) as HTMLInputElement).value).toBe('3');
  expect(screen.getByRole('switch', { name: 'Fluctuation alerts' }).getAttribute('aria-checked')).toBe('true');
});

it('results portalled into History survive navigation and the sheet', async () => {
  history.replaceState(null, '', '/train');
  await renderApp();
  await screen.findByRole('button', { name: /^Change session/ }, { timeout: 3000 });
  ctl.snap = { ...ctl.snap, state: 'COMPLETE', round: 1, rounds: 1, roundsDone: 1 };
  go('History');
  await waitFor(() => expect(region('Debrief').getByRole('region', { name: 'Session results' })).toBeTruthy());
  const before = screen.getByRole('region', { name: 'Session results' });
  tour('History');
  expect(screen.getByRole('region', { name: 'Session results' })).toBe(before); // same DOM node: never remounted
  expect(region('Debrief').queryByText(/No results in this tab yet/)).toBeNull();
});

it('applying a suggestion changes only the next session setup, and survives navigation and the sheets', async () => {
  const r = fixture();
  r.recommendations = [{ id: 'difficulty.harder', text: 'Over 95% within tolerance. Try Advanced.', change: { path: 'difficulty', from: 'intermediate', to: 'advanced' } }];
  ctl.results = r;
  history.replaceState(null, '', '/train');
  await renderApp();
  await openSession();
  fireEvent.click(screen.getByRole('radio', { name: 'Guided' }));
  closeSession();
  ctl.snap = { ...ctl.snap, state: 'COMPLETE', round: 1, rounds: 1, roundsDone: 1 };
  go('History');
  const results = await waitFor(() => region('Debrief').getByRole('region', { name: 'Session results' }));
  const before = within(results).getAllByRole('button', { name: /R1\.1/ })[0]!.textContent;
  fireEvent.click(within(results).getByRole('button', { name: 'Apply to next session' }));
  fireEvent.click(within(results).getByRole('button', { name: 'Confirm apply' }));
  tour('History');
  // the results (this session) are unchanged; the suggestion stays applied
  expect(within(results).getAllByRole('button', { name: /R1\.1/ })[0]!.textContent).toBe(before);
  expect(within(results).getByRole('button', { name: 'Applied to next session' }).getAttribute('aria-disabled')).toBe('true');
  go('Train');
  await openSession();
  expect((screen.getByLabelText(/^Difficulty/) as HTMLSelectElement).value).toBe('advanced');
});

it('Settings → Keys opened while on Train leaves the session running and the learn scoped to the sheet', async () => {
  history.replaceState(null, '', '/train');
  ctl.snap = { ...ctl.snap, state: 'ACTIVE', round: 1, rounds: 3, roundsDone: 0 };
  await renderApp();
  await screen.findByRole('button', { name: 'Pause' });
  openSettings();
  fireEvent.click(screen.getByRole('button', { name: 'Customize keys' }));
  const sheet = within(screen.getByRole('dialog', { name: 'Keys' }));
  const learn = sheet.getByRole('button', { name: 'Learn key for Skip round' });
  learn.focus();
  fireEvent.click(learn);
  fireEvent.keyDown(learn, { code: 'Escape' });
  expect(sheet.getByText('Learning cancelled.')).toBeTruthy();
  expect(screen.getByRole('dialog', { name: 'Keys' })).toBeTruthy(); // Esc cancelled the learn only
  fireEvent.click(sheet.getByRole('button', { name: 'Close' }));
  expect(screen.getByRole('dialog', { name: 'Settings' })).toBeTruthy();
  closeSettings();
  expect(location.pathname).toBe('/train');
  expect(screen.getByRole('button', { name: 'Pause' })).toBeTruthy(); // the session bar is still there
  expect(screen.getByRole('heading', { name: 'Train', level: 1 })).toBeTruthy();
});

it('the header pill follows real input: a disconnected pad (empty frames) reads no input, and it recovers', async () => {
  await renderApp();
  go('Device');
  const brake = await screen.findByLabelText('Brake device') as HTMLSelectElement;
  await waitFor(() => expect(brake.options.length).toBe(2));
  fireEvent.change(brake, { target: { value: brake.options[1]!.value } });
  const pillIs = (label: string) => waitFor(() => expect(screen.getByTestId('source-pill').getAttribute('aria-label')).toBe(label), { timeout: 3000 });
  await pillIs('Input: Direct Device, connected');
  pads = [];
  await pillIs('Input: Direct Device, no input');
  pads = [pad];
  await pillIs('Input: Direct Device, connected');
}, 20_000);
