import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { CHANGE_SESSION_EVENT, SessionPanel } from './SessionPanel';
import type { Setup } from './sessionRunner';
import type { SessionResults, Snapshot } from '../../wasm/sessionBridge';
import { fixture } from '../results/fixtures';
import { createBindings } from '../../controls/bindings';
import type { DrillPart } from '../../app/phoneSetup';
import { PRESETS } from '../drills/presets';
import { buildDrill, fromDrill } from '../drills/form';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function fakes(validateError?: string, results: SessionResults = fixture()) {
  let snap: Snapshot = { apiVersion: 1, state: 'IDLE', round: 0, rounds: 0, roundsDone: 0 };
  const dispatched: string[] = [];
  const setups: (Setup | null)[] = [];
  let resultsCalls = 0;
  const runner = {
    dispatcher: { dispatch: (c: string, s: string) => (dispatched.push(`${c}:${s}`), { ok: true as const }) },
    configure: (s: Setup | null) => void setups.push(s),
    getSnapshot: () => snap,
    lastError: '',
  };
  const bridge = {
    presets: () => ({ apiVersion: 1, difficulties: {}, session: { rounds: 8, restMs: 5000, countdownMs: 3000, roundDurationMs: 10000 } }),
    validateDrill: () => ({ apiVersion: 1, events: [], error: validateError }),
    results: () => (resultsCalls++, results),
  };
  return { runner, bridge, dispatched, setups, resultsCalls: () => resultsCalls, setSnap: (s: Partial<Snapshot>) => (snap = { ...snap, ...s }) };
}

/** Open the Change session sheet (the setup form lives in it). */
const open = () => fireEvent.click(screen.getByRole('button', { name: /^Change session/ }));
const close = () => fireEvent.click(within(screen.getByRole('dialog', { name: 'Session' })).getByRole('button', { name: 'Close' }));

describe('SessionPanel', () => {
  it('offers only legal control selections (never B+T) and configures freeform from preset defaults', () => {
    const f = fakes();
    render(<SessionPanel runner={f.runner} bridge={f.bridge} />);
    open();
    const options = within(screen.getByRole('group', { name: 'Controls' })).getAllByRole('radio').map((r) => r.closest('label')!.textContent);
    expect(options).toEqual(['B', 'S', 'T', 'B+S', 'S+T', 'B+S+T']);
    expect(f.setups.at(-1)).toMatchObject({ config: { controls: ['brake'], fluctuationAlerts: false, session: { rounds: 8, restMs: 5000, countdownMs: 3000 } } });
  });

  it('guided: picks a preset with rounds/rest/countdown overrides and audio mode (validated after the debounce)', () => {
    vi.useFakeTimers();
    const f = fakes();
    render(<SessionPanel runner={f.runner} bridge={f.bridge} />);
    open();
    fireEvent.click(screen.getByRole('radio', { name: 'Guided' }));
    fireEvent.change(screen.getByLabelText('Drill'), { target: { value: 'stage-direct' } });
    fireEvent.change(screen.getByLabelText('Rounds', { exact: true }), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Deviation' }));
    expect(f.setups.at(-1)).toBeNull(); // edit not validated yet: nothing can start
    act(() => void vi.advanceTimersByTime(200));
    expect(f.setups.at(-1)).toMatchObject({ name: 'Full trail brake', audioMode: 'deviation', config: { drill: { rounds: 2, restMs: 5000, controls: ['brake', 'steering', 'throttle'] } } });
  });

  it('Guided audio applies to Classic continuous only: under Pulse a hint says so, and the choice still works', () => {
    vi.useFakeTimers();
    const f = fakes();
    const { rerender } = render(<SessionPanel runner={f.runner} bridge={f.bridge} toneStyle="pulse" />);
    open();
    expect(screen.getByText('Pulse uses Classic deviation beeps. This choice is for Classic continuous.')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'Guided' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Deviation' }));
    act(() => void vi.advanceTimersByTime(200));
    expect(f.setups.at(-1)).toMatchObject({ audioMode: 'deviation' });
    rerender(<SessionPanel runner={f.runner} bridge={f.bridge} toneStyle="continuous" />);
    expect(screen.queryByText(/Pulse uses Classic deviation beeps/)).toBeNull();
  });

  it('lists every preset as "name (timing, controls)" in the Drill select', () => {
    const f = fakes();
    render(<SessionPanel runner={f.runner} bridge={f.bridge} />);
    open();
    fireEvent.click(screen.getByRole('radio', { name: 'Guided' }));
    const labels = Array.from(screen.getByLabelText('Drill').querySelectorAll('option')).map((o) => o.textContent);
    expect(labels).toEqual(expect.arrayContaining(['Full trail brake (timed, B+S+T)', 'Self-paced 40% brake hold (self-paced, B)', '40% brake hold (timed, B)']));
  });

  it('self-paced guided drill carries the completion mode and the honest audio note', () => {
    vi.useFakeTimers();
    const f = fakes();
    render(<SessionPanel runner={f.runner} bridge={f.bridge} />);
    open();
    fireEvent.click(screen.getByRole('radio', { name: 'Guided' }));
    fireEvent.change(screen.getByLabelText('Drill'), { target: { value: 'hold-brake-40-sp' } });
    act(() => void vi.advanceTimersByTime(200));
    expect(f.setups.at(-1)).toMatchObject({ config: { completion: 'either', drill: { timing: 'selfPaced' } } });
    expect(screen.getByText(/No live desired-vs-actual tone/)).toBeTruthy();
  });

  it('shows a drill validation error from the core, and says so on the setup line after the sheet closes', () => {
    const f = fakes('bad drill');
    render(<SessionPanel runner={f.runner} bridge={f.bridge} />);
    open();
    fireEvent.click(screen.getByRole('radio', { name: 'Guided' }));
    expect(within(screen.getByRole('dialog')).getByRole('alert').textContent).toMatch(/bad drill/);
    close();
    expect(screen.getByText(/Drill rejected: fix it under Change session/)).toBeTruthy();
  });

  it('an invalid drill clears the runner setup (configure(null)) so no input source can start a stale one', () => {
    const f = fakes('bad drill');
    render(<SessionPanel runner={f.runner} bridge={f.bridge} />);
    open();
    fireEvent.click(screen.getByRole('radio', { name: 'Guided' }));
    expect(f.setups.at(-1)).toBeNull();
  });

  it('shows results when the session ends (and between rounds), fetching once per change, not per refresh', () => {
    vi.useFakeTimers();
    const f = fakes();
    render(<SessionPanel runner={f.runner} bridge={f.bridge} />);
    f.setSnap({ state: 'ACTIVE', round: 1, rounds: 2 });
    act(() => void vi.advanceTimersByTime(600));
    expect(screen.queryByRole('region', { name: 'Session results' })).toBeNull();
    f.setSnap({ state: 'REST', roundsDone: 1 });
    act(() => void vi.advanceTimersByTime(600));
    expect(screen.getByRole('region', { name: 'Session results' })).toBeTruthy();
    f.setSnap({ state: 'COMPLETE', roundsDone: 2 });
    act(() => void vi.advanceTimersByTime(1000));
    expect(f.resultsCalls()).toBe(2);
  });

  it('renders results into a target element when given one, keeps recommendation state local, and reports presence', () => {
    vi.useFakeTimers();
    const r = fixture();
    r.recommendations = [{ id: 'difficulty.harder', text: 'Consider intermediate.', change: { path: 'difficulty', from: 'beginner', to: 'intermediate' } }];
    const f = fakes(undefined, r);
    const target = document.createElement('div');
    document.body.appendChild(target);
    const seen: boolean[] = [];
    const given: unknown[] = [];
    const { container, unmount } = render(<SessionPanel runner={f.runner} bridge={f.bridge} resultsTarget={target} onResults={(has, res) => { seen.push(has); given.push(res); }} />);
    open();
    fireEvent.click(screen.getByRole('radio', { name: 'Guided' }));
    act(() => void vi.advanceTimersByTime(200));
    f.setSnap({ state: 'COMPLETE', roundsDone: 2 });
    act(() => void vi.advanceTimersByTime(300));
    expect(target.querySelector('[aria-label="Session results"]')).toBeTruthy();
    expect(container.querySelector('[aria-label="Session results"]')).toBeNull();
    expect(seen.at(-1)).toBe(true);
    expect(given.at(-1)).toBe(r); // the fetched results are handed over too (Train's rest debrief)
    fireEvent.click(screen.getByRole('button', { name: 'Apply to next session' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm apply' }));
    act(() => void vi.advanceTimersByTime(300));
    expect(f.setups.at(-1)).toMatchObject({ config: { drill: { difficulty: 'intermediate' } } });
    unmount(); // e.g. the core is reloaded: the portal empties, so "has results" must reset
    expect(seen.at(-1)).toBe(false);
    target.remove();
  });

  it('saves a finished session to history exactly once, with a stable id (R-049)', () => {
    vi.useFakeTimers();
    const r = fixture();
    const f = fakes(undefined, r);
    const save = vi.fn(async () => true);
    render(<SessionPanel runner={f.runner} bridge={f.bridge} history={{ save }} />);
    f.setSnap({ state: 'COUNTDOWN', round: 1, rounds: 2 });
    act(() => void vi.advanceTimersByTime(300));
    f.setSnap({ state: 'ACTIVE' });
    act(() => void vi.advanceTimersByTime(300));
    f.setSnap({ state: 'REST', roundsDone: 1 });
    act(() => void vi.advanceTimersByTime(300));
    expect(save).not.toHaveBeenCalled(); // only finished sessions are kept
    f.setSnap({ state: 'COMPLETE', roundsDone: 2 });
    act(() => void vi.advanceTimersByTime(1000));
    expect(save).toHaveBeenCalledTimes(1);
    const [e] = save.mock.calls[0] as unknown as [{ id: string; outcome: string; mode: string; label: string; results: unknown; endedAt: number }];
    expect(e).toMatchObject({ outcome: 'complete', mode: r.mode, results: r });
    expect(e.id).toMatch(/\S{8,}/);
    expect(e.label.length).toBeGreaterThan(0);
    // the next session gets a new id
    f.setSnap({ state: 'COUNTDOWN', roundsDone: 0 });
    act(() => void vi.advanceTimersByTime(300));
    f.setSnap({ state: 'ABORTED', roundsDone: 1 });
    act(() => void vi.advanceTimersByTime(300));
    expect(save).toHaveBeenCalledTimes(2);
    const [e2] = save.mock.calls[1] as unknown as [{ id: string; outcome: string }];
    expect(e2.outcome).toBe('stopped');
    expect(e2.id).not.toBe(e.id);
  });

  it('does not save a stopped session with no finished round, or results seen only after a remount', () => {
    vi.useFakeTimers();
    const r = fixture(); // the core reports the open attempt as aborted: rounds is not empty, roundsDone is 0
    const aborted = { ...r, rounds: [{ ...r.rounds[0]!, outcome: 'aborted' as const }] };
    const f = fakes(undefined, aborted);
    const save = vi.fn(async () => true);
    const { unmount } = render(<SessionPanel runner={f.runner} bridge={f.bridge} history={{ save }} />);
    f.setSnap({ state: 'ACTIVE', round: 1, rounds: 2 });
    act(() => void vi.advanceTimersByTime(300));
    f.setSnap({ state: 'ABORTED', roundsDone: 0 });
    act(() => void vi.advanceTimersByTime(300));
    expect(save).not.toHaveBeenCalled();
    unmount();
    const g = fakes();
    g.setSnap({ state: 'COMPLETE', roundsDone: 2 }); // e.g. the panel remounts after a core reload
    render(<SessionPanel runner={g.runner} bridge={g.bridge} history={{ save }} />);
    act(() => void vi.advanceTimersByTime(1000));
    expect(save).not.toHaveBeenCalled();
  });

  it('a confirmed recommendation changes the setup for the next session only', () => {
    vi.useFakeTimers();
    const r = fixture();
    r.recommendations = [{ id: 'difficulty.harder', text: 'Consider intermediate.', change: { path: 'difficulty', from: 'beginner', to: 'intermediate' } }];
    const f = fakes(undefined, r);
    render(<SessionPanel runner={f.runner} bridge={f.bridge} />);
    open();
    fireEvent.click(screen.getByRole('radio', { name: 'Guided' }));
    act(() => void vi.advanceTimersByTime(200));
    f.setSnap({ state: 'COMPLETE', roundsDone: 2 });
    act(() => void vi.advanceTimersByTime(300));
    fireEvent.click(screen.getByRole('button', { name: 'Apply to next session' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm apply' }));
    act(() => void vi.advanceTimersByTime(300));
    expect(f.setups.at(-1)).toMatchObject({ config: { drill: { difficulty: 'intermediate' } } });
  });

  it('summarises the setup in one line; Change session opens the sheet with focus inside', () => {
    vi.useFakeTimers();
    const f = fakes();
    render(<SessionPanel runner={f.runner} bridge={f.bridge} />);
    expect(screen.getByText(/rounds,/).closest('.setline')!.textContent).toMatch(/^Freeform brake: 8 rounds, dual toneChange sessionP$/);
    open();
    fireEvent.click(screen.getByRole('radio', { name: 'Guided' }));
    fireEvent.change(screen.getByLabelText('Drill'), { target: { value: 'stage-bs' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Deviation' }));
    act(() => void vi.advanceTimersByTime(200));
    close();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText(/rounds,/).closest('.setline')!.textContent).toMatch(/^Brake release into steering: 8 rounds, deviationChange sessionP$/);
  });

  it('the form state survives closing and reopening the sheet (it lives in the panel, not the sheet)', () => {
    vi.useFakeTimers();
    const f = fakes();
    render(<SessionPanel runner={f.runner} bridge={f.bridge} />);
    open();
    fireEvent.click(screen.getByRole('radio', { name: 'Guided' }));
    fireEvent.change(screen.getByLabelText('Drill'), { target: { value: 'stage-direct' } });
    fireEvent.change(screen.getByLabelText('Rounds', { exact: true }), { target: { value: '3' } });
    fireEvent.click(screen.getByRole('switch', { name: 'Spoken feedback' }));
    close();
    act(() => void vi.advanceTimersByTime(200));
    expect(f.setups.at(-1)).toMatchObject({ spokenFeedback: false, config: { drill: { rounds: 3, controls: ['brake', 'steering', 'throttle'] } } }); // still configured while closed
    open();
    expect((screen.getByRole('radio', { name: 'Guided' }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('Drill') as HTMLSelectElement).value).toBe('stage-direct');
    expect((screen.getByLabelText('Rounds', { exact: true }) as HTMLInputElement).value).toBe('3');
    expect(screen.getByRole('switch', { name: 'Spoken feedback' }).getAttribute('aria-checked')).toBe('false');
  });

  it('More options holds countdown, fluctuation alerts and the core status slot', () => {
    const f = fakes();
    render(<SessionPanel runner={f.runner} bridge={f.bridge} coreStatus={<p>core ok</p>} />);
    open();
    const more = screen.getByText('More options').closest('details')!;
    expect(within(more).getByLabelText('Countdown (s)')).toBeTruthy();
    expect(within(more).getByRole('switch', { name: 'Fluctuation alerts' })).toBeTruthy();
    expect(within(more).getByText('core ok')).toBeTruthy();
  });

  it('P (via the change-session request) toggles the sheet; it does nothing while another dialog is open; the button shows the P chip', () => {
    const f = fakes();
    render(<SessionPanel runner={f.runner} bridge={f.bridge} />);
    const btn = screen.getByRole('button', { name: /Change session/ });
    expect(btn.getAttribute('aria-keyshortcuts')).toBe('P');
    expect(btn.querySelector('kbd')!.textContent).toBe('P');
    act(() => { window.dispatchEvent(new Event(CHANGE_SESSION_EVENT)); });
    expect(screen.getByRole('dialog', { name: 'Session' })).toBeTruthy();
    act(() => { window.dispatchEvent(new Event(CHANGE_SESSION_EVENT)); });
    expect(screen.queryByRole('dialog', { name: 'Session' })).toBeNull();
    const other = document.createElement('dialog');
    other.setAttribute('open', '');
    document.body.appendChild(other);
    act(() => { window.dispatchEvent(new Event(CHANGE_SESSION_EVENT)); });
    expect(screen.queryByRole('dialog', { name: 'Session' })).toBeNull();
    other.remove();
  });

  it('closing the sheet (Close, Esc or P) puts focus on the setup line, not the button: Space then toggles pause, never reopens the sheet', () => {
    const f = fakes();
    const sent: string[] = [];
    const b = createBindings({
      dispatch: (c) => (sent.push(c), { ok: true }), allowed: (c) => c === 'pause', isTrainingInput: () => false,
      onChangeSession: () => window.dispatchEvent(new Event(CHANGE_SESSION_EVENT)),
    });
    const off = b.attach(document);
    render(<SessionPanel runner={f.runner} bridge={f.bridge} />);
    const line = document.querySelector<HTMLElement>('.setline')!;
    const space = () => fireEvent.keyDown(document.activeElement ?? document.body, { code: 'Space', key: ' ' });
    const closers: [string, () => void][] = [
      ['Close', close],
      ['Esc', () => act(() => (screen.getByRole('dialog', { name: 'Session' }) as HTMLDialogElement).close())], // what Esc does natively
      ['P', () => fireEvent.keyDown(document.activeElement!, { code: 'KeyP', key: 'p' })],
    ];
    for (const [how, shut] of closers) {
      if (how === 'P') fireEvent.keyDown(document.body, { code: 'KeyP', key: 'p' }); else open();
      expect(screen.getByRole('dialog', { name: 'Session' }), how).toBeTruthy();
      shut();
      expect(screen.queryByRole('dialog', { name: 'Session' }), how).toBeNull();
      expect(document.activeElement, how).toBe(line); // visible, next to the button, not activatable
      expect(line.tabIndex).toBe(-1);
      sent.length = 0;
      space();
      expect(sent, how).toEqual(['pause']);
      expect(screen.queryByRole('dialog', { name: 'Session' }), how).toBeNull();
    }
    off();
  });

  it('P does nothing while the Train view is hidden', () => {
    const f = fakes();
    const host = document.createElement('section');
    host.hidden = true;
    document.body.appendChild(host);
    render(<SessionPanel runner={f.runner} bridge={f.bridge} />, { container: host });
    act(() => { window.dispatchEvent(new Event(CHANGE_SESSION_EVENT)); });
    expect(host.querySelector('dialog')).toBeNull();
    host.remove();
  });
});

describe('the drill for the phone (R-047)', () => {
  const show = (f = fakes()) => {
    const phone: { drills: DrillPart | null } = { drills: null };
    const r = render(<SessionPanel runner={f.runner} bridge={f.bridge} phone={(p) => void (phone.drills = p)} />);
    return { ...f, phone, unmount: r.unmount };
  };
  const hold = PRESETS.find((p) => p.id === 'hold-brake-40')!.def;

  it('choosing a preset switches to guided and configures it, and shows on the PC', () => {
    vi.useFakeTimers();
    const { phone, setups } = show();
    expect(phone.drills!.selected).toBeNull(); // freeform
    act(() => phone.drills!.choose('stage-direct'));
    act(() => void vi.advanceTimersByTime(200));
    expect(setups.at(-1)).toMatchObject({ name: 'Full trail brake' });
    expect(phone.drills!.selected).toBe('stage-direct');
    expect(screen.getByText('Full trail brake')).toBeTruthy();
  });

  it('takes a changed drill as custom, with its own rounds and rest', () => {
    vi.useFakeTimers();
    const { phone, setups } = show();
    const mine = buildDrill({ ...fromDrill(hold), name: 'Mine', durationS: 4, rounds: 3, restS: 7 });
    act(() => expect(phone.drills!.custom(mine)).toBe(true));
    act(() => void vi.advanceTimersByTime(200));
    expect(setups.at(-1)).toMatchObject({ name: 'Mine', config: { drill: mine } });
    expect(phone.drills!.selected).toBeNull();
  });

  it('shows the phone the drill as it would be trained, also after a change on the page', () => {
    vi.useFakeTimers();
    const { phone } = show();
    expect(phone.drills!.current).toBeNull(); // freeform
    act(() => phone.drills!.choose('hold-brake-40'));
    act(() => void vi.advanceTimersByTime(200));
    const before = phone.drills!.current!;
    expect(before.name).toBe(hold.name);
    act(() => void window.dispatchEvent(new Event(CHANGE_SESSION_EVENT)));
    act(() => void fireEvent.change(screen.getByLabelText('Rounds', { exact: true }), { target: { value: '9' } }));
    act(() => void vi.advanceTimersByTime(200));
    expect(phone.drills!.current).toEqual({ ...before, rounds: 9 });
    expect(phone.drills!.selected).toBe('hold-brake-40');
  });

  it('takes how a self-paced round ends from the phone, and keeps it when the phone does not say', () => {
    vi.useFakeTimers();
    const { phone, setups } = show();
    const mine = buildDrill({ ...fromDrill(PRESETS.find((p) => p.id === 'hold-brake-40-sp')!.def), name: 'Mine' });
    act(() => expect(phone.drills!.custom(mine, 'manual')).toBe(true));
    act(() => void vi.advanceTimersByTime(200));
    expect(setups.at(-1)).toMatchObject({ config: { drill: mine, completion: 'manual' } });
    expect(phone.drills!.completion).toBe('manual');
    act(() => expect(phone.drills!.custom({ ...mine, rounds: 3 })).toBe(true));
    act(() => void vi.advanceTimersByTime(200));
    expect(setups.at(-1)).toMatchObject({ config: { drill: { rounds: 3 }, completion: 'manual' } });
  });

  it('refuses a drill its editor would change, whatever the key order of the rest', () => {
    const { phone, setups } = show();
    const n = setups.length;
    const twoSteps = { ...hold, phases: [...hold.phases, ...hold.phases] }; // a hold has one step in the editor
    act(() => expect(phone.drills!.custom(twoSteps)).toBe(false));
    expect(setups).toHaveLength(n);
    const reversed = Object.fromEntries(Object.entries(hold).reverse()) as typeof hold;
    act(() => expect(phone.drills!.custom(reversed)).toBe(true));
  });

  it('is gone with the panel', () => {
    const { phone, unmount } = show();
    unmount();
    expect(phone.drills).toBeNull();
  });
});
