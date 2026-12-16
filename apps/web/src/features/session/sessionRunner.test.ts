import { describe, expect, it } from 'vitest';
import { createSessionRunner, type RunnerBridge } from './sessionRunner';
import type { Result, RoundResult, SessionConfig, SessionEvent, SessionResults, Snapshot } from '../../wasm/sessionBridge';
import { fixture } from '../results/fixtures';
import type { AudioAlert, AudioScene } from '../../audio/sonify/types';
import type { SayOptions, VoiceStyle } from '../../audio/speech/announcer';
import type { InputFrame, Measurement } from '../../input/types';

const m = (v: number | null): Measurement => ({ available: v !== null, rawValue: v, rawUnit: 'mock', normalized: v });
const frame = (t: number, v: { brake?: number | null; steering?: number | null; throttle?: number | null } = {}, stale = false, gap = false): InputFrame => ({
  schemaVersion: 1, source: 'mock', sourceId: 'mock-0', receivedMonoMs: t,
  brake: m(v.brake === undefined ? 0.4 : v.brake), steering: m(v.steering === undefined ? 0 : v.steering), throttle: m(v.throttle === undefined ? 0 : v.throttle),
  quality: { gap, stale, calibrated: false },
});
const base: Snapshot = { apiVersion: 1, state: 'IDLE', round: 0, rounds: 0, roundsDone: 0 };

function setup(opts: { commandError?: string; startError?: string; results?: SessionResults; style?: VoiceStyle | null; seed?: number } = {}) {
  let snap = base;
  let now = 1000;
  const subs = new Set<(b: { events: SessionEvent[]; snapshot: Snapshot }) => void>();
  const commands: string[] = [];
  const starts: SessionConfig[] = [];
  const pushed: InputFrame[] = [];
  const ok = (): Result => ({ apiVersion: 1, events: [] });
  const bridge: RunnerBridge = {
    pushFrame: (f) => void pushed.push(f),
    command: (c) => (commands.push(c), opts.commandError ? { ...ok(), error: opts.commandError } : ok()),
    start: (cfg) => (starts.push(cfg), opts.startError ? { ...ok(), error: opts.startError } : ((snap = { ...snap, state: 'PREPARE' }), ok())),
    getSnapshot: () => snap,
    subscribe: (fn) => (subs.add(fn as never), () => void subs.delete(fn as never)),
    ...(opts.results ? { results: () => opts.results! } : {}),
  };
  const step = (events: SessionEvent[] = [], patch: Partial<Snapshot> = {}) => {
    snap = { ...snap, ...patch };
    subs.forEach((f) => f({ events, snapshot: snap }));
  };
  const alerts: AudioAlert[] = [];
  const scenes: AudioScene[] = [];
  const duck: boolean[] = [];
  let silenced = 0;
  const sonify = { update: (s: AudioScene) => void scenes.push(s), alert: (a: AudioAlert) => void alerts.push(a), duck: (on: boolean) => void duck.push(on), silence: () => void silenced++ };
  const said: { text: string; opt?: SayOptions }[] = [];
  const startCbs: (() => void)[] = [];
  const endCbs: (() => void)[] = [];
  // Existing expectations use Plain (today's wording); Engineer has its own tests below. null = no style (default).
  const announcer = {
    ...(opts.style === null ? {} : { style: opts.style ?? 'plain' }),
    say: (text: string, opt?: SayOptions) => (said.push({ text, opt }), true),
    onStart: (cb: () => void) => (startCbs.push(cb), () => true),
    onEnd: (cb: () => void) => (endCbs.push(cb), () => true),
  };
  const voiceLog: string[] = [];
  const voice = { suppress: () => void voiceLog.push('suppress'), release: () => void voiceLog.push('release') };
  const runner = createSessionRunner({ bridge, sonify, announcer, voice, now: () => now, seed: opts.seed ?? 1 });
  return {
    runner, commands, starts, pushed, alerts, scenes, duck, said, voiceLog, step, startCbs, endCbs,
    setNow: (t: number) => (now = t), silenced: () => silenced,
    texts: () => said.map((s) => s.text),
  };
}

const active: Partial<Snapshot> = { state: 'ACTIVE', mode: 'guided', controls: ['brake'], round: 1, rounds: 2, primary: 'brake' };

describe('sessionRunner events', () => {
  it('overlap -> one overlap alert, never spoken', () => {
    const s = setup();
    s.step([{ kind: 'overlapOnset', atMs: 900, brake: 0.5, throttle: 0.5 }], active);
    expect(s.alerts).toEqual([{ kind: 'overlap', atMs: 900 }]);
    expect(s.said).toEqual([]);
  });

  it('fluctuation -> fluctuation alert', () => {
    const s = setup();
    s.step([{ kind: 'fluctuation', atMs: 5, axis: 'brake' }], active);
    expect(s.alerts).toEqual([{ kind: 'fluctuation', atMs: 5 }]);
  });

  it('countdown, round start/end and session complete are alerted and spoken', () => {
    const s = setup();
    s.step([{ kind: 'countdown', atMs: 1, round: 1, remaining: 3 }], { ...active, state: 'COUNTDOWN' });
    s.step([{ kind: 'roundStarted', atMs: 2, round: 1 }], active);
    s.step([{ kind: 'roundEnded', atMs: 3, round: 1, outcome: 'completedTimed' }], { ...active, state: 'REST' });
    s.step([{ kind: 'roundEnded', atMs: 4, round: 2, outcome: 'skipped' }, { kind: 'sessionComplete', atMs: 4 }], { ...active, state: 'COMPLETE' });
    expect(s.alerts.map((a) => a.kind)).toEqual(['round-start', 'round-end', 'round-end', 'session-complete']);
    expect(s.texts()).toEqual(['3', 'Go', 'Round 1 complete.', 'Round 2 skipped.', 'Session complete. 1 of 2 rounds completed. 1 skipped.']);
    expect(s.said[0]!.opt?.category).toBe('countdown');
  });

  it('ducks tones and suppresses voice recognition while speaking', () => {
    const s = setup();
    s.startCbs.forEach((f) => f());
    expect(s.duck).toEqual([true]);
    expect(s.voiceLog).toEqual(['suppress']);
    s.endCbs.forEach((f) => f());
    expect(s.duck).toEqual([true, false]);
    expect(s.voiceLog).toEqual(['suppress', 'release']);
  });
});

describe('sessionRunner audio scene', () => {
  it('timed guided: primary and desired pass through, mode follows the audio choice, nowMs from the frame', () => {
    const s = setup();
    s.runner.configure({ name: 'x', config: { controls: ['brake'] }, audioMode: 'deviation' });
    s.runner.pushFrame(frame(990, { brake: 0.3 }));
    s.step([], { ...active, controls: ['brake', 'steering'], primary: 'steering', target: { phase: 0, values: { brake: 0.4, steering: 0.2 }, terminal: null, done: false }, tolerance: { brake: 0.1 } });
    const sc = s.scenes.at(-1)!;
    expect(sc).toMatchObject({ mode: 'guided-deviation', primary: 'steering', desired: { brake: 0.4, steering: 0.2 }, tolerance: { brake: 0.1 }, nowMs: 990 });
    expect(sc.actual).toEqual({ brake: 0.3, steering: 0, throttle: null }); // unselected control silent
    s.runner.configure({ name: 'x', config: { controls: ['brake'] }, audioMode: 'dual' });
    s.step();
    expect(s.scenes.at(-1)!.mode).toBe('guided-dual');
  });

  it('self-paced guided has no desired, only terminal targets', () => {
    const s = setup();
    s.runner.pushFrame(frame(990));
    s.step([], { ...active, selfPaced: true, terminalTargets: { brake: 0.4 } });
    const sc = s.scenes.at(-1)!;
    expect(sc.mode).toBe('guided-selfpaced');
    expect(sc.desired).toBeUndefined();
    expect(sc.terminal).toEqual({ brake: 0.4 });
  });

  it('freeform mode; stale input is never sonified', () => {
    const s = setup();
    s.runner.pushFrame(frame(990));
    s.step([], { ...active, mode: 'freeform' });
    expect(s.scenes.at(-1)).toMatchObject({ mode: 'freeform', actual: { brake: 0.4 } });
    s.setNow(1500);
    s.step();
    expect(s.scenes.at(-1)!.actual).toEqual({ brake: null, steering: null, throttle: null });
  });

  it('silences outside a running session', () => {
    const s = setup();
    s.step([], { ...active, state: 'COMPLETE' });
    expect(s.scenes).toEqual([]);
    expect(s.silenced()).toBe(1);
    s.step();
    expect(s.silenced()).toBe(1);
  });
});

describe('sessionRunner source loss', () => {
  it('required channel unavailable -> sourceLost once, alert + speech on SOURCE_LOST, restored on good input', () => {
    const s = setup();
    s.runner.pushFrame(frame(1000, { brake: null }));
    s.step([], active);
    s.step([], active);
    expect(s.commands.filter((c) => c === 'sourceLost')).toHaveLength(1);
    s.step([{ kind: 'stateChanged', atMs: 1000, from: 'ACTIVE', to: 'SOURCE_LOST' }], { state: 'SOURCE_LOST' });
    s.step([], { state: 'SOURCE_LOST' });
    expect(s.alerts).toEqual([{ kind: 'source-lost', atMs: 1000 }]);
    expect(s.texts()).toEqual(['Input source lost.']);
    expect(s.said[0]!.opt?.priority).toBe('critical');
    // Restore needs RESTORE_FRAMES consecutive good frames; a gap frame resets the streak.
    s.runner.pushFrame(frame(1004));
    s.runner.pushFrame(frame(1005));
    s.runner.pushFrame(frame(1006, {}, false, true));
    s.runner.pushFrame(frame(1007));
    s.runner.pushFrame(frame(1008));
    s.step([], { state: 'SOURCE_LOST' });
    expect(s.commands).toEqual(['sourceLost']);
    s.runner.pushFrame(frame(1010));
    s.step([], { state: 'SOURCE_LOST' });
    expect(s.commands).toEqual(['sourceLost', 'sourceRestored']);
    s.step([{ kind: 'stateChanged', atMs: 1010, from: 'SOURCE_LOST', to: 'COUNTDOWN' }], { state: 'COUNTDOWN' });
    expect(s.texts()).toContain('Input source restored.');
  });

  it('no frames for longer than the stale threshold -> sourceLost; stale-flagged frames too', () => {
    const s = setup();
    s.runner.pushFrame(frame(1000));
    s.step([], { ...active, state: 'REST' });
    expect(s.commands).toEqual([]);
    s.setNow(1300);
    s.step([], { ...active, state: 'REST' });
    expect(s.commands).toEqual(['sourceLost']);

    const t = setup();
    t.runner.pushFrame(frame(1000, {}, true));
    t.step([], active);
    expect(t.commands).toEqual(['sourceLost']);
  });

  it('core-detected loss: good frames from before the loss never count toward restore', () => {
    const s = setup();
    for (const t of [990, 992, 994, 996]) s.runner.pushFrame(frame(t));
    s.step([], active);
    s.step([{ kind: 'stateChanged', atMs: 998, from: 'ACTIVE', to: 'SOURCE_LOST' }], { state: 'SOURCE_LOST' });
    s.step([], { state: 'SOURCE_LOST' });
    expect(s.commands).toEqual([]); // latest frame is still fresh, but it predates the loss
    for (const t of [1001, 1002, 1003]) s.runner.pushFrame(frame(t));
    s.step([], { state: 'SOURCE_LOST' });
    expect(s.commands).toEqual(['sourceRestored']);
  });

  it('a gap frame is not live input: no sonified values, and it reports loss', () => {
    const s = setup();
    s.runner.pushFrame(frame(1000, {}, false, true));
    s.step([], active);
    expect(s.scenes.at(-1)!.actual).toEqual({ brake: null, steering: null, throttle: null });
    expect(s.commands).toEqual(['sourceLost']);
  });

  it('frames are forwarded to the bridge as-is, including unavailable ones', () => {
    const s = setup();
    const f = frame(1, { brake: null });
    s.runner.pushFrame(f);
    expect(s.pushed).toEqual([f]);
  });
});

describe('sessionRunner commands', () => {
  it('start from IDLE prepares from the setup with axes the source provides, then starts', () => {
    const s = setup();
    s.runner.configure({ name: 'Brake hold', config: { drill: { schemaVersion: 1, type: 'hold', timing: 'timed', controls: ['brake'], phases: [], rounds: 2, restMs: 3000 } }, audioMode: 'dual' });
    s.runner.pushFrame(frame(1000, { steering: null }));
    expect(s.runner.dispatcher.dispatch('start', 'keyboard')).toEqual({ ok: true });
    expect(s.starts[0]!.availableAxes).toEqual(['brake', 'throttle']);
    expect(s.commands).toEqual(['start']);
    expect(s.texts()).toEqual(['Brake hold. 2 rounds. 3 seconds rest.']);
  });

  it('maps complete/skip to the core command names', () => {
    const s = setup();
    s.runner.pushFrame(frame(1000));
    s.step([], active);
    s.runner.dispatcher.dispatch('skip', 'voice');
    s.runner.dispatcher.dispatch('complete', 'button');
    expect(s.commands).toEqual(['skipRound', 'completeRound']);
  });

  it('rejected commands get short spoken feedback (state check and core error)', () => {
    const s = setup();
    s.step([], active);
    expect(s.runner.dispatcher.dispatch('resume', 'keyboard')).toEqual({ ok: false, reason: 'not-allowed' });
    expect(s.texts()).toEqual(['Cannot resume now.']);
    const t = setup({ commandError: 'nope' });
    t.step([], active);
    expect(t.runner.dispatcher.dispatch('complete', 'voice')).toEqual({ ok: false, reason: 'sink-error' });
    expect(t.texts()).toEqual(['Cannot complete now.']);
    // start without a usable source is rejected, not silently ignored
    const u = setup();
    u.runner.configure({ name: 'x', config: { controls: ['brake'] }, audioMode: 'dual' });
    expect(u.runner.dispatcher.dispatch('start', 'keyboard')).toEqual({ ok: false, reason: 'sink-error' });
    expect(u.starts).toEqual([]);
    expect(u.texts()).toEqual(['Cannot start. No live input.']);
  });

  it('a drill needing a channel the source lacks (GT7 steering) is refused aloud, naming the channel', () => {
    const s = setup({ startError: 'controls: steering: not available from the current source' });
    s.runner.configure({ name: 'x', config: { controls: ['brake', 'steering'] }, audioMode: 'dual' });
    s.runner.pushFrame(frame(1000, { steering: null }));
    expect(s.runner.dispatcher.dispatch('start', 'voice')).toEqual({ ok: false, reason: 'sink-error' });
    expect(s.starts[0]!.availableAxes).toEqual(['brake', 'throttle']);
    expect(s.texts()).toEqual(['Cannot start. Steering not available from this source.']);
    expect(s.runner.lastError).toMatch(/steering: not available/);
  });
});

describe('sessionRunner setup validity and spoken performance feedback', () => {
  it('start is rejected aloud while the setup is invalid or pending (configure(null))', () => {
    const s = setup();
    s.runner.configure({ name: 'x', config: { controls: ['brake'] }, audioMode: 'dual' });
    s.runner.configure(null);
    s.runner.pushFrame(frame(1000));
    expect(s.runner.allowed('start')).toBe(false);
    expect(s.runner.dispatcher.dispatch('start', 'keyboard')).toEqual({ ok: false, reason: 'not-allowed' });
    expect(s.starts).toEqual([]);
    expect(s.texts()).toEqual(['Cannot start now.']);
  });

  it('spokenFeedback on: round and session summaries come from the core results', () => {
    const s = setup({ results: fixture() });
    s.runner.configure({ name: 'x', config: { controls: ['brake'] }, audioMode: 'dual', spokenFeedback: true });
    s.step([{ kind: 'roundEnded', atMs: 3, round: 1, outcome: 'completedTimed' }], { ...active, state: 'REST' });
    s.step([{ kind: 'sessionComplete', atMs: 4 }], { ...active, state: 'COMPLETE' });
    expect(s.said[0]).toMatchObject({ text: expect.stringMatching(/^Round 1: completed\. Brake mean error/), opt: { category: 'roundSummary' } });
    expect(s.said[1]).toMatchObject({ text: expect.stringMatching(/^Session finished: 3 rounds, 2 completed\./), opt: { category: 'sessionSummary' } });
  });

  it('spokenFeedback off: only the short outcome cues, no metric summaries', () => {
    const s = setup({ results: fixture() });
    s.runner.configure({ name: 'x', config: { controls: ['brake'] }, audioMode: 'dual', spokenFeedback: false });
    s.step([{ kind: 'roundEnded', atMs: 3, round: 1, outcome: 'completedTimed' }], { ...active, state: 'REST' });
    s.step([{ kind: 'sessionComplete', atMs: 4 }], { ...active, state: 'COMPLETE' });
    expect(s.texts()).toEqual(['Round 1 complete.', 'Session complete. 1 of 2 rounds completed.']);
  });
});

const res = (rounds: { n: number; mae: number; bias?: number; outcome?: RoundResult['outcome'] }[]): SessionResults => ({
  apiVersion: 1, mode: 'guided', consistency: [], recommendations: [],
  rounds: rounds.map((r) => ({
    round: r.n, attempt: 1, outcome: r.outcome ?? 'completedTimed', selfPaced: false, durationMs: 1000, phases: [], display: {}, smoothness: [], timing: [],
    accuracy: [
      { id: 'accuracy.mae', label: 'MAE', axis: 'brake', value: r.mae, unit: 'pp', better: 'lower', applicable: true, formulaVersion: 'v1' },
      ...(r.bias === undefined ? [] : [{ id: 'accuracy.bias', label: 'Bias', axis: 'brake' as const, value: r.bias, unit: 'pp', better: 'n/a' as const, applicable: true, formulaVersion: 'v1' }]),
    ],
  })),
});
/** Drives a short session through the runner; returns what was said. */
function run(o: { style: VoiceStyle; seed: number; results?: SessionResults; rounds?: number; skip?: number[] }) {
  const s = setup({ style: o.style, seed: o.seed, results: o.results });
  const n = o.rounds ?? 2;
  s.runner.configure({ name: 'Brake hold', config: { drill: { schemaVersion: 1, type: 'hold', timing: 'timed', controls: ['brake'], phases: [], rounds: n, restMs: 3000 } }, audioMode: 'dual' });
  s.runner.pushFrame(frame(1000));
  s.runner.dispatcher.dispatch('start', 'keyboard');
  for (let r = 1; r <= n; r++) {
    s.step([{ kind: 'countdown', atMs: 1, round: r, remaining: 1 }], { ...active, state: 'COUNTDOWN', rounds: n });
    s.step([{ kind: 'roundStarted', atMs: 2, round: r }], { ...active, rounds: n });
    s.step([{ kind: 'roundEnded', atMs: 3, round: r, outcome: o.skip?.includes(r) ? 'skipped' : 'completedTimed' }], { ...active, state: 'REST', rounds: n });
  }
  s.step([{ kind: 'sessionComplete', atMs: 4 }], { ...active, state: 'COMPLETE', rounds: n });
  return s;
}

describe('sessionRunner voice style', () => {
  it('Engineer is the default when the announcer has no style', () => {
    const s = setup({ style: null });
    s.step([{ kind: 'roundStarted', atMs: 2, round: 1 }], active);
    expect(s.said[0]).toMatchObject({ text: expect.stringMatching(/^Go\b.*!$/), opt: { category: 'countdown', interrupt: true, tone: 'go' } });
  });

  it('Engineer lines are deterministic under a seed and vary across seeds', () => {
    const r = res([{ n: 1, mae: 9, bias: 6 }, { n: 2, mae: 3 }]);
    const a = run({ style: 'engineer', seed: 7, results: r }).texts();
    expect(run({ style: 'engineer', seed: 7, results: r }).texts()).toEqual(a);
    const seeds = new Set([1, 2, 3, 4, 5, 6].map((seed) => run({ style: 'engineer', seed, results: r }).texts().join('|')));
    expect(seeds.size).toBeGreaterThan(1);
  });

  it('Engineer leads with the cue and its one number (no metric dump), then closes the session', () => {
    const r = res([{ n: 1, mae: 9, bias: 6 }, { n: 2, mae: 3 }]);
    for (const seed of [1, 2, 3, 4, 5]) {
      const [start, c1, go1, r1, , , r2, end] = run({ style: 'engineer', seed, results: r }).texts();
      expect(start).toContain('Brake hold. 2 rounds. 3 seconds rest.');
      expect(c1).toBe('1'); // countdown numbers stay bare
      expect(go1).toMatch(/^Go\b/);
      expect(r1).toMatch(/\bround 1\b/i);
      expect(r1).toMatch(/(heavy on the brake|too much brake).*\b6 over\b/i);
      expect(r2).toMatch(/\bround 2\b/i);
      expect(r2).toMatch(/clean.*about 3\b/i);
      for (const l of [r1, r2, end]) expect(l).not.toMatch(/mean error|spread of/i);
      expect(end).toMatch(/session/i);
      expect(end).toMatch(/round 2\b/i); // best round
      expect(end).not.toMatch(/completed/); // counts only when rounds were missed
    }
  });

  it('Engineer session close: takeaway from a repeated cue, consistency in points, missed rounds counted', () => {
    const r = { ...res([{ n: 1, mae: 9, bias: 6 }, { n: 2, mae: 8, bias: 5 }, { n: 3, mae: 4 }]), consistency: [{ id: 'consistency.accuracy.mae', label: 'S', axis: 'brake' as const, value: 2.6, unit: 'pp', better: 'lower' as const, applicable: true, formulaVersion: 'v1' }] };
    const end = run({ style: 'engineer', seed: 2, results: r, rounds: 4, skip: [4] }).texts().at(-1)!;
    expect(end).toMatch(/round 3\b/i);
    expect(end).toMatch(/brake ran over the target twice/i);
    expect(end).toMatch(/aim a little lighter on the brake/i);
    expect(end).toMatch(/3 points/);
    expect(end).toMatch(/3 of 4 rounds completed/);
  });

  it('Plain matches today\'s wording, plus the factual cue only', () => {
    const r = res([{ n: 1, mae: 9, bias: 6 }, { n: 2, mae: 3 }]);
    expect(run({ style: 'plain', seed: 3, results: r }).texts()).toEqual([
      'Brake hold. 2 rounds. 3 seconds rest.', '1', 'Go',
      'Round 1: completed. Brake mean error 9 points. Brake above target on average.',
      '1', 'Go',
      'Round 2: completed. Brake mean error 3 points. Mean error under 5 points.',
      'Session finished: 2 rounds, 2 completed. Consistency is not available. Best round: 2.',
    ]);
    // Without results Plain is exactly today's short cues.
    expect(run({ style: 'plain', seed: 3 }).texts()).toEqual(['Brake hold. 2 rounds. 3 seconds rest.', '1', 'Go', 'Round 1 complete.', '1', 'Go', 'Round 2 complete.', 'Session complete. 2 of 2 rounds completed.']);
  });

  it('praise rounds use the warmer tone (Engineer); corrections do not', () => {
    const r = res([{ n: 1, mae: 9, bias: 6 }, { n: 2, mae: 1 }]);
    const s = run({ style: 'engineer', seed: 3, results: r });
    const sums = s.said.filter((x) => x.opt?.category === 'roundSummary');
    expect(sums.map((x) => x.opt?.tone)).toEqual([undefined, 'praise']);
  });

  it('radio blip is requested only for round and session summaries', () => {
    const s = run({ style: 'engineer', seed: 3, results: res([{ n: 1, mae: 3 }, { n: 2, mae: 3 }]) });
    for (const x of s.said) expect(!!x.opt?.earcon, x.text).toBe(x.opt?.category === 'roundSummary' || x.opt?.category === 'sessionSummary');
    expect(s.said.filter((x) => x.opt?.earcon)).toHaveLength(3);
  });

  it('streak across a session (Engineer and Plain)', () => {
    const r = res([{ n: 1, mae: 3 }, { n: 2, mae: 4 }, { n: 3, mae: 2.5 }]);
    expect(run({ style: 'engineer', seed: 9, results: r, rounds: 3 }).texts().find((t) => /\bround 3\b/i.test(t))).toMatch(/\b3 clean\b/);
    expect(run({ style: 'plain', seed: 9, results: r, rounds: 3 }).texts()).toContain('Round 3: completed. Brake mean error 2.5 points. 3 rounds in a row under 5 points mean error.');
  });

  it('Engineer alerts keep their key words first; pause/resume/stop/reject are spoken', () => {
    const s = setup({ style: 'engineer' });
    s.step([{ kind: 'stateChanged', atMs: 1, from: 'ACTIVE', to: 'SOURCE_LOST' }], { state: 'SOURCE_LOST' });
    s.step([{ kind: 'stateChanged', atMs: 2, from: 'SOURCE_LOST', to: 'COUNTDOWN' }], { state: 'COUNTDOWN' });
    s.step([{ kind: 'stateChanged', atMs: 3, from: 'ACTIVE', to: 'PAUSED' }], { state: 'PAUSED' });
    s.step([{ kind: 'stateChanged', atMs: 4, from: 'PAUSED', to: 'ACTIVE' }], active);
    s.runner.dispatcher.dispatch('resume', 'keyboard');
    s.step([{ kind: 'stateChanged', atMs: 5, from: 'ACTIVE', to: 'ABORTED' }], { state: 'ABORTED' });
    const t = s.texts();
    expect(t[0]).toMatch(/^Input source lost\./);
    expect(t[1]).toMatch(/^Input source restored\./);
    expect(t[2]).toMatch(/^Paused\./);
    expect(t[3]).toMatch(/^Resumed\./);
    expect(t[4]).toMatch(/^Cannot resume\b/);
    expect(t[5]).toMatch(/^Session stopped\./);
    expect(s.said[0]!.opt).toMatchObject({ priority: 'critical' });
    expect(s.said[5]!.opt).toMatchObject({ priority: 'critical' });
  });

  it('Plain pause/resume are terse', () => {
    const s = setup();
    s.step([{ kind: 'stateChanged', atMs: 3, from: 'ACTIVE', to: 'PAUSED' }], { state: 'PAUSED' });
    s.step([{ kind: 'stateChanged', atMs: 4, from: 'PAUSED', to: 'ACTIVE' }], active);
    expect(s.texts()).toEqual(['Paused.', 'Resumed.']);
  });

  it('N/A metrics stay silent: no cue on a round without measured accuracy', () => {
    const r: SessionResults = { ...res([{ n: 1, mae: 0 }]), rounds: [{ ...res([{ n: 1, mae: 0 }]).rounds[0]!, accuracy: [] }] };
    const s = setup({ style: 'plain', results: r });
    s.step([{ kind: 'roundEnded', atMs: 3, round: 1, outcome: 'completedTimed' }], { ...active, state: 'REST' });
    expect(s.texts()).toEqual(['Round 1: completed.']);
  });
});

describe('sessionRunner active setup (Train hero reads it)', () => {
  it('exposes the setup a session was started with, not later edits for the next session', () => {
    const s = setup();
    const a = { name: 'A', config: { controls: ['brake'] as const, session: { rounds: 1 } }, audioMode: 'dual' as const };
    expect(s.runner.active).toBeNull();
    s.runner.configure(a as never);
    expect(s.runner.setup).toBe(a);
    expect(s.runner.active).toBeNull(); // configured, not started
    s.runner.pushFrame(frame(1000));
    s.runner.dispatcher.dispatch('start', 'ui');
    expect(s.runner.active).toBe(a);
    const b = { ...a, name: 'B' };
    s.runner.configure(b as never);
    expect(s.runner.setup).toBe(b);
    expect(s.runner.active).toBe(a);
  });
  it('a failed start keeps the previous active setup', () => {
    const s = setup({ startError: 'nope' });
    s.runner.configure({ name: 'A', config: { controls: ['brake'] }, audioMode: 'dual' });
    s.runner.pushFrame(frame(1000));
    s.runner.dispatcher.dispatch('start', 'ui');
    expect(s.runner.active).toBeNull();
  });
});

describe('sessionRunner failures counter', () => {
  it('counts real rejections (core or start errors) so the UI can show each one once', () => {
    const s = setup({ commandError: 'core said no' });
    s.runner.configure({ name: 'A', config: { controls: ['brake'] }, audioMode: 'dual' });
    expect(s.runner.failures).toBe(0);
    s.runner.dispatcher.dispatch('start', 'ui'); // no live input -> start fails in prepare()
    expect(s.runner.failures).toBe(1);
    expect(s.runner.lastError).toMatch(/no live input/);
    s.runner.dispatcher.dispatch('pause', 'ui'); // not allowed in IDLE: refused before the core, not a failure
    expect(s.runner.failures).toBe(1);
  });
});
