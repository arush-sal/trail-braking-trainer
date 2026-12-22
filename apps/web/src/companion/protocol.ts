// Companion protocol tbt.companion.v1 (ADR 0021, R-045/R-046/R-048): the app messages carried over the
// LAN data channel between the browser host and the phone. Both ends validate every message with the
// strict validators below (setupStore style: unknown fields rejected, sizes bounded, never throw).
// Contract fixtures and JSON schema: tests/contracts/companion/v1/.
import { COMMANDS, type Command } from '../controls/dispatcher';
import type { Axis } from '../input/types';
import type { Curve, Difficulty, DrillDefinition, Metric, Outcome, Recommendation, RoundResult, SessionResults, SessionState, ShapeTrace, Trace } from '../wasm/sessionBridge';
import { TOGGLEABLE, type Toggleable } from '../audio/speech/announcer';
import { MAX_GAIN } from '../audio/synth/mapping';
import type { ToneStyle } from '../audio/sonify/SonifyEngine';

export const PROTOCOL = 'tbt.companion.v1';
/** Major version carried in hello. A different major gets `incompatible` and the link closes. */
export const PROTOCOL_VERSION = 1;

export type Side = 'browser' | 'phone';
/** Frozen across every major (so any version can tell a mismatch): exactly these four fields. */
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
  /** RunnerSnapshot.held / .retrying (sessionRunner.ts). */
  held?: boolean;
  retrying?: boolean;
  /** Drill or freeform label shown on the phone ('' before setup). */
  label: string;
  /** The runner's allowed() per command; the phone enables buttons from this. */
  allowed: Record<Command, boolean>;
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
  /** volume is the gain [0, MAX_GAIN]; speech: the announcer category switches. */
  sound: { volume: number; toneStyle: ToneStyle; speech: Record<Toggleable, boolean> };
  /** Built-in presets the phone can select; selected = preset id, or null (freeform or a custom drill). */
  drills: { presets: { id: string; name: string }[]; selected: string | null };
};
/** A history list row (ADR 0023 `summaries`); endedAt is epoch ms. */
export type HistorySummary = { id: string; endedAt: number; mode: 'freeform' | 'guided'; label: string; rounds: number; metrics: Metric[] };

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

export type Op =
  | { kind: 'liveIdle'; on: boolean }
  | { kind: 'historyList' }
  | { kind: 'historyGet'; session: string }
  | { kind: 'historyDelete'; session: string }
  | { kind: 'detect'; axis: Axis }
  | { kind: 'invert'; axis: Axis; on: boolean }
  | { kind: 'captureRange'; axis: Axis; step: 'start' | 'stop' }
  | { kind: 'setCenter'; axis: Axis }
  | { kind: 'deadzone'; axis: Axis; value: number }
  | { kind: 'selectDrill'; preset: string }
  | { kind: 'setDrill'; drill: DrillDefinition }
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

type O = Record<string, unknown>;
const obj = (x: unknown, keys: readonly string[], optional: readonly string[] = []): x is O =>
  typeof x === 'object' && x !== null && !Array.isArray(x)
  && Object.keys(x).every((k) => keys.includes(k) || optional.includes(k)) && keys.every((k) => Object.hasOwn(x, k));
const num = (x: unknown, lo: number, hi: number): x is number => typeof x === 'number' && Number.isFinite(x) && x >= lo && x <= hi;
const int = (x: unknown, lo: number, hi: number): x is number => Number.isInteger(x) && num(x, lo, hi);
const bool = (x: unknown): x is boolean => typeof x === 'boolean';
const text = (x: unknown, max: number, min = 0): x is string => typeof x === 'string' && x.length >= min && x.length <= max;
const opt = (x: unknown, ok: (v: unknown) => boolean) => x === undefined || ok(x);
const oneOf = <T>(set: Record<string, T>) => (x: unknown): boolean => typeof x === 'string' && Object.hasOwn(set, x);
const list = (x: unknown, max: number, ok: (v: unknown) => boolean): x is unknown[] => Array.isArray(x) && x.length <= max && x.every(ok);

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const id = (x: unknown) => typeof x === 'string' && ID.test(x);
const AXES: readonly Axis[] = ['brake', 'steering', 'throttle'];
const axis = (x: unknown): x is Axis => AXES.includes(x as Axis);
const axes = (x: unknown) => list(x, 3, axis) && x.length > 0 && new Set(x).size === x.length;
const byAxis = (x: unknown, ok: (v: unknown) => boolean) => obj(x, [], AXES) && Object.values(x).every(ok);
const scalar = (x: unknown) => x === null || bool(x) || num(x, -Number.MAX_VALUE, Number.MAX_VALUE) || text(x, 256);
const sample = (x: unknown) => x === null || num(x, -Number.MAX_VALUE, Number.MAX_VALUE);
const finite = (x: unknown) => num(x, -Number.MAX_VALUE, Number.MAX_VALUE);

// `satisfies` makes the compiler flag a state/outcome added to sessionBridge.ts but missing here.
const STATE = oneOf({ IDLE: 1, PREPARE: 1, COUNTDOWN: 1, ACTIVE: 1, REST: 1, PAUSED: 1, SOURCE_LOST: 1, COMPLETE: 1, ABORTED: 1 } satisfies Record<SessionState, 1>);
const OUTCOME = oneOf({ completedTimed: 1, completedAuto: 1, completedManual: 1, skipped: 1, invalidSourceLost: 1, aborted: 1, retried: 1 } satisfies Record<Outcome, 1>);
const CURVE = oneOf({ linear: 1, easeIn: 1, easeOut: 1, easeInOut: 1 } satisfies Record<Curve, 1>);
const DIFFICULTY = oneOf({ beginner: 1, intermediate: 1, advanced: 1 } satisfies Record<Difficulty, 1>);
const TONE = oneOf({ pulse: 1, continuous: 1 } satisfies Record<ToneStyle, 1>);
const MODE = oneOf({ freeform: 1, guided: 1 });
const STATUS = oneOf({ none: 1, mapped: 1, calibrated: 1 } satisfies Record<ChannelStatus, 1>);

const ramp = (r: unknown) => obj(r, ['from', 'to'], ['curve', 'intensity']) && num(r.from, -1, 1) && num(r.to, -1, 1) && opt(r.curve, CURVE) && opt(r.intensity, (v) => num(v, 0, 4));
const phase = (p: unknown) => obj(p, [], ['name', 'durationMs', 'targets']) && opt(p.name, (v) => text(v, 128)) && opt(p.durationMs, (v) => num(v, 0, MAX_DURATION_MS)) && opt(p.targets, (v) => byAxis(v, ramp));
const duration = (v: unknown) => num(v, 0, MAX_DURATION_MS);
/** Shape and bounds only; the browser's core validates the semantics (validateDrill). */
const drill = (d: unknown): d is DrillDefinition =>
  obj(d, ['schemaVersion', 'type', 'timing', 'controls', 'phases'], ['name', 'difficulty', 'tolerance', 'controlTolerance', 'completionHoldMs', 'rounds', 'restMs', 'countdownMs'])
  && d.schemaVersion === 1 && oneOf({ hold: 1, sweep: 1, progressive: 1, multistage: 1 })(d.type) && oneOf({ timed: 1, selfPaced: 1 })(d.timing)
  && axes(d.controls) && list(d.phases, 32, phase) && d.phases.length > 0 && opt(d.name, (v) => text(v, 256)) && opt(d.difficulty, DIFFICULTY)
  && opt(d.tolerance, (v) => num(v, 0, 1)) && opt(d.controlTolerance, (v) => byAxis(v, (t) => num(t, 0, 1)))
  && opt(d.completionHoldMs, duration) && opt(d.rounds, (v) => int(v, 1, MAX_ROUNDS)) && opt(d.restMs, duration) && opt(d.countdownMs, duration);

const metric = (m: unknown): m is Metric =>
  obj(m, ['id', 'label', 'value', 'unit', 'better', 'applicable', 'formulaVersion'], ['axis', 'reason', 'coverage'])
  && text(m.id, 64, 1) && text(m.label, 128, 1) && (m.value === null || finite(m.value)) && text(m.unit, 16)
  && oneOf({ lower: 1, higher: 1, 'n/a': 1 })(m.better) && bool(m.applicable) && text(m.formulaVersion, 32, 1)
  && opt(m.axis, axis) && opt(m.reason, (v) => text(v, 512)) && opt(m.coverage, (v) => num(v, 0, 1));
const metrics = (x: unknown) => list(x, MAX_METRICS, metric);
const recommendation = (r: unknown): r is Recommendation =>
  obj(r, ['id', 'text'], ['change']) && text(r.id, 64, 1) && text(r.text, 512, 1)
  && opt(r.change, (c) => obj(c, ['path', 'from', 'to']) && text(c.path, 64, 1) && scalar(c.from) && scalar(c.to));
const roundSummary = (r: unknown): r is RoundSummary =>
  obj(r, ['round', 'attempt', 'outcome', 'selfPaced', 'durationMs', 'phases', 'accuracy', 'smoothness', 'timing'], ['retries'])
  && int(r.round, 1, MAX_ROUNDS) && int(r.attempt, 1, 10_000) && OUTCOME(r.outcome) && opt(r.retries, (v) => int(v, 1, 10_000))
  && bool(r.selfPaced) && num(r.durationMs, 0, 86_400_000)
  && list(r.phases, 32, (p) => obj(p, ['index', 'startMs'], ['name']) && int(p.index, 0, 31) && num(p.startMs, 0, 86_400_000) && opt(p.name, (v) => text(v, 128)))
  && metrics(r.accuracy) && metrics(r.smoothness) && metrics(r.timing);
const resultsSummary = (s: unknown): s is ResultsSummary =>
  obj(s, ['apiVersion', 'mode', 'rounds', 'consistency', 'recommendations'], ['drill'])
  && s.apiVersion === 1 && MODE(s.mode) && opt(s.drill, drill) && list(s.rounds, MAX_ENTRIES, roundSummary)
  && metrics(s.consistency) && list(s.recommendations, 16, recommendation);

const series = (x: unknown, n: number, ok: (v: unknown) => boolean) => Array.isArray(x) && x.length === n && x.every(ok);
const trace = (t: unknown): t is Trace => {
  if (!obj(t, ['t', 'actual', 'valid'], ['filtered', 'desired']) || !list(t.t, MAX_POINTS, (v) => num(v, 0, Number.MAX_VALUE))) return false;
  const n = t.t.length;
  return series(t.actual, n, sample) && series(t.valid, n, bool) && opt(t.filtered, (v) => series(v, n, sample)) && opt(t.desired, (v) => series(v, n, sample));
};
const shapeTrace = (s: unknown): s is ShapeTrace =>
  obj(s, ['u', 'actual', 'desired']) && list(s.u, MAX_POINTS, (v) => num(v, 0, 1)) && series(s.actual, s.u.length, sample) && series(s.desired, s.u.length, finite);

const unit = (v: unknown) => num(v, 0, 1);
const signed = (v: unknown) => num(v, -1, 1);
const values = (x: unknown) => obj(x, [], ['b', 's', 't']) && opt(x.b, unit) && opt(x.s, signed) && opt(x.t, unit);
const orNull = (ok: (v: unknown) => boolean) => (v: unknown) => v === null || ok(v);

const hello = (side: Side) => (m: O) => obj(m, ['type', 'protocol', 'side', 'appVersion']) && int(m.protocol, 1, 1000) && m.side === side && typeof m.appVersion === 'string' && /^[\x21-\x7e]{1,64}$/.test(m.appVersion);
const incompatible = (m: O) => obj(m, ['type', 'need']) && int(m.need, 1, 1000);

const BROWSER: Record<BrowserMessage['type'], (m: O) => boolean> = {
  hello: hello('browser'),
  incompatible,
  ready: (m) => obj(m, ['type', 'audio', 'visible', 'view']) && (m.audio === 'on' || m.audio === 'locked') && bool(m.visible) && typeof m.view === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(m.view),
  snapshot: (m) =>
    obj(m, ['type', 'state', 'round', 'rounds', 'roundsDone', 'label', 'allowed'], ['mode', 'controls', 'primary', 'selfPaced', 'held', 'retrying'])
    && STATE(m.state) && int(m.round, 0, MAX_ROUNDS) && int(m.rounds, 0, MAX_ROUNDS) && int(m.roundsDone, 0, MAX_ROUNDS) && text(m.label, 256)
    && obj(m.allowed, COMMANDS) && Object.values(m.allowed).every(bool)
    && opt(m.mode, MODE) && opt(m.controls, axes) && opt(m.primary, axis) && opt(m.selfPaced, bool) && opt(m.held, bool) && opt(m.retrying, bool),
  live: (m) => obj(m, ['type', 'b', 's', 't'], ['target']) && orNull(unit)(m.b) && orNull(signed)(m.s) && orNull(unit)(m.t) && opt(m.target, values),
  roundResult: (m) => obj(m, ['type', 'result']) && roundSummary(m.result),
  sessionResults: (m) => obj(m, ['type', 'id', 'results']) && id(m.id) && resultsSummary(m.results),
  roundTraces: (m) => obj(m, ['type', 'id', 'index', 'display'], ['shape']) && id(m.id) && int(m.index, 0, MAX_ENTRIES - 1) && byAxis(m.display, trace) && opt(m.shape, (v) => byAxis(v, shapeTrace)),
  setup: (m) =>
    obj(m, ['type', 'channels', 'sound', 'drills']) && obj(m.channels, AXES) && Object.values(m.channels).every(STATUS)
    && obj(m.sound, ['volume', 'toneStyle', 'speech']) && num(m.sound.volume, 0, MAX_GAIN) && TONE(m.sound.toneStyle)
    && obj(m.sound.speech, TOGGLEABLE) && Object.values(m.sound.speech).every(bool)
    && obj(m.drills, ['presets', 'selected']) && list(m.drills.presets, 64, (p) => obj(p, ['id', 'name']) && id(p.id) && text(p.name, 256, 1))
    && (m.drills.selected === null || id(m.drills.selected)),
  historyList: (m) =>
    obj(m, ['type', 'items'])
    && list(m.items, MAX_HISTORY, (h) => obj(h, ['id', 'endedAt', 'mode', 'label', 'rounds', 'metrics']) && id(h.id) && int(h.endedAt, 0, 8.64e15) && MODE(h.mode) && text(h.label, 256) && int(h.rounds, 0, MAX_ENTRIES) && metrics(h.metrics)),
  historyItem: (m) => obj(m, ['type', 'id', 'results']) && id(m.id) && resultsSummary(m.results),
  result: (m) => obj(m, ['type', 'id', 'ok'], ['reason']) && id(m.id) && bool(m.ok) && opt(m.reason, (v) => text(v, 512)),
};

const OPS: { [K in Op['kind']]: [fields: string[], ok: (m: O) => boolean] } = {
  liveIdle: [['on'], (m) => bool(m.on)],
  historyList: [[], () => true],
  historyGet: [['session'], (m) => id(m.session)],
  historyDelete: [['session'], (m) => id(m.session)],
  detect: [['axis'], (m) => axis(m.axis)],
  invert: [['axis', 'on'], (m) => axis(m.axis) && bool(m.on)],
  captureRange: [['axis', 'step'], (m) => axis(m.axis) && (m.step === 'start' || m.step === 'stop')],
  setCenter: [['axis'], (m) => axis(m.axis)],
  deadzone: [['axis', 'value'], (m) => axis(m.axis) && num(m.value, 0, 0.99)],
  selectDrill: [['preset'], (m) => typeof m.preset === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(m.preset)],
  setDrill: [['drill'], (m) => drill(m.drill)],
  validateDrill: [['drill'], (m) => drill(m.drill)],
  volume: [['value'], (m) => num(m.value, 0, MAX_GAIN)],
  toneStyle: [['style'], (m) => TONE(m.style)],
  speechToggle: [['category', 'on'], (m) => TOGGLEABLE.includes(m.category as Toggleable) && bool(m.on)],
};

const PHONE: Record<PhoneMessage['type'], (m: O) => boolean> = {
  hello: hello('phone'),
  incompatible,
  command: (m) => obj(m, ['type', 'id', 'cmd']) && id(m.id) && COMMANDS.includes(m.cmd as Command),
  op: (m) => {
    const spec = typeof m.kind === 'string' && Object.hasOwn(OPS, m.kind) ? OPS[m.kind as Op['kind']] : null;
    return spec !== null && obj(m, ['type', 'id', 'kind', ...spec[0]]) && id(m.id) && spec[1](m);
  },
};

export const BROWSER_TYPES = Object.keys(BROWSER) as BrowserMessage['type'][];
export const PHONE_TYPES = Object.keys(PHONE) as PhoneMessage['type'][];
export const OP_KINDS = Object.keys(OPS) as Op['kind'][];

function check<T>(table: Record<string, (m: O) => boolean>, m: unknown): T | null {
  if (typeof m !== 'object' || m === null || Array.isArray(m)) return null;
  const t = (m as O).type;
  try {
    return typeof t === 'string' && Object.hasOwn(table, t) && table[t]!(m as O) ? (m as T) : null;
  } catch {
    return null; // e.g. a getter or exotic object; JSON.parse output never gets here
  }
}

/** A message sent by the phone (validated on the browser), or null. Never throws. */
export const parsePhoneMessage = (m: unknown): PhoneMessage | null => check<PhoneMessage>(PHONE, m);
/** A message sent by the browser (validated on the phone), or null. Never throws. */
export const parseBrowserMessage = (m: unknown): BrowserMessage | null => check<BrowserMessage>(BROWSER, m);
