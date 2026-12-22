// Dev server only (see main.tsx): fixed states for reviewing the screens in a browser, e.g. /?demo=active.
import type { HistorySummary, Live, SetupMsg, SnapshotMsg } from '@web/companion/protocol';
import { PRESETS } from '@web/features/drills/presets';
import type { Metric, RoundResult, SessionResults } from '@web/wasm/sessionBridge';
import type { Problem, Session, State } from './session';

const label = 'Full trail brake';
const setup: SetupMsg = {
  type: 'setup', channels: { brake: 'calibrated', steering: 'mapped', throttle: 'none' },
  tuning: { brake: { invert: false, deadzone: 0.04 }, steering: { invert: false, deadzone: 0 } },
  sound: { volume: 0.18, toneStyle: 'pulse', speech: { instructions: true, brief: true, countdown: true, roundSummary: false, sessionSummary: true } },
  drills: { presets: PRESETS.map((p) => ({ id: p.id, name: p.def.name! })), selected: 'stage-direct', current: PRESETS.find((p) => p.id === 'stage-direct')!.def },
};
const rows: HistorySummary[] = [
  { id: 'h1', endedAt: Date.UTC(2026, 11, 22, 18, 5), mode: 'guided', label: 'Full trail brake', rounds: 8, outcome: 'complete' },
  { id: 'h2', endedAt: Date.UTC(2026, 11, 21, 19, 40), mode: 'guided', label: '40% brake hold', rounds: 3, outcome: 'stopped' },
  { id: 'h3', endedAt: Date.UTC(2026, 11, 20, 9, 12), mode: 'freeform', label: 'Freeform B+S', rounds: 1, outcome: 'complete' },
];
const running = { pause: true, stop: true, retry: true, skip: true, complete: false };
const at = (over: Partial<SnapshotMsg>, ready: Partial<{ audio: 'on' | 'locked'; visible: boolean }> = {}): State => ({
  view: 'connected',
  ready: { type: 'ready', audio: 'on', visible: true, view: 'train', ...ready },
  snapshot: { type: 'snapshot', state: 'ACTIVE', round: 3, rounds: 8, roundsDone: 2, label, allowed: running, controls: ['brake', 'steering', 'throttle'], ...over },
  round: null, results: null, setup, history: rows, past: { id: 'h1', results, charts: 8 },
});
const idle: Partial<SnapshotMsg> = { state: 'IDLE', round: 0, rounds: 0, roundsDone: 0, allowed: { start: true } };
const m = (id: string, label: string, value: number, unit: string, axis?: 'brake' | 'steering'): Metric => ({ id, label, axis, value, unit, better: 'lower', applicable: true, coverage: 1, formulaVersion: 'demo' });
const N = 200;
const round = (n: number): RoundResult => {
  const t = Array.from({ length: N }, (_, i) => (i * 5000) / N);
  const desired = t.map((x) => Math.max(0, 0.7 - x / 6000));
  const trace = (k: number) => ({ t, desired: desired.map((v) => v * k), actual: desired.map((v, i) => Math.max(0, v * k + Math.sin(i / 9 + n) * 0.04)), valid: t.map(() => true) });
  return {
    round: n, attempt: 1, outcome: n === 2 ? 'skipped' : 'completedTimed', selfPaced: false, durationMs: 5000, phases: [], display: { brake: trace(1), steering: trace(-0.5) },
    accuracy: n === 2 ? [] : [m('accuracy.mae', 'Mean error', 3 + n * 0.7, 'pp', 'brake'), m('accuracy.withinTolerance', 'Within tolerance', 0.7 + n * 0.02, 'fraction', 'brake')],
    smoothness: [], timing: n === 2 ? [] : [m('timing.startDelay', 'Start delay', 80 + n * 9, 'ms')],
  };
};
const results: SessionResults = {
  apiVersion: 1, mode: 'guided', rounds: [1, 2, 3, 4, 5, 6, 7, 8].map(round), consistency: [],
  recommendations: [{ id: 'r', text: 'Brake error grew over the last rounds. Try a longer rest.' } as SessionResults['recommendations'][number]],
};
const live: Live = { type: 'live', b: 0.62, s: -0.18, t: 0, target: { b: 0.55, s: -0.25 } };
const idleLive: Live = { ...live, target: undefined };
const problem = (p: Problem): State => ({ view: 'unpaired', problem: p });

export const DEMOS: Record<string, State> = {
  pair: { view: 'unpaired' },
  'pair-code': problem('code'),
  'pair-camera': problem('camera'),
  'pair-network': problem('network'),
  'pair-left': problem('left'),
  claiming: { view: 'pairing', step: 'claim' },
  confirm: { view: 'pairing', step: 'waiting', confirm: '0427', offline: false },
  'confirm-offline': { view: 'pairing', step: 'waiting', confirm: '0427', offline: true },
  permission: { view: 'permission', denied: false },
  'permission-denied': { view: 'permission', denied: true },
  searching: { view: 'connecting', why: 'searching' },
  'pc-offline': { view: 'connecting', why: 'pc-offline' },
  unreachable: { view: 'connecting', why: 'unreachable' },
  offline: { view: 'connecting', why: 'offline' },
  idle: at(idle),
  'idle-hidden': at(idle, { visible: false }),
  'idle-locked': at(idle, { audio: 'locked' }),
  'idle-no-drill': at({ ...idle, label: '', allowed: {} }),
  prepare: at({ state: 'PREPARE', round: 1, roundsDone: 0, allowed: { pause: true, stop: true } }),
  countdown: at({ state: 'COUNTDOWN', seconds: 2 }),
  'countdown-old': at({ state: 'COUNTDOWN' }),
  active: at({}),
  'active-100': at({ round: 100, rounds: 100, roundsDone: 99, label: 'Trail braking, progressive release with a late throttle pick-up and a long custom name' }),
  rest: { ...at({ state: 'REST', seconds: 4, roundsDone: 3, round: 4, allowed: { pause: true, stop: true } }), round: round(3) } as State,
  'active-brake': at({ controls: ['brake'] }),
  paused: at({ state: 'PAUSED', allowed: { resume: true, retry: true, stop: true } }),
  'input-lost': at({ state: 'SOURCE_LOST', allowed: { stop: true } }),
  complete: { ...at({ state: 'COMPLETE', round: 8, roundsDone: 8, allowed: { start: true } }), results: { id: 'demo', results, charts: 8 } } as State,
  stopped: at({ state: 'ABORTED', allowed: { start: true } }),
  replaced: { view: 'replaced' },
  'update-app': { view: 'incompatible', update: 'app' },
  'update-site': { view: 'incompatible', update: 'site' },
};

/** Commands are refused, so the notice can be seen too. */
export function demoSession(name: string | null): Session | null {
  const state = name ? DEMOS[name] : undefined;
  if (!state) return null;
  const none = () => undefined;
  return {
    state, live: { get: () => (/^(active|countdown)/.test(name!) ? live : idleLive), subscribe: () => none }, name: 'Pixel 7', subscribe: () => none, start: async () => undefined, scan: none, cancel: () => true, retry: none, openSettings: none, setActive: none,
    command: async () => 'Not available right now.', op: async (o) => (/^(detect|captureRange|history)/.test(o.kind) ? null : 'Not available right now.'), idle: none, openPast: async () => null, closePast: none, unpair: async () => false, rename: async (n) => n.trim() !== '',
  };
}
