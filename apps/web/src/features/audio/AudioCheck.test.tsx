import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AudioCheck } from './AudioCheck';
import { ToneEngine } from '../../audio/synth/ToneEngine';
import { fakeCtx } from '../../audio/sonify/fakeCtx';

afterEach(cleanup);

describe('AudioCheck', () => {
  it('renders and enable button calls unlock', () => {
    const unlock = vi.fn(async () => {});
    const engine = { state: 'locked', volume: 0.15, latency: { summary: () => ({ count: 0, p50: 0, p95: 0, max: 0 }) }, audioLatency: () => ({ baseLatencyMs: null, outputLatencyMs: null }), onState: () => () => {}, unlock, setFrame: vi.fn(), setMuted: vi.fn(), setVolume: vi.fn(), playTestTone: vi.fn(), silence: vi.fn() } as unknown as ToneEngine;
    render(<AudioCheck getLatestFrame={() => null} engine={engine} />);
    expect(screen.getByText(/NOT acoustic end-to-end/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Turn preview audio on' }));
    expect(unlock).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Play preview tone' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^(Enable audio|Test tone)$/ })).toBeNull();
  });
  it('preview audio is a real on/off toggle: off suspends the engine; Play preview tone needs it on', async () => {
    const f = fakeCtx();
    const engine = new ToneEngine(() => f.ctx);
    const tone = vi.spyOn(engine, 'playTestTone');
    render(<AudioCheck getLatestFrame={() => null} engine={engine} />);
    const play = screen.getByRole('button', { name: 'Play preview tone' }) as HTMLButtonElement;
    expect(play.disabled).toBe(true);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Turn preview audio on' })); });
    expect(f.raw.state).toBe('running');
    expect(play.disabled).toBe(false);
    fireEvent.click(play);
    expect(tone).toHaveBeenCalledTimes(1);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Turn preview audio off' })); });
    expect(f.raw.state).toBe('suspended'); // the context is really suspended, not just muted
    expect(engine.state).toBe('suspended');
    expect(screen.getByRole('button', { name: 'Turn preview audio on' })).toBeTruthy();
    expect(play.disabled).toBe(true);
    expect(screen.queryByRole('alert')).toBeNull(); // turned off on purpose: no interruption warning
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Turn preview audio on' })); });
    expect(f.raw.state).toBe('running');
  });
  it('preview controls are named apart from the session Volume', () => {
    const f = fakeCtx();
    const engine = new ToneEngine(() => f.ctx);
    const vol = vi.spyOn(engine, 'setVolume');
    const mute = vi.spyOn(engine, 'setMuted');
    render(<AudioCheck getLatestFrame={() => null} engine={engine} />);
    expect(screen.queryByLabelText('Volume')).toBeNull();
    fireEvent.change(screen.getByLabelText('Preview volume'), { target: { value: '0.1' } });
    expect(vol).toHaveBeenLastCalledWith(0.1);
    fireEvent.click(screen.getByRole('switch', { name: 'Preview mute' }));
    expect(mute).toHaveBeenLastCalledWith(true);
    expect(screen.getByLabelText('Axis')).toBeTruthy();
  });
  it('latency: "Not measured yet" with no samples; tiles with figures once measured', () => {
    const mk = (count: number) => ({ state: 'running', volume: 0.15, latency: { summary: () => ({ count, p50: 1.25, p95: 2.5, max: 4 }) }, audioLatency: () => ({ baseLatencyMs: 10, outputLatencyMs: 20, totalMs: 30 }), onState: () => () => {}, setFrame: vi.fn(), silence: vi.fn() }) as unknown as ToneEngine;
    render(<AudioCheck getLatestFrame={() => null} engine={mk(0)} />);
    expect(screen.getByText('Not measured yet')).toBeTruthy();
    expect(screen.queryByText(/0\.0/)).toBeNull();
    cleanup();
    render(<AudioCheck getLatestFrame={() => null} engine={mk(12)} />);
    expect(screen.queryByText('Not measured yet')).toBeNull();
    expect(screen.getByText('Samples').nextElementSibling!.textContent).toBe('12');
    expect(screen.getByText('p50').nextElementSibling!.textContent).toBe('1.3 ms');
    expect(screen.getByText('p95').nextElementSibling!.textContent).toBe('2.5 ms');
    expect(screen.getByText('max').nextElementSibling!.textContent).toBe('4.0 ms');
    expect(screen.getByText('10 ms')).toBeTruthy();
    expect(screen.getByText('20 ms')).toBeTruthy();
  });
  it('warns when suspended', () => {
    const engine = { state: 'suspended', volume: 0.15, latency: { summary: () => ({ count: 0, p50: 0, p95: 0, max: 0 }) }, audioLatency: () => ({ baseLatencyMs: null, outputLatencyMs: null }), onState: () => () => {}, unlock: vi.fn(), setFrame: vi.fn(), setMuted: vi.fn(), setVolume: vi.fn(), playTestTone: vi.fn(), silence: vi.fn() } as unknown as ToneEngine;
    render(<AudioCheck getLatestFrame={() => null} engine={engine} />);
    expect(screen.getByRole('alert').textContent).toMatch(/suspended/i);
  });
  it('disposes an owned engine on unmount, not an injected one', () => {
    const d = vi.spyOn(ToneEngine.prototype, 'dispose');
    render(<AudioCheck getLatestFrame={() => null} />).unmount();
    expect(d).toHaveBeenCalledTimes(1);
    const inj = { state: 'locked', volume: 0.15, latency: { summary: () => ({ count: 0, p50: 0, p95: 0, max: 0 }) }, audioLatency: () => ({ baseLatencyMs: null, outputLatencyMs: null }), onState: () => () => {}, dispose: vi.fn(), setFrame: vi.fn(), silence: vi.fn() } as unknown as ToneEngine;
    render(<AudioCheck getLatestFrame={() => null} engine={inj} />).unmount();
    expect(inj.dispose).not.toHaveBeenCalled();
    d.mockRestore();
  });
  it('shows total latency (or unknown) and background warning', () => {
    const mk = (totalMs: number | null) => ({ state: 'running', volume: 0.15, backgroundRisk: true, latency: { summary: () => ({ count: 0, p50: 0, p95: 0, max: 0 }) }, audioLatency: () => ({ baseLatencyMs: 10, outputLatencyMs: 20, totalMs }), onState: () => () => {}, onBackgroundRisk: () => () => {}, setFrame: vi.fn(), silence: vi.fn() }) as unknown as ToneEngine;
    render(<AudioCheck getLatestFrame={() => null} engine={mk(30)} />);
    expect(screen.getByText('30 ms')).toBeTruthy();
    expect(screen.getByText(/Tab is hidden/).getAttribute('role')).toBe('status');
    cleanup();
    render(<AudioCheck getLatestFrame={() => null} engine={mk(null)} />);
    expect(screen.getByText('unknown')).toBeTruthy();
  });
});
