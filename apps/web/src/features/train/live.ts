// Live Train readouts derived from the core snapshot and the trace: deviation, the 15-LED strip and
// brake/throttle overlap. Pure.
import type { Axis } from '../../input/types';
import type { Metric, SessionEvent, SessionResults, Snapshot } from '../../wasm/sessionBridge';
import type { Setup } from '../session/sessionRunner';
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

/**
 * Stage clock from the core's events: countdown seconds (countdown events) and the rest timer. The
 * core freezes a phase while paused (it adds the pause to the phase), so a pause during rest keeps
 * the remaining rest here too.
 */
export type StageClock = { countdown: number | null; restEndsAt: number | null; restLeftMs: number | null };
export const INITIAL_CLOCK: StageClock = { countdown: null, restEndsAt: null, restLeftMs: null };

export function stageClock(c: StageClock, e: SessionEvent, restMs: number): StageClock {
  if (e.kind === 'countdown') return { ...c, countdown: e.remaining };
  if (e.kind !== 'stateChanged') return c;
  const countdown = e.to === 'COUNTDOWN' ? null : c.countdown;
  if (e.to === 'REST') return { countdown, restEndsAt: e.atMs + (e.from === 'PAUSED' && c.restLeftMs !== null ? c.restLeftMs : restMs), restLeftMs: null };
  if (e.from === 'REST' && e.to === 'PAUSED') return { countdown, restEndsAt: null, restLeftMs: Math.max(0, (c.restEndsAt ?? e.atMs) - e.atMs) };
  return { countdown, restEndsAt: null, restLeftMs: e.to === 'PAUSED' ? c.restLeftMs : null };
}

/** The rest between rounds of a session config; the core's default when it leaves it out. */
export const restMsOf = (c: Setup['config'] | null | undefined): number => (c && ('drill' in c ? c.drill.restMs : c.session?.restMs)) ?? 5000;

/** Whole seconds of rest left at nowMs (frozen while paused), or null outside rest. */
export function restLeft(c: StageClock, nowMs: number): number | null {
  if (c.restEndsAt !== null) return Math.max(0, Math.ceil((c.restEndsAt - nowMs) / 1000));
  return c.restLeftMs === null ? null : Math.ceil(c.restLeftMs / 1000);
}

const MAX_COLS = 50;
const pctText = (a: Axis, v: number | null) => (v === null ? 'n/a' : `${a === 'steering' && v > 0 ? '+' : ''}${Math.round(v * 100)}%`);
type TraceLike = { t: number[]; actual: Record<Axis, (number | null)[]> };

/**
 * Values table for Chart details (transposed: one column per time step). Every 0.5 s, widened to
 * whole 0.5 s steps so a long (self-paced) round never has more than 50 columns; one forward pass
 * over the trace and the target curve. Target is the core's curve; "you" is the trace (n/a for gaps,
 * "-" for times not reached yet).
 */
export function valuesTable(trace: TraceLike, curve: { x: number[]; values: Partial<Record<Axis, number[]>> } | null, channels: Axis[], durationMs: number | null) {
  const lastT = trace.t.at(-1) ?? -1;
  const end = durationMs ?? lastT;
  if ((!trace.t.length && !curve) || end < 0) return { cols: [] as number[], rows: [] as string[][], stepMs: 500 };
  const stepMs = Math.max(500, Math.ceil(end / (MAX_COLS - 1) / 500) * 500);
  const cols: number[] = [];
  for (let t = 0; t <= end + 1 && cols.length < MAX_COLS; t += stepMs) cols.push(t);
  const ti: number[] = [], ci: number[] = []; // index of the last sample at or before each column
  for (let k = 0, i = -1, j = -1; k < cols.length; k++) {
    while (i + 1 < trace.t.length && trace.t[i + 1]! <= cols[k]!) i++;
    while (curve && j + 1 < curve.x.length && curve.x[j + 1]! <= cols[k]!) j++;
    ti.push(i); ci.push(j);
  }
  const rows: string[][] = [];
  for (const a of channels) {
    const L = a[0]!.toUpperCase();
    const vs = curve?.values[a];
    if (vs) rows.push([`${L} target`, ...cols.map((_, k) => (ci[k]! < 0 ? '-' : pctText(a, vs[ci[k]!]!)))]);
    rows.push([`${L} you`, ...cols.map((t, k) => (t > lastT || ti[k]! < 0 ? '-' : pctText(a, trace.actual[a][ti[k]!] ?? null)))]);
  }
  return { cols, rows, stepMs };
}

export type DebriefItem = { label: string; value: string; unit: string };
const usable = (m: Metric | undefined): m is Metric & { value: number } => !!m && m.applicable && m.value !== null;
const NAME: Record<Axis, string> = { brake: 'Brake', steering: 'Steering', throttle: 'Throttle' };
const one = (v: number) => (Math.round(v * 10) / 10).toString();

/**
 * Rest debrief: up to three numbers from the finished round's real results (its latest attempt) for
 * the first drill channel that has any: mean error, share of samples in tolerance, start delay. A
 * metric that is not applicable is left out, never shown as a number.
 */
export function debriefMetrics(results: SessionResults | null | undefined, round: number, channels: Axis[]): DebriefItem[] {
  const r = results?.rounds.filter((x) => x.round === round).at(-1);
  if (!r) return [];
  for (const a of channels) {
    const find = (list: Metric[], ids: string[]) => list.find((m) => ids.includes(m.id) && (m.axis === a || m.axis === undefined) && usable(m));
    const mae = find(r.accuracy, ['accuracy.mae', 'accuracy.shapeMae']);
    const tol = find(r.accuracy, ['accuracy.withinTolerance', 'accuracy.shapeWithinTolerance']);
    const start = find(r.timing, ['timing.startDelay']);
    const out: DebriefItem[] = [];
    if (mae) out.push({ label: `${NAME[a]} error`, value: one(mae.value!), unit: 'pp' });
    if (tol) out.push({ label: 'In tolerance', value: `${Math.round(tol.value! * 100)}`, unit: '%' });
    if (start) { const ms = Math.round(start.value! * (start.unit === 's' ? 1000 : 1)); out.push({ label: 'Start delay', value: `${ms > 0 ? '+' : ''}${ms}`, unit: 'ms' }); }
    if (mae || tol) return out; // channel-specific numbers found; start delay alone does not pick a channel
    if (out.length && a === channels.at(-1)) return out;
  }
  return [];
}
