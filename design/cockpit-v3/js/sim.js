// Drill definition, target function and the simulated actual input. Pure functions only.

export const DRILL = {
  name: 'Brake release into steering',
  controls: 'B+S',
  duration: 5.0,
  tolerance: 8, // pp, intermediate
  phases: [
    { from: 0, to: 1.5, primary: 'brake', label: 'hold', say: ['Hold the brake ', 'at 60%'], next: 'release while steering in at 1.5 s' },
    { from: 1.5, to: 3.5, primary: 'brake', label: 'release + steer', say: ['Release while ', 'steering in'], next: 'hold steering +50% at 3.5 s' },
    { from: 3.5, to: 5.0, primary: 'steer', label: 'steer hold', say: ['Hold steering ', 'at +50%'], next: 'round ends at 5.0 s, then rest 5 s' },
  ],
};

export function phaseAt(t, drill = DRILL) {
  const i = drill.phases.findIndex((p) => t < p.to);
  return i === -1 ? drill.phases.length - 1 : i;
}

/** Target at drill time t (s). throttle: null = not in this drill. */
export function target(t) {
  let brake = 0, steer = 0;
  if (t < 1.5) brake = 60;
  else if (t < 3.5) { const u = (t - 1.5) / 2; brake = 60 * (1 - u) ** 2; steer = 50 * u; }
  else steer = 50;
  return { brake, steer, throttle: null };
}

// Smoothed deterministic noise: a few incommensurate sines, so ?freeze renders identically.
function noise(t, seed) {
  return 0.55 * Math.sin(2.1 * t + seed) + 0.35 * Math.sin(5.3 * t + 1.7 * seed) + 0.2 * Math.sin(11.9 * t + 0.4 * seed);
}

/**
 * Simulated actual at drill time t for a round (seed varies per round).
 * Brake: target + bias that fades near zero (+3 at mid pressure) + noise. Steering lags ~60 ms.
 * opts.overlap: the driver "touches" the throttle from 1.9 s, for the OVERLAP state.
 */
export function actual(t, round = 3, opts = {}) {
  const seed = round * 1.618;
  const tg = target(t);
  const bias = 3 * Math.min(1, tg.brake / 15);
  const brake = clamp(tg.brake + bias + 0.8 * noise(t, seed) * Math.min(1, tg.brake / 10 + 0.15), 0, 100);
  const steer = clamp(target(Math.max(0, t - 0.06)).steer + 1.1 * noise(t * 0.8, seed + 4.2), -100, 100);
  const throttle = opts.overlap && t > 1.9 ? Math.min(14, (t - 1.9) * 40) : 0;
  return { brake, steer, throttle };
}

/** Resting input when no round runs: feet off, wheel near centre. */
export function resting(now) {
  return { brake: 0, steer: 0.8 * noise(now / 1000, 9), throttle: 0 };
}

export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
