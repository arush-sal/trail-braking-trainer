// Readout behaviour for any source: frames are fed through the same onFrame boundary the real
// Gamepad panel uses (the panel is replaced by a controllable fake here).
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import type { InputFrame, Measurement } from '../input/types';

const ctl = vi.hoisted(() => ({ periodMs: 10, on: true, steering: false }));
const m = (v: number): Measurement => ({ available: true, rawValue: v, rawUnit: 'normalized', normalized: v });
const NONE: Measurement = { available: false, rawValue: null, rawUnit: 'none', normalized: null };

vi.mock('../features/devices/DevicesPanel', async () => {
  const { useEffect } = await import('react');
  return {
    DevicesPanel: ({ onFrame }: { onFrame: (f: InputFrame) => void }) => {
      useEffect(() => {
        let seq = 0;
        const id = setInterval(() => {
          if (!ctl.on) return;
          onFrame({
            schemaVersion: 1, source: 'gamepad', sourceId: 'fake', sequence: seq++, receivedMonoMs: performance.now(),
            brake: m(0.4), steering: ctl.steering ? m(0.2) : NONE, throttle: m(0), quality: { gap: false, stale: false, calibrated: false },
          });
        }, ctl.periodMs);
        return () => clearInterval(id);
      }, [onFrame]);
      return <h2>Input devices (diagnostics)</h2>;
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

const dd = (view: string, term: string) => within(screen.getByRole('region', { name: view })).getByText(term).nextElementSibling?.textContent;
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

it('shows live values and the frame rate from the default Gamepad source', async () => {
  const { App } = await import('./App');
  ctl.steering = true;
  render(<App />);
  tick(3000);
  expect(dd('Device', 'Brake')).toBe('40%');
  expect(dd('Device', 'Steering')).toBe('+20%');
  expect(screen.getByTestId('rate').textContent).toMatch(/[1-9]\d* Hz/);
});

it('renders an unavailable channel as n/a, never 0%', async () => {
  const { App } = await import('./App');
  render(<App />);
  tick(500);
  expect(dd('Device', 'Steering')).toBe('n/a');
});

it('expires stale input: a source that stops turns the readout to n/a', async () => {
  const { App } = await import('./App');
  render(<App />);
  tick(1000);
  expect(dd('Device', 'Brake')).toMatch(/%$/);
  ctl.on = false;
  tick(2000); // a full rate window with no frames
  expect(dd('Device', 'Brake')).toBe('n/a');
  expect(screen.getByTestId('rate').textContent).toBe('0 Hz');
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
  expect(within(screen.getByRole('region', { name: 'Train' })).queryByText('Frame rate')).toBeNull();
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
