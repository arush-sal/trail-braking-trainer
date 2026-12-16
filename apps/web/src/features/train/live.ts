// Live Train readouts derived from the core snapshot and the trace: deviation, the 15-LED strip and
// brake/throttle overlap. Pure.
import type { Axis } from '../../input/types';
import type { Snapshot } from '../../wasm/sessionBridge';
import type { TracePoint } from './trace';

export type Values = Record<Axis, number | null>;
export type Deviation = { pp: number; inTol: boolean; axis: Axis };

/** Signed primary-channel deviation in pp, only while a timed round has a live target and input. */
export function deviation(s: Snapshot, last: TracePoint | null): Deviation | null {
  const a = s.primary;
  if (s.state !== 'ACTIVE' || !a || !last) return null;
  const act = last.actual[a];
  const tgt = last.target[a];
  if (act === null || tgt === null) return null;
  const pp = Math.round((act - tgt) * 100);
  return { pp, inTol: Math.abs(act - tgt) <= (s.tolerance?.[a] ?? 0), axis: a };
}

export type Led = '' | 'g' | 'a' | 'r';
const N = 15;
const zone = (i: number): Led => { const d = Math.abs(i - 7); return d <= 3 ? 'g' : d <= 5 ? 'a' : 'r'; };

/** LED strip: a bar from the centre to the signed deviation (2.5 pp per LED), plus steady red ends on overlap. */
export function ledStates(pp: number | null, overlap: boolean): Led[] {
  const out: Led[] = Array(N).fill('');
  if (pp !== null) {
    const idx = Math.max(-7, Math.min(7, Math.round(pp / 2.5)));
    for (let i = Math.min(0, idx) - 1; i <= Math.max(0, idx) + 1; i++) {
      const j = i + 7;
      if (j >= 0 && j < N) out[j] = zone(j);
    }
  }
  if (overlap) for (const j of [0, 1, 2, 12, 13, 14]) out[j] = 'r';
  return out;
}
/** Zone of each LED (dim colour when unlit). */
export const LED_ZONES: Led[] = Array.from({ length: N }, (_, i) => zone(i));

// Core overlap entry threshold (engine.DefaultOverlapConfig: 0.05 + noise floor 0.005). Display only;
// the core's own detector decides the overlap alert.
const OVERLAP = 0.055;
export const overlapOf = (v: Values) => v.brake !== null && v.throttle !== null && v.brake >= OVERLAP && v.throttle >= OVERLAP;
