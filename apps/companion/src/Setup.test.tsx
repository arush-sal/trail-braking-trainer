import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HistorySummary, SetupMsg, SnapshotMsg } from '@web/companion/protocol';
import { PRESETS } from '@web/features/drills/presets';
import { App } from './App';
import type { Session, State } from './session';

const SETUP: SetupMsg = {
  type: 'setup', channels: { brake: 'calibrated', steering: 'mapped', throttle: 'none' },
  tuning: { brake: { invert: false, deadzone: 0.04 }, steering: { invert: true, deadzone: 0 } },
  sound: { volume: 0.15, toneStyle: 'pulse', speech: { instructions: true, countdown: true, roundSummary: false } },
  drills: { presets: PRESETS.map((p) => ({ id: p.id, name: p.def.name! })), selected: 'hold-brake-40', current: { ...PRESETS.find((p) => p.id === 'hold-brake-40')!.def, rounds: 7 } },
};
type On = Extract<State, { view: 'connected' }>;
const idle = (over: Partial<On> = {}, snapshot: Partial<SnapshotMsg> = {}): State => ({
  view: 'connected', ready: { type: 'ready', audio: 'on', visible: true, view: 'train' },
  snapshot: { type: 'snapshot', state: 'IDLE', round: 0, rounds: 0, roundsDone: 0, label: '40% brake hold', allowed: { start: true }, ...snapshot },
  round: null, results: null, setup: SETUP, history: null, past: null, ...over,
});

function show(state: State = idle()) {
  const subs = new Set<() => void>();
  const none = () => () => undefined;
  const s = {
    state, name: 'Pixel 7', live: { get: () => null, subscribe: none }, subscribe: (cb: () => void) => (subs.add(cb), () => void subs.delete(cb)),
    start: vi.fn(async () => undefined), scan: vi.fn(), cancel: vi.fn(() => true), retry: vi.fn(), openSettings: vi.fn(), setActive: vi.fn(),
    command: vi.fn<Session['command']>(async () => null), unpair: vi.fn(async () => true), rename: vi.fn(async () => true),
    op: vi.fn<Session['op']>(async () => null), idle: vi.fn(), openPast: vi.fn<Session['openPast']>(async () => null), closePast: vi.fn(),
  };
  render(<App session={s} version="1.2.3" />);
  return { ...s, go: (next: State) => act(() => ((s.state = next), subs.forEach((f) => f()))) };
}
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const press = async (name: string | RegExp) => act(async () => void fireEvent.click(button(name)));
const tab = async (name: string) => act(async () => void fireEvent.click(screen.getByRole('radio', { name })));
const card = (name: string) => within(screen.getByRole('region', { name }));
const tap = async (el: HTMLElement) => act(async () => void fireEvent.click(el));

afterEach(cleanup);

describe('Setup (R-047)', () => {
  it('is there between sessions, and only when the PC knows it', () => {
    const s = show();
    expect(button('Setup')).toBeTruthy();
    s.go(idle({ setup: null }));
    expect(screen.queryByRole('button', { name: 'Setup' })).toBeNull(); // an older site
    expect(screen.queryByRole('button', { name: 'History' })).toBeNull();
    s.go(idle({}, { state: 'ACTIVE', round: 1, rounds: 3, allowed: { stop: true } }));
    expect(screen.queryByRole('button', { name: 'Setup' })).toBeNull();
  });

  it('closes when a session starts', async () => {
    const s = show();
    await press('Setup');
    expect(screen.getByRole('dialog', { name: 'Setup' })).toBeTruthy();
    s.go(idle({}, { state: 'PREPARE', allowed: { stop: true } }));
    expect(screen.queryByRole('dialog', { name: 'Setup' })).toBeNull();
    s.go(idle());
    expect(screen.queryByRole('dialog', { name: 'Setup' })).toBeNull();
  });

  describe('Drill', () => {
    it('shows the chosen one and picks another', async () => {
      const s = show();
      await press('Setup');
      expect(screen.getByRole<HTMLInputElement>('radio', { name: /^40% brake hold/ }).checked).toBe(true);
      await tab('Full trail brake');
      expect(s.op).toHaveBeenCalledWith({ kind: 'selectDrill', preset: 'stage-direct' });
      const chosen = () => screen.getAllByRole<HTMLInputElement>('radio').filter((r) => r.name === 'drill' && r.checked).map((r) => r.getAttribute('aria-label'));
      expect(chosen()).toEqual(['40% brake hold']); // the PC does not have it yet
      s.go(idle({ setup: { ...SETUP, drills: { ...SETUP.drills, selected: 'stage-direct' } } }));
      expect(chosen()).toEqual(['Full trail brake']);
    });

    it('goes back to what the PC has when it refuses, and says why', async () => {
      const s = show();
      s.op.mockResolvedValue('No answer from your PC.');
      await press('Setup');
      await tab('Full trail brake');
      expect(screen.getByRole<HTMLInputElement>('radio', { name: /^40% brake hold/ }).checked).toBe(true);
      expect(within(screen.getByRole('dialog')).getByRole('status').textContent).toBe('No answer from your PC.');
    });

    it('opens at the chosen drill, however long the list is; everything else opens at its top', async () => {
      const seen: string[] = [];
      // A dialog that is not shown yet has nothing to scroll. Newer WebViews return a promise, which an effect must not pass on as its cleanup.
      Element.prototype.scrollIntoView = function () { if (this.closest('dialog')?.open) seen.push(this.textContent ?? ''); return Promise.resolve() as never; };
      show(idle({ setup: { ...SETUP, drills: { ...SETUP.drills, selected: 'stage-direct' } } }));
      expect(seen).toEqual([]); // nothing to scroll while it is closed
      await press('Setup');
      expect(seen).toEqual([expect.stringMatching(/^Full trail brake/)]);
      const body = document.querySelector('.sheet__body')!;
      body.scrollTop = 300;
      await press('Adjust');
      expect(screen.getByRole('dialog', { name: 'Adjust drill' })).toBeTruthy();
      expect(body.scrollTop).toBe(0);
      await press('Back');
      expect(seen).toHaveLength(2);
      body.scrollTop = 300;
      await tab('Controls');
      expect(body.scrollTop).toBe(0);
      expect(seen).toHaveLength(2);
    });

    it('adjusts the drill as it is on the PC, and sends it whole', async () => {
      const s = show();
      await press('Setup');
      await press('Adjust');
      expect(screen.getByLabelText<HTMLInputElement>('Rounds', { exact: true }).value).toBe('7'); // changed on the PC, not the preset's own
      fireEvent.change(screen.getByLabelText(/Brake hold \(%\)/), { target: { value: '55' } });
      fireEvent.change(screen.getByLabelText('Rounds', { exact: true }), { target: { value: '3' } });
      await press('Use this drill');
      expect(s.op).toHaveBeenCalledWith({ kind: 'setDrill', drill: expect.objectContaining({ rounds: 3, phases: [expect.objectContaining({ targets: { brake: { from: 0.55, to: 0.55 } } })] }) });
      expect(screen.queryByRole('button', { name: 'Use this drill' })).toBeNull(); // done, back to the list
    });

    it('shows and sends how a self-paced round ends', async () => {
      const current = PRESETS.find((p) => p.id === 'hold-brake-40-sp')!.def;
      const s = show(idle({ setup: { ...SETUP, drills: { ...SETUP.drills, selected: 'hold-brake-40-sp', current, completion: 'manual' } } }));
      await press('Setup');
      await press('Adjust');
      const ends = screen.getByLabelText<HTMLSelectElement>(/Round completion/);
      expect(ends.value).toBe('manual');
      fireEvent.change(ends, { target: { value: 'auto' } });
      await press('Use this drill');
      expect(s.op).toHaveBeenCalledWith(expect.objectContaining({ kind: 'setDrill', completion: 'auto' }));
    });

    it('puts what the core refused at the field, and stays there', async () => {
      const s = show();
      s.op.mockResolvedValue('phases[0].durationMs: must be positive');
      await press('Setup');
      await press('Adjust');
      await press('Use this drill');
      expect(screen.getByLabelText(/Duration/).getAttribute('aria-invalid')).toBe('true');
      expect(screen.getByText(/must be positive/)).toBeTruthy();
      await press('Back');
      expect(button('Adjust')).toBeTruthy();
    });

    it('names a drill the list does not have, and adjusts it too', async () => {
      const mine = { ...SETUP.drills, selected: null, current: { ...SETUP.drills.current!, name: 'My drill' } };
      const s = show(idle({ setup: { ...SETUP, drills: mine } }, { label: 'My drill' }));
      await press('Setup');
      expect(screen.getByText('My drill', { selector: 'strong' })).toBeTruthy();
      await press('Adjust');
      expect(screen.getByLabelText<HTMLInputElement>('Drill name').value).toBe('My drill');
      await press('Back');
      s.go(idle({ setup: { ...SETUP, drills: mine } }, { label: 'The last session' })); // the session's own name, not the drill chosen since
      expect(screen.getByText('My drill', { selector: 'strong' })).toBeTruthy();
      expect(screen.queryByText('The last session', { selector: 'strong' })).toBeNull();
      s.go(idle({ setup: { ...SETUP, drills: { ...mine, current: undefined } } }, { label: 'Freeform B' })); // nothing to adjust
      expect(screen.queryByRole('button', { name: 'Adjust' })).toBeNull();
    });
  });

  describe('Controls', () => {
    const open = async (state?: State) => {
      const s = show(state);
      await press('Setup');
      await tab('Controls');
      return s;
    };

    it('says how far each control is, and asks for live values only while shown', async () => {
      const s = await open();
      expect(card('Brake').getByText('Calibrated')).toBeTruthy();
      expect(card('Steering').getByText('Not calibrated')).toBeTruthy();
      expect(card('Throttle').getByText('Not set')).toBeTruthy();
      expect(s.idle.mock.calls).toEqual([[true]]);
      await tab('Sound');
      expect(s.idle.mock.calls).toEqual([[true], [false]]);
    });

    it('closing the sheet ends the live values and what the PC waits for', async () => {
      const s = await open();
      s.op.mockReturnValueOnce(new Promise(() => undefined));
      await tap(card('Throttle').getByRole('button', { name: 'Detect' }));
      await press('Close');
      expect(s.idle.mock.calls).toEqual([[true], [false]]);
      expect(s.op).toHaveBeenLastCalledWith({ kind: 'detect', axis: 'throttle', cancel: true });
    });

    it('detects: says what to do until the PC answers', async () => {
      const s = await open();
      let answer: (v: string | null) => void = () => undefined;
      s.op.mockReturnValueOnce(new Promise((r) => { answer = r; }));
      await tap(card('Throttle').getByRole('button', { name: 'Detect' }));
      expect(s.op).toHaveBeenCalledWith({ kind: 'detect', axis: 'throttle' });
      expect(card('Throttle').getByText('Move only the throttle.')).toBeTruthy();
      expect(card('Brake').queryByRole('button')).toBeNull(); // one thing at a time
      await act(async () => answer(null));
      expect(card('Throttle').queryByText('Move only the throttle.')).toBeNull();
    });

    it.each(['Cancel', 'leaving'])('%s during a detection is not an error, whatever the PC still answers', async (how) => {
      const s = await open();
      let answer: (v: string | null) => void = () => undefined;
      s.op.mockReturnValueOnce(new Promise((r) => { answer = r; }));
      await tap(card('Throttle').getByRole('button', { name: 'Detect' }));
      await (how === 'Cancel' ? tap(card('Throttle').getByRole('button', { name: 'Cancel' })) : tab('Sound'));
      await act(async () => answer('No movement seen. Try again.'));
      expect(screen.queryByText('No movement seen. Try again.')).toBeNull();
    });

    it('a range whose start was not confirmed yet is cancelled too, and nothing else can start meanwhile', async () => {
      const s = await open();
      s.op.mockReturnValueOnce(new Promise(() => undefined));
      await tap(card('Brake').getByRole('button', { name: 'Calibrate' }));
      expect(card('Throttle').queryByRole('button', { name: 'Detect' })).toBeNull();
      await tab('Sound');
      expect(s.op).toHaveBeenLastCalledWith({ kind: 'captureRange', axis: 'brake', step: 'cancel' });
    });

    it('a range the PC refuses to start ends, and says why', async () => {
      const s = await open();
      s.op.mockResolvedValueOnce('Stop the session first.');
      await tap(card('Brake').getByRole('button', { name: 'Calibrate' }));
      expect(screen.getByText('Stop the session first.')).toBeTruthy();
      expect(card('Brake').getByRole('button', { name: 'Calibrate' })).toBeTruthy();
    });

    it('calibrates in two steps', async () => {
      const s = await open();
      await tap(card('Brake').getByRole('button', { name: 'Calibrate' }));
      expect(s.op).toHaveBeenLastCalledWith({ kind: 'captureRange', axis: 'brake', step: 'start' });
      expect(card('Brake').getByText('Press it all the way, then let go.')).toBeTruthy();
      await tap(card('Brake').getByRole('button', { name: 'Done' }));
      expect(s.op).toHaveBeenLastCalledWith({ kind: 'captureRange', axis: 'brake', step: 'stop' });
      expect(card('Brake').queryByRole('button', { name: 'Done' })).toBeNull();
    });

    it.each([['Brake', 'Calibrate', { kind: 'captureRange', axis: 'brake', step: 'cancel' }], ['Throttle', 'Detect', { kind: 'detect', axis: 'throttle', cancel: true }]])('%s: Cancel or leaving ends %s on the PC too', async (name, start, cancel) => {
      const s = await open();
      if (start === 'Detect') s.op.mockReturnValueOnce(new Promise(() => undefined));
      await tap(card(name).getByRole('button', { name: start }));
      await tap(card(name).getByRole('button', { name: 'Cancel' }));
      expect(s.op).toHaveBeenLastCalledWith(cancel);
      s.op.mockClear();
      if (start === 'Detect') s.op.mockReturnValueOnce(new Promise(() => undefined));
      await tap(card(name).getByRole('button', { name: start }));
      await tab('Sound');
      expect(s.op).toHaveBeenLastCalledWith(cancel);
    });

    it('centres the steering, inverts and sets a deadzone', async () => {
      const s = await open();
      await tap(card('Steering').getByRole('button', { name: 'Centre' }));
      expect(s.op).toHaveBeenLastCalledWith({ kind: 'setCenter', axis: 'steering' });
      expect(card('Brake').queryByRole('button', { name: 'Centre' })).toBeNull();
      const invert = card('Steering').getByRole('switch', { name: 'Invert' });
      expect(invert.getAttribute('aria-checked')).toBe('true');
      await tap(invert);
      expect(s.op).toHaveBeenLastCalledWith({ kind: 'invert', axis: 'steering', on: false });
      await act(async () => void fireEvent.change(card('Brake').getByLabelText('Deadzone'), { target: { value: '0.1' } }));
      expect(s.op).toHaveBeenLastCalledWith({ kind: 'deadzone', axis: 'brake', value: 0.1 });
      expect(card('Throttle').queryByRole('switch')).toBeNull(); // nothing to tune yet
    });
  });

  describe('Sound', () => {
    it('changes volume, tones and what is spoken', async () => {
      const s = show();
      await press('Setup');
      await tab('Sound');
      expect(screen.getByText('50%')).toBeTruthy();
      await act(async () => void fireEvent.change(screen.getByLabelText('Volume'), { target: { value: '0.21' } }));
      expect(s.op).toHaveBeenLastCalledWith({ kind: 'volume', value: 0.21 });
      await tab('Classic continuous');
      expect(s.op).toHaveBeenLastCalledWith({ kind: 'toneStyle', style: 'continuous' });
      await tap(screen.getByRole('switch', { name: 'Round summaries' }));
      expect(s.op).toHaveBeenLastCalledWith({ kind: 'speechToggle', category: 'roundSummary', on: true });
      expect(screen.queryByRole('switch', { name: 'Session brief' })).toBeNull(); // this PC did not mention it
    });

    it('a dragged slider sends one change at a time, and the last one always arrives', async () => {
      const s = show();
      await press('Setup');
      await tab('Sound');
      const answers: (() => void)[] = [];
      s.op.mockImplementation(() => new Promise((r) => void answers.push(() => r(null))));
      const drag = (v: string) => act(async () => void fireEvent.change(screen.getByLabelText('Volume'), { target: { value: v } }));
      await drag('0.1');
      await drag('0.12');
      await drag('0.3');
      expect(s.op.mock.calls.map(([o]) => o)).toEqual([{ kind: 'volume', value: 0.1 }]);
      expect(screen.getByText('100%')).toBeTruthy(); // the thumb stays under the finger
      await act(async () => answers.shift()!());
      expect(s.op.mock.calls.map(([o]) => o)).toEqual([{ kind: 'volume', value: 0.1 }, { kind: 'volume', value: 0.3 }]);
      await act(async () => answers.shift()!());
      expect(screen.getByText('50%')).toBeTruthy(); // what the PC says
    });
  });
});

describe('History (R-049)', () => {
  const rows: HistorySummary[] = [
    { id: 'a', endedAt: Date.UTC(2026, 11, 22, 18, 5), mode: 'guided', label: 'Full trail brake', rounds: 8, outcome: 'complete' },
    { id: 'b', endedAt: Date.UTC(2026, 11, 21, 18, 5), mode: 'freeform', label: 'Freeform B', rounds: 1, outcome: 'stopped' },
  ];
  const past = { id: 'a', charts: 0, results: { apiVersion: 1 as const, mode: 'guided' as const, rounds: [], consistency: [], recommendations: [] } };

  it('asks for the list each time it opens, and shows it', async () => {
    const s = show();
    await press('History');
    expect(s.op).toHaveBeenCalledWith({ kind: 'historyList' });
    s.go(idle({ history: rows }));
    expect(button(/Full trail brake/).textContent).toMatch(/8 rounds/);
    expect(button(/Freeform B/).textContent).toMatch(/1 round.*Stopped/);
    s.go(idle({ history: [] }));
    expect(screen.getByText('No sessions yet. They are saved on your PC.')).toBeTruthy();
  });

  it('says why there is no list', async () => {
    const s = show();
    s.op.mockResolvedValue("Your PC can't open its history.");
    await press('History');
    expect(within(screen.getByRole('dialog')).getByRole('status').textContent).toBe("Your PC can't open its history.");
  });

  it('opens a session, and closing it goes back to the list', async () => {
    const s = show(idle({ history: rows }));
    await press('History');
    await press(/Full trail brake/);
    expect(s.openPast).toHaveBeenCalledWith('a');
    const sheet = () => screen.getByRole('dialog', { name: 'Full trail brake' });
    expect(within(sheet()).getByText('Loading')).toBeTruthy();
    s.go(idle({ history: rows, past }));
    expect(within(sheet()).queryByText('Loading')).toBeNull();
    await tap(within(sheet()).getByRole('button', { name: 'Close' }));
    expect(s.closePast).toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: 'Full trail brake' })).toBeNull();
    expect(screen.getByRole('dialog', { name: 'History' })).toBeTruthy();
  });

  it('deletes only after a second yes', async () => {
    const s = show(idle({ history: rows, past }));
    await press('History');
    await press(/Full trail brake/);
    s.op.mockClear();
    await press('Delete');
    expect(s.op).not.toHaveBeenCalled();
    await press('Delete from your PC');
    expect(s.op).toHaveBeenCalledWith({ kind: 'historyDelete', session: 'a' });
    expect(screen.queryByRole('dialog', { name: 'Full trail brake' })).toBeNull();
  });

  it('a deletion confirmed late does not close the session opened since', async () => {
    const s = show(idle({ history: rows }));
    await press('History');
    await press(/Full trail brake/);
    let answer: (v: string | null) => void = () => undefined;
    s.op.mockReturnValueOnce(new Promise((r) => { answer = r; }));
    await press('Delete');
    await press('Delete from your PC');
    await tap(within(screen.getByRole('dialog', { name: 'Full trail brake' })).getByRole('button', { name: 'Close' }));
    await press(/Freeform B/);
    await act(async () => answer(null));
    expect(screen.getByRole('dialog', { name: 'Freeform B' })).toBeTruthy();
  });

  it('keeps the session open and says so when the PC could not delete it', async () => {
    const s = show(idle({ history: rows, past }));
    await press('History');
    await press(/Full trail brake/);
    s.op.mockResolvedValue("That didn't work on your PC.");
    await press('Delete');
    await press('Delete from your PC');
    expect(within(screen.getByRole('dialog', { name: 'Full trail brake' })).getByRole('status').textContent).toBe("That didn't work on your PC.");
  });
});
