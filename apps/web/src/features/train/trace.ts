// Bounded live trace of the current round for the Train chart. Fed once per session step (the
// bridge's fixed cadence) with the core snapshot and the latest frame from App's single ingestion
// boundary, so it keeps recording while the Train view is hidden and never depends on rendering.
// - time axis: the core's elapsedMs (unpaused ACTIVE time), so a pause freezes it;
// - target: the snapshot's own target sample (timed guided only);
// - a missing, stale or gap-flagged frame is a null point: the line breaks, never reads 0.
import type { Axis, InputFrame } from '../../input/types';
import type { Snapshot } from '../../wasm/sessionBridge';

const AXES: Axis[] = ['brake', 'steering', 'throttle'];
type Series = Record<Axis, (number | null)[]>;
const series = (): Series => ({ brake: [], steering: [], throttle: [] });
export type TracePoint = { t: number; actual: Record<Axis, number | null>; target: Record<Axis, number | null> };

const value = (f: InputFrame | null, a: Axis) => (f && !f.quality.gap && !f.quality.stale && f[a].available ? f[a].normalized : null);

export function createTrace({ cap = 4096 } = {}) {
  const tr = {
    t: [] as number[],
    actual: series(),
    target: series(),
    /** Bumped on every change; renderers redraw only when it moves. */
    version: 0,
    clear() {
      tr.t = [];
      tr.actual = series();
      tr.target = series();
      tr.version++;
    },
    step(s: Snapshot, f: InputFrame | null) {
      if (s.state === 'COUNTDOWN' || s.state === 'PREPARE') {
        if (tr.t.length) tr.clear();
        return;
      }
      if (s.state !== 'ACTIVE' || s.elapsedMs === undefined) return;
      if (tr.t.length && s.elapsedMs <= tr.t.at(-1)!) return;
      if (tr.t.length >= cap) halve();
      tr.t.push(s.elapsedMs);
      for (const a of AXES) {
        tr.actual[a].push(value(f, a));
        tr.target[a].push(s.target?.values[a] ?? null);
      }
      tr.version++;
    },
    last(): TracePoint | null {
      const i = tr.t.length - 1;
      if (i < 0) return null;
      const pick = (x: Series) => Object.fromEntries(AXES.map((a) => [a, x[a][i]!])) as Record<Axis, number | null>;
      return { t: tr.t[i]!, actual: pick(tr.actual), target: pick(tr.target) };
    },
  };
  // ponytail: halving keeps every other point plus every gap point; a round long enough to fill
  // the cap twice just gets coarser. Upgrade to min/max decimation if long self-paced rounds need it.
  function halve() {
    const keep = tr.t.map((_, i) => i % 2 === 0 || i === tr.t.length - 1 || AXES.some((a) => tr.actual[a][i] === null && tr.actual[a][i - 1] !== null));
    if (keep.filter(Boolean).length >= cap) keep.fill(false, 1, Math.floor(cap / 2)); // all gaps: drop the oldest half
    const f = <T,>(xs: T[]) => xs.filter((_, i) => keep[i]);
    tr.t = f(tr.t);
    for (const a of AXES) {
      tr.actual[a] = f(tr.actual[a]);
      tr.target[a] = f(tr.target[a]);
    }
  }
  return tr;
}
export type Trace = ReturnType<typeof createTrace>;
