import type { InputFrame } from '../input/types';

/** The header pill's "connected": a frame inside the stale window (the caller's) with a usable value and no stale mark. */
export const isLive = (f: InputFrame | null): boolean =>
  f !== null && !f.quality.stale && [f.brake, f.steering, f.throttle].some((c) => c.available && c.normalized !== null);
