import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { InputFrame } from '../input/types';
import { DRIVER_SOURCE_ID, installDriver } from './driver';

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(performance, 'now').mockImplementation(() => Date.now());
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function setup(target: Record<string, number> | null = null) {
  const frames: InputFrame[] = [];
  const select = vi.fn();
  const hook: { driver?: unknown } = {};
  const off = installDriver(hook, { onFrame: (f) => frames.push(f), select, target: () => target });
  const d = hook.driver as import('./driver').TestDriver;
  return { frames, select, hook, off, d };
}

it('start selects the test source and feeds labelled frames at ~60 Hz; stop goes silent', () => {
  const { frames, select, d } = setup();
  d.start();
  expect(select).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(1000);
  expect(frames.length).toBeGreaterThan(50);
  expect(frames.every((f) => f.source === 'mock' && f.sourceId === DRIVER_SOURCE_ID)).toBe(true);
  expect(d.running()).toBe(true);
  d.stop();
  const n = frames.length;
  vi.advanceTimersByTime(500);
  expect(frames.length).toBe(n);
  expect(d.running()).toBe(false);
});

it('follow tracks the active target with offset and noise; injectOverlap forces B+T for its window', () => {
  const { frames, d } = setup({ brake: 0.4 });
  d.start({ follow: true, offset: 0.1, noise: 0 });
  vi.advanceTimersByTime(100);
  expect(frames.at(-1)!.brake.normalized).toBeCloseTo(0.5);
  expect(frames.at(-1)!.throttle.normalized).toBe(0);
  d.injectOverlap();
  vi.advanceTimersByTime(50);
  expect(frames.at(-1)!.throttle.normalized).toBe(0.6);
  vi.advanceTimersByTime(500);
  expect(frames.at(-1)!.throttle.normalized).toBe(0);
  d.set({ offset: 0 });
  vi.advanceTimersByTime(50);
  expect(frames.at(-1)!.brake.normalized).toBeCloseTo(0.4);
});

it('cleanup stops the driver and removes it from the hook', () => {
  const { frames, hook, off, d } = setup();
  d.start();
  off();
  const n = frames.length;
  vi.advanceTimersByTime(500);
  expect(frames.length).toBe(n);
  expect(hook.driver).toBeUndefined();
});
