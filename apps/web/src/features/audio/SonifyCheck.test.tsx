import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SonifyCheck } from './SonifyCheck';
import { SonifyEngine } from '../../audio/sonify/SonifyEngine';
import { fakeCtx } from '../../audio/sonify/fakeCtx';

afterEach(() => { cleanup(); vi.useRealTimers(); });
const fake = () => ({ state: 'running', volume: 0.15, onState: () => () => {}, backgroundRisk: true, onBackgroundRisk: () => () => {}, interrupted: false, audioLatency: () => ({ totalMs: 42 }), unlock: vi.fn(async () => {}), suspend: vi.fn(async () => {}), update: vi.fn(), alert: vi.fn(), duck: vi.fn(), silence: vi.fn(), setVolume: vi.fn(), setMuted: vi.fn(), dispose: vi.fn() });

describe('SonifyCheck', () => {
  it('unlocks, fires every alert kind, ducks', () => {
    let emit: (s: string) => void = () => {};
    const e = { ...fake(), state: 'locked', onState: (fn: (s: string) => void) => { emit = fn; return () => {}; } };
    render(<SonifyCheck engine={e as unknown as SonifyEngine} />);
    fireEvent.click(screen.getByRole('button', { name: 'Turn preview audio on' }));
    expect(e.unlock).toHaveBeenCalled();
    act(() => emit('running'));
    for (const k of ['overlap', 'fluctuation', 'source-lost', 'source-invalid', 'round-start', 'round-end', 'session-complete']) {
      fireEvent.click(screen.getByRole('button', { name: k }));
      expect(e.alert).toHaveBeenLastCalledWith(expect.objectContaining({ kind: k }));
    }
    fireEvent.click(screen.getByRole('switch', { name: /Duck/ }));
    expect(e.duck).toHaveBeenLastCalledWith(true);
  });
  it('preview audio toggles: off really suspends the engine; alerts need it on; preview volume and mute are named apart', async () => {
    const f = fakeCtx();
    const e = new SonifyEngine(() => f.ctx);
    const vol = vi.spyOn(e, 'setVolume');
    const mute = vi.spyOn(e, 'setMuted');
    render(<SonifyCheck engine={e} />);
    expect((screen.getByRole('button', { name: 'overlap' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Turn preview audio on' })); });
    expect(f.raw.state).toBe('running');
    expect((screen.getByRole('button', { name: 'overlap' }) as HTMLButtonElement).disabled).toBe(false);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Turn preview audio off' })); });
    expect(f.raw.state).toBe('suspended');
    expect(screen.getByRole('button', { name: 'Turn preview audio on' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByLabelText('Volume')).toBeNull();
    fireEvent.change(screen.getByLabelText('Preview volume'), { target: { value: '0.1' } });
    expect(vol).toHaveBeenLastCalledWith(0.1);
    fireEvent.click(screen.getByRole('switch', { name: 'Preview mute' }));
    expect(mute).toHaveBeenLastCalledWith(true);
  });
  it('drives the engine with the selected mode and sample values', () => {
    vi.useFakeTimers();
    const e = fake();
    render(<SonifyCheck engine={e as unknown as SonifyEngine} />);
    fireEvent.change(screen.getByLabelText('Mode'), { target: { value: 'guided-deviation' } });
    vi.advanceTimersByTime(50);
    expect(e.update).toHaveBeenCalledWith(expect.objectContaining({ mode: 'guided-deviation', primary: 'brake' }));
  });
  it('does not dispose an injected engine', () => {
    const e = fake();
    render(<SonifyCheck engine={e as unknown as SonifyEngine} />).unmount();
    expect(e.dispose).not.toHaveBeenCalled();
  });
  it('shows total latency and background warning', () => {
    render(<SonifyCheck engine={fake() as unknown as SonifyEngine} />);
    expect(screen.getByText(/42 ms/)).toBeTruthy();
    expect(screen.getByText(/Tab is hidden/).getAttribute('role')).toBe('status');
  });
});
