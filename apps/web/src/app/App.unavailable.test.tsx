// Live value behaviour for any source: frames are fed through the same onFrame boundary the real
// Gamepad source uses (its poll is replaced by a controllable feed here). Device shows them on the
// Calibrate cards' gauges.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import type { Measurement } from '../input/types';

const ctl = vi.hoisted(() => ({ periodMs: 10, on: true, steering: false }));
const m = (v: number): Measurement => ({ available: true, rawValue: v, rawUnit: 'normalized', normalized: v });
const NONE: Measurement = { available: false, rawValue: null, rawUnit: 'none', normalized: null };

vi.mock('../features/device/useGamepad', async (orig) => {
  const { useEffect } = await import('react');
  const real = await orig<typeof import('../features/device/useGamepad')>();
  return {
    // The real hook (adapter, idle) plus a controllable feed through the same onFrame boundary.
    useGamepad: (o: Parameters<typeof real.useGamepad>[0]) => {
      const g = real.useGamepad({ ...o, active: false, getGamepads: () => [] });
      const { onFrame } = o;
      useEffect(() => {
        if (!o.active) return;
        let seq = 0;
        const id = setInterval(() => {
          if (!ctl.on) return;
          onFrame?.({
            schemaVersion: 1, source: 'gamepad', sourceId: 'fake', sequence: seq++, receivedMonoMs: performance.now(),
            brake: m(0.4), steering: ctl.steering ? m(0.2) : NONE, throttle: m(0), quality: { gap: false, stale: false, calibrated: false },
          });
        }, ctl.periodMs);
        return () => clearInterval(id);
      }, [onFrame, o.active]);
      return g;
    },
  };
});

beforeEach(() => {
  history.replaceState(null, '', '/device');
  vi.useFakeTimers();
  vi.spyOn(performance, 'now').mockImplementation(() => Date.now());
});

afterEach(() => {
  history.replaceState(null, '', '/');
  Object.assign(ctl, { periodMs: 10, on: true, steering: false });
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const card = (axis: string) => within(screen.getByRole('region', { name: 'Set up your rig' })).getByTestId(`norm-${axis}`).textContent;
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

it('shows live values and the frame rate from the default Gamepad source', async () => {
  const { App } = await import('./App');
  ctl.steering = true;
  render(<App />);
  tick(3000);
  expect(card('brake')).toBe('40%');
  expect(card('steering')).toBe('+20%');
  expect(screen.getByTestId('rate').textContent).toMatch(/[1-9]\d* Hz/);
});

it('renders an unavailable channel as n/a, never 0%', async () => {
  const { App } = await import('./App');
  render(<App />);
  tick(500);
  expect(card('steering')).toBe('n/a');
});

it('expires stale input: a source that stops turns the readout to n/a', async () => {
  const { App } = await import('./App');
  render(<App />);
  tick(1000);
  expect(card('brake')).toMatch(/%$/);
  ctl.on = false;
  tick(2000); // a full rate window with no frames
  expect(card('brake')).toBe('n/a');
  expect(screen.getByTestId('rate').textContent).toBe('0 Hz');
});

it('a frame within the core frame-gap limit (500 ms) is still live; older is n/a', async () => {
  const { App } = await import('./App');
  history.replaceState(null, '', '/train');
  render(<App />);
  tick(1000);
  const v = () => screen.getByRole('region', { name: 'Inputs' }).querySelector('.irow[data-ch="brake"] .irow__v')!.textContent;
  ctl.on = false;
  tick(400); // a long stall, not a lost source
  expect(v()).toBe('40%');
  tick(300);
  expect(v()).toBe('n/a');
});

it('inactive views stay mounted: the source keeps updating the Train inputs', async () => {
  const { App } = await import('./App');
  render(<App />);
  tick(1000); // Device is shown; Train is mounted but hidden
  const inputs = document.querySelector('[data-view="train"] .inputs')!;
  expect(inputs.closest('[hidden]')).toBeTruthy();
  expect(inputs.querySelector('.irow[data-ch="brake"] .irow__v')!.textContent).toBe('40%');
  history.pushState(null, '', '/train');
  act(() => { window.dispatchEvent(new PopStateEvent('popstate')); });
  tick(1000);
  expect(inputs.querySelector('.irow[data-ch="brake"] .irow__v')!.textContent).toBe('40%');
  expect(within(screen.getByRole('region', { name: 'Train' })).queryByTestId('rate')).toBeNull();
});

it('the Train inputs read n/a, never 0, when the source stops', async () => {
  const { App } = await import('./App');
  history.replaceState(null, '', '/train');
  render(<App />);
  tick(1000);
  const v = () => screen.getByRole('region', { name: 'Inputs' }).querySelector('.irow[data-ch="brake"] .irow__v')!.textContent;
  expect(v()).toBe('40%');
  ctl.on = false;
  tick(1000);
  expect(v()).toBe('n/a');
});

it('warns visibly when input arrives slowly (10 Hz), not at the normal rate', async () => {
  const { App } = await import('./App');
  render(<App />);
  tick(2500);
  expect(screen.queryByText(/arriving slowly/)).toBeNull();
  cleanup();
  ctl.periodMs = 100;
  render(<App />);
  tick(2500);
  expect(screen.getByText(/arriving slowly \(10 Hz/)).toBeTruthy();
});
