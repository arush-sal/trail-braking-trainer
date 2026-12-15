// One session clock + the state machine + the live frame. Everything on screen derives from frame().
import { DRILL, target, actual, resting, phaseAt } from './sim.js';

const params = new URLSearchParams(location.search);
export const config = {
  freeze: params.get('freeze') === '1',
  reduce: params.get('reduce') === '1' || matchMedia('(prefers-reduced-motion: reduce)').matches,
  rounds: 8,
};
/** true when timelines must jump to their end state (reduced motion or frozen screenshots). */
export const motionOff = config.reduce || config.freeze;

export const DUR = { prepare: 1, countdown: 3, active: DRILL.duration, rest: 5 };
const RUNNING = ['prepare', 'countdown', 'active', 'rest'];
const HOLDING = ['paused', 'source_lost'];
const ENDED = ['idle', 'complete', 'aborted'];

const S = { state: 'idle', round: 1, done: 0, t0: performance.now(), held: 0, heldFrom: null, lostAt: null, overlapDemo: false, frozenT: null };
const frameSubs = new Set();
const stateSubs = new Set();

/** Seconds elapsed in the current state on the single session clock. */
function elapsed(now) {
  if (S.frozenT !== null) return S.frozenT;
  if (HOLDING.includes(S.state)) return S.held;
  return (now - S.t0) / 1000;
}

function go(state, now, extra = {}) {
  const from = S.state;
  Object.assign(S, { state }, extra);
  if (S.frozenT === null && !HOLDING.includes(state)) S.t0 = extra.t0 ?? now;
  stateSubs.forEach((fn) => fn({ from, to: state, round: S.round, done: S.done }));
}

/** Timed transitions. Animation never gates these: only the clock does. */
function advance(now) {
  if (S.frozenT !== null) return;
  for (let guard = 0; guard < 64 && DUR[S.state] !== undefined; guard++) {
    const e = (now - S.t0) / 1000;
    if (e < DUR[S.state]) break;
    const t0 = S.t0 + DUR[S.state] * 1000;
    if (S.state === 'prepare') go('countdown', now, { t0 });
    else if (S.state === 'countdown') go('active', now, { t0 });
    else if (S.state === 'active') S.round < config.rounds ? go('rest', now, { t0, done: S.done + 1 }) : go('complete', now, { t0, done: S.done + 1 });
    else if (S.state === 'rest') go('countdown', now, { t0, round: S.round + 1 });
  }
}

const REJECT = {
  start: 'Start rejected, a session is already running.',
  pause: 'Pause rejected, nothing is running.',
  resume: 'Resume rejected, session is not paused.',
  complete: 'Complete round rejected, no round is active.',
  skip: 'Skip round rejected, no session is running.',
  stop: 'Stop rejected, no session is running.',
};

/** Run a command. Returns { ok, cmd, message }. */
export function command(cmd, now = performance.now()) {
  advance(now);
  const st = S.state;
  const e = elapsed(now);
  const ok = (msg) => ({ ok: true, cmd, message: msg });
  if (cmd === 'toggle') cmd = HOLDING.includes(st) ? 'resume' : 'pause';
  if (S.frozenT !== null && !['pause', 'resume'].includes(cmd)) S.frozenT = 0;
  switch (cmd) {
    case 'start':
      if (!ENDED.includes(st)) break;
      go('prepare', now, { round: 1, done: 0, overlapDemo: false, lostAt: null });
      return ok('Session started');
    case 'pause':
      if (!RUNNING.includes(st)) break;
      go('paused', now, { heldFrom: st, held: e });
      return ok(`Paused at ${e.toFixed(1)} s`);
    case 'resume':
      if (!HOLDING.includes(st)) break;
      go(S.heldFrom || 'active', now, { t0: now - S.held * 1000, lostAt: null });
      return ok('Resumed');
    case 'complete':
      if (st !== 'active') break;
      S.round < config.rounds ? go('rest', now, { done: S.done + 1 }) : go('complete', now, { done: S.done + 1 });
      return ok(`Round ${S.round} completed`);
    case 'skip':
      if (!RUNNING.includes(st)) break; {
        const r = S.round;
        r < config.rounds ? go('countdown', now, { round: r + 1 }) : go('complete', now);
        return ok(`Round ${r} skipped`);
      }
    case 'stop':
      if (ENDED.includes(st)) break;
      go('aborted', now, { heldFrom: S.heldFrom && HOLDING.includes(st) ? S.heldFrom : st, held: HOLDING.includes(st) ? S.held : e });
      return ok('Session stopped');
  }
  return { ok: false, cmd, message: REJECT[cmd] || `${cmd} rejected` };
}

/** Which commands are allowed right now (for disabling keycaps). */
export function allowed() {
  const st = S.state;
  return {
    start: ENDED.includes(st),
    pause: RUNNING.includes(st),
    resume: HOLDING.includes(st),
    complete: st === 'active',
    skip: RUNNING.includes(st),
    stop: !ENDED.includes(st),
  };
}

/**
 * Jump to a named prototype state at time t (s in that state). Used by URL params and the dock.
 * 'overlap' = ACTIVE with the overlap flag; 'source_lost' / 'paused' hold an ACTIVE round at t.
 */
export function setState(name, t = 0, now = performance.now()) {
  const base = { round: 3, done: 2, heldFrom: null, lostAt: null, overlapDemo: false };
  const map = {
    idle: { state: 'idle', round: 1, done: 0 },
    prepare: { state: 'prepare', round: 1, done: 0 },
    countdown: { state: 'countdown' },
    active: { state: 'active' },
    overlap: { state: 'active', overlapDemo: true },
    paused: { state: 'paused', heldFrom: 'active', held: t },
    source_lost: { state: 'source_lost', heldFrom: 'active', held: t, lostAt: Math.max(0, t - 0.3) },
    rest: { state: 'rest', done: 3 },
    complete: { state: 'complete', round: 8, done: 8 },
    aborted: { state: 'aborted', heldFrom: 'active', held: t },
  };
  const m = map[name] || map.active;
  if (config.freeze) S.frozenT = t;
  go(m.state, now, { ...base, ...m, t0: now - t * 1000 });
  S.overlapDemo = !!m.overlapDemo; // after go(): keep the flag
}

/**
 * Pure frame builder. st: { state, round, done, heldFrom, held, lostAt, overlapDemo }; e: s in state.
 * Returned frame is what every renderer and phase-B subscriber reads.
 */
export function buildFrame(st, e, now) {
  const state = st.state;
  const D = DRILL.duration;
  const inRound = state === 'active' || (HOLDING.includes(state) && st.heldFrom === 'active') || (state === 'aborted' && st.heldFrom === 'active');
  let drillT = 0;
  if (state === 'active') drillT = Math.min(e, D);
  else if (inRound) drillT = st.held;
  else if (state === 'rest' || state === 'complete') drillT = D;
  const showTrace = inRound || state === 'rest' || state === 'complete';
  const traceT = state === 'source_lost' ? (st.lostAt ?? drillT) : drillT;
  const tg = target(drillT);
  const act = actual(drillT, st.round, { overlap: st.overlapDemo });
  const lost = state === 'source_lost';
  let input;
  if (lost) input = { brake: null, steer: null, throttle: null };
  else if (inRound) input = act;
  else if (state === 'rest' || state === 'complete') input = resting(now);
  else if (state === 'countdown') { // the driver squeezes toward the 60% "get ready" hold, ~57% by t = 0
    const u = Math.min(1, Math.max(0, e / DUR.countdown));
    input = { ...resting(now), brake: 57 * (1 - (1 - u) ** 2) };
  } else input = resting(now);
  const phase = phaseAt(drillT);
  const primary = DRILL.phases[phase].primary;
  const deviation = inRound && !lost ? act[primary] - tg[primary] : null;
  const overlap = !lost && input.brake > 5 && input.throttle > 5;
  return {
    now, state, e, round: st.round, rounds: config.rounds, done: st.done, heldFrom: st.heldFrom,
    duration: D, drillT, traceT, showTrace, inRound, lost, overlap, overlapDemo: !!st.overlapDemo,
    phase, primary, target: tg, actual: showTrace ? act : null, input, deviation,
    tolerance: DRILL.tolerance,
    countdownN: Math.max(1, Math.ceil(DUR.countdown - e - 1e-9)),
    restLeft: Math.max(0, Math.ceil(DUR.rest - e - 1e-9)),
    seed: st.round,
  };
}

let last = null;
/** Advance the clock and build the current frame. */
export function frame(now = performance.now()) {
  advance(now);
  last = buildFrame(S, elapsed(now), now);
  return last;
}
export const lastFrame = () => last;
export const state = () => S.state;

/** Subscribe to every rendered frame: fn(frame). Returns an unsubscribe function. */
export function subscribe(fn) { frameSubs.add(fn); if (last) fn(last); return () => frameSubs.delete(fn); }
/** Subscribe to state transitions: fn({ from, to, round, done }). */
export function onStateChange(fn) { stateSubs.add(fn); return () => stateSubs.delete(fn); }

// ---------- the loop: rAF at display rate, 10 Hz under reduced motion; paused when hidden or off a live view ----------
/** Views that keep the loop running. Phase B: liveViews.add('device'). */
export const liveViews = new Set(['train', 'main']);
const tickSubs = new Set();
/** Per-tick hook (for renderers with their own time source, e.g. the Main demo): fn(now). */
export function onTick(fn) { tickSubs.add(fn); return () => tickSubs.delete(fn); }

let view = '';
let raf = 0;
let lastTick = -1e9;
export function setView(v) { view = v; kick(); }
function running() { return document.visibilityState === 'visible' && liveViews.has(view); }
function loop(now) {
  raf = 0;
  if (!running()) return;
  if (!config.reduce || now - lastTick >= 100) {
    lastTick = now;
    const f = frame(now);
    frameSubs.forEach((fn) => fn(f));
    tickSubs.forEach((fn) => fn(now));
  }
  raf = requestAnimationFrame(loop);
}
export function kick() { if (!raf && running()) raf = requestAnimationFrame(loop); }
document.addEventListener('visibilitychange', kick);

// ---------- URL params ----------
const pState = params.get('state');
if (pState) setState(pState.toLowerCase(), parseFloat(params.get('t') || '0') || 0);
else if (config.freeze) S.frozenT = parseFloat(params.get('t') || '0') || 0;
