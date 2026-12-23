// Companion protocol tbt.companion.v1 (ADR 0021, R-045/R-046/R-048): the app messages carried over the
// LAN data channel between the browser host and the phone. Both ends validate every message. Additive
// changes within v1 are safe both ways (the APK and the site update separately): receivers drop unknown
// fields and skip unknown message types and op kinds, while every known field stays strict (types, enums,
// bounds) and framing caps the total size. Senders send only the fields they know.
// Contract fixtures and JSON schema: tests/contracts/companion/v1/.
import { COMMANDS, type Command } from '../controls/dispatcher';
import type { Axis } from '../input/types';
import type { HistoryOutcome } from '../history/store';
import type { CompletionMode, Curve, Difficulty, DrillDefinition, Metric, Outcome, Recommendation, RoundResult, SessionResults, SessionState, ShapeTrace, Trace } from '../wasm/sessionBridge';
import { TOGGLEABLE, type Toggleable } from '../audio/speech/announcer';
import { MAX_GAIN } from '../audio/synth/mapping';
import type { ToneStyle } from '../audio/sonify/SonifyEngine';

export const PROTOCOL = 'tbt.companion.v1';
/** Major version carried in hello. A different major gets `incompatible` and the link closes. */
export const PROTOCOL_VERSION = 1;

export type Side = 'browser' | 'phone';
/** Keeps these fields in every major, so any version can tell a mismatch. */
export type Hello = { type: 'hello'; protocol: number; side: Side; appVersion: string };
/** need: the protocol major the sender speaks. */
export type Incompatible = { type: 'incompatible'; need: number };

/** Bridge Snapshot subset plus runner flags; sent on change. Per-tick fields (elapsedMs, target) travel in `live`. */
export type SnapshotMsg = {
  type: 'snapshot';
  state: SessionState;
  round: number;
  rounds: number;
  roundsDone: number;
  mode?: 'freeform' | 'guided';
  controls?: Axis[];
  primary?: Axis;
  selfPaced?: boolean;
  /** Whole seconds left in a countdown or a rest. */
  seconds?: number;
  /** RunnerSnapshot.held / .retrying (sessionRunner.ts). */
  held?: boolean;
  retrying?: boolean;
  /** Drill or freeform label shown on the phone ('' before setup). */
  label: string;
  /** The runner's allowed() per command; the phone enables buttons from this. */
  allowed: Partial<Record<Command, boolean>>; // absent (an older site): not allowed
};
type Values = { b?: number; s?: number; t?: number };
/**
 * Live values (10 Hz): b, t in [0,1], s in [-1,1]; null = no reading (never 0). target is the marker to
 * draw: the timed target now, or the self-paced terminal targets.
 */
export type Live = { type: 'live'; b: number | null; s: number | null; t: number | null; target?: Values };
/** A RoundResult without any trace (docs/results-contract.md); traces travel in `roundTraces`. */
export type RoundSummary = Omit<RoundResult, 'traces' | 'display' | 'shape'>;
/** results(false) metrics only: SessionResults without traces and without `error`. */
export type ResultsSummary = Omit<SessionResults, 'rounds' | 'error'> & { rounds: RoundSummary[] };
export type ChannelStatus = 'none' | 'mapped' | 'calibrated';
export type SetupMsg = {
  type: 'setup';
  channels: Record<Axis, ChannelStatus>;
  /** The mapped channels' settings, so the phone's switches show the truth. */
  tuning?: Partial<Record<Axis, { invert: boolean; deadzone: number }>>;
  /** volume is the gain [0, MAX_GAIN]; speech: the announcer category switches. */
  sound: { volume: number; toneStyle: ToneStyle; speech: Partial<Record<Toggleable, boolean>> };
  /** Built-in presets the phone can select; selected = preset id, or null (freeform or a custom drill). */
  /** `current`: the drill the next session trains, as set on the PC; absent in Freeform, or while it is not valid.
      `completion`: how its rounds end if it is self-paced (not part of a drill). */
  drills: { presets: { id: string; name: string }[]; selected: string | null; current?: DrillDefinition; completion?: CompletionMode };
};
/** A history list row (ADR 0023 `summaries`); endedAt is epoch ms. */
export type HistorySummary = { id: string; endedAt: number; mode: 'freeform' | 'guided'; label: string; rounds: number; outcome: HistoryOutcome };

export type BrowserMessage =
  | Hello
  | Incompatible
  | { type: 'ready'; audio: 'on' | 'locked'; visible: boolean; view: string }
  | SnapshotMsg
  | Live
  | { type: 'roundResult'; result: RoundSummary }
  /** End-of-session metrics. id = the session id; each rounds[index]'s traces follow as `roundTraces`. */
  | { type: 'sessionResults'; id: string; results: ResultsSummary }
  /** Display traces (<= 1000 points per axis) of rounds[index] of the sessionResults/historyItem with this id. */
  | { type: 'roundTraces'; id: string; index: number; display: Partial<Record<Axis, Trace>>; shape?: Partial<Record<Axis, ShapeTrace>> }
  | SetupMsg
  | { type: 'historyList'; items: HistorySummary[] }
  /** A stored session (answers historyGet); its traces follow as `roundTraces` with the same id. */
  | { type: 'historyItem'; id: string; results: ResultsSummary }
  /** Answers every command and op by id. */
  | { type: 'result'; id: string; ok: boolean; reason?: string };

/** `detect` answers when a control moved, or after this long without one: the only op that takes longer than a moment. */
export const DETECT_MS = 20_000;

export type Op =
  | { kind: 'liveIdle'; on: boolean }
  | { kind: 'historyList' }
  | { kind: 'historyGet'; session: string }
  | { kind: 'historyDelete'; session: string }
  /** cancel: stop waiting for a movement. */
  | { kind: 'detect'; axis: Axis; cancel?: boolean }
  | { kind: 'invert'; axis: Axis; on: boolean }
  | { kind: 'captureRange'; axis: Axis; step: 'start' | 'stop' | 'cancel' }
  | { kind: 'setCenter'; axis: Axis }
  | { kind: 'deadzone'; axis: Axis; value: number }
  | { kind: 'selectDrill'; preset: string }
  /** completion: as in `setup`; without it the PC keeps its own. */
  | { kind: 'setDrill'; drill: DrillDefinition; completion?: CompletionMode }
  | { kind: 'validateDrill'; drill: DrillDefinition }
  | { kind: 'volume'; value: number }
  | { kind: 'toneStyle'; style: ToneStyle }
  | { kind: 'speechToggle'; category: Toggleable; on: boolean };
export type PhoneMessage = Hello | Incompatible | { type: 'command'; id: string; cmd: Command } | ({ type: 'op'; id: string } & Op);

// Bounds. Core limits: session.MaxRounds, drills.MaxDurationMs, drills.MaxIntensity, metrics.MaxDisplayPoints.
const MAX_ROUNDS = 100;
const MAX_DURATION_MS = 3_600_000;
const MAX_POINTS = 1000;
/** Result entries: up to MaxAttemptsPerRound (10) lost attempts, a retried and a final entry per round. */
const MAX_ENTRIES = MAX_ROUNDS * 12;
const MAX_METRICS = 64;
const MAX_HISTORY = 200; // ADR 0023 cap

/**
 * The result for a message type, op kind or command this version does not know: skip it. An unknown op
 * or command keeps its (valid) id, so the browser can answer `result{id, ok:false, reason:'unsupported'}` instead of
 * leaving a newer phone waiting.
 */
export type Unknown = { readonly type: 'unknown'; readonly id?: string };
export const UNKNOWN: Unknown = Object.freeze({ type: 'unknown' });

// Validators return a fresh value holding only the known fields (unknown keys are dropped, never copied),
// or BAD. Known fields are strict: types, enums and bounds.
const BAD = Symbol('bad');
type V<T = unknown> = (x: unknown) => T | typeof BAD;
type O = Record<string, unknown>;
const isObj = (x: unknown): x is O => typeof x === 'object' && x !== null && !Array.isArray(x);
const is = <T>(pred: (x: unknown) => boolean): V<T> => (x) => (pred(x) ? (x as T) : BAD);
const num = (lo: number, hi: number) => is<number>((x) => typeof x === 'number' && Number.isFinite(x) && x >= lo && x <= hi);
const int = (lo: number, hi: number) => is<number>((x) => Number.isInteger(x) && (x as number) >= lo && (x as number) <= hi);
const bool = is<boolean>((x) => typeof x === 'boolean');
const text = (max: number, min = 0) => is<string>((x) => typeof x === 'string' && x.length >= min && x.length <= max);
const match = (re: RegExp) => is<string>((x) => typeof x === 'string' && re.test(x));
const oneOf = <T extends string | number>(values: readonly T[]) => is<T>((x) => values.includes(x as T));
/** All keys of a Record<K, 1>: the compiler flags a value added to the union K but missing here. */
const keys = <K extends string>(r: Record<K, 1>) => Object.keys(r) as K[];
const nullable = <T>(v: V<T>): V<T | null> => (x) => (x === null ? null : v(x));
const refine = <T>(v: V<T>, ok: (t: T) => boolean): V<T> => (x) => {
  const r = v(x);
  return r !== BAD && ok(r) ? r : BAD;
};
function array<T>(item: V<T>, max: number, min = 0): V<T[]> {
  return (x) => {
    if (!Array.isArray(x) || x.length > max || x.length < min) return BAD;
    const out: T[] = [];
    for (const e of x) {
      const v = item(e);
      if (v === BAD) return BAD;
      out.push(v);
    }
    return out;
  };
}
function object<T>(required: Record<string, V>, optional: Record<string, V> = {}): V<T> {
  return (x) => {
    if (!isObj(x)) return BAD;
    const out: O = {};
    for (const [k, v] of Object.entries(required)) {
      const r = Object.hasOwn(x, k) ? v(x[k]) : BAD;
      if (r === BAD) return BAD;
      out[k] = r;
    }
    for (const [k, v] of Object.entries(optional)) {
      if (!Object.hasOwn(x, k)) continue;
      const r = v(x[k]);
      if (r === BAD) return BAD;
      out[k] = r;
    }
    return out as T;
  };
}

const id = match(/^[A-Za-z0-9_-]{1,64}$/);
const AXES: readonly Axis[] = ['brake', 'steering', 'throttle'];
const axis = oneOf(AXES);
const axes = refine(array(axis, 3, 1), (a) => new Set(a).size === a.length);
const byAxis = <T>(v: V<T>) => object<Partial<Record<Axis, T>>>({}, { brake: v, steering: v, throttle: v });
const finite = num(-Number.MAX_VALUE, Number.MAX_VALUE);
const sample = nullable(finite);
const duration = num(0, MAX_DURATION_MS);
const scalar = is<unknown>((x) => x === null || typeof x === 'boolean' || (typeof x === 'number' && Number.isFinite(x)) || (typeof x === 'string' && x.length <= 256));

const STATE = oneOf(keys<SessionState>({ IDLE: 1, PREPARE: 1, COUNTDOWN: 1, ACTIVE: 1, REST: 1, PAUSED: 1, SOURCE_LOST: 1, COMPLETE: 1, ABORTED: 1 }));
const OUTCOME = oneOf(keys<Outcome>({ completedTimed: 1, completedAuto: 1, completedManual: 1, skipped: 1, invalidSourceLost: 1, aborted: 1, retried: 1 }));
const CURVE = oneOf(keys<Curve>({ linear: 1, easeIn: 1, easeOut: 1, easeInOut: 1 }));
const DIFFICULTY = oneOf(keys<Difficulty>({ beginner: 1, intermediate: 1, advanced: 1 }));
const COMPLETION = oneOf(keys<CompletionMode>({ auto: 1, manual: 1, either: 1 }));
const TONE = oneOf(keys<ToneStyle>({ pulse: 1, continuous: 1 }));
const MODE = oneOf(['freeform', 'guided'] as const);
const STATUS = oneOf(keys<ChannelStatus>({ none: 1, mapped: 1, calibrated: 1 }));
const TOGGLE = oneOf(TOGGLEABLE);

const ramp = object({ from: num(-1, 1), to: num(-1, 1) }, { curve: CURVE, intensity: num(0, 4) });
const phase = object({}, { name: text(128), durationMs: duration, targets: byAxis(ramp) });
/** Shape and bounds only; the browser's core validates the semantics (validateDrill). */
const drill = object<DrillDefinition>(
  { schemaVersion: oneOf([1]), type: oneOf(['hold', 'sweep', 'progressive', 'multistage']), timing: oneOf(['timed', 'selfPaced']), controls: axes, phases: array(phase, 32, 1) },
  { name: text(256), difficulty: DIFFICULTY, tolerance: num(0, 1), controlTolerance: byAxis(num(0, 1)), completionHoldMs: duration, rounds: int(1, MAX_ROUNDS), restMs: duration, countdownMs: duration },
);

const metric = object<Metric>(
  { id: text(64, 1), label: text(128, 1), value: sample, unit: text(16), better: oneOf(['lower', 'higher', 'n/a']), applicable: bool, formulaVersion: text(32, 1) },
  { axis, reason: text(512), coverage: num(0, 1) },
);
const metrics = array(metric, MAX_METRICS);
const recommendation = object<Recommendation>({ id: text(64, 1), text: text(512, 1) }, { change: object({ path: text(64, 1), from: scalar, to: scalar }) });
const roundSummary = object<RoundSummary>(
  {
    round: int(1, MAX_ROUNDS), attempt: int(1, 10_000), outcome: OUTCOME, selfPaced: bool, durationMs: num(0, 86_400_000),
    phases: array(object({ index: int(0, 31), startMs: num(0, 86_400_000) }, { name: text(128) }), 32),
    accuracy: metrics, smoothness: metrics, timing: metrics,
  },
  { retries: int(1, 10_000) },
);
const resultsSummary = object<ResultsSummary>(
  { apiVersion: oneOf([1]), mode: MODE, rounds: array(roundSummary, MAX_ENTRIES), consistency: metrics, recommendations: array(recommendation, 16) },
  { drill },
);
const series = array(sample, MAX_POINTS);
const trace = refine(
  object<Trace>({ t: array(num(0, Number.MAX_VALUE), MAX_POINTS), actual: series, valid: array(bool, MAX_POINTS) }, { filtered: series, desired: series }),
  (t) => [t.actual, t.valid, t.filtered ?? t.t, t.desired ?? t.t].every((s) => s.length === t.t.length),
);
const shapeTrace = refine(
  object<ShapeTrace>({ u: array(num(0, 1), MAX_POINTS), actual: series, desired: array(finite, MAX_POINTS) }),
  (s) => s.actual.length === s.u.length && s.desired.length === s.u.length,
);
const unit = num(0, 1);
const signed = num(-1, 1);

const msg = <T>(type: string, required: Record<string, V> = {}, optional: Record<string, V> = {}) => object<T>({ type: oneOf([type]), ...required }, optional);
/** hello and incompatible keep these fields in every major, so any version can tell a mismatch. */
const hello = (side: Side) => msg<Hello>('hello', { protocol: int(1, 1000), side: oneOf([side]), appVersion: match(/^[\x21-\x7e]{1,64}$/) });
const incompatible = msg<Incompatible>('incompatible', { need: int(1, 1000) });

/** Known keys only, each optional: an older or newer peer may know fewer or more of them. */
const flags = <K extends string>(keys: readonly K[]) => object<{ [P in K]?: boolean }>({}, Object.fromEntries(keys.map((k) => [k, bool])));

const BROWSER: Record<BrowserMessage['type'], V<BrowserMessage>> = {
  hello: hello('browser'),
  incompatible,
  ready: msg('ready', { audio: oneOf(['on', 'locked']), visible: bool, view: match(/^[a-z][a-z0-9-]{0,31}$/) }),
  snapshot: msg(
    'snapshot',
    { state: STATE, round: int(0, MAX_ROUNDS), rounds: int(0, MAX_ROUNDS), roundsDone: int(0, MAX_ROUNDS), label: text(256), allowed: flags(COMMANDS) },
    { mode: MODE, controls: axes, primary: axis, selfPaced: bool, seconds: int(0, MAX_DURATION_MS / 1000), held: bool, retrying: bool },
  ),
  live: msg('live', { b: nullable(unit), s: nullable(signed), t: nullable(unit) }, { target: object({}, { b: unit, s: signed, t: unit }) }),
  roundResult: msg('roundResult', { result: roundSummary }),
  sessionResults: msg('sessionResults', { id, results: resultsSummary }),
  roundTraces: msg('roundTraces', { id, index: int(0, MAX_ENTRIES - 1), display: byAxis(trace) }, { shape: byAxis(shapeTrace) }),
  setup: msg('setup', {
    channels: object({ brake: STATUS, steering: STATUS, throttle: STATUS }),
    sound: object({ volume: num(0, MAX_GAIN), toneStyle: TONE, speech: flags(TOGGLEABLE) }),
    drills: object({ presets: array(object({ id, name: text(256, 1) }), 64), selected: nullable(id) }, { current: drill, completion: COMPLETION }),
  }, { tuning: byAxis(object({ invert: bool, deadzone: num(0, 0.99) })) }),
  historyList: msg('historyList', {
    items: array(object<HistorySummary>({ id, endedAt: int(0, 8.64e15), mode: MODE, label: text(256), rounds: int(0, MAX_ENTRIES), outcome: oneOf(['complete', 'stopped'] as const) }), MAX_HISTORY),
  }),
  historyItem: msg('historyItem', { id, results: resultsSummary }),
  result: msg('result', { id, ok: bool }, { reason: text(512) }),
};

const OPS: { [K in Op['kind']]: Record<string, V> } = {
  liveIdle: { on: bool },
  historyList: {},
  historyGet: { session: id },
  historyDelete: { session: id },
  detect: { axis },
  invert: { axis, on: bool },
  captureRange: { axis, step: oneOf(['start', 'stop', 'cancel']) },
  setCenter: { axis },
  deadzone: { axis, value: num(0, 0.99) },
  selectDrill: { preset: match(/^[a-z0-9][a-z0-9-]{0,63}$/) },
  setDrill: { drill },
  validateDrill: { drill },
  volume: { value: num(0, MAX_GAIN) },
  toneStyle: { style: TONE },
  speechToggle: { category: TOGGLE, on: bool },
};
const OP_OPTIONAL: { [K in Op['kind']]?: Record<string, V> } = { detect: { cancel: bool }, setDrill: { completion: COMPLETION } };
const OP_VALIDATORS = Object.fromEntries(Object.entries(OPS).map(([kind, fields]) => [kind, msg('op', { id, kind: oneOf([kind]), ...fields }, OP_OPTIONAL[kind as Op['kind']] ?? {})])) as Record<string, V<PhoneMessage>>;

const COMMAND = msg<PhoneMessage>('command', { id, cmd: oneOf(COMMANDS) });
const unknownWithId = (m: O): Unknown => {
  const i = id(m.id);
  return i === BAD ? UNKNOWN : { type: 'unknown', id: i as string };
};

const PHONE: Record<PhoneMessage['type'], (m: O) => PhoneMessage | Unknown | typeof BAD> = {
  hello: hello('phone'),
  incompatible,
  command: (m) => (typeof m.cmd === 'string' && !(COMMANDS as readonly string[]).includes(m.cmd) ? unknownWithId(m) : COMMAND(m)),
  op: (m) => {
    if (typeof m.kind !== 'string') return BAD;
    return Object.hasOwn(OP_VALIDATORS, m.kind) ? OP_VALIDATORS[m.kind]!(m) : unknownWithId(m);
  },
};

export const BROWSER_TYPES = Object.keys(BROWSER) as BrowserMessage['type'][];
export const PHONE_TYPES = Object.keys(PHONE) as PhoneMessage['type'][];
export const OP_KINDS = Object.keys(OPS) as Op['kind'][];

function check<T>(table: Record<string, (m: O) => T | Unknown | typeof BAD>, m: unknown): T | Unknown | null {
  try {
    if (!isObj(m) || typeof m.type !== 'string') return null;
    if (!Object.hasOwn(table, m.type)) return UNKNOWN;
    const r = table[m.type]!(m);
    return r === BAD ? null : r;
  } catch {
    return null; // a getter or exotic object; JSON.parse output never gets here
  }
}

/**
 * A message sent by the phone (validated on the browser): a fresh copy with unknown fields dropped,
 * UNKNOWN for a message type or op kind this version does not know (skip it), or null. Never throws.
 */
export const parsePhoneMessage = (m: unknown): PhoneMessage | Unknown | null => check<PhoneMessage>(PHONE, m);
/** A message sent by the browser (validated on the phone); same rules as parsePhoneMessage. */
export const parseBrowserMessage = (m: unknown): BrowserMessage | Unknown | null => check<BrowserMessage>(BROWSER, m);
