// Phase 3 glue: input frames -> Go session (via sessionBridge) -> audio, speech and commands.
// No session state lives here: every decision reads the bridge snapshot (the Go core is the
// source of truth). The only local memory is the latest frame, a "loss already reported" flag
// and an outcome tally used for the spoken session summary.
import { MAX_FRAME_GAP_MS, type Axis, type InputFrame } from '../../input/types';
import type { SessionBridge, SessionConfig, SessionEvent, SessionResults, SessionState, Snapshot, Command as CoreCommand, Outcome } from '../../wasm/sessionBridge';
import { summaryText } from '../results/summaryText';
import type { AudioAlert, AudioScene } from '../../audio/sonify/types';
import { type Announcer } from '../../audio/speech/announcer';
import * as say from '../../audio/speech/phrases';
import { createPicker, engineerRound, engineerSession, plainCue, type BankKey, type VoiceStyle } from '../../audio/speech/bank';
import { roundCue, roundStats, sessionTakeaway } from '../../audio/speech/coach';
import { createDispatcher, type Command } from '../../controls/dispatcher';
import { commandFailed } from '../../app/recovery';
import { brief } from '../train/instruction';

/** results is optional: without it spoken feedback falls back to the short outcome cues. */
export type RunnerBridge = Pick<SessionBridge, 'pushFrame' | 'command' | 'start' | 'getSnapshot' | 'subscribe'> & { results?: () => SessionResults };
export type RunnerSonify = { update(s: AudioScene): void; alert(a: AudioAlert): void; duck(on: boolean): void; silence(): void; stop?(): void };
/** style absent = Engineer (the default voice style). */
export type RunnerAnnouncer = Pick<Announcer, 'say' | 'onStart' | 'onEnd'> & Partial<Pick<Announcer, 'stopNormal' | 'stopCountdown'>> & { readonly style?: VoiceStyle };
export type RunnerVoice = { suppress(): void; release(): void };
export type AudioChoice = 'dual' | 'deviation';
/** What the setup UI hands over. availableAxes is filled in at start from the live source. */
export type Setup = {
  name: string;
  config: SessionConfig extends infer C ? (C extends unknown ? Omit<C, 'availableAxes'> : never) : never;
  audioMode: AudioChoice;
  /** Spoken performance summaries (round + session) from the core metrics; default on. Announcer category toggles still apply. */
  spokenFeedback?: boolean;
};

export type RunnerOptions = {
  bridge: RunnerBridge;
  sonify: RunnerSonify;
  announcer: RunnerAnnouncer;
  voice?: RunnerVoice;
  now?: () => number;
  /** A source silent for longer than this is lost (matches App's display expiry). */
  staleMs?: number;
  /** Seed for the Engineer phrase rotation (fixed in tests; random per page otherwise). */
  seed?: number;
  /** Test/diagnostic tap: every alert and issued phrase. */
  trace?: (t: { alert: AudioAlert } | { say: string } | { event: SessionEvent }) => void;
};

/**
 * held: paused by the runner while the core is not PAUSED (a held round-1 lead-in, or a source restore held out of view).
 * retrying: the Retry round lead-in is playing; the core is still PAUSED (the attempt frozen) but the runner reports the
 * Get ready stage (state PREPARE) so the hero shows Get ready with Pause and Stop, like the round-1 lead-in.
 */
export type RunnerSnapshot = Snapshot & { held?: boolean; retrying?: boolean };
/** Paused for the controls (they show Resume): the core is PAUSED, or the runner holds the session. */
export const isPaused = (s: RunnerSnapshot) => (s.state === 'PAUSED' && !s.retrying) || s.held === true;
const AXES: Axis[] = ['brake', 'steering', 'throttle'];
/**
 * Spoken countdown (owner request): a short pause, "Get ready", a beat, the core countdown (3, 2, 1
 * shown by the lights, never spoken; owner request: no "Set"), "Go!" with the "1" light (1 s before
 * the round starts at lights out; nothing is spoken at lights out unless there is no countdown).
 * Round 1: the core start is held back by LEAD_IN_MS (state PREPARE, the chip shows "Get ready").
 * Later rounds: Get ready is scheduled in REST to end LEAD_BEAT_MS before the countdown (no pause:
 * the rest is one). Go runs on the runner's own timer from the countdown start (any entry
 * into COUNTDOWN: lead-in, REST, restored source, resume), never from the core's countdown events.
 */
export const LEAD_PAUSE_MS = 375;
/** The slot for the "Get ready" clip (manifest.test.ts checks the clip fits). */
export const GET_READY_MS = 900;
export const LEAD_BEAT_MS = 500;
export const LEAD_IN_MS = LEAD_PAUSE_MS + GET_READY_MS + LEAD_BEAT_MS;
/**
 * Session brief (guided drills, owner request): the drill's brief opens the session in place of the
 * facts line (category 'brief'), and round 1's Get ready starts BRIEF_GAP_MS after the announcer goes
 * quiet; the core start moves back with it. Only speech that really sounds holds it: a withheld,
 * dropped or live-region line never does, and the announcer's own watchdogs end a clip at its length
 * and a synth line at its length estimate. BRIEF_MAX_MS (the longest preset brief clip, 12.0 s, plus
 * 1.5 s) caps the wait.
 */
export const BRIEF_GAP_MS = 500;
export const BRIEF_MAX_MS = 13_500;
/**
 * Retry round: "Retrying round N." gets this slot, then Get ready and the beat, then the core retry (a fresh
 * countdown for the same round, with its Go). The core stays PAUSED until then, so nothing is discarded if the
 * lead-in is cancelled (pause, stop, source loss).
 */
export const RETRY_LINE_MS = 1500;
/** "Go!" sounds this long before the round starts (the "1" light). */
export const GO_BEFORE_START_MS = 1000;
/** A Go that missed its timer (COUNTDOWN and ACTIVE reported in one batch) still plays if lights out was at most this long ago; later it would be stale. */
export const GO_FALLBACK_MAX_LATE_MS = 250;
/** Core defaults when the session config leaves them out. */
const DEFAULT_REST_MS = 5000;
const DEFAULT_COUNTDOWN_MS = 3000;
/** Consecutive good frames needed before sourceRestored (debounces a flapping source). */
const RESTORE_FRAMES = 3;
const RUNNING: SessionState[] = ['COUNTDOWN', 'ACTIVE', 'REST', 'PAUSED'];
const SOUNDING: SessionState[] = ['COUNTDOWN', 'ACTIVE', 'REST'];
const CORE: Record<Command, CoreCommand> = { start: 'start', pause: 'pause', resume: 'resume', complete: 'completeRound', skip: 'skipRound', stop: 'stop', retry: 'retry' };
const ALLOWED: Record<Command, SessionState[]> = {
  start: ['IDLE', 'PREPARE', 'COMPLETE', 'ABORTED'],
  pause: ['COUNTDOWN', 'ACTIVE', 'REST'],
  resume: ['PAUSED'],
  complete: ['ACTIVE'], // the core still rejects it for timed rounds -> spoken feedback
  skip: ['COUNTDOWN', 'ACTIVE'],
  retry: ['COUNTDOWN', 'ACTIVE', 'PAUSED'], // not REST: no attempt to redo yet (the core also restarts from PAUSED-in-REST)
  stop: ['PREPARE', 'COUNTDOWN', 'ACTIVE', 'REST', 'PAUSED', 'SOURCE_LOST'],
};
const OUTCOME: Record<Outcome, 'complete' | 'skipped' | 'invalid' | null> = {
  completedTimed: 'complete', completedAuto: 'complete', completedManual: 'complete', skipped: 'skipped', invalidSourceLost: 'invalid', aborted: null, retried: null,
};

export function createSessionRunner(o: RunnerOptions) {
  const { bridge, sonify, announcer, voice } = o;
  const now = o.now ?? (() => performance.now());
  const staleMs = o.staleMs ?? MAX_FRAME_GAP_MS;
  let setup: Setup | null = null;
  let active: Setup | null = null; // the setup the current/last session was started with
  let latest: InputFrame | null = null;
  let lossSent = false;
  let goodStreak = 0;
  let sounding = true;
  let tally = { completed: 0, skipped: 0, invalid: 0 };
  const pick = createPicker(o.seed ?? Math.floor(Math.random() * 2 ** 32));
  const style = (): VoiceStyle => announcer.style ?? 'engineer';
  /** Engineer variant, or the Plain (today's) wording. */
  const line = (key: BankKey, plain: string, a: Parameters<typeof pick>[1] = {}) => (style() === 'plain' ? plain : pick(key, a));
  const lc = (t: string) => t[0]!.toLowerCase() + t.slice(1);

  const speak = (text: string, opt?: Parameters<RunnerAnnouncer['say']>[1]) => {
    const ok = announcer.say(text, opt);
    if (ok) o.trace?.({ say: text });
    return ok;
  };
  const alert = (a: AudioAlert) => {
    sonify.alert(a);
    o.trace?.({ alert: a });
  };

  // Lead-in: pending timers; 'getReady' while it runs (chip shows Get ready); 'held' = round-1
  // lead-in cancelled by pause or source loss (Start/Resume, or the restored source, runs it again).
  let timers: ReturnType<typeof setTimeout>[] = [];
  let leadIn: 'getReady' | 'held' | null = null;
  let firstLead = false; // the pending lead-in ends with the core start
  let retryLead = false; // the pending lead-in ends with the core retry (the core is PAUSED meanwhile)
  let retryPausing = false; // the core pause a retry from COUNTDOWN/ACTIVE issues first: no "Paused" line
  let retryIssued = false; // the core retry is running: its PAUSED -> COUNTDOWN is a fresh countdown, not a resume
  let heldBy: 'pause' | 'loss' | null = null;
  let restEnd = 0;
  let countdownEnd = 0;
  let goFired = false; // this countdown's Go was requested and not since dropped undelivered (reset only by a fresh countdown, never a resume)
  let goPending = false; // Go requested, not yet started by the announcer (clip loading); a cancel then un-fires it
  let pausedAt = 0;
  const later = (ms: number, fn: () => void) => void timers.push(setTimeout(fn, Math.max(0, ms)));
  let outOfView = false;
  let restoreHeld = false; // SOURCE_LOST while out of view: sourceRestored waits for an explicit Resume // the current pause came from the chart leaving the view (Train note)
  /** Out of view the user may not be looking: the pause is an alert (never toggled off), said once. */
  const sayPaused = () => speak(line('paused', say.paused()), { category: outOfView ? 'alerts' : 'instructions' });
  /** Drop countdown lines still loading; a Go among them never sounded, so the resume must play it. */
  const dropCountdownLines = () => {
    announcer.stopCountdown?.();
    if (goPending) { goPending = false; goFired = false; }
  };
  let briefWait = false; // round 1's lead-in waits for the brief to finish
  let talking = false; // the announcer is sounding a line (onStart .. onEnd)
  const clearTimers = () => { timers.forEach(clearTimeout); timers = []; };
  const cancelLead = () => { clearTimers(); briefWait = false; firstLead = false; retryLead = false; heldBy = null; leadIn = null; };
  const sayGetReady = () => { leadIn = 'getReady'; speak(say.getReady(), { category: 'countdown', interrupt: true }); };
  const speakGo = () => { goFired = true; goPending = true; speak(line('go', say.countdown(0)), { category: 'countdown', interrupt: true, tone: 'go' }); };
  /** The active guided drill's brief (null for freeform or nothing to describe). */
  const briefText = () => { const c = active?.config; return c && 'drill' in c ? brief(c.drill) : null; };
  /** Round 1: (the brief, then a gap, or a short pause,) Get ready, a beat, then the core start. withBrief: a fresh start (never a resume). */
  function leadInStart(withBrief = false) {
    cancelLead();
    outOfView = false;
    firstLead = true;
    leadIn = 'getReady';
    const b = withBrief ? briefText() : null;
    const briefed = b !== null && speak(b, { category: 'brief' });
    if (withBrief && !briefed) speakFacts(); // no brief (freeform, switched off): the facts line, as before
    // Only when it really sounds: sound off or screen reader mode (live region) never hold the lead-in.
    if (briefed && talking) {
      briefWait = true;
      later(BRIEF_MAX_MS, afterBrief);
      return;
    }
    leadInRun(LEAD_PAUSE_MS);
  }
  function afterBrief() {
    if (!briefWait) return;
    briefWait = false;
    clearTimers();
    leadInRun(BRIEF_GAP_MS);
  }
  /** The source went away in the round-1 lead-in: hold it, aloud. */
  function loseLead() {
    hold('loss');
    alert({ kind: 'source-lost', atMs: now() });
    speak(line('sourceLost', say.sourceLost()), { priority: 'critical' });
  }
  function leadInRun(pause: number) {
    later(pause, sayGetReady);
    later(pause + GET_READY_MS + LEAD_BEAT_MS, () => {
      if (latest && !complete(latest)) return loseLead(); // read as missing since the last step
      cancelLead();
      const r = bridge.command('start');
      if (r.error) { lastError = r.error; failures++; speak(commandFailed('start', r.error), { category: 'alerts' }); }
    });
  }
  /** Retry round: (pause the core,) say it, Get ready, a beat, then the core retry. Throws on a core error. */
  function retryNow() {
    const s = bridge.getSnapshot();
    if (s.state !== 'PAUSED') {
      retryPausing = true;
      try {
        const r = bridge.command('pause');
        if (r.error) throw new Error(r.error);
      } finally { retryPausing = false; }
      // R-005: the step this pause published may have reported a source loss. Never talk over it.
      if (bridge.getSnapshot().state !== 'PAUSED') return;
    }
    cancelLead();
    dropCountdownLines();
    retryLead = true;
    leadIn = 'getReady';
    speak(line('retrying', say.retrying(s.round), { n: s.round }), { category: 'countdown', interrupt: true });
    later(RETRY_LINE_MS, sayGetReady);
    later(RETRY_LINE_MS + GET_READY_MS + LEAD_BEAT_MS, () => {
      cancelLead();
      if (bridge.getSnapshot().state !== 'PAUSED') return; // lost, stopped or resumed meanwhile: nothing to retry
      retryIssued = true;
      try {
        const r = bridge.command('retry');
        if (r.error) { lastError = r.error; failures++; speak(commandFailed('retry', r.error), { category: 'alerts' }); }
      } finally { retryIssued = false; }
    });
  }
  /** Pause now: a round-1 lead-in is held (the core is still in PREPARE); a retry lead-in is cancelled (the core is already PAUSED); otherwise the core pauses. Throws on a core error. */
  function pauseNow() {
    if (retryLead) {
      cancelLead();
      dropCountdownLines();
      sayPaused();
      return;
    }
    if (firstLead) {
      hold('pause');
      sayPaused();
      return;
    }
    const r = bridge.command('pause');
    if (r.error) throw new Error(r.error);
  }
  function hold(by: 'pause' | 'loss') {
    cancelLead();
    dropCountdownLines(); // a Get ready still loading or playing is obsolete
    heldBy = by;
    leadIn = 'held';
  }
  /** REST: Get ready ends a beat before the countdown; with a short rest it starts at once (shorter beat) or, if it cannot end before 3, is left out. */
  function leadInRest(at: number) {
    const t = Math.max(at, restEnd - GET_READY_MS - LEAD_BEAT_MS);
    if (t + GET_READY_MS <= restEnd) later(t - now(), sayGetReady);
  }
  const restMs = () => {
    const c = active?.config;
    return (c && ('drill' in c ? c.drill.restMs : c.session?.restMs)) ?? DEFAULT_REST_MS;
  };
  const countdownMs = () => {
    const c = active?.config;
    return (c && ('drill' in c ? c.drill.countdownMs : c.session?.countdownMs)) ?? DEFAULT_COUNTDOWN_MS;
  };
  /**
   * COUNTDOWN entered at `at`: Go 1 s before the round starts (the "1" light), or at the start if the
   * countdown is shorter than 1 s. A resume reschedules it if it has not fired. A 0 s countdown has none (Go is on roundStarted).
   */
  function scheduleCues(at: number, resumed: boolean) {
    countdownEnd = resumed ? countdownEnd + at - pausedAt : at + countdownMs();
    if (!resumed) goFired = false; // a new round or a restored source's restart
    if (countdownMs() <= 0) return;
    if (!goFired) later(Math.max(at, countdownEnd - GO_BEFORE_START_MS) - now(), speakGo);
  }

  const offs: (() => unknown)[] = [
    announcer.onStart(() => { talking = true; goPending = false; sonify.duck(true); voice?.suppress(); }),
    announcer.onEnd(() => { talking = false; sonify.duck(false); voice?.release(); afterBrief(); }),
  ];

  const value = (f: InputFrame | null, a: Axis) => (f && f[a].available ? f[a].normalized : null);
  // A gap or stale frame is never sonified (the core invalidates an ACTIVE attempt on it).
  const usable = (f: InputFrame) => !f.quality.stale && !f.quality.gap;
  const recent = () => (latest && now() - latest.receivedMonoMs <= staleMs && !latest.quality.stale ? latest : null);
  const fresh = () => (recent() && usable(latest!) ? latest : null);
  const complete = (f: InputFrame | null) => !!f && (bridge.getSnapshot().controls ?? []).every((a) => value(f, a) !== null);

  function onEvent(e: SessionEvent, s: Snapshot) {
    o.trace?.({ event: e });
    switch (e.kind) {
      case 'overlapOnset': return alert({ kind: 'overlap', atMs: e.atMs }); // audio only, never spoken
      case 'fluctuation': return alert({ kind: 'fluctuation', atMs: e.atMs });
      case 'countdown': return; // the lights show 3, 2, 1; Go comes from the runner's own timer
      case 'roundStarted':
        alert({ kind: 'round-start', atMs: e.atMs });
        // With a countdown Go sounded with the "1" light. If it did not (COUNTDOWN and ACTIVE reported in one batch cancelled its
        // timer), play it now, but only while lights out is fresh: a stale Go must never sound well into the round.
        if (countdownMs() <= 0 || (!goFired && now() - e.atMs <= GO_FALLBACK_MAX_LATE_MS)) speakGo();
        return;
      case 'roundEnded': {
        const out = OUTCOME[e.outcome];
        if (!out) return;
        tally[out === 'complete' ? 'completed' : out]++;
        alert({ kind: 'round-end', atMs: e.atMs });
        const { text, tone } = roundLine(e.round, out, feedback());
        return speak(text, { category: 'roundSummary', tone, earcon: true });
      }
      case 'sessionComplete': {
        alert({ kind: 'session-complete', atMs: e.atMs });
        return speak(sessionLine(s.rounds, feedback()), { category: 'sessionSummary', earcon: true });
      }
      case 'stateChanged':
        cancelLead();
        // Only COUNTDOWN (from PREPARE/REST/SOURCE_LOST) and its Go into ACTIVE keep countdown speech.
        if (e.to !== 'COUNTDOWN' && !(e.from === 'COUNTDOWN' && e.to === 'ACTIVE')) dropCountdownLines();
        if (e.to === 'SOURCE_LOST' && outOfView) restoreHeld = true; // paused out of view, then the input dropped
        else if (e.to !== 'PAUSED') outOfView = false;
        if (e.to !== 'SOURCE_LOST') restoreHeld = false;
        if (e.to === 'PAUSED') pausedAt = e.atMs;
        if (e.to === 'COUNTDOWN') scheduleCues(e.atMs, e.from === 'PAUSED' && !retryIssued);
        if (e.to === 'REST') {
          restEnd = e.from === 'PAUSED' ? restEnd + e.atMs - pausedAt : e.atMs + restMs();
          leadInRest(e.atMs);
        }
        if (e.to === 'SOURCE_LOST') {
          goodStreak = 0; // only frames arriving after the loss may restore it
          alert({ kind: 'source-lost', atMs: e.atMs });
          speak(line('sourceLost', say.sourceLost()), { priority: 'critical' });
        } else if (e.from === 'SOURCE_LOST' && e.to !== 'ABORTED') speak(line('sourceRestored', say.sourceRestored()), { priority: 'critical' });
        else if (e.to === 'ABORTED') speak(line('stopped', say.stopped()), { priority: 'critical' });
        else if (e.to === 'PAUSED') { if (!retryPausing) sayPaused(); }
        else if (e.from === 'PAUSED' && !retryIssued) speak(line('resumed', say.resumed()), { category: 'instructions' });
        return;
      default: return; // primaryChanged: the planner follows snapshot.primary
    }
  }

  /** Round summary: Plain = today's wording (+ factual cue); Engineer = the cue first with its one number (screen has the rest). */
  function roundLine(n: number, out: 'complete' | 'skipped' | 'invalid', res: SessionResults | null) {
    const key = ({ complete: 'roundComplete', skipped: 'roundSkipped', invalid: 'roundInvalid' } as const)[out];
    const r = res?.rounds.filter((x) => x.round === n).at(-1);
    if (!res || !r) {
      const plain = res ? summaryText(res, n) : say.round({ n, outcome: out, reason: out === 'invalid' ? 'source lost' : undefined });
      return { text: line(key, plain, { n, attempt: 1 }) };
    }
    const cue = roundCue(res, n);
    if (style() === 'plain') return { text: [summaryText(res, n), cue && plainCue(cue)].filter(Boolean).join(' ') };
    const graded = engineerRound(pick, { n, attempt: r.attempt, cue, stats: roundStats(res, n) });
    return { text: graded ?? pick(key, { n, attempt: r.attempt }), tone: cue?.praise ? ('praise' as const) : undefined };
  }

  /** Session summary. Plain: today's facts + best round + most frequent cue. Engineer: closing line, best round, one takeaway. */
  function sessionLine(total: number, res: SessionResults | null): string {
    if (!res) return style() === 'plain' ? say.sessionComplete({ total, ...tally }) : `${pick('sessionDone', {})} ${say.sessionCounts({ total, ...tally })}`;
    if (style() === 'plain') {
      const { best, cue } = sessionTakeaway(res);
      return [summaryText(res), best !== undefined && `Best round: ${best}.`, cue && `Most frequent cue: ${lc(plainCue(cue))}`].filter(Boolean).join(' ');
    }
    const spread = res.consistency.filter((m) => m.id === 'consistency.accuracy.mae' && m.applicable && m.value != null).map((m) => m.value!);
    return engineerSession(pick, {
      ...sessionTakeaway(res),
      counts: tally.completed < total ? say.sessionCounts({ total, ...tally }) : undefined,
      spreadPp: spread.length ? Math.max(...spread) : undefined,
      suggestions: res.recommendations.length,
    });
  }

  /** Core results for spoken performance feedback, or null when it is off/unavailable. */
  function feedback(): SessionResults | null {
    if (setup?.spokenFeedback === false || !bridge.results) return null;
    try {
      const r = bridge.results();
      return r.error ? null : r;
    } catch {
      return null;
    }
  }

  function scene(s: Snapshot, f: InputFrame | null): AudioScene {
    const sel = s.controls ?? [];
    const actual = Object.fromEntries(AXES.map((a) => [a, sel.includes(a) ? value(f, a) : null])) as AudioScene['actual'];
    const base = { primary: s.primary ?? null, actual, nowMs: f?.receivedMonoMs ?? now() };
    if (s.mode !== 'guided') return { ...base, mode: 'freeform' };
    if (s.selfPaced) return { ...base, mode: 'guided-selfpaced', terminal: s.terminalTargets };
    return { ...base, mode: setup?.audioMode === 'deviation' ? 'guided-deviation' : 'guided-dual', desired: s.target?.values, tolerance: s.tolerance };
  }

  let lastStep: number | null = null;
  let excused = false; // this silence was already put down to a frozen page

  function onStep({ events, snapshot: s }: { events: SessionEvent[]; snapshot: Snapshot }) {
    for (const e of events) onEvent(e, s);
    const f = fresh();
    if (SOUNDING.includes(s.state)) {
      sounding = true;
      sonify.update(scene(s, f));
    } else if (sounding) {
      sounding = false;
      sonify.silence();
    }
    // Source safety (spec 4.4): the core invalidates an ACTIVE attempt on bad frames by itself;
    // here we also cover silence (no frames) and non-ACTIVE states, and report recovery.
    // A gap frame only means samples are missing (e.g. a late poll): the source is still there.
    const ok = complete(recent());
    // While the page itself was frozen nothing could be read, so that silence says nothing about the device:
    // the next step decides. Once only, so steps that are always slow (a hidden tab) still notice silence.
    const froze = lastStep !== null && now() - lastStep > staleMs / 2;
    lastStep = now();
    if (!ok && froze && !excused && complete(latest)) {
      excused = true;
      return;
    }
    if (s.state === 'PREPARE' && (firstLead || heldBy === 'loss')) {
      // Round-1 lead-in: the core is not running yet, so loss and recovery are handled here.
      if (!ok && firstLead) {
        loseLead();
      } else if (ok && heldBy === 'loss' && goodStreak >= RESTORE_FRAMES) {
        speak(line('sourceRestored', say.sourceRestored()), { priority: 'critical' });
        leadInStart();
      }
      return;
    }
    if (!ok && RUNNING.includes(s.state) && !lossSent) {
      lossSent = true;
      bridge.command('sourceLost');
    } else if (ok) {
      lossSent = false;
      if (s.state === 'SOURCE_LOST' && goodStreak >= RESTORE_FRAMES && !restoreHeld) bridge.command('sourceRestored');
    }
  }
  offs.push(bridge.subscribe(onStep));

  function prepare() {
    if (!setup) throw new Error('no session set up');
    const f = recent(); // a late-poll gap frame still carries the live axes
    if (!f) throw new Error('no live input source');
    const availableAxes = AXES.filter((a) => value(f, a) !== null);
    const r = bridge.start({ ...setup.config, availableAxes } as SessionConfig);
    if (r.error) throw new Error(r.error);
    active = setup;
    tally = { completed: 0, skipped: 0, invalid: 0 };
    lossSent = false;
  }
  /** The opening facts line ("Right then. 40% brake hold. 8 rounds. 5 seconds rest."), when there is no brief. */
  function speakFacts() {
    if (!active) return;
    const c = active.config;
    const rounds = 'drill' in c ? c.drill.rounds : c.session?.rounds;
    const restMs = 'drill' in c ? c.drill.restMs : c.session?.restMs;
    const facts = say.exercise({ name: active.name, rounds, restSec: restMs === undefined ? undefined : Math.round(restMs / 1000) });
    speak(line('sessionStart', facts, { facts }), { category: 'instructions' });
  }

  // Start needs a valid, settled setup (configure(null) while the drill is invalid or validation is pending).
  const allowed = (cmd: Command) => {
    // Round-1 lead-in: pause holds it; Start/Resume run it again (the core is still in PREPARE).
    if (firstLead || retryLead) return cmd === 'pause' || cmd === 'stop';
    if (heldBy && (cmd === 'resume' || cmd === 'start')) return setup !== null || cmd === 'resume';
    if (restoreHeld && cmd === 'resume') return true;
    return ALLOWED[cmd].includes(bridge.getSnapshot().state) && (cmd !== 'start' || setup !== null);
  };
  let lastError = '';
  let failures = 0; // real rejections (core or start errors), for the UI's "Last command failed"
  const dispatcher = createDispatcher({
    allowed,
    now,
    sink: (cmd) => {
      lastError = '';
      try {
        if (cmd === 'pause') return pauseNow();
        if (cmd === 'retry') return retryNow();
        if (cmd === 'resume' && restoreHeld) {
          // Back from out of view: the normal restored path (a fresh countdown) if the input is back; else the core restores by itself when it returns.
          restoreHeld = false;
          outOfView = false;
          if (complete(fresh()) && goodStreak >= RESTORE_FRAMES) bridge.command('sourceRestored');
          return;
        }
        if (cmd === 'start' || (cmd === 'resume' && heldBy)) {
          const fresh = bridge.getSnapshot().state !== 'PREPARE';
          if (fresh) prepare();
          leadInStart(fresh);
          return;
        }
        const r = bridge.command(CORE[cmd]);
        if (r.error) throw new Error(r.error);
      } catch (e) {
        lastError = e instanceof Error ? e.message : String(e);
        failures++;
        throw e;
      }
    },
    onReject: (cmd, _src, reason) => speak(reason === 'sink-error' ? commandFailed(cmd, lastError) : line('rejected', say.commandRejected(cmd), { cmd }), { category: 'alerts' }),
  });

  return {
    dispatcher,
    allowed,
    get lastError() { return lastError; },
    get failures() { return failures; },
    /** null = no valid setup right now (invalid or still validating): start is refused aloud. */
    configure(s: Setup | null) { setup = s; },
    /** The setup for the next start (null while invalid or validating). */
    get setup() { return setup; },
    /** The setup the current (or last) session started with; later edits never change it. */
    get active() { return active; },
    /** Every frame from the active source, unfiltered (unavailable/stale included). */
    pushFrame(f: InputFrame) {
      latest = f;
      goodStreak = usable(f) && complete(f) ? goodStreak + 1 : 0;
      if (complete(f)) excused = false; // the next silence is a new one
      bridge.pushFrame(f);
    },
    /** The core snapshot; held marks a runner hold (round-1 lead-in, or a restore held out of view): controls show Resume (isPaused). */
    getSnapshot: (): RunnerSnapshot => {
      const snap = bridge.getSnapshot();
      if (retryLead) return { ...snap, state: 'PREPARE', retrying: true };
      return leadIn === 'held' || (restoreHeld && snap.state === 'SOURCE_LOST') ? { ...snap, held: true } : snap;
    },
    /**
     * The Train chart left the view (scrolled away, another view, tab hidden) while a session runs:
     * the sound stops at once, non-critical speech is cut, and the session pauses through the normal
     * path (a round-1 lead-in is held). No auto-resume. False when there is nothing to pause.
     */
    pauseOutOfView() {
      const lossHeld = heldBy === 'loss'; // round-1 lead-in held by input loss: becomes a pause, so recovery waits for Resume
      const lost = bridge.getSnapshot().state === 'SOURCE_LOST'; // the core cannot pause here: hold its restore instead
      if (lost && restoreHeld) return false;
      if (!lossHeld && !lost && !allowed('pause')) return false;
      outOfView = true;
      sonify.stop?.();
      announcer.stopNormal?.();
      if (lost) {
        restoreHeld = true;
        sayPaused();
        return true;
      }
      if (lossHeld) {
        heldBy = 'pause';
        sayPaused();
        return true;
      }
      // Not through the dispatcher: its 300 ms duplicate guard must never swallow this pause.
      try {
        pauseNow();
        return true;
      } catch {
        outOfView = false;
        return false;
      }
    },
    /** Repeat brief (More menu): a guided session that is paused (a held lead-in too) or between rounds. */
    canRepeatBrief() {
      const s = bridge.getSnapshot();
      return briefText() !== null && !firstLead && !retryLead && (heldBy === 'pause' || s.state === 'PAUSED' || s.state === 'REST');
    },
    /** Speak the brief again (category 'brief'). False when not available now, or not spoken (switched off). */
    repeatBrief() { return this.canRepeatBrief() && speak(briefText()!, { category: 'brief' }); },
    /** The current pause came from the chart leaving the view (the Train view says so). */
    get pausedOutOfView() { return outOfView; },
    /** 'getReady' while the lead-in runs (the stage chip shows Get ready); 'held' = round-1 lead-in paused or lost. */
    get leadIn() { return leadIn; },
    dispose() { cancelLead(); offs.forEach((f) => f()); },
  };
}
export type SessionRunner = ReturnType<typeof createSessionRunner>;
