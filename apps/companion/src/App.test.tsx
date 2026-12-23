import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SnapshotMsg } from '@web/companion/protocol';
import { App, closeTopDialog } from './App';
import type { Live, RoundSummary } from '@web/companion/protocol';
import type { Metric, SessionResults } from '@web/wasm/sessionBridge';
import type { Problem, Session, State } from './session';

const ready = { type: 'ready', audio: 'on', visible: true, view: 'train' } as const;
const snap = (over: Partial<SnapshotMsg> = {}): SnapshotMsg => ({
  type: 'snapshot', state: 'ACTIVE', round: 3, rounds: 8, roundsDone: 2, label: 'Brake release into steering',
  allowed: { pause: true, stop: true, retry: true, complete: false, skip: true }, ...over,
});
const connected = (over: Partial<SnapshotMsg> = {}, r: Partial<typeof ready> | Record<string, unknown> = {}): State => ({ view: 'connected', ready: { ...ready, ...r } as never, snapshot: snap(over), round: null, results: null, setup: null, history: null, past: null });
const idle = (over: Partial<SnapshotMsg> = {}) => ({ state: 'IDLE', round: 0, rounds: 0, roundsDone: 0, allowed: { start: true }, ...over }) as Partial<SnapshotMsg>;

function show(state: State, update?: () => Promise<string | null>) {
  const subs = new Set<() => void>();
  const liveSubs = new Set<() => void>();
  let live: Live | null = null;
  const s = {
    live: { get: () => live, subscribe: (cb: () => void) => (liveSubs.add(cb), () => void liveSubs.delete(cb)) },
    state, name: 'Pixel 7',
    subscribe: (cb: () => void) => (subs.add(cb), () => void subs.delete(cb)),
    start: vi.fn(async () => undefined), scan: vi.fn(), cancel: vi.fn(() => true), retry: vi.fn(), openSettings: vi.fn(), setActive: vi.fn(),
    command: vi.fn<Session['command']>(async () => null), unpair: vi.fn(async () => true), rename: vi.fn(async (n: string) => n.trim() !== ''),
    op: vi.fn<Session['op']>(async () => null), idle: vi.fn(), openPast: vi.fn<Session['openPast']>(async () => null), closePast: vi.fn(),
  };
  render(<App session={s} version="1.2.3" update={update} />);
  return { ...s, feed: (l: Live | null) => act(() => ((live = l), liveSubs.forEach((f) => f()))), go: (next: State) => act(() => ((s.state = next), subs.forEach((f) => f()))) };
}
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const off = (name: string | RegExp) => button(name).getAttribute('aria-disabled') === 'true';
const title = () => screen.getByRole('heading', { level: 1 }).textContent;
const press = async (name: string | RegExp) => act(async () => void fireEvent.click(button(name)));

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('Pair', () => {
  it('has one sentence and a Scan button', async () => {
    const s = show({ view: 'unpaired' });
    expect(title()).toBe('Pair with your PC');
    await press('Scan code');
    expect(s.scan).toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });
  it.each<[Problem, RegExp]>([
    ['code', /^This code expired or was already used\. Show a new one on your PC\.$/],
    ['cancelled', /^Pairing was cancelled on your PC\. Scan a new code\.$/],
    ['denied', /^Your PC declined this phone\.$/],
    ['expired', /^The code timed out\. Scan a new one\.$/],
    ['unpaired', /^Unpaired\. Pair again\.$/],
    ['foreign', /not a pairing code/],
    ['camera', /Settings > Apps > Trail Braking Trainer > Permissions > Camera/],
    ['removed', /^Unpaired\.$/],
    ['left', /Also remove this phone from your account on the PC\.$/],
    ['name', /name/],
    ['storage', /save/],
    ['unreadable', /^This phone couldn't read its pairing\. Retry, or scan a new code\.$/],
    ['scanner', /camera/],
  ])('says why: %s', (problem, text) => {
    show({ view: 'unpaired', problem });
    expect(screen.getByRole('status').textContent).toMatch(text);
    expect(button('Scan code')).toBeTruthy();
  });
  it.each<Problem>(['network', 'busy', 'server', 'unreadable'])('%s offers Retry first', async (problem) => {
    const s = show({ view: 'unpaired', problem });
    await press('Retry');
    expect(s.retry).toHaveBeenCalled();
    expect(button('Scan code')).toBeTruthy();
  });
  it('camera access off: opens Android settings', async () => {
    const s = show({ view: 'unpaired', problem: 'camera' });
    await press('Open Android settings');
    expect(s.openSettings).toHaveBeenCalled();
    s.go({ view: 'unpaired', problem: 'scanner' });
    expect(screen.queryByRole('button', { name: 'Open Android settings' })).toBeNull();
  });
  it('shows the confirm number, read digit by digit, and what to do with it', async () => {
    const s = show({ view: 'pairing', step: 'waiting', confirm: '0427', offline: false });
    expect(screen.getByText('0427')).toBeTruthy();
    expect(screen.getByLabelText('0 4 2 7')).toBeTruthy();
    expect(screen.getByText('Check that your PC shows the same number, then click Allow.')).toBeTruthy();
    s.go({ view: 'pairing', step: 'waiting', confirm: '0427', offline: true });
    expect(screen.getByRole('status').textContent).toMatch(/No connection/);
    await press('Cancel');
    expect(s.cancel).toHaveBeenCalled();
  });
  it('can be left while the code is being checked', async () => {
    const s = show({ view: 'pairing', step: 'claim' });
    await press('Cancel');
    expect(s.cancel).toHaveBeenCalled();
    s.go({ view: 'pairing', step: 'scan' });
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  });
  it('moves focus to the new title, so a screen reader follows', () => {
    const s = show({ view: 'unpaired' });
    s.go({ view: 'connecting', why: 'searching' });
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }));
  });
});

describe('Connecting', () => {
  it.each<[Extract<State, { view: 'connecting' }>['why'], string]>([
    ['searching', 'Connecting to your PC'],
    ['pc-offline', 'Waiting for your PC'],
    ['unreachable', "Can't reach your PC on this network."],
    ['offline', "Can't reach the trainer site."],
  ])('%s', (why, text) => {
    show({ view: 'connecting', why });
    expect(title()).toBe(text);
  });
  it('unreachable: short causes, still trying, and Retry', async () => {
    const s = show({ view: 'connecting', why: 'unreachable' });
    expect(within(screen.getByRole('list')).getAllByRole('listitem')).toHaveLength(3);
    expect(screen.getByText('Still trying.')).toBeTruthy();
    await press('Retry');
    expect(s.retry).toHaveBeenCalled();
  });
  it('the local-network permission: why, then Android asks; once refused, Android settings', async () => {
    const s = show({ view: 'permission', denied: false });
    expect(screen.getByText(/never your location/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Open Android settings' })).toBeNull();
    await press('Continue');
    expect(s.retry).toHaveBeenCalledTimes(1);
    s.go({ view: 'permission', denied: true });
    expect(screen.getByText(/Permissions > Nearby devices/)).toBeTruthy();
    await press('Open Android settings');
    expect(s.openSettings).toHaveBeenCalled();
    await press('Ask again');
    expect(s.retry).toHaveBeenCalledTimes(2);
  });
  it('replaced and incompatible say what to do', () => {
    const s = show({ view: 'replaced' });
    expect(button('Use it here')).toBeTruthy();
    s.go({ view: 'incompatible', update: 'app' });
    expect(title()).toBe('Update this app');
    s.go({ view: 'incompatible', update: 'site' });
    expect(title()).toBe('Reload the trainer on your PC');
  });
});

describe('Remote', () => {
  it('shows the stage, the drill and the round', () => {
    show(connected());
    expect(document.querySelector('.stage')!.getAttribute('data-stage')).toBe('active');
    expect(title()).toBe('Brake release into steering');
    expect(screen.getByText('Round 3 of 8')).toBeTruthy();
  });
  it('gives a screen reader the main control first', () => {
    show(connected());
    const names = within(screen.getByRole('group', { name: 'Controls' })).getAllByRole('button').map((b) => b.textContent);
    expect(names).toEqual(['Pause', 'Retry round', 'Complete', 'Skip', 'Stop']);
  });

  it.each<[string, Partial<SnapshotMsg>, string]>([
    ['idle', idle(), 'Start'],
    ['get ready', { state: 'PREPARE' }, 'Pause'],
    ['countdown', { state: 'COUNTDOWN' }, 'Pause'],
    ['active', {}, 'Pause'],
    ['rest', { state: 'REST' }, 'Pause'],
    ['paused', { state: 'PAUSED', allowed: { resume: true } }, 'Resume'],
    ['a held lead-in', { state: 'PREPARE', held: true, allowed: { resume: true } }, 'Resume'],
    ['input lost', { state: 'SOURCE_LOST', allowed: { stop: true } }, 'Resume'],
    ['complete', { state: 'COMPLETE', allowed: { start: true } }, 'Start'],
    ['stopped', { state: 'ABORTED', allowed: { start: true } }, 'Start'],
  ])('%s: the primary control is right', async (_n, over, name) => {
    const s = show(connected(over));
    expect(['Start', 'Pause', 'Resume'].filter((n) => screen.queryByRole('button', { name: n }))).toEqual([name]);
    await press(name);
    const cmd = name.toLowerCase() as 'start';
    expect(s.command.mock.calls).toEqual(snap(over).allowed[cmd] ? [[cmd]] : []);
  });
  it('a held lead-in reads Paused', () => {
    show(connected({ state: 'PREPARE', held: true }));
    expect(document.querySelector('.stage')!.getAttribute('data-stage')).toBe('paused');
  });

  it('follows `allowed`; a missing flag means no', async () => {
    const s = show(connected({ allowed: { pause: true, retry: true, skip: false } }));
    expect([off('Pause'), off('Retry round'), off('Skip'), off('Complete'), off('Stop')]).toEqual([false, false, true, true, true]);
    await press('Skip');
    await press('Retry round');
    expect(s.command.mock.calls).toEqual([['retry']]);
  });
  it('keeps only Start while nothing runs', () => {
    show(connected(idle()));
    for (const n of ['Stop', 'Retry round', 'Complete', 'Skip']) expect(screen.queryByRole('button', { name: n })).toBeNull();
  });

  it.each([
    [{ visible: false }, 'Bring the trainer tab to the front on your PC.'],
    [{ audio: 'locked' }, 'Click Enable sound on your PC.'],
    [{ audio: 'locked', visible: false }, 'Bring the trainer tab to the front on your PC.'],
  ])('says what blocks Start instead of letting it fail: %o', async (r, text) => {
    const s = show(connected(idle(), r));
    expect(screen.getByRole('status', { name: 'Notice' }).textContent).toBe(text);
    expect(off('Start')).toBe(true);
    expect(document.getElementById(button('Start').getAttribute('aria-describedby')!)!.textContent).toBe(text);
    await press('Start');
    expect(s.command).not.toHaveBeenCalled();
    s.go(connected({ state: 'PAUSED', allowed: { resume: true, retry: true, stop: true } }, r));
    expect([off('Resume'), off('Retry round'), off('Stop')]).toEqual([true, true, false]);
    s.go(connected({}, r)); // Pause always works
    expect(off('Pause')).toBe(false);
  });
  it('without a drill it says where to pick one', () => {
    show(connected(idle({ label: '', allowed: {} })));
    expect(title()).toBe('No drill yet');
    expect(screen.getByRole('status', { name: 'Notice' }).textContent).toBe('Pick a drill on your PC.');
  });

  it('shows a refusal for a few seconds', async () => {
    const s = show(connected());
    s.command.mockResolvedValue('Not available right now.');
    await press('Pause');
    const notice = () => screen.getByRole('status', { name: 'Notice' }).textContent;
    expect(notice()).toBe('Not available right now.');
    await act(async () => void vi.advanceTimersByTime(6000));
    expect(notice()).toBe('');
  });
  it('ignores a second press until the PC answered the first', async () => {
    const s = show(connected());
    let done!: (r: null) => void;
    s.command.mockReturnValue(new Promise((r) => (done = r)));
    await press('Pause');
    await press('Pause');
    expect(s.command).toHaveBeenCalledTimes(1);
    await act(async () => done(null));
    await press('Pause');
    expect(s.command).toHaveBeenCalledTimes(2);
  });

  it('Stop asks first', async () => {
    const s = show(connected());
    await press('Stop');
    const dialog = screen.getByRole('dialog', { name: 'Stop the session?' });
    expect(s.command).not.toHaveBeenCalled();
    await act(async () => void fireEvent.click(within(dialog).getByRole('button', { name: 'Keep going' })));
    expect(screen.queryByRole('dialog')).toBeNull();
    await press('Stop');
    await press('Stop session');
    expect(s.command.mock.calls).toEqual([['stop']]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
  it('the question goes away when the session ends by itself', async () => {
    const s = show(connected());
    await press('Stop');
    s.go(connected({ state: 'COMPLETE', allowed: { start: true } }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('Settings', () => {
  it('keeps the device name for the next pairing', async () => {
    const s = show(connected());
    await press('Settings');
    const input = screen.getByRole('textbox', { name: 'Device name' }) as HTMLInputElement;
    expect(input.value).toBe('Pixel 7');
    fireEvent.change(input, { target: { value: 'Rig phone' } });
    await press('Save');
    expect(s.rename).toHaveBeenCalledWith('Rig phone');
    expect(screen.getByText('Saved')).toBeTruthy();
    fireEvent.change(input, { target: { value: ' ' } });
    await press('Save');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('App version 1.2.3')).toBeTruthy();
  });
  it('Unpair asks first', async () => {
    const s = show(connected());
    await press('Settings');
    await press('Unpair');
    expect(s.unpair).not.toHaveBeenCalled();
    expect(screen.getByText('You will need a new code to use this phone again.')).toBeTruthy();
    await press('Unpair this phone');
    expect(s.unpair).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    s.go({ view: 'unpairing' });
    expect(title()).toBe('Unpairing');
  });
  it('a pairing that could not be forgotten: says so over the paired screen, and offers to try again', async () => {
    const s = show(connected());
    s.unpair.mockResolvedValueOnce(false);
    await press('Settings');
    await press('Unpair');
    await press('Unpair this phone');
    const dialog = screen.getByRole('dialog', { name: 'Settings' });
    expect(within(dialog).getByRole('alert').textContent).toBe("This phone couldn't forget the pairing. Remove it from your account on the PC.");
    await press('Unpair this phone');
    expect(s.unpair).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('dialog')).toBeNull();
    await press('Settings');
    expect(screen.queryByRole('alert')).toBeNull();
  });
  it('has no Unpair before pairing', async () => {
    show({ view: 'unpaired' });
    await press('Settings');
    expect(screen.queryByRole('button', { name: 'Unpair' })).toBeNull();
  });
});

it('Android back closes the open sheet, and only then reports nothing to close', async () => {
  show(connected());
  await press('Settings');
  let closed = false;
  act(() => void (closed = closeTopDialog()));
  expect(closed).toBe(true);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(closeTopDialog()).toBe(false);
});

it('every screen has one h1, a main landmark and named buttons', () => {
  const s = show({ view: 'unpaired' });
  const states: State[] = [
    { view: 'unpaired', problem: 'network' }, { view: 'pairing', step: 'claim' }, { view: 'pairing', step: 'waiting', confirm: '0427', offline: false },
    { view: 'permission', denied: true }, { view: 'connecting', why: 'unreachable' }, { view: 'replaced' }, { view: 'incompatible', update: 'app' }, connected(), connected(idle()),
  ];
  for (const st of states) {
    s.go(st);
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getAllByRole('main')).toHaveLength(1);
    for (const b of screen.getAllByRole('button')) expect(b.getAttribute('aria-label') || b.textContent).toBeTruthy();
  }
});

describe('second screen (R-048)', () => {
  const metric = (id: string, value: number, unit: string, axis?: string) => ({ id, label: id, axis, value, unit, better: 'lower', applicable: true, coverage: 1, formulaVersion: 'v1' }) as Metric;
  const round = (n: number): RoundSummary => ({
    round: n, attempt: 1, outcome: 'completedTimed', selfPaced: false, durationMs: 5000, phases: [], smoothness: [], timing: [],
    accuracy: [metric('accuracy.mae', 4.23, 'pp', 'brake'), metric('accuracy.withinTolerance', 0.82, 'fraction', 'brake')],
  });
  const results: SessionResults = { apiVersion: 1, mode: 'guided', rounds: [round(1), round(2)].map((r) => ({ ...r, display: {} })), consistency: [], recommendations: [] };
  const done = (charts: number, id = 'r1'): State => ({ ...connected({ state: 'COMPLETE', allowed: { start: true } }), results: { id, results, charts } }) as State;
  const bar = (name: string) => screen.getByRole('meter', { name });

  it('shows the inputs of the drill, live, with the target', () => {
    const s = show(connected({ controls: ['brake', 'steering'] }));
    s.feed({ type: 'live', b: 0.412, s: -0.2, t: 0.9, target: { b: 0.5 } });
    expect(screen.getAllByRole('meter')).toHaveLength(2);
    expect(bar('Brake').getAttribute('aria-valuetext')).toBe('41%, target 50%');
    expect(bar('Steering').getAttribute('aria-valuetext')).toBe('-20%');
    expect(bar('Brake').textContent).toContain('41');
  });
  it('a missing reading says n/a, never 0; without any news from the PC it says nothing', () => {
    const s = show(connected({ controls: ['brake'] }));
    const none = () => screen.getByRole('img', { name: 'Brake, no reading' }); // a meter needs a number
    expect(none().textContent).not.toContain('n/a');
    s.feed({ type: 'live', b: null, s: null, t: null });
    expect(none().textContent).toContain('n/a');
    expect(none().outerHTML).not.toMatch(/aria-value/);
    expect(none().textContent).not.toMatch(/\d/);
    expect(screen.queryByRole('meter')).toBeNull();
  });
  it('has no bars before or after a session', () => {
    const s = show(connected(idle()));
    expect(screen.queryByRole('meter')).toBeNull();
    s.go(connected({ state: 'COMPLETE', allowed: { start: true } }));
    expect(screen.queryByRole('meter')).toBeNull();
  });
  it('counts down and shows the rest left; an older site sends no seconds', () => {
    const s = show(connected({ state: 'COUNTDOWN', seconds: 3 }));
    expect(screen.getAllByText('Countdown, 3').length).toBeGreaterThan(0);
    s.go(connected({ state: 'REST', seconds: 4 }));
    expect(screen.getAllByText('Rest 4 s').length).toBeGreaterThan(0);
    s.go(connected({ state: 'REST' }));
    expect(screen.getAllByText('Rest').length).toBeGreaterThan(0);
  });
  it('while resting, the last round in numbers instead of the bars', () => {
    show({ ...connected({ state: 'REST', controls: ['brake'], round: 2, roundsDone: 1 }), round: round(1) } as State);
    const g = screen.getByRole('group', { name: 'Round 1' });
    expect(g.textContent).toMatch(/Brake error.*4\.2.*pp.*In tolerance.*82.*%/);
    expect(screen.queryByRole('meter')).toBeNull();
  });
  it('Results opens after a session, survives a reconnect and closes with a new session', async () => {
    const s = show(done(1));
    expect(screen.queryByRole('dialog')).toBeNull();
    await press('Results');
    const d = screen.getByRole('dialog', { name: 'Results' });
    expect(within(d).getByRole('list', { name: 'Choose a round' }).children).toHaveLength(2);
    s.go({ view: 'connecting', why: 'searching' });
    expect(screen.queryByRole('dialog')).toBeNull();
    s.go(done(2));
    expect(screen.getByRole('dialog', { name: 'Results' })).toBeTruthy();
    s.go(connected());
    s.go(done(0, 'r2')); // another session: not opened by itself
    expect(screen.queryByRole('dialog')).toBeNull();
    s.go(connected({ state: 'COMPLETE', allowed: { start: true } }));
    expect(screen.queryByRole('button', { name: 'Results' })).toBeNull(); // none yet, or nothing measured
  });
  it('says a chart is still coming, not that there is none', async () => {
    const s = show(done(0));
    await press('Results');
    expect(screen.getByText('Loading the charts.')).toBeTruthy();
    expect(screen.queryByText(/no data for this round/)).toBeNull();
    s.go(done(2));
    expect(screen.queryByText('Loading the charts.')).toBeNull();
    expect(screen.getAllByText(/no data for this round/)).toHaveLength(3);
  });
});

describe('Update available', () => {
  const found = () => vi.fn<() => Promise<string | null>>(async () => '1.3.0');
  const link = () => screen.queryByRole('link', { name: 'Update' });
  const settle = () => act(async () => undefined);
  const comeBack = () => act(async () => void document.dispatchEvent(new Event('visibilitychange')));

  it('names the version and downloads it from the release', async () => {
    show(connected(idle()), found());
    await settle();
    expect(screen.getByText('Update available: 1.3.0')).toBeTruthy();
    expect(link()!.getAttribute('href')).toBe('https://github.com/arush-sal/trail-braking-trainer/releases/download/v1.3.0/trail-braking-trainer_1.3.0_android.apk');
  });
  it('says nothing without one', async () => {
    show(connected(idle()), async () => null);
    await settle();
    expect(link()).toBeNull();
  });
  it.each<[string, State]>([
    ['not paired', { view: 'unpaired' }],
    ["can't connect", { view: 'connecting', why: 'unreachable' }],
    ['session over', connected({ state: 'COMPLETE', allowed: { start: true } })],
  ])('shows while %s', async (_, state) => {
    show(state, found());
    await settle();
    expect(link()).toBeTruthy();
  });
  it('never during a session or while pairing', async () => {
    const s = show(connected(), found());
    await settle();
    expect(link()).toBeNull();
    s.go({ view: 'pairing', step: 'waiting', confirm: '1234', offline: false });
    expect(link()).toBeNull();
    s.go(connected(idle()));
    expect(link()).toBeTruthy();
  });
  it('not while the link is lost during a session either', async () => {
    const s = show(connected(), found());
    await settle();
    s.go({ view: 'connecting', why: 'searching' });
    expect(link()).toBeNull();
    s.go(connected(idle()));
    s.go({ view: 'connecting', why: 'searching' });
    expect(link()).toBeTruthy();
  });
  it('asks again each time the app comes back to the front; no answer keeps the last one', async () => {
    const update = vi.fn<() => Promise<string | null>>(async () => null);
    show(connected(idle()), update);
    await settle();
    for (const [answer, shown] of [['1.3.0', '1.3.0'], ['1.4.0', '1.4.0'], [null, '1.4.0']] as const) {
      update.mockResolvedValue(answer);
      await comeBack();
      expect(screen.getByText(`Update available: ${shown}`)).toBeTruthy();
    }
  });
  it('an app too old for the site gets the button there, also when the version is unknown', async () => {
    show({ view: 'incompatible', update: 'app' }, async () => null);
    await settle();
    expect(title()).toBe('Update this app');
    expect(link()!.getAttribute('href')).toBe('https://github.com/arush-sal/trail-braking-trainer/releases');
  });
});
