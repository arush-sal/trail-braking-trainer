import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BRIEF_GAP_MS, BRIEF_MAX_MS, GET_READY_MS, LEAD_BEAT_MS, LEAD_IN_MS, LEAD_PAUSE_MS, RETRY_LINE_MS, createSessionRunner, isPaused, type RunnerBridge } from './sessionRunner';
import type { Result, RoundResult, SessionConfig, SessionEvent, SessionResults, Snapshot } from '../../wasm/sessionBridge';
import { fixture } from '../results/fixtures';
import type { AudioAlert, AudioScene } from '../../audio/sonify/types';
import { createAnnouncer, type SayOptions, type VoiceStyle } from '../../audio/speech/announcer';
import { BRIEF_LINES } from '../../audio/speech/fixed';
import manifest from '../../audio/voice/cori/manifest.json';
import type { InputFrame, Measurement } from '../../input/types';

const m = (v: number | null): Measurement => ({ available: v !== null, rawValue: v, rawUnit: 'mock', normalized: v });
const frame = (t: number, v: { brake?: number | null; steering?: number | null; throttle?: number | null } = {}, stale = false, gap = false): InputFrame => ({
  schemaVersion: 1, source: 'mock', sourceId: 'mock-0', receivedMonoMs: t,
  brake: m(v.brake === undefined ? 0.4 : v.brake), steering: m(v.steering === undefined ? 0 : v.steering), throttle: m(v.throttle === undefined ? 0 : v.throttle),
  quality: { gap, stale, calibrated: false },
});
const base: Snapshot = { apiVersion: 1, state: 'IDLE', round: 0, rounds: 0, roundsDone: 0 };

function setup(opts: { react?: (c: string) => [SessionEvent[], Partial<Snapshot>] | void; commandError?: string; startError?: string; results?: SessionResults; style?: VoiceStyle | null; seed?: number; manual?: boolean; off?: string[] } = {}) {
  let snap = base;
  let now = 1000;
  const subs = new Set<(b: { events: SessionEvent[]; snapshot: Snapshot }) => void>();
  const commands: string[] = [];
  const starts: SessionConfig[] = [];
  const pushed: InputFrame[] = [];
  const ok = (): Result => ({ apiVersion: 1, events: [] });
  const bridge: RunnerBridge = {
    pushFrame: (f) => void pushed.push(f),
    // react: the events the real bridge publishes synchronously inside command().
    command: (c) => { commands.push(c); const r = opts.react?.(c); if (r) step(...r); return opts.commandError ? { ...ok(), error: opts.commandError } : ok(); },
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
  let stopped = 0;
  const sonify = { update: (s: AudioScene) => void scenes.push(s), alert: (a: AudioAlert) => void alerts.push(a), duck: (on: boolean) => void duck.push(on), silence: () => void silenced++, stop: () => void stopped++ };
  const said: { text: string; opt?: SayOptions }[] = [];
  const startCbs: (() => void)[] = [];
  const endCbs: (() => void)[] = [];
  // Existing expectations use Plain (today's wording); Engineer has its own tests below. null = no style (default).
  let normalStops = 0;
  let countdownStops = 0;
  // manual: a line is in flight until begin() (clip loading); stopCountdown drops in-flight countdown lines, as the real announcer does.
  const inflight: { text: string; opt?: SayOptions }[] = [];
  const announcer = {
    stopCountdown: () => {
      countdownStops++;
      for (const l of inflight.splice(0)) if (l.opt?.category === 'countdown') said.splice(said.findIndex((y) => y.opt === l.opt), 1);
    },
    ...(opts.style === null ? {} : { style: opts.style ?? 'plain' }),
    stopNormal: () => void normalStops++,
    say: (text: string, opt?: SayOptions) => {
      if (opts.off?.includes(opt?.category ?? '')) return false; // category switched off (or sound off)
      said.push({ text, opt });
      if (opts.manual) inflight.push({ text, opt });
      else startCbs.forEach((cb) => cb());
      return true;
    },
    onStart: (cb: () => void) => (startCbs.push(cb), () => true),
    onEnd: (cb: () => void) => (endCbs.push(cb), () => true),
  };
  const voiceLog: string[] = [];
  const voice = { suppress: () => void voiceLog.push('suppress'), release: () => void voiceLog.push('release') };
  const runner = createSessionRunner({ bridge, sonify, announcer, voice, now: () => now, seed: opts.seed ?? 1 });
  return {
    runner, commands, starts, pushed, alerts, scenes, duck, said, voiceLog, step, startCbs, endCbs,
    setNow: (t: number) => (now = t), silenced: () => silenced, stopped: () => stopped, normalStops: () => normalStops, countdownStops: () => countdownStops,
    texts: () => said.map((s) => s.text),
    /** Manual mode: the in-flight lines start playing now. */
    begin: () => { inflight.length = 0; startCbs.forEach((cb) => cb()); },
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

  it('round start/end and session complete are alerted and spoken; countdown numbers are never spoken; with no countdown Go is spoken on round start', () => {
    const s = setup();
    s.runner.configure({ name: 'Brake hold', config: { drill: { schemaVersion: 1, type: 'hold', timing: 'timed', controls: ['brake'], phases: [], rounds: 2, restMs: 3000, countdownMs: 0 } }, audioMode: 'dual' } as never);
    vi.useFakeTimers(); // start() runs a lead-in; drop its Get ready and leave the timers unfired
    s.runner.pushFrame(frame(1000));
    s.runner.dispatcher.dispatch('start', 'keyboard');
    s.said.length = 0;
    s.step([{ kind: 'countdown', atMs: 1, round: 1, remaining: 3 }], { ...active, state: 'COUNTDOWN' });
    s.step([{ kind: 'roundStarted', atMs: 2, round: 1 }], active);
    s.step([{ kind: 'roundEnded', atMs: 3, round: 1, outcome: 'completedTimed' }], { ...active, state: 'REST' });
    s.step([{ kind: 'roundEnded', atMs: 4, round: 2, outcome: 'skipped' }, { kind: 'sessionComplete', atMs: 4 }], { ...active, state: 'COMPLETE' });
    expect(s.alerts.map((a) => a.kind)).toEqual(['round-start', 'round-end', 'round-end', 'session-complete']);
    expect(s.texts()).toEqual(['Go', 'Round 1 complete.', 'Round 2 skipped.', 'Session complete. 1 of 2 rounds completed. 1 skipped.']);
    expect(s.said[0]!.opt?.category).toBe('countdown'); // Go
    vi.useRealTimers();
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

  it.each(['COUNTDOWN', 'REST', 'PAUSED'] as const)('%s: after the page itself froze, the next reading decides, not the silence of the freeze', (state) => {
    const s = setup();
    const at = (t: number) => { s.setNow(t); s.step([], { ...active, state }); };
    s.runner.pushFrame(frame(1000));
    at(1000);
    at(1900); // 900 ms without a turn: nothing could be read either
    expect(s.commands).toEqual([]);
    s.runner.pushFrame(frame(1910, {}, false, true));
    at(1916);
    expect(s.commands).toEqual([]);
    // The device is really gone: said on the step after the freeze.
    at(2900);
    expect(s.commands).toEqual([]);
    at(2916);
    expect(s.commands).toEqual(['sourceLost']);
  });

  it('a second freeze right after a good reading is excused like the first', () => {
    const s = setup();
    const at = (t: number) => { s.setNow(t); s.step([], { ...active, state: 'PAUSED' }); };
    s.runner.pushFrame(frame(1000));
    at(1000);
    at(1900);
    s.runner.pushFrame(frame(1910, {}, false, true)); // read, but the page freezes again before the next step
    at(2500);
    expect(s.commands).toEqual([]);
    at(2516);
    expect(s.commands).toEqual(['sourceLost']);
  });

  it('a device reported missing right after a freeze is lost at once', () => {
    const s = setup();
    s.runner.pushFrame(frame(1000));
    s.step([], active);
    s.setNow(1900);
    s.runner.pushFrame(frame(1900, { brake: null }));
    s.step([], active);
    expect(s.commands).toEqual(['sourceLost']);
  });

  it('steps that are always slow (a hidden tab) still notice silence', () => {
    const s = setup();
    s.runner.pushFrame(frame(1000));
    for (const t of [1000, 2000, 3000]) { s.setNow(t); s.step([], active); }
    expect(s.commands).toEqual(['sourceLost']);
  });

  it('no frames for longer than the stale threshold -> sourceLost; stale-flagged frames too', () => {
    const s = setup();
    s.runner.pushFrame(frame(1000));
    s.step([], { ...active, state: 'REST' });
    expect(s.commands).toEqual([]);
    s.setNow(1500); // exactly the 500 ms window (the core frame-gap limit)
    s.step([], { ...active, state: 'REST' });
    expect(s.commands).toEqual([]);
    s.setNow(1501);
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

  it('a gap frame is not sonified; in ACTIVE the core invalidates on it, the runner never declares loss for it', () => {
    const s = setup();
    s.runner.pushFrame(frame(1000, {}, false, true));
    s.step([], active);
    expect(s.scenes.at(-1)!.actual).toEqual({ brake: null, steering: null, throttle: null });
    expect(s.commands).toEqual([]);
  });

  it('a late-poll gap frame outside ACTIVE (countdown, rest) is not a lost source', () => {
    const s = setup();
    for (const state of ['COUNTDOWN', 'REST', 'PAUSED'] as const) {
      s.runner.pushFrame(frame(1000, {}, false, true));
      s.step([], { ...active, state });
    }
    expect(s.commands).toEqual([]);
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
    vi.useFakeTimers();
    expect(s.runner.dispatcher.dispatch('start', 'keyboard')).toEqual({ ok: true });
    expect(s.starts[0]!.availableAxes).toEqual(['brake', 'throttle']);
    vi.advanceTimersByTime(LEAD_IN_MS);
    vi.useRealTimers();
    expect(s.commands).toEqual(['start']);
    expect(s.texts()).toEqual(['Brake hold. 2 rounds. 3 seconds rest.', 'Get ready']);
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

  it('phone commands (R-046) go through the same checks, sink and spoken rejects', () => {
    const s = setup();
    s.step([], active);
    expect(s.runner.dispatcher.dispatch('resume', 'phone')).toEqual({ ok: false, reason: 'not-allowed' });
    expect(s.texts()).toEqual(['Cannot resume now.']);
    expect(s.runner.dispatcher.dispatch('skip', 'phone')).toEqual({ ok: true });
    expect(s.commands.at(-1)).toBe('skipRound');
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

describe('sessionRunner retry (discard the attempt, restart the round)', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const cfg = { name: 'Brake hold', audioMode: 'dual' as const, config: { drill: { schemaVersion: 1, type: 'hold', timing: 'timed', controls: ['brake'], phases: [], rounds: 8, restMs: 5000 } } } as never;
  const countdowns = (s: ReturnType<typeof setup>) => s.said.filter((x) => x.opt?.category === 'countdown').map((x) => x.text);
  // The core as the real bridge reports it: pause -> PAUSED, retry -> retried attempt + a fresh COUNTDOWN, stop -> ABORTED.
  const core = (state: Snapshot['state']) => (c: string): [SessionEvent[], Partial<Snapshot>] | void => {
    const from = state;
    if (c === 'pause') return state = 'PAUSED', [[{ kind: 'stateChanged', atMs: 1000, from, to: 'PAUSED' }], { state }];
    if (c === 'retry') return state = 'COUNTDOWN', [[
      { kind: 'roundEnded', atMs: 9000, round: 3, outcome: 'retried' },
      { kind: 'stateChanged', atMs: 9000, from, to: 'COUNTDOWN' },
      { kind: 'countdown', atMs: 9000, round: 3, remaining: 3 },
    ], { state }];
    if (c === 'sourceLost') return state = 'SOURCE_LOST', [[{ kind: 'stateChanged', atMs: 1000, from, to: 'SOURCE_LOST' }], { state }];
    if (c === 'stop') return state = 'ABORTED', [[{ kind: 'stateChanged', atMs: 1000, from, to: 'ABORTED' }], { state }];
  };
  function at(state: Snapshot['state'], style?: VoiceStyle) {
    const s = setup({ style, react: core(state) });
    s.runner.configure(cfg);
    s.runner.pushFrame(frame(1000));
    s.step([], { ...active, state, round: 3, rounds: 8, roundsDone: 2 });
    s.said.length = 0;
    return s;
  }

  it('paused: "Retrying round 3.", Get ready, a beat, then the core retry; a fresh countdown with Go, never "Resumed"', () => {
    const s = at('PAUSED');
    expect(s.runner.allowed('retry')).toBe(true);
    expect(s.runner.dispatcher.dispatch('retry', 'ui')).toEqual({ ok: true });
    expect(s.commands).toEqual([]); // the core stays PAUSED (attempt frozen) through the lead-in
    expect(s.texts()).toEqual(['Retrying round 3.']);
    expect(s.said[0]!.opt).toMatchObject({ category: 'countdown', interrupt: true });
    expect(s.runner.leadIn).toBe('getReady');
    const shown = s.runner.getSnapshot();
    expect(shown).toMatchObject({ state: 'PREPARE', retrying: true, round: 3 }); // the Get ready stage, not the paused hero
    expect(isPaused(shown)).toBe(false);
    expect(s.runner.allowed('resume')).toBe(false);
    expect(s.runner.allowed('retry')).toBe(false);
    expect(s.runner.allowed('pause')).toBe(true);
    vi.advanceTimersByTime(RETRY_LINE_MS);
    expect(countdowns(s)).toEqual(['Retrying round 3.', 'Get ready']);
    vi.advanceTimersByTime(GET_READY_MS + LEAD_BEAT_MS - 1);
    expect(s.commands).toEqual([]);
    s.setNow(9000);
    s.runner.pushFrame(frame(9000)); // the input stays live (the injected clock does not follow the fake timers)
    vi.advanceTimersByTime(1);
    expect(s.commands).toEqual(['retry']);
    expect(s.runner.leadIn).toBeNull();
    expect(s.runner.getSnapshot()).toMatchObject({ state: 'COUNTDOWN', round: 3 });
    expect(s.alerts.map((a) => a.kind)).not.toContain('round-end'); // a discarded attempt is not a finished round
    expect(s.texts()).toEqual(['Retrying round 3.', 'Get ready']);
    vi.advanceTimersByTime(2000); // the "1" light of a full 3 s countdown
    expect(countdowns(s)).toEqual(['Retrying round 3.', 'Get ready', 'Go']);
  });

  it('running (R pressed in ACTIVE or COUNTDOWN): pauses the core first, without saying Paused, then the same lead-in', () => {
    for (const state of ['ACTIVE', 'COUNTDOWN'] as const) {
      const s = at(state);
      expect(s.runner.dispatcher.dispatch('retry', 'keyboard')).toEqual({ ok: true });
      expect(s.commands).toEqual(['pause']);
      expect(s.texts()).toEqual(['Retrying round 3.']);
      vi.advanceTimersByTime(RETRY_LINE_MS + GET_READY_MS + LEAD_BEAT_MS);
      expect(s.commands).toEqual(['pause', 'retry']);
    }
  });

  it('pause during the lead-in cancels it (still paused, attempt kept); stop aborts; not offered in REST, a held lead-in or SOURCE_LOST', () => {
    const s = at('PAUSED');
    s.runner.dispatcher.dispatch('retry', 'ui');
    expect(s.runner.dispatcher.dispatch('pause', 'ui')).toEqual({ ok: true });
    expect(s.texts()).toEqual(['Retrying round 3.', 'Paused.']);
    expect(s.runner.leadIn).toBeNull();
    expect(isPaused(s.runner.getSnapshot())).toBe(true);
    vi.advanceTimersByTime(10_000);
    expect(s.commands).toEqual([]); // nothing was discarded
    const t = at('PAUSED');
    t.runner.dispatcher.dispatch('retry', 'ui');
    t.runner.dispatcher.dispatch('stop', 'ui');
    expect(t.commands).toEqual(['stop']);
    for (const st of ['REST', 'SOURCE_LOST', 'PREPARE', 'IDLE', 'COMPLETE'] as const) expect(at(st).runner.allowed('retry')).toBe(false);
  });

  it('R-005: if the pause it issues ends in a source loss, the retry is abandoned: no lead-in, no lines over the loss alert, no core retry', () => {
    const s = at('COUNTDOWN');
    s.setNow(1490);
    s.step([], { ...active, state: 'COUNTDOWN' }); // the page is running, the last frame (1000) still counts
    expect(s.commands).toEqual([]);
    s.setNow(1510); // now it is stale: the step published by the pause reports the loss
    s.runner.dispatcher.dispatch('retry', 'keyboard');
    expect(s.commands).toEqual(['pause', 'sourceLost']);
    expect(s.alerts.map((a) => a.kind)).toContain('source-lost');
    expect(s.texts()).toEqual(['Input source lost.']);
    expect(s.runner.leadIn).toBeNull();
    vi.advanceTimersByTime(10_000);
    expect(s.commands).toEqual(['pause', 'sourceLost']);
    expect(s.texts()).toEqual(['Input source lost.']);
  });

  it('the core retry is only sent if the core is still PAUSED when the lead-in ends', () => {
    const s = at('PAUSED');
    s.runner.dispatcher.dispatch('retry', 'ui');
    s.step([], { state: 'SOURCE_LOST' }); // a state change seen without its event
    vi.advanceTimersByTime(RETRY_LINE_MS + GET_READY_MS + LEAD_BEAT_MS);
    expect(s.commands).not.toContain('retry');
  });

  it('Engineer says the round too', () => {
    const s = at('PAUSED', 'engineer');
    s.runner.dispatcher.dispatch('retry', 'voice');
    expect(s.texts()[0]).toMatch(/round 3\.$/);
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
  s.runner.configure({ name: 'Brake hold', config: { drill: { schemaVersion: 1, type: 'hold', timing: 'timed', controls: ['brake'], phases: [], rounds: n, restMs: 3000, countdownMs: 0 } }, audioMode: 'dual' });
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
    s.runner.configure({ name: 'Brake hold', config: { drill: { schemaVersion: 1, type: 'hold', timing: 'timed', controls: ['brake'], phases: [], rounds: 2, restMs: 3000, countdownMs: 0 } }, audioMode: 'dual' } as never);
    vi.useFakeTimers(); // start() runs a lead-in; drop its Get ready and leave the timers unfired
    s.runner.pushFrame(frame(1000));
    s.runner.dispatcher.dispatch('start', 'keyboard');
    s.said.length = 0;
    s.step([{ kind: 'roundStarted', atMs: 2, round: 1 }], active);
    expect(s.said[0]).toMatchObject({ text: expect.stringMatching(/^Go\b.*!$/), opt: { category: 'countdown', interrupt: true, tone: 'go' } });
    vi.useRealTimers();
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
      const [start, go1, r1, , r2, end] = run({ style: 'engineer', seed, results: r }).texts();
      expect(start).toContain('Brake hold. 2 rounds. 3 seconds rest.');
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
      'Brake hold. 2 rounds. 3 seconds rest.', 'Go',
      'Round 1: completed. Brake mean error 9 points. Brake above target on average.',
      'Go',
      'Round 2: completed. Brake mean error 3 points. Mean error under 5 points.',
      'Session finished: 2 rounds, 2 completed. Consistency is not available. Best round: 2.',
    ]);
    // Without results Plain is exactly today's short cues.
    expect(run({ style: 'plain', seed: 3 }).texts()).toEqual(['Brake hold. 2 rounds. 3 seconds rest.', 'Go', 'Round 1 complete.', 'Go', 'Round 2 complete.', 'Session complete. 2 of 2 rounds completed.']);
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

describe('sessionRunner Get ready lead-in', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const drill = (o: { restMs?: number; timing?: 'timed' | 'selfPaced'; countdownMs?: number } = {}) => ({
    name: 'Brake hold', audioMode: 'dual' as const,
    config: { drill: { schemaVersion: 1, type: 'hold', timing: o.timing ?? 'timed', controls: ['brake'], phases: [], rounds: 3, restMs: o.restMs ?? 5000, ...(o.countdownMs === undefined ? {} : { countdownMs: o.countdownMs }) } },
  }) as never;
  function started(o: Parameters<typeof drill>[0] = {}) {
    const s = setup();
    s.runner.configure(drill(o));
    s.runner.pushFrame(frame(1000));
    s.runner.dispatcher.dispatch('start', 'keyboard');
    return s;
  }
  const countdowns = (s: ReturnType<typeof setup>) => s.said.filter((x) => x.opt?.category === 'countdown').map((x) => x.text);
  /** Ends round 1 at t (core clock) and enters REST. */
  const rest = (s: ReturnType<typeof setup>, t: number) => {
    s.setNow(t);
    s.step([{ kind: 'roundEnded', atMs: t, round: 1, outcome: 'completedTimed' }, { kind: 'stateChanged', atMs: t, from: 'ACTIVE', to: 'REST' }], { ...active, state: 'REST', round: 2, rounds: 3 });
  };

  it('timings: a 0.25-0.5 s pause, then Get ready, then a beat before the first number', () => {
    expect(LEAD_PAUSE_MS).toBeGreaterThanOrEqual(250);
    expect(LEAD_PAUSE_MS).toBeLessThanOrEqual(500);
    expect(LEAD_BEAT_MS).toBeGreaterThanOrEqual(300);
    expect(LEAD_IN_MS).toBe(LEAD_PAUSE_MS + GET_READY_MS + LEAD_BEAT_MS);
  });

  it('first round: Start -> pause -> Get ready -> beat -> core start; Go at the 1 light, on the runner timer; no Set; numbers silent', () => {
    const s = started();
    expect(s.commands).toEqual([]);
    expect(s.runner.leadIn).toBe('getReady'); // the chip shows Get ready from Start (state PREPARE)
    vi.advanceTimersByTime(LEAD_PAUSE_MS - 1);
    expect(countdowns(s)).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(countdowns(s)).toEqual(['Get ready']);
    expect(s.said.at(-1)!.opt).toMatchObject({ category: 'countdown', interrupt: true });
    vi.advanceTimersByTime(GET_READY_MS + LEAD_BEAT_MS - 1);
    expect(s.commands).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(s.commands).toEqual(['start']);
    expect(s.runner.leadIn).toBeNull();
    s.setNow(1000 + LEAD_IN_MS); // the injected clock does not follow the fake timers
    s.step([{ kind: 'stateChanged', atMs: 1000 + LEAD_IN_MS, from: 'PREPARE', to: 'COUNTDOWN' }, { kind: 'countdown', atMs: 1000 + LEAD_IN_MS, round: 1, remaining: 3 }], { ...active, state: 'COUNTDOWN' });
    expect(countdowns(s)).toEqual(['Get ready']); // 3 is shown by the lights, never spoken
    vi.advanceTimersByTime(999);
    expect(countdowns(s)).toEqual(['Get ready']);
    vi.advanceTimersByTime(1); // countdown start + (3 - 2) s: the "2" light is silent (no Set)
    expect(countdowns(s)).toEqual(['Get ready']);
    s.step([{ kind: 'countdown', atMs: 2000 + LEAD_IN_MS, round: 1, remaining: 2 }], { ...active, state: 'COUNTDOWN' }); // core events never speak
    vi.advanceTimersByTime(999);
    expect(countdowns(s)).toEqual(['Get ready']);
    vi.advanceTimersByTime(1); // countdown start + (3 - 1) s: the "1" light, from the runner's own timer
    expect(countdowns(s)).toEqual(['Get ready', 'Go']);
    expect(s.said.at(-1)!.opt).toMatchObject({ category: 'countdown', interrupt: true, tone: 'go' });
    s.step([{ kind: 'stateChanged', atMs: 4000 + LEAD_IN_MS, from: 'COUNTDOWN', to: 'ACTIVE' }, { kind: 'roundStarted', atMs: 4000 + LEAD_IN_MS, round: 1 }], active);
    expect(countdowns(s)).toEqual(['Get ready', 'Go']); // nothing at lights out
    vi.advanceTimersByTime(60_000);
    expect(countdowns(s)).toEqual(['Get ready', 'Go']); // nothing stray
  });

  it('start is not re-issued while the lead-in runs (G pressed twice, voice "start")', () => {
    const s = started();
    expect(s.runner.allowed('start')).toBe(false);
    s.setNow(1500); // past the dispatcher's duplicate window
    expect(s.runner.dispatcher.dispatch('start', 'voice')).toEqual({ ok: false, reason: 'not-allowed' });
    vi.advanceTimersByTime(LEAD_IN_MS);
    expect(s.commands).toEqual(['start']);
  });

  it('countdown 0: pause, Get ready, beat, then Go', () => {
    const s = started({ countdownMs: 0 });
    vi.advanceTimersByTime(LEAD_IN_MS);
    s.step([{ kind: 'stateChanged', atMs: 1000, from: 'PREPARE', to: 'COUNTDOWN' }], { ...active, state: 'COUNTDOWN' });
    vi.advanceTimersByTime(0);
    s.step([{ kind: 'stateChanged', atMs: 1000, from: 'COUNTDOWN', to: 'ACTIVE' }, { kind: 'roundStarted', atMs: 1000, round: 1 }], active);
    vi.advanceTimersByTime(60_000);
    expect(countdowns(s)).toEqual(['Get ready', 'Go']); // no countdown: Go on roundStarted
  });

  it('later rounds: Get ready ends one beat before the first number at the end of REST', () => {
    const s = started({ restMs: 5000 });
    vi.advanceTimersByTime(LEAD_IN_MS);
    rest(s, 10_000);
    expect(s.runner.leadIn).toBeNull();
    const at = 5000 - GET_READY_MS - LEAD_BEAT_MS;
    vi.advanceTimersByTime(at - 1);
    expect(countdowns(s)).toEqual(['Get ready']);
    vi.advanceTimersByTime(1);
    expect(countdowns(s)).toEqual(['Get ready', 'Get ready']);
    expect(s.runner.leadIn).toBe('getReady');
    vi.advanceTimersByTime(GET_READY_MS + LEAD_BEAT_MS);
    s.setNow(15_000);
    s.step([{ kind: 'stateChanged', atMs: 15_000, from: 'REST', to: 'COUNTDOWN' }, { kind: 'countdown', atMs: 15_000, round: 2, remaining: 3 }], { ...active, state: 'COUNTDOWN', round: 2 });
    expect(countdowns(s)).toEqual(['Get ready', 'Get ready']);
    expect(s.runner.leadIn).toBeNull(); // the lights take over
    vi.advanceTimersByTime(2000);
    expect(countdowns(s)).toEqual(['Get ready', 'Get ready', 'Go']);
  });

  it('self-paced drills get the same lead-in', () => {
    const s = started({ timing: 'selfPaced', restMs: 3000 });
    vi.advanceTimersByTime(LEAD_IN_MS);
    rest(s, 10_000);
    vi.advanceTimersByTime(3000 - GET_READY_MS - LEAD_BEAT_MS);
    expect(countdowns(s)).toEqual(['Get ready', 'Get ready']);
  });

  it('short rest: Get ready starts at rest start when it still ends before 3; never overlaps it', () => {
    const fits = GET_READY_MS + 100;
    const s = started({ restMs: fits });
    vi.advanceTimersByTime(LEAD_IN_MS);
    rest(s, 10_000);
    vi.advanceTimersByTime(0);
    expect(countdowns(s)).toEqual(['Get ready', 'Get ready']); // at rest start, shortened beat
    const t = started({ restMs: GET_READY_MS - 1 });
    vi.advanceTimersByTime(LEAD_IN_MS);
    rest(t, 10_000);
    vi.advanceTimersByTime(60_000);
    expect(countdowns(t)).toEqual(['Get ready']); // too short to finish before 3: skipped
  });

  it('pause during the first lead-in cancels it; Start or Resume runs a fresh lead-in', () => {
    const s = started();
    vi.advanceTimersByTime(LEAD_PAUSE_MS + 10);
    expect(s.runner.allowed('pause')).toBe(true);
    expect(s.runner.dispatcher.dispatch('pause', 'keyboard')).toEqual({ ok: true });
    expect(s.runner.leadIn).toBe('held');
    expect(s.texts().at(-1)).toBe('Paused.');
    vi.advanceTimersByTime(60_000);
    expect(s.commands).toEqual([]);
    expect(countdowns(s)).toEqual(['Get ready']);
    expect(s.runner.allowed('resume')).toBe(true);
    s.runner.dispatcher.dispatch('resume', 'keyboard');
    vi.advanceTimersByTime(LEAD_IN_MS);
    expect(s.commands).toEqual(['start']);
    expect(countdowns(s)).toEqual(['Get ready', 'Get ready']);
  });

  it('stop during the first lead-in cancels it: no Get ready, no start', () => {
    const s = started();
    s.runner.dispatcher.dispatch('stop', 'keyboard');
    s.step([{ kind: 'stateChanged', atMs: 2, from: 'PREPARE', to: 'ABORTED' }], { state: 'ABORTED' });
    vi.advanceTimersByTime(60_000);
    expect(s.commands).toEqual(['stop']);
    expect(countdowns(s)).toEqual([]);
    expect(s.runner.leadIn).toBeNull();
    expect(s.runner.allowed('start')).toBe(true);
  });

  it('source loss during the first lead-in cancels it aloud; the restored source runs a fresh lead-in', () => {
    const s = started();
    s.setNow(1501); // the source goes silent
    s.step([], { state: 'PREPARE' });
    expect(s.texts().at(-1)).toBe('Input source lost.');
    expect(s.runner.leadIn).toBe('held');
    vi.advanceTimersByTime(60_000);
    expect(s.commands).toEqual([]);
    expect(countdowns(s)).toEqual([]);
    for (let i = 0; i < 3; i++) s.runner.pushFrame(frame(1501 + i));
    s.step([], { state: 'PREPARE' });
    expect(s.texts().at(-1)).toBe('Input source restored.');
    vi.advanceTimersByTime(LEAD_IN_MS);
    expect(s.commands).toEqual(['start']);
    expect(countdowns(s)).toEqual(['Get ready']);
  });

  it('the first lead-in never starts the core on a controller that went missing during a freeze', () => {
    const s = started();
    s.step([], { state: 'PREPARE', controls: ['brake'] });
    s.setNow(4000); // frozen past the end of the lead-in
    s.step([], { state: 'PREPARE', controls: ['brake'] });
    expect(s.runner.leadIn).not.toBe('held'); // silence of the freeze: not a loss yet
    s.runner.pushFrame(frame(4000, { brake: null })); // unplugged meanwhile
    vi.advanceTimersByTime(LEAD_IN_MS); // the overdue start
    expect(s.commands).toEqual([]);
    expect(s.runner.leadIn).toBe('held');
    expect(s.texts().at(-1)).toBe('Input source lost.');
    for (let i = 0; i < 3; i++) s.runner.pushFrame(frame(4000 + i));
    s.step([], { state: 'PREPARE', controls: ['brake'] });
    vi.advanceTimersByTime(LEAD_IN_MS);
    expect(s.commands).toEqual(['start']); // a fresh lead-in, then the start
  });

  it('a late-poll gap frame during the first lead-in does not hold it: Get ready and start run on time', () => {
    const s = started();
    s.runner.pushFrame(frame(1000, {}, false, true)); // main-thread jank: the poll ran late, the device is fine
    s.step([], { state: 'PREPARE' });
    expect(s.texts()).not.toContain('Input source lost.');
    expect(s.runner.leadIn).toBe('getReady');
    vi.advanceTimersByTime(LEAD_IN_MS);
    expect(s.commands).toEqual(['start']);
    expect(countdowns(s)).toEqual(['Get ready']);
  });

  it('a countdown line that became obsolete is dropped: pause, stop, loss or a held lead-in; never on COUNTDOWN -> ACTIVE', () => {
    const s = started();
    vi.advanceTimersByTime(LEAD_PAUSE_MS); // Get ready pending
    s.runner.dispatcher.dispatch('pause', 'keyboard'); // round-1 lead-in held
    expect(s.countdownStops()).toBe(1);
    const t = (from: string, to: string) => s.step([{ kind: 'stateChanged', atMs: 1, from, to } as SessionEvent], { ...active, state: to as Snapshot['state'] });
    t('PREPARE', 'COUNTDOWN');
    t('COUNTDOWN', 'ACTIVE'); // Go may still finish (up to 250 ms, the announcer's limit)
    t('REST', 'COUNTDOWN');
    expect(s.countdownStops()).toBe(1);
    t('COUNTDOWN', 'PAUSED'); // pause during a pending number
    t('PAUSED', 'COUNTDOWN');
    t('ACTIVE', 'SOURCE_LOST');
    t('COUNTDOWN', 'ABORTED');
    expect(s.countdownStops()).toBe(4);
  });

  it('pause, stop or source loss in REST cancels a pending Get ready; resume reschedules from the remaining rest', () => {
    const s = started({ restMs: 5000 });
    vi.advanceTimersByTime(LEAD_IN_MS);
    rest(s, 10_000);
    vi.advanceTimersByTime(1000);
    s.step([{ kind: 'stateChanged', atMs: 11_000, from: 'REST', to: 'PAUSED' }], { state: 'PAUSED' });
    vi.advanceTimersByTime(60_000);
    expect(countdowns(s)).toEqual(['Get ready']);
    s.setNow(71_000);
    s.step([{ kind: 'stateChanged', atMs: 71_000, from: 'PAUSED', to: 'REST' }], { ...active, state: 'REST', round: 2 });
    vi.advanceTimersByTime(4000 - GET_READY_MS - LEAD_BEAT_MS - 1); // 4 s of rest were left
    expect(countdowns(s)).toEqual(['Get ready']);
    vi.advanceTimersByTime(1);
    expect(countdowns(s)).toEqual(['Get ready', 'Get ready']);
    for (const to of ['ABORTED', 'SOURCE_LOST'] as const) {
      const t = started();
      vi.advanceTimersByTime(LEAD_IN_MS);
      rest(t, 10_000);
      t.step([{ kind: 'stateChanged', atMs: 10_500, from: 'REST', to }], { state: to });
      vi.advanceTimersByTime(60_000);
      expect(countdowns(t), to).toEqual(['Get ready']);
    }
  });

  it('skip from COUNTDOWN: the next REST gets its own lead-in, nothing stray', () => {
    const s = started({ restMs: 5000 });
    vi.advanceTimersByTime(LEAD_IN_MS);
    s.step([{ kind: 'stateChanged', atMs: 1000, from: 'PREPARE', to: 'COUNTDOWN' }, { kind: 'countdown', atMs: 1000, round: 1, remaining: 3 }], { ...active, state: 'COUNTDOWN' });
    s.runner.dispatcher.dispatch('skip', 'keyboard');
    s.setNow(1500);
    s.step([{ kind: 'roundEnded', atMs: 1500, round: 1, outcome: 'skipped' }, { kind: 'stateChanged', atMs: 1500, from: 'COUNTDOWN', to: 'REST' }], { ...active, state: 'REST', round: 2 });
    vi.advanceTimersByTime(5000);
    expect(countdowns(s)).toEqual(['Get ready', 'Get ready']); // the skipped countdown's Go is cancelled
  });

  it('Get ready goes through the countdown category (the announcer toggle governs it)', () => {
    const s = started();
    vi.advanceTimersByTime(LEAD_PAUSE_MS);
    expect(s.said.find((x) => x.text === 'Get ready')!.opt?.category).toBe('countdown');
  });
});

describe('sessionRunner Go (the 1 light, from the runner timer; no Set)', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const cfg = (countdownMs?: number, restMs = 5000) => ({ name: 'Brake hold', audioMode: 'dual' as const, config: { drill: { schemaVersion: 1, type: 'hold', timing: 'timed', controls: ['brake'], phases: [], rounds: 3, restMs, ...(countdownMs === undefined ? {} : { countdownMs }) } } }) as never;
  const countdowns = (s: ReturnType<typeof setup>) => s.said.filter((x) => x.opt?.category === 'countdown').map((x) => x.text);
  /** Started (round-1 Get ready at 1000), then COUNTDOWN entered at T. */
  const T = 5000;
  function inCountdown(countdownMs?: number, from: Snapshot['state'] = 'REST') {
    const s = setup();
    s.runner.configure(cfg(countdownMs));
    s.runner.pushFrame(frame(1000));
    s.runner.dispatcher.dispatch('start', 'keyboard');
    vi.advanceTimersByTime(LEAD_IN_MS);
    s.setNow(T);
    s.step([], { ...active, state: from });
    s.step([{ kind: 'stateChanged', atMs: T, from, to: 'COUNTDOWN' } as SessionEvent], { ...active, state: 'COUNTDOWN' });
    s.said.length = 0;
    return s;
  }
  const to = (s: ReturnType<typeof setup>, t: number, from: Snapshot['state'], state: Snapshot['state']) => {
    s.setNow(t);
    s.step([{ kind: 'stateChanged', atMs: t, from, to: state } as SessionEvent], { ...active, state });
  };
  /** Exact fire times (ms after countdown entry) of every countdown line. */
  const timeline = (s: ReturnType<typeof setup>, ms: number) => {
    const out: [number, string][] = [];
    let seen = 0;
    for (let t = 0; t <= ms; t++) {
      vi.advanceTimersByTime(t === 0 ? 0 : 1);
      const c = countdowns(s);
      while (seen < c.length) out.push([t, c[seen++]!]);
    }
    return out;
  };
  const roundStart = (s: ReturnType<typeof setup>, t: number) => s.step([{ kind: 'stateChanged', atMs: t, from: 'COUNTDOWN', to: 'ACTIVE' }, { kind: 'roundStarted', atMs: t, round: 1 }], active);

  it('N = 3: Go at +2 s, nothing at +1 s or lights out (+3 s)', () => {
    const s = inCountdown(3000);
    expect(timeline(s, 3000)).toEqual([[2000, 'Go']]);
    roundStart(s, T + 3000);
    expect(countdowns(s)).toEqual(['Go']);
  });
  it('N = 2: Go at +1 s', () => {
    expect(timeline(inCountdown(2000), 2000)).toEqual([[1000, 'Go']]);
  });
  it('N = 1: Go at entry', () => {
    expect(timeline(inCountdown(1000), 1500)).toEqual([[0, 'Go']]);
  });
  it('N = 0: Go on roundStarted', () => {
    const s = inCountdown(0);
    expect(timeline(s, 1500)).toEqual([]);
    roundStart(s, T);
    expect(countdowns(s)).toEqual(['Go']);
  });
  it('N = 5: silent until the 1 light: Go at +4 s', () => {
    expect(timeline(inCountdown(5000), 5000)).toEqual([[4000, 'Go']]);
  });
  it('a fractional countdown (2.5 s): Go at +1.5 s', () => {
    expect(timeline(inCountdown(2500), 2500)).toEqual([[1500, 'Go']]);
  });
  it('Go keeps its tone and the countdown category', () => {
    const s = inCountdown(1000);
    vi.advanceTimersByTime(0);
    expect(s.said[0]!.opt).toMatchObject({ category: 'countdown', interrupt: true, tone: 'go' });
  });
  it('Go still plays after a late Get ready', () => {
    const s = setup();
    s.runner.configure(cfg(2000, 1000));
    s.runner.pushFrame(frame(1000));
    s.runner.dispatcher.dispatch('start', 'keyboard');
    vi.advanceTimersByTime(LEAD_IN_MS);
    s.setNow(T + 700); // Get ready goes out 700 ms late: it may sound until T + 1850; Go is at T + 2000
    s.step([{ kind: 'stateChanged', atMs: T, from: 'ACTIVE', to: 'REST' }], { ...active, state: 'REST' });
    vi.advanceTimersByTime(0);
    to(s, T + 1000, 'REST', 'COUNTDOWN');
    vi.advanceTimersByTime(60_000);
    expect(countdowns(s)).toEqual(['Get ready', 'Get ready', 'Go']);
  });
  it('a resume exactly at the Go point never repeats Go; a restored source gets a fresh Go', () => {
    const s = inCountdown();
    vi.advanceTimersByTime(2000);
    expect(countdowns(s)).toEqual(['Go']);
    to(s, T + 2000, 'COUNTDOWN', 'PAUSED'); // paused at the very moment Go fired
    to(s, 10_000, 'PAUSED', 'COUNTDOWN');
    vi.advanceTimersByTime(60_000);
    expect(countdowns(s)).toEqual(['Go']);
    to(s, 71_000, 'COUNTDOWN', 'SOURCE_LOST'); // a restored source restarts the countdown: a fresh Go
    to(s, 72_000, 'SOURCE_LOST', 'COUNTDOWN');
    vi.advanceTimersByTime(2000);
    expect(countdowns(s)).toEqual(['Go', 'Go']);
  });
  it('pause before a cue cancels it; resume reschedules from the remaining countdown; never twice', () => {
    const s = inCountdown();
    vi.advanceTimersByTime(500);
    to(s, T + 500, 'COUNTDOWN', 'PAUSED');
    vi.advanceTimersByTime(60_000);
    expect(countdowns(s)).toEqual([]);
    to(s, 10_000, 'PAUSED', 'COUNTDOWN'); // 2.5 s left: Go in 1.5 s
    vi.advanceTimersByTime(1499);
    expect(countdowns(s)).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(countdowns(s)).toEqual(['Go']);
    to(s, 11_700, 'COUNTDOWN', 'PAUSED');
    to(s, 20_000, 'PAUSED', 'COUNTDOWN');
    vi.advanceTimersByTime(60_000);
    expect(countdowns(s)).toEqual(['Go']);
  });
  describe('delivery edge cases', () => {
    /** Manual announcer: lines stay in flight (clip loading) until begin(); stopCountdown drops them. */
    function manualCountdown(countdownMs = 3000) {
      const s = setup({ manual: true });
      s.runner.configure(cfg(countdownMs));
      s.runner.pushFrame(frame(1000));
      s.runner.dispatcher.dispatch('start', 'keyboard');
      vi.advanceTimersByTime(LEAD_IN_MS);
      s.setNow(T);
      s.step([], { ...active, state: 'REST' });
      s.step([{ kind: 'stateChanged', atMs: T, from: 'REST', to: 'COUNTDOWN' } as SessionEvent], { ...active, state: 'COUNTDOWN' });
      s.begin();
      s.said.length = 0;
      return s;
    }
    it('a pause while Go is still loading drops it; the resume plays it (never lost)', () => {
      const s = manualCountdown();
      vi.advanceTimersByTime(2000);
      expect(countdowns(s)).toEqual(['Go']); // Go requested, clip still loading
      to(s, T + 2000, 'COUNTDOWN', 'PAUSED'); // stopCountdown drops the undelivered Go
      expect(countdowns(s)).toEqual([]);
      to(s, 10_000, 'PAUSED', 'COUNTDOWN'); // 1 s of countdown left: Go is due now
      vi.advanceTimersByTime(0);
      expect(countdowns(s)).toEqual(['Go']);
      s.begin();
      to(s, 10_500, 'COUNTDOWN', 'PAUSED');
      to(s, 20_000, 'PAUSED', 'COUNTDOWN');
      vi.advanceTimersByTime(60_000);
      expect(countdowns(s)).toEqual(['Go']); // delivered once: never repeated
    });
    it('a pause after Go started playing does not repeat it on resume', () => {
      const s = manualCountdown();
      vi.advanceTimersByTime(2000);
      s.begin(); // Go started
      to(s, T + 2000, 'COUNTDOWN', 'PAUSED');
      to(s, 10_000, 'PAUSED', 'COUNTDOWN');
      vi.advanceTimersByTime(60_000);
      expect(countdowns(s)).toEqual(['Go']);
    });
    it('COUNTDOWN reported after the Go deadline: Go at once', () => {
      const t = setup();
      t.runner.configure(cfg(3000));
      t.runner.pushFrame(frame(1000));
      t.runner.dispatcher.dispatch('start', 'keyboard');
      vi.advanceTimersByTime(LEAD_IN_MS);
      t.said.length = 0;
      t.setNow(T + 2500); // the transition arrives 2.5 s late: Go (+2 s) is past
      t.step([{ kind: 'stateChanged', atMs: T, from: 'REST', to: 'COUNTDOWN' } as SessionEvent], { ...active, state: 'COUNTDOWN' });
      vi.advanceTimersByTime(60_000);
      expect(countdowns(t)).toEqual(['Go']);
    });
    it('COUNTDOWN reported late but before Go: nothing until Go, at its time', () => {
      for (const lateBy of [1500, 1900]) {
        const t = setup();
        t.runner.configure(cfg(3000));
        t.runner.pushFrame(frame(1000));
        t.runner.dispatcher.dispatch('start', 'keyboard');
        vi.advanceTimersByTime(LEAD_IN_MS);
        t.said.length = 0;
        t.setNow(T + lateBy);
        t.step([{ kind: 'stateChanged', atMs: T, from: 'REST', to: 'COUNTDOWN' } as SessionEvent], { ...active, state: 'COUNTDOWN' });
        vi.advanceTimersByTime(2000 - lateBy - 1);
        expect(countdowns(t), String(lateBy)).toEqual([]);
        vi.advanceTimersByTime(60_000);
        expect(countdowns(t), String(lateBy)).toEqual(['Go']);
      }
    });
    it('COUNTDOWN and ACTIVE in one batch: Go still plays once, at lights out', () => {
      for (const cd of [1000, 3000]) {
        const t = setup();
        t.runner.configure(cfg(cd));
        t.runner.pushFrame(frame(1000));
        t.runner.dispatcher.dispatch('start', 'keyboard');
        vi.advanceTimersByTime(LEAD_IN_MS);
        t.said.length = 0;
        t.setNow(T + cd);
        t.step([
          { kind: 'stateChanged', atMs: T, from: 'REST', to: 'COUNTDOWN' }, { kind: 'stateChanged', atMs: T + cd, from: 'COUNTDOWN', to: 'ACTIVE' }, { kind: 'roundStarted', atMs: T + cd, round: 2 },
        ] as SessionEvent[], active);
        vi.advanceTimersByTime(60_000);
        expect(countdowns(t), String(cd)).toEqual(['Go']);
      }
    });
    it('a Go fallback is dropped when stale (over 250 ms after lights out)', () => {
      const t = setup();
      t.runner.configure(cfg(1000));
      t.runner.pushFrame(frame(1000));
      t.runner.dispatcher.dispatch('start', 'keyboard');
      vi.advanceTimersByTime(LEAD_IN_MS);
      t.said.length = 0;
      t.setNow(T + 1300);
      t.step([
        { kind: 'stateChanged', atMs: T, from: 'REST', to: 'COUNTDOWN' }, { kind: 'stateChanged', atMs: T + 1000, from: 'COUNTDOWN', to: 'ACTIVE' }, { kind: 'roundStarted', atMs: T + 1000, round: 2 },
      ] as SessionEvent[], active);
      vi.advanceTimersByTime(60_000);
      expect(countdowns(t)).toEqual([]);
    });
  });
  it('stop, source loss and skip before Go cancel it', () => {
    for (const state of ['ABORTED', 'SOURCE_LOST', 'REST'] as const) {
      const s = inCountdown();
      to(s, T + 500, 'COUNTDOWN', state);
      vi.advanceTimersByTime(2500); // past the Go point, before a REST Get ready
      expect(countdowns(s).filter((t) => t === 'Go'), state).toEqual([]);
    }
  });
  it('out of view during the countdown: the pause cancels Go', () => {
    const s = inCountdown();
    expect(s.runner.pauseOutOfView()).toBe(true);
    to(s, T + 200, 'COUNTDOWN', 'PAUSED');
    vi.advanceTimersByTime(60_000);
    expect(countdowns(s)).toEqual([]);
  });
  it('source restored mid-round: the fresh countdown gets its own Go (+2 s)', () => {
    const s = inCountdown(undefined, 'SOURCE_LOST');
    expect(timeline(s, 3000)).toEqual([[2000, 'Go']]);
  });
});

describe('sessionRunner pause when the chart leaves the view', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const cfg = { name: 'Brake hold', audioMode: 'dual' as const, config: { drill: { schemaVersion: 1, type: 'hold', timing: 'timed', controls: ['brake'], phases: [], rounds: 2, restMs: 5000 } } } as never;
  for (const state of ['COUNTDOWN', 'ACTIVE', 'REST'] as const) {
    it(`${state}: stops the sound at once, cuts non-critical speech, pauses through the core and says Paused once`, () => {
      const s = setup();
      s.runner.configure(cfg);
      s.runner.pushFrame(frame(1000));
      s.step([], { ...active, state });
      expect(s.runner.pauseOutOfView()).toBe(true);
      expect(s.stopped()).toBe(1);
      expect(s.normalStops()).toBe(1);
      expect(s.commands).toEqual(['pause']);
      expect(s.runner.pausedOutOfView).toBe(true);
      s.step([{ kind: 'stateChanged', atMs: 1001, from: state, to: 'PAUSED' }], { ...active, state: 'PAUSED' });
      expect(s.texts()).toEqual(['Paused.']);
      expect(s.said[0]!.opt).toMatchObject({ category: 'alerts' }); // the user may not be looking: never toggled off
      // No auto-resume; the normal resume clears the reason.
      vi.advanceTimersByTime(60_000);
      expect(s.commands).toEqual(['pause']);
      s.step([{ kind: 'stateChanged', atMs: 70_000, from: 'PAUSED', to: state }], { ...active, state });
      expect(s.runner.pausedOutOfView).toBe(false);
    });
  }
  it('IDLE, COMPLETE, ABORTED and PAUSED: nothing happens', () => {
    for (const state of ['IDLE', 'COMPLETE', 'ABORTED', 'PAUSED'] as const) {
      const s = setup();
      s.runner.pushFrame(frame(1000));
      s.step([], { ...active, state });
      expect(s.runner.pauseOutOfView(), state).toBe(false);
      expect([s.commands, s.said, s.stopped()], state).toEqual([[], [], 0]);
    }
  });
  it('is never swallowed by the command debounce: pause, resume, then hidden within 300 ms still pauses and silences', () => {
    const s = setup();
    s.runner.configure(cfg);
    s.runner.pushFrame(frame(1000));
    s.step([], { ...active, state: 'ACTIVE' });
    s.runner.dispatcher.dispatch('pause', 'keyboard');
    s.step([{ kind: 'stateChanged', atMs: 1000, from: 'ACTIVE', to: 'PAUSED' }], { ...active, state: 'PAUSED' });
    s.setNow(1100);
    s.runner.dispatcher.dispatch('resume', 'keyboard');
    s.step([{ kind: 'stateChanged', atMs: 1100, from: 'PAUSED', to: 'ACTIVE' }], { ...active, state: 'ACTIVE' });
    s.setNow(1200); // 200 ms after the user's pause: inside the debounce window
    expect(s.runner.pauseOutOfView()).toBe(true);
    expect(s.commands).toEqual(['pause', 'resume', 'pause']);
    expect(s.stopped()).toBe(1);
    expect(s.runner.pausedOutOfView).toBe(true);
  });

  it('input lost in the round-1 lead-in, then hidden, then restored: the core waits for an explicit resume', () => {
    const s = setup();
    s.runner.configure(cfg);
    s.runner.pushFrame(frame(1000));
    s.runner.dispatcher.dispatch('start', 'keyboard');
    s.setNow(1501); // the source goes silent: lead-in held by the loss
    s.step([], { state: 'PREPARE' });
    expect(s.runner.leadIn).toBe('held');
    expect(s.runner.pauseOutOfView()).toBe(true); // Train hidden
    expect(s.runner.pausedOutOfView).toBe(true);
    for (let i = 0; i < 5; i++) s.runner.pushFrame(frame(1501 + i)); // input back while hidden
    s.step([], { state: 'PREPARE' });
    vi.advanceTimersByTime(60_000);
    expect(s.commands).toEqual([]);
    expect(s.texts()).not.toContain('Get ready');
    s.setNow(1500);
    s.runner.pushFrame(frame(1500));
    s.runner.dispatcher.dispatch('resume', 'keyboard'); // Space after returning
    vi.advanceTimersByTime(LEAD_IN_MS);
    expect(s.commands).toEqual(['start']);
  });

  it('input lost (SOURCE_LOST), Train hidden, input restored: no restart until Resume, then the normal restored countdown', () => {
    const s = setup();
    s.runner.configure(cfg);
    s.runner.pushFrame(frame(1000));
    s.step([{ kind: 'stateChanged', atMs: 1000, from: 'ACTIVE', to: 'SOURCE_LOST' }], { ...active, state: 'SOURCE_LOST' });
    expect(s.runner.pauseOutOfView()).toBe(true); // Train hidden
    expect(s.stopped()).toBe(1);
    expect(s.runner.pausedOutOfView).toBe(true);
    expect(s.texts().filter((t) => t === 'Paused.')).toHaveLength(1);
    expect(isPaused(s.runner.getSnapshot())).toBe(true); // every control shows Resume
    expect(s.runner.allowed('resume')).toBe(true);
    for (let i = 1; i <= 5; i++) { s.runner.pushFrame(frame(1000 + i)); s.step([], { ...active, state: 'SOURCE_LOST' }); } // input back while hidden
    expect(s.commands).not.toContain('sourceRestored');
    s.setNow(1500);
    s.runner.pushFrame(frame(1500));
    s.runner.dispatcher.dispatch('resume', 'keyboard'); // back on Train, Space
    expect(s.commands.filter((c) => c === 'sourceRestored')).toHaveLength(1);
    expect(s.runner.pausedOutOfView).toBe(false);
    expect(isPaused(s.runner.getSnapshot())).toBe(false);
  });

  it('Resume while input is still lost clears the hold; the core restores by itself once input returns', () => {
    const s = setup();
    s.runner.configure(cfg);
    s.runner.pushFrame(frame(1000));
    s.step([{ kind: 'stateChanged', atMs: 1000, from: 'ACTIVE', to: 'SOURCE_LOST' }], { ...active, state: 'SOURCE_LOST' });
    s.runner.pauseOutOfView();
    s.setNow(2000); // input still gone
    s.runner.dispatcher.dispatch('resume', 'keyboard');
    expect(s.commands).not.toContain('sourceRestored');
    expect(isPaused(s.runner.getSnapshot())).toBe(false);
    for (let i = 1; i <= 3; i++) s.runner.pushFrame(frame(2000 + i));
    s.setNow(2003);
    s.step([], { ...active, state: 'SOURCE_LOST' });
    expect(s.commands).toContain('sourceRestored');
  });

  it('paused out of view, then the input drops (PAUSED -> SOURCE_LOST): still held until Resume', () => {
    const s = setup();
    s.runner.configure(cfg);
    s.runner.pushFrame(frame(1000));
    s.step([], { ...active, state: 'ACTIVE' });
    s.runner.pauseOutOfView();
    s.step([{ kind: 'stateChanged', atMs: 1000, from: 'ACTIVE', to: 'PAUSED' }], { ...active, state: 'PAUSED' });
    s.step([{ kind: 'stateChanged', atMs: 1100, from: 'PAUSED', to: 'SOURCE_LOST' }], { ...active, state: 'SOURCE_LOST' });
    for (let i = 1; i <= 5; i++) { s.runner.pushFrame(frame(1100 + i)); s.step([], { ...active, state: 'SOURCE_LOST' }); }
    expect(s.commands).not.toContain('sourceRestored');
    expect(s.runner.pausedOutOfView).toBe(true);
    expect(isPaused(s.runner.getSnapshot())).toBe(true);
  });

  it('the runner snapshot marks a held round-1 lead-in as paused (controls show Resume)', () => {
    const s = setup();
    s.runner.configure(cfg);
    s.runner.pushFrame(frame(1000));
    s.runner.dispatcher.dispatch('start', 'keyboard');
    expect(isPaused(s.runner.getSnapshot())).toBe(false);
    s.runner.dispatcher.dispatch('pause', 'keyboard');
    expect(s.runner.getSnapshot().state).toBe('PREPARE');
    expect(isPaused(s.runner.getSnapshot())).toBe(true);
    expect(isPaused({ ...base, state: 'PAUSED' })).toBe(true);
  });

  it('during the round-1 lead-in: cancels it (no Get ready, no start) and holds it', () => {
    const s = setup();
    s.runner.configure(cfg);
    s.runner.pushFrame(frame(1000));
    s.runner.dispatcher.dispatch('start', 'keyboard');
    expect(s.runner.pauseOutOfView()).toBe(true);
    vi.advanceTimersByTime(60_000);
    expect(s.commands).toEqual([]);
    expect(s.texts()).not.toContain('Get ready');
    expect(s.runner.leadIn).toBe('held');
    expect(s.runner.pausedOutOfView).toBe(true);
    expect(s.texts().filter((t) => t === 'Paused.')).toHaveLength(1);
    s.runner.dispatcher.dispatch('resume', 'keyboard'); // Space: the normal resume path runs a fresh lead-in
    expect(s.runner.pausedOutOfView).toBe(false);
    vi.advanceTimersByTime(LEAD_IN_MS);
    expect(s.commands).toEqual(['start']);
  });
});

describe('sessionRunner session brief (R-007, R-014)', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const phases = [{ durationMs: 6000, targets: { brake: { from: 0.4, to: 0.4 } } }];
  const BRIEF = 'Hold the brake at 40 percent.';
  function started(o: Parameters<typeof setup>[0] = {}, drill: object = { phases }) {
    const s = setup(o);
    s.runner.configure({ name: '40% brake hold', audioMode: 'dual', config: { drill: { schemaVersion: 1, type: 'hold', timing: 'timed', controls: ['brake'], rounds: 3, restMs: 5000, ...drill } } } as never);
    s.runner.pushFrame(frame(1000));
    s.runner.dispatcher.dispatch('start', 'keyboard');
    return s;
  }
  const finish = (s: ReturnType<typeof setup>) => s.endCbs.forEach((f) => f()); // the announcer went quiet
  const lead = (s: ReturnType<typeof setup>) => s.said.filter((x) => x.opt?.category === 'countdown' || x.opt?.category === 'brief').map((x) => x.text);

  it('a guided session opens with the brief in place of the facts line; Get ready waits for the brief to end, then a gap, then the core start', () => {
    const s = started();
    expect(s.texts()).toEqual([BRIEF]);
    expect(s.said[0]!.opt).toMatchObject({ category: 'brief' });
    expect(s.runner.leadIn).toBe('getReady');
    vi.advanceTimersByTime(8000); // a long brief: nothing moves while it plays
    expect(lead(s)).toEqual([BRIEF]);
    expect(s.commands).toEqual([]);
    finish(s);
    vi.advanceTimersByTime(BRIEF_GAP_MS - 1);
    expect(lead(s)).toEqual([BRIEF]);
    vi.advanceTimersByTime(1);
    expect(lead(s)).toEqual([BRIEF, 'Get ready']);
    expect(BRIEF_GAP_MS).toBeGreaterThanOrEqual(400);
    expect(BRIEF_GAP_MS).toBeLessThanOrEqual(600);
    vi.advanceTimersByTime(GET_READY_MS + LEAD_BEAT_MS - 1);
    expect(s.commands).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(s.commands).toEqual(['start']);
  });

  it('a brief that never reports its end cannot hold the session: the lead-in goes on after BRIEF_MAX_MS', () => {
    const s = started();
    vi.advanceTimersByTime(BRIEF_MAX_MS + BRIEF_GAP_MS + GET_READY_MS + LEAD_BEAT_MS);
    expect(lead(s)).toEqual([BRIEF, 'Get ready']);
    expect(s.commands).toEqual(['start']);
  });

  it('the wait is capped at the longest preset brief clip plus 1.5 s', () => {
    const longest = Math.max(...manifest.clips.filter((c) => BRIEF_LINES.includes(c.text)).map((c) => c.durationMs));
    expect(BRIEF_MAX_MS).toBeGreaterThanOrEqual(longest + 1000);
    expect(BRIEF_MAX_MS).toBeLessThanOrEqual(longest + 2000);
  });

  // With the real announcer: only speech that is really sounding holds the lead-in, and never past its own bound.
  function real(synth: object | null) {
    const announcer = createAnnouncer({ synth: synth as never, createUtterance: (text) => ({ text, rate: 1, voice: null, onstart: null, onend: null, onerror: null }) });
    const commands: string[] = [];
    let snap: Snapshot = base;
    const bridge: RunnerBridge = {
      pushFrame: () => {}, getSnapshot: () => snap, subscribe: () => () => {},
      command: (c) => (commands.push(c), { apiVersion: 1, events: [] }),
      start: () => ((snap = { ...snap, state: 'PREPARE' }), { apiVersion: 1, events: [] }),
    };
    const sonify = { update: () => {}, alert: () => {}, duck: () => {}, silence: () => {} };
    const runner = createSessionRunner({ bridge, sonify, announcer, now: () => 1000, seed: 1 });
    runner.configure({ name: '40% brake hold', audioMode: 'dual', config: { drill: { schemaVersion: 1, type: 'hold', timing: 'timed', controls: ['brake'], rounds: 3, phases } } } as never);
    runner.pushFrame(frame(1000));
    runner.dispatcher.dispatch('start', 'keyboard');
    return commands;
  }
  it('real announcer, no speech output at all (no synth, no clip): the lead-in runs on time', () => {
    const commands = real(null);
    vi.advanceTimersByTime(LEAD_IN_MS);
    expect(commands).toEqual(['start']);
  });
  it('real announcer, a synth line that never reports its end: the lead-in goes on at its watchdog estimate, not a flat cap', () => {
    const spoken: string[] = [];
    const commands = real({ speaking: false, speak: (u: { text: string }) => void spoken.push(u.text), cancel: () => {}, getVoices: () => [{ name: 'L', lang: 'en-GB', localService: true }] });
    expect(spoken).toEqual([BRIEF]);
    const estimate = 400 + 90 * BRIEF.length; // the announcer's watchdog at rate 1
    expect(estimate).toBeLessThan(BRIEF_MAX_MS);
    vi.advanceTimersByTime(estimate + BRIEF_GAP_MS + GET_READY_MS + LEAD_BEAT_MS);
    expect(commands).toEqual(['start']);
  });

  it('Session brief off (or sound off, or nothing to describe): the usual lead-in, no brief', () => {
    for (const s of [started({ off: ['brief'] }), started({}, { phases: [] })]) {
      expect(s.texts()[0]).toBe('40% brake hold. 3 rounds. 5 seconds rest.'); // the facts line, as before
      vi.advanceTimersByTime(LEAD_IN_MS);
      expect(lead(s)).toEqual(['Get ready']);
      expect(s.commands).toEqual(['start']);
    }
  });

  it('screen reader mode (the line went to the live region, nothing sounds): the usual lead-in', () => {
    const s = setup();
    s.startCbs.length = 0; // the announcer never starts speaking
    s.runner.configure({ name: 'x', audioMode: 'dual', config: { drill: { schemaVersion: 1, type: 'hold', timing: 'timed', controls: ['brake'], rounds: 3, phases } } } as never);
    s.runner.pushFrame(frame(1000));
    s.runner.dispatcher.dispatch('start', 'keyboard');
    vi.advanceTimersByTime(LEAD_IN_MS);
    expect(lead(s)).toEqual([BRIEF, 'Get ready']);
    expect(s.commands).toEqual(['start']);
  });

  it('pause, stop, source loss or leaving the view during the brief cancel it cleanly; Resume runs the lead-in without repeating it', () => {
    const p = started();
    const stops = p.countdownStops();
    p.runner.dispatcher.dispatch('pause', 'keyboard');
    expect(p.countdownStops()).toBeGreaterThan(stops); // the playing brief is dropped with the countdown lines
    expect(p.runner.leadIn).toBe('held');
    finish(p);
    vi.advanceTimersByTime(60_000);
    expect(lead(p)).toEqual([BRIEF]);
    expect(p.commands).toEqual([]);
    p.setNow(1500);
    p.runner.dispatcher.dispatch('resume', 'keyboard');
    vi.advanceTimersByTime(LEAD_IN_MS);
    expect(lead(p)).toEqual([BRIEF, 'Get ready']);
    expect(p.commands).toEqual(['start']);

    const st = started();
    st.runner.dispatcher.dispatch('stop', 'keyboard');
    st.step([{ kind: 'stateChanged', atMs: 2, from: 'PREPARE', to: 'ABORTED' }], { state: 'ABORTED' });
    finish(st);
    vi.advanceTimersByTime(60_000);
    expect([lead(st), st.commands]).toEqual([[BRIEF], ['stop']]);

    const l = started();
    l.setNow(1501); // the source goes silent
    l.step([], { state: 'PREPARE' });
    finish(l);
    vi.advanceTimersByTime(60_000);
    expect([lead(l), l.commands, l.runner.leadIn]).toEqual([[BRIEF], [], 'held']);

    const v = started();
    expect(v.runner.pauseOutOfView()).toBe(true);
    finish(v);
    vi.advanceTimersByTime(60_000);
    expect([lead(v), v.commands, v.runner.leadIn]).toEqual([[BRIEF], [], 'held']);
  });

  it('later rounds never repeat the brief', () => {
    const s = started();
    finish(s);
    vi.advanceTimersByTime(BRIEF_GAP_MS + GET_READY_MS + LEAD_BEAT_MS);
    s.setNow(10_000);
    s.step([{ kind: 'roundEnded', atMs: 10_000, round: 1, outcome: 'completedTimed' }, { kind: 'stateChanged', atMs: 10_000, from: 'ACTIVE', to: 'REST' }], { ...active, state: 'REST', round: 2, rounds: 3 });
    vi.advanceTimersByTime(60_000);
    expect(s.texts().filter((t) => t === BRIEF)).toHaveLength(1);
  });

  it('Repeat brief: only while paused or between rounds, and only for a guided drill', () => {
    const s = started();
    expect(s.runner.canRepeatBrief()).toBe(false); // the lead-in is running
    s.runner.dispatcher.dispatch('pause', 'keyboard');
    expect(s.runner.canRepeatBrief()).toBe(true); // held lead-in
    expect(s.runner.repeatBrief()).toBe(true);
    expect(s.said.at(-1)).toMatchObject({ text: BRIEF, opt: { category: 'brief' } });
    s.setNow(1500);
    s.runner.dispatcher.dispatch('resume', 'keyboard');
    vi.advanceTimersByTime(LEAD_IN_MS);
    s.step([], { ...active, state: 'ACTIVE' });
    expect(s.runner.canRepeatBrief()).toBe(false);
    expect(s.runner.repeatBrief()).toBe(false);
    s.step([], { ...active, state: 'REST' });
    expect(s.runner.canRepeatBrief()).toBe(true);
    s.step([], { ...active, state: 'PAUSED' });
    expect(s.runner.canRepeatBrief()).toBe(true);
    const n = s.texts().filter((t) => t === BRIEF).length;
    s.runner.repeatBrief();
    expect(s.texts().filter((t) => t === BRIEF)).toHaveLength(n + 1);

    const lost = started(); // a round-1 lead-in held by input loss is not a pause
    lost.setNow(1501);
    lost.step([], { state: 'PREPARE' });
    expect(lost.runner.leadIn).toBe('held');
    expect(lost.runner.canRepeatBrief()).toBe(false);

    const free = setup();
    free.runner.configure({ name: 'Free', audioMode: 'dual', config: { controls: ['brake'] } } as never);
    free.step([], { ...active, state: 'PAUSED', mode: 'freeform' });
    expect(free.runner.canRepeatBrief()).toBe(false);
  });
});
