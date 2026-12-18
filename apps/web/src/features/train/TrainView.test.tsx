import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { Snapshot } from '../../wasm/sessionBridge';
import { DEFAULT_KEYS } from '../../controls/bindings';
import { Toaster, clearToasts } from '../../ui/toast';
import { PRESETS } from '../drills/presets';
import { CommandBar, TrainView, type TrainViewProps } from './TrainView';

afterEach(() => {
  cleanup();
  act(() => clearToasts());
  vi.useRealTimers();
});

const snap = (s: Partial<Snapshot> = {}): Snapshot => ({ apiVersion: 1, state: 'IDLE', round: 0, rounds: 0, roundsDone: 0, ...s });
const bindings = { list: () => ({ keys: Object.entries(DEFAULT_KEYS).map(([code, action]) => ({ code, action })), buttons: [] }) };
const drill = PRESETS.find((p) => p.id === 'stage-bs')!.def;

function runner(o: { failures?: number; lastError?: string; allowed?: (c: string) => boolean } = {}) {
  const dispatched: string[] = [];
  const setup = { name: 'Brake release into steering', audioMode: 'dual' as const, config: { drill } };
  return {
    dispatched,
    r: {
      getSnapshot: () => snap(), allowed: o.allowed ?? (() => true), lastError: o.lastError ?? '', failures: o.failures ?? 0,
      setup, active: setup,
      dispatcher: { dispatch: (c: string) => (dispatched.push(c), { ok: true as const }) },
    },
  };
}
const props = (o: Partial<TrainViewProps> = {}): TrainViewProps => ({
  session: null, snap: snap(), values: { brake: 0.2, steering: 0.1, throttle: 0 }, getLatestFrame: () => null, bindings,
  audioState: 'locked', audioInterrupted: false, onEnableSound: () => undefined, visible: true, hasResults: false,
  historyEl: null, onResults: () => undefined, coreStatus: <p>core status</p>, ...o,
});
// SessionPanel needs a real bridge; the hero is what is under test here.
// The mock reports the fixture results the way SessionPanel does after a finished round.
vi.mock('../session/SessionPanel', async () => {
  const { useEffect } = await import('react');
  const { fixture: fx } = await import('../results/fixtures');
  return {
    SessionPanel: ({ onResults }: { onResults?: (has: boolean, r?: unknown) => void }) => {
      useEffect(() => { onResults?.(true, fx()); }, [onResults]);
      return <p>setup line</p>;
    },
  };
});
const hero = () => within(screen.getByRole('region', { name: 'Session' }));

describe('TrainView hero', () => {
  it('idle: no chip, "Press Start", one large Start (G) keycap in place of Pause/Stop, More menu', () => {
    const { r, dispatched } = runner();
    render(<TrainView {...props({ session: { runner: r, bridge: {} as never } })} />);
    expect(document.querySelector<HTMLElement>('.stage')!.hidden).toBe(true);
    expect(hero().getByText(/when you're ready/).textContent).toBe("Press Start when you're ready");
    const start = hero().getByRole('button', { name: /^Start/ });
    expect(start.getAttribute('aria-keyshortcuts')).toBe('G');
    expect(start.querySelector('kbd')!.textContent).toBe('G');
    expect(hero().queryByRole('button', { name: /^Pause/ })).toBeNull();
    expect(hero().queryByRole('button', { name: /^Stop/ })).toBeNull();
    fireEvent.click(start);
    expect(dispatched).toEqual(['start']);
    expect(hero().getByRole('button', { name: 'More' })).toBeTruthy();
  });

  it('active: chip, round, the drill instruction and Next, Pause (Space) and Stop (Esc)', () => {
    const { r, dispatched } = runner();
    render(<TrainView {...props({ session: { runner: r, bridge: {} as never }, snap: snap({ state: 'ACTIVE', round: 3, rounds: 8, elapsedMs: 2400 }) })} />);
    expect(document.querySelector<HTMLElement>('.stage')!.dataset.stage).toBe('active');
    expect(hero().getByText(/Round/).textContent).toBe('Round 3 of 8');
    expect(document.querySelector('.instruction')!.textContent).toBe('Release brake 60 to 0 while steering to +50');
    expect(document.querySelector('.instruction em')!.textContent).toBe('Release brake 60 to 0');
    expect(document.querySelector('.next')!.textContent).toBe('Next: steering to +50 and hold at 3.5 s');
    const pause = hero().getByRole('button', { name: /^Pause/ });
    expect(pause.getAttribute('aria-keyshortcuts')).toBe('Space');
    expect(hero().getByRole('button', { name: /^Stop/ }).getAttribute('aria-keyshortcuts')).toBe('Escape');
    fireEvent.click(pause);
    expect(dispatched).toEqual(['pause']);
  });

  it('source lost: the chip, a persistent alert line, Resume instead of Pause', () => {
    const { r } = runner();
    render(<TrainView {...props({ session: { runner: r, bridge: {} as never }, snap: snap({ state: 'SOURCE_LOST', round: 2, rounds: 4 }) })} />);
    expect(hero().getByRole('alert').textContent).toMatch(/Input lost/);
    expect(hero().getByRole('button', { name: /^Resume/ })).toBeTruthy();
  });

  it('"Last command failed" only on a real rejection: a toast plus a note that goes after 6 s', () => {
    vi.useFakeTimers();
    const { r } = runner({ lastError: 'no live input source' });
    const { rerender } = render(<><TrainView {...props({ session: { runner: r, bridge: {} as never } })} /><Toaster /></>);
    expect(screen.queryByText(/Last command failed/)).toBeNull(); // existing count is not a new failure
    const r2 = { ...r, failures: 1 };
    rerender(<><TrainView {...props({ session: { runner: r2, bridge: {} as never } })} /><Toaster /></>);
    expect(hero().getByText(/^Last command failed:/)).toBeTruthy();
    expect(within(screen.getByRole('list', { name: 'Messages' })).getByText('Last command failed')).toBeTruthy();
    act(() => void vi.advanceTimersByTime(6100));
    expect(hero().queryByText(/^Last command failed:/)).toBeNull();
  });

  it('sound: one clear "Enable sound" while locked; only a subtle state while running', () => {
    const onEnableSound = vi.fn();
    const { rerender } = render(<TrainView {...props({ onEnableSound })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Enable sound' }));
    expect(onEnableSound).toHaveBeenCalled();
    rerender(<TrainView {...props({ audioState: 'running' })} />);
    expect(screen.queryByRole('button', { name: 'Enable sound' })).toBeNull();
    expect(screen.getByTestId('session-audio').textContent).toBe('running');
  });

  it('sound: running offers Disable sound; muted shows Sound off and Enable sound turns it back on', () => {
    const onEnableSound = vi.fn(), onDisableSound = vi.fn();
    const sound = () => within(document.querySelector<HTMLElement>('.hero__sound')!);
    const { rerender } = render(<TrainView {...props({ audioState: 'running', onEnableSound, onDisableSound })} />);
    fireEvent.click(sound().getByRole('button', { name: 'Disable sound' }));
    expect(onDisableSound).toHaveBeenCalledTimes(1);
    rerender(<TrainView {...props({ audioState: 'running', soundOff: true, onEnableSound, onDisableSound })} />);
    expect(sound().queryByRole('button', { name: 'Disable sound' })).toBeNull();
    expect(screen.getByTestId('session-audio').textContent).toBe('off');
    fireEvent.click(sound().getByRole('button', { name: 'Enable sound' }));
    expect(onEnableSound).toHaveBeenCalledTimes(1);
  });

  it('the setup line (with Change session) sits in the sound row under the instruction, not at the bottom', () => {
    const { r } = runner();
    render(<TrainView {...props({ session: { runner: r, bridge: {} as never }, audioState: 'running', onDisableSound: () => undefined })} />);
    const row = document.querySelector<HTMLElement>('.hero__sound')!;
    expect(within(row).getByText('setup line')).toBeTruthy();
    expect(within(row).getByRole('button', { name: 'Disable sound' })).toBeTruthy();
    expect(screen.getAllByText('setup line')).toHaveLength(1);
    expect(document.querySelector('.hero__say')!.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('paused: the instruction names the bound resume key', () => {
    const { r } = runner();
    const s = { session: { runner: r, bridge: {} as never } };
    render(<TrainView {...props({ ...s, snap: snap({ state: 'PAUSED', round: 1, rounds: 2 }) })} />);
    expect(document.querySelector('.instruction')!.textContent).toBe('Press Space to resume');
  });

  it('paused: a Retry round (R) keycap next to Resume and Stop; not while running or with input lost', () => {
    const { r, dispatched } = runner({ allowed: (c) => c !== 'pause' });
    const s = { session: { runner: r, bridge: {} as never } };
    const { rerender } = render(<TrainView {...props({ ...s, snap: snap({ state: 'PAUSED', round: 3, rounds: 8 }) })} />);
    const retry = hero().getByRole('button', { name: /^Retry round/ });
    expect(retry.getAttribute('aria-keyshortcuts')).toBe('R');
    expect(retry.querySelector('kbd')!.textContent).toBe('R');
    expect(hero().getAllByRole('button').map((b) => b.textContent)).toEqual(expect.arrayContaining(['ResumeSpace', 'Retry roundR', 'StopEsc']));
    expect(document.querySelector('.hero__keys')!.classList.contains('is-paused')).toBe(true); // the compact one-line row
    fireEvent.click(retry);
    expect(dispatched).toEqual(['retry']);
    for (const state of ['ACTIVE', 'COUNTDOWN', 'SOURCE_LOST', 'IDLE'] as const) {
      rerender(<TrainView {...props({ ...s, snap: snap({ state, round: 3, rounds: 8 }) })} />);
      expect(hero().queryByRole('button', { name: /^Retry round/ }), state).toBeNull();
    }
  });

  it('the More menu offers Retry round (the controller reaches it there)', () => {
    const { r } = runner({ allowed: (c) => c === 'retry' });
    render(<TrainView {...props({ session: { runner: r, bridge: {} as never }, snap: snap({ state: 'ACTIVE', round: 3, rounds: 8 }) })} />);
    fireEvent.click(hero().getByRole('button', { name: 'More' }));
    const item = screen.getByRole('menuitem', { name: /Retry round/ });
    expect(item.getAttribute('aria-disabled') === 'true' || (item as HTMLButtonElement).disabled).toBe(false);
  });

  it('the More menu offers Repeat brief, enabled only when the runner allows it (paused or between rounds)', () => {
    for (const can of [true, false]) {
      const { r } = runner();
      const repeatBrief = vi.fn(() => true);
      render(<TrainView {...props({ session: { runner: { ...r, canRepeatBrief: () => can, repeatBrief }, bridge: {} as never }, snap: snap({ state: 'PAUSED', round: 2, rounds: 8 }) })} />);
      fireEvent.click(hero().getByRole('button', { name: 'More' }));
      const item = screen.getByRole('menuitem', { name: 'Repeat brief' });
      expect(item.getAttribute('aria-disabled') === 'true').toBe(!can);
      fireEvent.click(item);
      expect(repeatBrief).toHaveBeenCalledTimes(can ? 1 : 0);
      cleanup();
    }
  });

  it('pause freezes the displayed values', () => {
    const { r } = runner();
    const s = { session: { runner: r, bridge: {} as never } };
    const { rerender } = render(<TrainView {...props({ ...s, snap: snap({ state: 'ACTIVE' }), values: { brake: 0.3, steering: 0, throttle: 0 } })} />);
    rerender(<TrainView {...props({ ...s, snap: snap({ state: 'PAUSED' }), values: { brake: 0.9, steering: 0, throttle: 0 } })} />);
    expect(document.querySelector('.irow[data-ch="brake"] .irow__v')!.textContent).toBe('30%');
    rerender(<TrainView {...props({ ...s, snap: snap({ state: 'ACTIVE' }), values: { brake: 0.9, steering: 0, throttle: 0 } })} />);
    expect(document.querySelector('.irow[data-ch="brake"] .irow__v')!.textContent).toBe('90%');
  });

  it('Chart details: the values table is built only while it is open', () => {
    const { r } = runner();
    render(<TrainView {...props({ session: { runner: r, bridge: { previewSamples: () => ({ apiVersion: 1, timed: true, xUnit: 'ms', x: [0, 5000], values: { brake: [0.6, 0] }, phases: [] }) } as never } })} />);
    expect(screen.queryByRole('region', { name: 'Values table' })).toBeNull();
    const details = screen.getByText('Chart details').closest('details')!;
    act(() => { details.open = true; details.dispatchEvent(new Event('toggle')); });
    const table = screen.getByRole('region', { name: 'Values table' });
    expect(within(table).getByRole('rowheader', { name: 'B target' })).toBeTruthy();
    expect(within(table).getAllByRole('columnheader').length).toBeLessThanOrEqual(51);
    act(() => { details.open = false; details.dispatchEvent(new Event('toggle')); });
    expect(screen.queryByRole('region', { name: 'Values table' })).toBeNull();
  });

  it('rest: a debrief of the finished round from its real results (N/A omitted), with Next', () => {
    const { r } = runner();
    render(<TrainView {...props({ session: { runner: r, bridge: {} as never }, snap: snap({ state: 'REST', round: 2, rounds: 3, roundsDone: 1 }) })} />);
    const d = screen.getByRole('group', { name: 'Round 1 debrief' });
    expect(within(d).getAllByRole('term').map((t) => t.textContent)).toEqual(['Brake error', 'Start delay']);
    expect(within(d).getAllByRole('definition').map((t) => t.textContent)).toEqual(['4.2 pp', '+120 ms']);
    expect(document.querySelector('.next')!.textContent).toMatch(/^Next: round 2:/);
  });

  it('lead-in: the chip shows Get ready while it is spoken (late in REST), and Paused when the round-1 lead-in is held', () => {
    const { r } = runner();
    const { rerender } = render(<TrainView {...props({ session: { runner: { ...r, leadIn: 'getReady' }, bridge: {} as never }, snap: snap({ state: 'REST', round: 2, rounds: 3, roundsDone: 1 }) })} />);
    const chip = document.querySelector<HTMLElement>('.stage')!;
    expect(chip.dataset.stage).toBe('prepare');
    expect(chip.querySelector('.stage__text')!.textContent).toBe('Get ready');
    expect(screen.getAllByRole('status').map((e) => e.textContent)).toContain('Get ready, round 2 of 3.');
    rerender(<TrainView {...props({ session: { runner: { ...r, leadIn: 'held' }, bridge: {} as never }, snap: snap({ state: 'PREPARE', round: 1, rounds: 3 }) })} />);
    expect(document.querySelector<HTMLElement>('.stage')!.dataset.stage).toBe('paused');
  });

  it('no debrief outside rest', () => {
    const { r } = runner();
    render(<TrainView {...props({ session: { runner: r, bridge: {} as never }, snap: snap({ state: 'ACTIVE', round: 2, rounds: 3, roundsDone: 1, elapsedMs: 0 }) })} />);
    expect(screen.queryByRole('group', { name: /debrief/ })).toBeNull();
  });

  it('without the core: a placeholder plus the core status inline', () => {
    render(<TrainView {...props()} />);
    expect(screen.getByText(/Sessions need the training core/)).toBeTruthy();
    expect(screen.getByText('core status')).toBeTruthy();
  });
});

describe('TrainView pauses when the chart leaves the view', () => {
  let ioCb: ((e: { intersectionRatio: number; isIntersecting: boolean }[]) => void) | null = null;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('IntersectionObserver', class { constructor(cb: typeof ioCb) { ioCb = cb; } observe() {} disconnect() {} });
  });
  afterEach(() => { vi.unstubAllGlobals(); ioCb = null; });
  const seen = (ratio: number) => act(() => ioCb!([{ intersectionRatio: ratio, isIntersecting: ratio > 0 }]));
  function mount(o: { paused?: boolean; visible?: boolean } = {}) {
    const { r } = runner();
    const pauseOutOfView = vi.fn(() => true);
    const rr = { ...r, pauseOutOfView, pausedOutOfView: o.paused ?? false };
    const el = (p: { paused?: boolean; visible?: boolean }) => (
      <><Toaster /><TrainView {...props({ session: { runner: { ...rr, pausedOutOfView: p.paused ?? false }, bridge: {} as never }, visible: p.visible ?? true, snap: snap({ state: p.paused ? 'PAUSED' : 'ACTIVE', round: 1, rounds: 3, elapsedMs: 0 }) })} /></>
    );
    const v = render(el(o));
    return { pauseOutOfView, rerender: (p: { paused?: boolean; visible?: boolean }) => v.rerender(el(p)) };
  }

  it('scrolled out (under a quarter visible) for 150 ms: pauses once; a shorter flicker does not', () => {
    const { pauseOutOfView } = mount();
    seen(1);
    seen(0.2);
    act(() => void vi.advanceTimersByTime(100));
    seen(0.9); // jitter: back within 150 ms
    act(() => void vi.advanceTimersByTime(1000));
    expect(pauseOutOfView).not.toHaveBeenCalled();
    seen(0.1);
    act(() => void vi.advanceTimersByTime(149));
    expect(pauseOutOfView).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(1));
    expect(pauseOutOfView).toHaveBeenCalledTimes(1);
    seen(0); // still out: no second call
    act(() => void vi.advanceTimersByTime(1000));
    expect(pauseOutOfView).toHaveBeenCalledTimes(1);
  });

  it('another view (Train hidden) or a hidden tab pauses at once', () => {
    const a = mount();
    seen(1);
    a.rerender({ visible: false });
    expect(a.pauseOutOfView).toHaveBeenCalledTimes(1);
    cleanup();
    const b = mount();
    seen(1);
    const vs = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    expect(b.pauseOutOfView).toHaveBeenCalledTimes(1);
    vs.mockRestore();
  });

  it('a sheet over Train does not pause: the chart is still on the page', () => {
    const { pauseOutOfView } = mount();
    seen(1);
    const d = document.createElement('dialog');
    d.setAttribute('open', '');
    document.body.append(d);
    act(() => void vi.advanceTimersByTime(1000));
    expect(pauseOutOfView).not.toHaveBeenCalled();
    d.remove();
  });

  it('one toast per pause: returning again while still paused keeps the note but adds no toast', () => {
    const m = mount();
    seen(1);
    seen(0);
    act(() => void vi.advanceTimersByTime(150));
    m.rerender({ paused: true });
    seen(1);
    seen(0);
    act(() => void vi.advanceTimersByTime(150));
    seen(1);
    expect(document.querySelectorAll('.toast').length).toBe(1);
    expect(document.querySelector('.hero__outofview')).not.toBeNull();
    // A new pause (after a resume) gets its own toast.
    m.rerender({ paused: false });
    seen(0);
    act(() => void vi.advanceTimersByTime(150));
    m.rerender({ paused: true });
    seen(1);
    expect(document.querySelectorAll('.toast').length).toBe(2);
  });

  it('held in SOURCE_LOST out of view: the chip reads Paused, the out-of-view note shows (not the input-lost line), Resume is offered', () => {
    const { r } = runner();
    render(<TrainView {...props({ session: { runner: { ...r, pausedOutOfView: true }, bridge: {} as never }, snap: { ...snap({ state: 'SOURCE_LOST', round: 1, rounds: 3 }), held: true } })} />);
    expect(document.querySelector<HTMLElement>('.stage')!.dataset.stage).toBe('paused');
    expect(document.querySelector('.hero__outofview')!.textContent).toMatch(/chart was out of view/);
    expect(screen.queryByText(/the round restarts when input returns/)).toBeNull();
    expect(hero().getByRole('button', { name: /^Resume/ })).toBeTruthy();
  });

  it('back in view: no auto-resume, a note naming the resume key and one toast', () => {
    const m = mount();
    seen(1);
    seen(0);
    act(() => void vi.advanceTimersByTime(150));
    m.rerender({ paused: true });
    seen(1);
    expect(m.pauseOutOfView).toHaveBeenCalledTimes(1);
    expect(document.querySelector('.hero__outofview')!.textContent).toBe('Paused: chart was out of view. Press Space to resume.');
    expect(screen.getAllByText(/chart was out of view/).length).toBe(2); // the note and the toast
  });
});

describe('CommandBar (phone)', () => {
  it('a held round-1 lead-in (snapshot still PREPARE) shows Resume, not Pause', () => {
    const sent: string[] = [];
    const keys = { start: {}, pause: {}, resume: {}, complete: {}, skip: {}, retry: {}, stop: {} } as never;
    const { rerender } = render(<CommandBar snap={{ ...snap({ state: 'PREPARE' }), held: true }} runner={null} keys={keys} dispatch={(c) => void sent.push(c)} />);
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull();
    rerender(<CommandBar snap={snap({ state: 'ACTIVE' })} runner={null} keys={keys} dispatch={(c) => void sent.push(c)} />);
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    rerender(<CommandBar snap={snap({ state: 'IDLE' })} runner={null} keys={keys} dispatch={(c) => void sent.push(c)} />);
    expect(screen.queryByRole('group', { name: 'Session commands' })).toBeNull();
    expect(sent).toEqual(['resume', 'pause']);
    // The retry lead-in (core PAUSED, runner reports the Get ready stage) offers Pause, not Resume.
    rerender(<CommandBar snap={{ ...snap({ state: 'PREPARE' }), retrying: true }} runner={null} keys={keys} dispatch={(c) => void sent.push(c)} />);
    expect(screen.getByRole('button', { name: 'Pause' })).toBeTruthy();
  });
});
