// e2e-mode test input driver (ADR 0013). Loaded only by a dynamic import that App gates on
// import.meta.env.MODE === 'e2e', so production bundles never contain it (make test-e2e greps).
// It feeds frames through App's single ingestion boundary, exactly like the real sources.
import type { Axis, InputFrame } from '../input/types';
import { followValues, startMockSource } from './mockSource';

export const DRIVER_SOURCE_ID = 'tbt-test-driver';
const OVERLAP_MS = 400; // injected B+T overlap episode length

export type DriverOptions = { follow: boolean; offset: number; noise: number };
export type TestDriver = {
  /** Selects the test source (other sources stop) and starts feeding frames. */
  start(o?: Partial<DriverOptions>): void;
  /** The source goes silent (the app sees source loss), it stays selected. */
  stop(): void;
  set(o: Partial<DriverOptions>): void;
  injectOverlap(): void;
  running(): boolean;
};
export type DriverDeps = {
  onFrame: (f: InputFrame) => void;
  select: () => void;
  /** The drill target to follow right now, or nothing (not ACTIVE). */
  target: () => Partial<Record<Axis, number>> | null | undefined;
};

export function installDriver(hook: { driver?: unknown }, deps: DriverDeps): () => void {
  let opts: DriverOptions = { follow: false, offset: 0, noise: 0.02 };
  let overlapUntil = 0;
  let off: (() => void) | null = null;
  const stop = () => { off?.(); off = null; };
  const d: TestDriver = {
    start(o = {}) {
      opts = { ...opts, ...o };
      deps.select();
      stop();
      off = startMockSource((f) => deps.onFrame({ ...f, sourceId: DRIVER_SOURCE_ID }), {
        values: () => (opts.follow ? followValues(deps.target(), { ...opts, overlap: performance.now() < overlapUntil }) : null),
      });
    },
    stop,
    set(o) { opts = { ...opts, ...o }; },
    injectOverlap() { overlapUntil = performance.now() + OVERLAP_MS; },
    running: () => off !== null,
  };
  hook.driver = d;
  return () => {
    stop();
    if (hook.driver === d) delete hook.driver;
  };
}
