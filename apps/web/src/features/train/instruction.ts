// Train hero text (DESIGN.md section 5): the instruction and the Next cue, derived ONLY from the
// config the runner started the current session with (never the form being edited for the next
// one) plus the core snapshot. Timed drills: the current phase comes from elapsed time and the
// phase durations. Self-paced drills have no instantaneous target (sessionBridge selfPaced), so
// only the terminal target is described. Pure, so every preset is unit-tested.
import type { Axis } from '../../input/types';
import type { DrillDefinition, Phase, Ramp, SessionSettings, Snapshot } from '../../wasm/sessionBridge';

/** The part of a runner Setup's config this needs: guided ({ drill }) or freeform ({ controls }). */
export type ActiveConfig = { drill: DrillDefinition } | { controls: Axis[]; session?: SessionSettings };
/** text is the full instruction; em is the substring shown in the accent colour; next is the Next cue body. */
export type Say = { text: string; em: string; next: string | null };

const AXES: Axis[] = ['brake', 'steering', 'throttle'];
const p = (v: number) => Math.round(v * 100);
const signed = (v: number) => (p(v) > 0 ? `+${p(v)}` : `${p(v)}`);
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

/** [imperative, gerund] phrase for one axis ramp. */
function clause(a: Axis, r: Ramp): [string, string] {
  const hold = r.from === r.to;
  if (a === 'steering') return hold ? [`Steering to ${signed(r.to)} and hold`, `holding steering ${signed(r.to)}`] : [`Steering to ${signed(r.to)}`, `steering to ${signed(r.to)}`];
  if (hold) return [`Hold ${a} ${p(r.to)}%`, `holding ${a} ${p(r.to)}%`];
  const up = r.to > r.from;
  const [verb, ing] = a === 'brake' ? (up ? ['Apply', 'applying'] : ['Release', 'releasing']) : up ? ['Apply', 'applying'] : ['Lift', 'lifting'];
  const range = `${a} ${p(r.from)} to ${p(r.to)}`;
  return [`${verb} ${range}`, `${ing} ${range}`];
}

/** One phase as an instruction: its name if it has one, otherwise generated from the target ramps. */
export function describePhase(ph: Phase): Omit<Say, 'next'> {
  if (ph.name) return { text: ph.name, em: ph.name };
  const cs = AXES.filter((a) => ph.targets?.[a]).map((a) => clause(a, ph.targets![a]!));
  if (!cs.length) return { text: 'Coast, no inputs', em: 'Coast' };
  const [main] = cs[0]!;
  const rest = cs.slice(1).map(([, g]) => g).join(' and ');
  return { text: rest ? `${main} while ${rest}` : main, em: main };
}

/** Short chart band label: "hold", "release + steer", "steer hold". */
export function phaseLabel(ph: Phase): string {
  if (ph.name) return ph.name;
  const parts = AXES.filter((a) => ph.targets?.[a]).map((a) => {
    const r = ph.targets![a]!;
    if (a === 'steering') return r.from === r.to ? 'steer hold' : 'steer';
    if (a === 'brake') return r.from === r.to ? 'hold' : r.to < r.from ? 'release' : 'apply';
    return r.from === r.to ? 'throttle hold' : r.to > r.from ? 'throttle' : 'lift';
  });
  return parts.join(' + ') || 'coast';
}

const isTimed = (c: ActiveConfig): c is { drill: DrillDefinition } => 'drill' in c && c.drill.timing === 'timed' && c.drill.phases.length > 0;

/** Round length in ms when known up front (timed drills, timed freeform); null for self-paced. */
export function roundDurationMs(c: ActiveConfig): number | null {
  if ('drill' in c) return isTimed(c) ? c.drill.phases.reduce((s, ph) => s + (ph.durationMs ?? 0), 0) : null;
  return c.session?.timing === 'selfPaced' ? null : (c.session?.roundDurationMs ?? null);
}

/** Phase start times (ms) of a timed drill. */
export function phaseStarts(d: DrillDefinition): number[] {
  let t = 0;
  return d.phases.map((ph) => { const s = t; t += ph.durationMs ?? 0; return s; });
}

/** Index of the timed phase at elapsed ms (clamped to the last phase). */
export function phaseAt(d: DrillDefinition, ms: number): number {
  const starts = phaseStarts(d);
  let i = 0;
  while (i + 1 < starts.length && ms >= starts[i + 1]!) i++;
  return i;
}

/** The drill's own first instruction (what to do as the round starts). */
function first(c: ActiveConfig): Omit<Say, 'next'> {
  if ('drill' in c && c.drill.phases.length) {
    if (c.drill.timing === 'selfPaced') {
      const last = c.drill.phases.at(-1)!.targets ?? {};
      const goals = AXES.filter((a) => last[a]).map((a) => `${a} ${a === 'steering' ? signed(last[a]!.to) : `${p(last[a]!.to)}%`}`);
      const em = `Reach ${goals.join(', ')}`;
      return { text: `${em} and hold`, em };
    }
    return describePhase(c.drill.phases[0]!);
  }
  const controls = 'drill' in c ? c.drill.controls : c.controls;
  return { text: `Free practice: ${controls.join(', ')}`, em: 'Free practice' };
}

/** Next cue for timed phase i: the following phase with its start time, or the round end. */
function nextAfter(d: DrillDefinition, i: number): string {
  const starts = phaseStarts(d);
  if (i + 1 < d.phases.length) return `${describePhase(d.phases[i + 1]!).text} at ${secs(starts[i + 1]!)}`;
  return `End of round at ${secs(roundDurationMs({ drill: d })!)}`;
}

/** opts.resumeKey: the key chip bound to Resume, named in the paused instruction. */
export function instruction(s: Snapshot, c: ActiveConfig | null, opts: { resumeKey?: string } = {}): Say {
  if (!c || s.state === 'IDLE') return { text: "Press Start when you're ready", em: 'Start', next: null };
  const f = first(c);
  switch (s.state) {
    case 'PREPARE':
    case 'COUNTDOWN':
      return { text: `Get ready: ${lower(f.text)}`, em: lower(f.text), next: isTimed(c) && c.drill.phases.length > 1 ? nextAfter(c.drill, 0) : null };
    case 'REST':
      return { text: `Round ${s.roundsDone} done`, em: 'done', next: `Round ${s.round}: ${lower(f.text)}` };
    case 'PAUSED':
      return { text: opts.resumeKey ? `Press ${opts.resumeKey} to resume` : 'Paused: resume when ready', em: 'resume', next: `Round ${s.round} continues where it stopped` };
    case 'SOURCE_LOST':
      return { text: 'Reconnect the input', em: 'Reconnect', next: `Round ${s.round} restarts when input returns` };
    case 'COMPLETE':
      return { text: `Session complete: ${s.roundsDone} of ${s.rounds} rounds`, em: 'Session complete', next: null };
    case 'ABORTED':
      return { text: 'Press Start for a new session', em: 'Start', next: null };
    default: { // ACTIVE
      if (!isTimed(c)) return { ...f, next: null };
      const i = phaseAt(c.drill, s.elapsedMs ?? 0);
      return { ...describePhase(c.drill.phases[i]!), next: nextAfter(c.drill, i) };
    }
  }
}
