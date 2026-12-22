// Train view (Cockpit v3, DESIGN.md section 5): hero (stage chip, round, instruction, Next, commands, and
// the sound row with the one-line setup and its sheet), the chart as the working surface and the Inputs panel. Session
// state is read from the core snapshot (polled by App at 10 Hz); the trace is fed from the bridge's
// step cadence and App's single ingestion boundary, so it keeps recording while this view is hidden.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Axis, InputFrame } from '../../input/types';
import type { Command } from '../../controls/dispatcher';
import type { Action, Bindings } from '../../controls/bindings';
import type { SessionBridge, SessionResults } from '../../wasm/sessionBridge';
import { isPaused, type RunnerSnapshot, type SessionRunner, type Setup } from '../session/sessionRunner';
import { SessionPanel, type SessionPanelProps } from '../session/SessionPanel';
import { Button, Chev } from '../../ui/components';
import { toast } from '../../ui/toast';
import { Link } from '../../app/views';
import { audioHelp, startHelp } from '../../app/recovery';
import { StageChip } from './StageChip';
import { MoreMenu, type MenuItem } from './MoreMenu';
import { InputsPanel } from './InputsPanel';
import { DeviationHeader, TrainChart, type TargetCurve } from './TrainChart';
import { instruction, phaseAt, roundDurationMs, type ActiveConfig } from './instruction';
import { INITIAL_CLOCK, debriefMetrics, deviation, overlapOf, restLeft, restMsOf, stageClock, valuesTable, type StageClock, type Values } from './live';
import { createTrace, type Trace } from './trace';
import type { ToneStyle } from '../../audio/sonify/SonifyEngine';

const FAIL_NOTE_MS = 6000;
/** The chart counts as out of view below this visible fraction, held this long (scroll jitter never pauses). */
const IN_VIEW_RATIO = 0.25;
const OUT_DEBOUNCE_MS = 150;

/**
 * True while the chart is on screen: this view shown, the tab visible and at least a quarter of the
 * chart in the viewport (an out reading must last OUT_DEBOUNCE_MS). A sheet over Train leaves the
 * chart intersecting, so it never counts as out.
 */
function useChartShown(el: HTMLElement | null, visible: boolean) {
  const [inView, setInView] = useState(true);
  const [tab, setTab] = useState(() => document.visibilityState !== 'hidden');
  useEffect(() => {
    if (!el || typeof IntersectionObserver === 'undefined') return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const io = new IntersectionObserver((es) => {
      const e = es.at(-1);
      if (!e) return;
      clearTimeout(t);
      if (e.isIntersecting && e.intersectionRatio >= IN_VIEW_RATIO) setInView(true);
      else t = setTimeout(() => setInView(false), OUT_DEBOUNCE_MS);
    }, { threshold: [0, IN_VIEW_RATIO, 1] });
    io.observe(el);
    return () => { clearTimeout(t); io.disconnect(); };
  }, [el]);
  useEffect(() => {
    const on = () => setTab(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, []);
  return visible && tab && inView;
}
const SLOW_MS = 2000; // live summary and values table: at most every 2 s
const IDLE_STATES = ['IDLE', 'COMPLETE', 'ABORTED'];
const NAME: Record<Axis, string> = { brake: 'Brake', steering: 'Steering', throttle: 'Throttle' };
const KEY_LABEL: Record<string, string> = { Space: 'Space', Escape: 'Esc', Enter: 'Enter' };
const keyLabel = (code: string) => KEY_LABEL[code] ?? code.replace(/^(Key|Digit|Numpad)/, '');
const KEY_ARIA: Record<string, string> = { Escape: 'Escape' };
const pctText = (a: Axis, v: number | null) => (v === null ? 'n/a' : `${a === 'steering' && v > 0 ? '+' : ''}${Math.round(v * 100)}%`);

type RunnerLike = Pick<SessionRunner, 'getSnapshot' | 'allowed' | 'dispatcher' | 'lastError'> & Partial<Pick<SessionRunner, 'setup' | 'active' | 'failures' | 'leadIn' | 'pauseOutOfView' | 'pausedOutOfView' | 'canRepeatBrief' | 'repeatBrief'>>;
type MenuRunner = Pick<RunnerLike, 'allowed' | 'canRepeatBrief' | 'repeatBrief'>;

/** Key chip and aria-keyshortcuts for a command, from the live bindings (keys can be relearned). */
export function keysFor(bindings: Pick<Bindings, 'list'> | null) {
  const list = bindings?.list().keys ?? [];
  const find = (...as: Action[]) => list.find((k) => as.includes(k.action))?.code;
  const of = (...as: Action[]) => { const c = find(...as); return c ? { kbd: keyLabel(c), aria: KEY_ARIA[c] ?? keyLabel(c) } : { kbd: undefined, aria: undefined }; };
  return { start: of('start'), pause: of('togglePause', 'pause'), resume: of('togglePause', 'resume'), complete: of('complete'), skip: of('skip'), retry: of('retry'), stop: of('stop') };
}

/** The More menu items (also used by the phone command bar). */
export function moreItems(runner: MenuRunner | null, keys: ReturnType<typeof keysFor>): MenuItem[] {
  const ok = (c: Command) => runner?.allowed(c) ?? false;
  return [
    { id: 'start', label: 'Start', kbd: keys.start.kbd, disabled: !ok('start') },
    { id: 'resume', label: 'Resume', kbd: keys.resume.kbd, disabled: !ok('resume') },
    { id: 'complete', label: 'Complete round', kbd: keys.complete.kbd, disabled: !ok('complete') },
    { id: 'skip', label: 'Skip round', kbd: keys.skip.kbd, disabled: !ok('skip') },
    { id: 'retry', label: 'Retry round', kbd: keys.retry.kbd, disabled: !ok('retry') },
    { id: 'brief', label: 'Repeat brief', disabled: !(runner?.canRepeatBrief?.() ?? false) },
  ];
}
/** A More menu choice: Repeat brief is spoken by the runner; everything else is a command. */
const choose = (runner: MenuRunner | null, dispatch: (c: Command) => unknown) => (id: string) => (id === 'brief' ? runner?.repeatBrief?.() : dispatch(id as Command));

const BAR_STATES = ['PREPARE', 'COUNTDOWN', 'ACTIVE', 'PAUSED', 'REST', 'SOURCE_LOST'];
/** Phone command bar (every view, while a session runs): Pause or Resume, More, Stop. */
export function CommandBar({ snap, runner, keys, dispatch }: { snap: RunnerSnapshot; runner: MenuRunner | null; keys: ReturnType<typeof keysFor>; dispatch: (c: Command) => void }) {
  if (!BAR_STATES.includes(snap.state)) return null;
  return (
    <div className="cmdbar" role="group" aria-label="Session commands">
      {isPaused(snap)
        ? <Button keycap="signal" onClick={() => dispatch('resume')}>Resume</Button>
        : <Button keycap="signal" onClick={() => dispatch('pause')}>Pause</Button>}
      <MoreMenu items={moreItems(runner, keys)} onSelect={choose(runner, dispatch)} up className="cmdbar__more" />
      <Button keycap="danger" onClick={() => dispatch('stop')}>Stop</Button>
    </div>
  );
}

const configOf = (s: Setup | null | undefined): ActiveConfig | null => (s ? (s.config as ActiveConfig) : null);
const channelsOf = (c: ActiveConfig | null): Axis[] => (c ? ('drill' in c ? c.drill.controls : c.controls) : ['brake']);

export type TrainViewProps = {
  session: { runner: RunnerLike; bridge: SessionBridge } | null;
  snap: RunnerSnapshot;
  /** Latest live values (normalized; null = n/a), from App's display tick. */
  values: Values;
  getLatestFrame: () => InputFrame | null;
  bindings: Pick<Bindings, 'list'> | null;
  audioState: string;
  audioInterrupted: boolean;
  /** Enable sound: unlock, or unmute after Disable sound. */
  onEnableSound: () => void;
  /** Session sound is off (Disable sound, ADR 0013). */
  soundOff?: boolean;
  onDisableSound?: () => void;
  visible: boolean;
  hasResults: boolean;
  historyEl: HTMLElement | null;
  onResults: (has: boolean) => void;
  coreStatus: ReactNode;
  /** Session tone style (the Guided audio hint under Pulse). */
  toneStyle?: ToneStyle;
  /** Browser-local history (ADR 0023), handed to SessionPanel. */
  history?: SessionPanelProps['history'];
  phoneDrills?: SessionPanelProps['phone'];
};

export function TrainView(p: TrainViewProps) {
  const { session, snap } = p;
  const runner = session?.runner ?? null;
  const [trace] = useState<Trace>(() => createTrace());
  // The results SessionPanel fetches once per finished round, kept for the rest debrief.
  const [results, setResults] = useState<SessionResults | null>(null);
  const parentOnResults = p.onResults;
  const onResults = useCallback((has: boolean, r?: SessionResults | null) => { parentOnResults(has); setResults(r ?? null); }, [parentOnResults]);
  const [clock, setClock] = useState<StageClock>(INITIAL_CLOCK);
  const restMsRef = useRef(5000);
  const latest = useRef(p.getLatestFrame);
  useEffect(() => { latest.current = p.getLatestFrame; });

  // One subscription per bridge: trace + the stage clock (countdown seconds, rest start).
  useEffect(() => {
    if (!session?.bridge.subscribe) return;
    return session.bridge.subscribe(({ events, snapshot }) => {
      const ms = restMsRef.current;
      for (const e of events) if (e.kind === 'countdown' || e.kind === 'stateChanged') setClock((c) => stageClock(c, e, ms));
      trace.step(snapshot, latest.current(), events);
    });
  }, [session, trace]);

  const state = snap.state;
  // The Get ready lead-in (sessionRunner): the chip says Get ready while it is spoken; a held round-1 lead-in reads Paused.
  const stage = snap.held || runner?.leadIn === 'held' ? 'PAUSED' : runner?.leadIn === 'getReady' ? 'PREPARE' : state;
  const idle = IDLE_STATES.includes(state);
  // The chart and inputs follow the running session's drill; at idle, the configured next one.
  const running = configOf(runner?.active);
  const shownCfg = state === 'IDLE' ? configOf(runner?.setup) : (running ?? configOf(runner?.setup));
  const keys = keysFor(p.bindings);
  useEffect(() => { restMsRef.current = restMsOf(running); });
  const say = instruction(snap, state === 'IDLE' ? null : running, { resumeKey: keys.resume.kbd });
  const channels = channelsOf(shownCfg);
  const chKey = channels.join();
  const drill = shownCfg && 'drill' in shownCfg ? shownCfg.drill : null;
  const drillKey = drill ? JSON.stringify(drill) : '';
  const preview = session?.bridge.previewSamples;
  const targetCurve = useMemo<TargetCurve | null>(() => {
    if (!drill || drill.timing !== 'timed' || !preview) return null;
    try {
      const r = preview(drill, 200);
      return r.error || !r.timed ? null : { x: r.x, values: r.values };
    } catch {
      return null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by the drill's content
  }, [drillKey, preview]);
  const durationMs = shownCfg ? roundDurationMs(shownCfg) : null;
  const tolJson = JSON.stringify(snap.tolerance ?? (drill ? Object.fromEntries(drill.controls.map((a) => [a, drill.controlTolerance?.[a] ?? drill.tolerance ?? 0.08])) : {}));
  const tolerance = useMemo(() => JSON.parse(tolJson) as Partial<Record<Axis, number>>, [tolJson]);

  // Pause freezes the displayed values; source loss shows n/a (the frame is gone).
  // Pause freezes what is shown: the values and the last deviation readout.
  const last = trace.last();
  const liveDev = deviation(snap, last);
  const [frozen, setFrozen] = useState({ values: p.values, dev: liveDev });
  if (state !== 'PAUSED' && (frozen.values !== p.values || frozen.dev?.pp !== liveDev?.pp || frozen.dev?.inTol !== liveDev?.inTol)) setFrozen({ values: p.values, dev: liveDev });
  const values = state === 'PAUSED' ? frozen.values : p.values;
  const dev = state === 'PAUSED' ? frozen.dev : liveDev;
  const overlap = overlapOf(values);
  const targets = state === 'ACTIVE' ? (snap.target?.values ?? (snap.selfPaced ? snap.terminalTargets : undefined) ?? null) : state === 'COUNTDOWN' && drill?.phases[0]?.targets ? Object.fromEntries(Object.entries(drill.phases[0].targets).map(([a, r]) => [a, r!.from])) : null;

  // The chart leaving the view pauses training (owner request; ADR 0013). No auto-resume: back in
  // view, a note and a toast say why and which key resumes.
  const [chartEl, setChartEl] = useState<HTMLElement | null>(null);
  const shown = useChartShown(chartEl, p.visible);
  const runnerRef = useRef(runner);
  useEffect(() => { runnerRef.current = runner; });
  const wasShown = useRef(shown);
  const toasted = useRef(false); // one toast per out-of-view pause; the note stays while paused
  const pausedOut = runner?.pausedOutOfView ?? false;
  useEffect(() => { if (!pausedOut) toasted.current = false; }, [pausedOut]);
  const outNote = `Paused: chart was out of view. Press ${keys.resume.kbd ?? 'Resume'} to resume.`;
  useEffect(() => {
    if (wasShown.current === shown) return;
    wasShown.current = shown;
    if (!shown) runnerRef.current?.pauseOutOfView?.();
    else if (runnerRef.current?.pausedOutOfView && !toasted.current) {
      toasted.current = true;
      toast({ title: 'Training paused', body: outNote });
    }
  }, [shown, outNote]);

  // "Last command failed": only on a real rejection (the runner counts them): a toast plus a 6 s note.
  const failures = runner?.failures ?? 0;
  const seenFailures = useRef(failures);
  const failTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [failNote, setFailNote] = useState('');
  useEffect(() => {
    const grew = failures > seenFailures.current;
    seenFailures.current = failures;
    if (!grew || !runner) return;
    const msg = startHelp(runner.lastError);
    toast({ title: 'Last command failed', body: msg, tone: 'err' });
    setFailNote(msg);
    clearTimeout(failTimer.current);
    failTimer.current = setTimeout(() => setFailNote(''), FAIL_NOTE_MS);
  }, [failures, runner]);
  useEffect(() => () => clearTimeout(failTimer.current), []);

  // Slow lane: polite value summary and the values table, at most every 2 s.
  const [slow, setSlow] = useState(0);
  useEffect(() => { const id = setInterval(() => setSlow((n) => n + 1), SLOW_MS); return () => clearInterval(id); }, []);
  const summary = useMemo(() => {
    if (state !== 'ACTIVE') return '';
    const d = dev ? `${NAME[dev.axis]} ${dev.pp > 0 ? '+' : ''}${dev.pp} pp, ${dev.inTol ? 'in tolerance' : 'outside'}. ` : '';
    return `${d}${channels.map((a) => `${NAME[a]} ${pctText(a, values[a])}`).join(', ')}.`;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refreshed on the slow tick only
  }, [slow, state]);
  // The values table exists only while Chart details is open (refreshed on the slow tick).
  const [detailsOpen, setDetailsOpen] = useState(false);
  const table = useMemo(() => (detailsOpen ? valuesTable(trace, targetCurve, channels, durationMs) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refreshed on the slow tick only
    [detailsOpen, slow, targetCurve, chKey, durationMs]);

  const can = (c: Command) => runner?.allowed(c) ?? false;
  const run = (c: string) => runner?.dispatcher.dispatch(c as Command, 'ui');
  const holding = stage === 'PAUSED' || state === 'SOURCE_LOST';
  const soundLocked = p.audioState !== 'running' || p.soundOff === true;
  const help = audioHelp(p.audioState as Parameters<typeof audioHelp>[0], p.audioInterrupted);
  const lost = state === 'SOURCE_LOST' && !snap.held; // held out of view: the out-of-view note says what to do
  const phase = drill && state === 'ACTIVE' && drill.timing === 'timed' ? phaseAt(drill, snap.elapsedMs ?? 0) : state === 'COUNTDOWN' ? 0 : -1;
  const [lead, tail] = splitEm(say.text, say.em);
  // The rest countdown reads the clock in a 4 Hz tick while resting (never during render).
  const [restNow, setRestNow] = useState(0);
  useEffect(() => {
    if (state !== 'REST') return;
    const tick = () => setRestNow(performance.now());
    tick();
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
  }, [state]);
  const debrief = state === 'REST' ? debriefMetrics(results, snap.roundsDone, channels) : [];

  return (
    <div className="train" data-state={state.toLowerCase()} data-overlap={overlap ? '1' : '0'}>
      <section className="hero" aria-label="Session">
        <div className="hero__top">
          <StageChip state={stage} countdown={clock.countdown} restLeft={state === 'REST' && restNow ? restLeft(clock, restNow) : null} round={snap.round} rounds={snap.rounds} />
          {state !== 'IDLE' && <p className="hero__round">Round <span className="num">{snap.round}</span> of <span className="num">{snap.rounds}</span></p>}
        </div>
        <div className="hero__say">
          <p className="instruction">{lead}<em>{say.em}</em>{tail}</p>
          {debrief.length > 0 && (
            <dl className="debrief" role="group" aria-label={`Round ${snap.roundsDone} debrief`}>
              {debrief.map((m) => <div key={m.label} className="metric"><dt>{m.label}</dt><dd>{m.value}<small> {m.unit}</small></dd></div>)}
            </dl>
          )}
          {/* Always rendered: the line's space is kept when it is empty, so the chart never moves at Start. */}
          <div className="hero__next">
            {say.next && <p className="next">Next: {say.next.charAt(0).toLowerCase() + say.next.slice(1)}</p>}
            {p.hasResults && <p className="next">Results ready: <Link to="/history">open History</Link></p>}
          </div>
        </div>
        <div className={idle ? 'hero__keys' : stage === 'PAUSED' && can('retry') ? 'hero__keys is-running is-paused' : 'hero__keys is-running'}>
          {idle ? (
            <Button keycap="signal" keycapSize="lg" kbd={keys.start.kbd} aria-keyshortcuts={keys.start.aria} aria-disabled={!can('start')} onClick={() => run('start')}>Start</Button>
          ) : (
            <>
              {holding
                ? <Button keycap="signal" keycapSize="lg" kbd={keys.resume.kbd} aria-keyshortcuts={keys.resume.aria} aria-disabled={!can('resume')} onClick={() => run('resume')}>Resume</Button>
                : <Button keycap="signal" keycapSize="lg" kbd={keys.pause.kbd} aria-keyshortcuts={keys.pause.aria} aria-disabled={!can('pause')} onClick={() => run('pause')}>Pause</Button>}
              {stage === 'PAUSED' && can('retry') && <Button keycap="default" keycapSize="lg" kbd={keys.retry.kbd} aria-keyshortcuts={keys.retry.aria} onClick={() => run('retry')}>Retry round</Button>}
              <Button keycap="danger" keycapSize="lg" kbd={keys.stop.kbd} aria-keyshortcuts={keys.stop.aria} onClick={() => run('stop')}>Stop</Button>
            </>
          )}
          <MoreMenu items={moreItems(runner, keys)} onSelect={choose(runner, run)} className="hero__more" />
          {failNote && <p className="hero__fail">Last command failed: {failNote}</p>}
        </div>
        {stage === 'PAUSED' && runner?.pausedOutOfView && <p className="hero__outofview">{outNote}</p>}
        {lost && <p className="hero__alert" role="alert">Input lost. Check the connection; the round restarts when input returns.</p>}
        <div className="hero__sound">
          {soundLocked
            ? <Button variant="primary" onClick={p.onEnableSound}>Enable sound</Button>
            : <Button variant="outline" onClick={p.onDisableSound}>Disable sound</Button>}
          <span className={soundLocked ? 'sound sound--off' : 'sound'}><span className="lamp" aria-hidden="true" />Sound <span data-testid="session-audio">{p.soundOff ? 'off' : p.audioState}</span></span>
          {/* The one-line setup and its Change session sheet (P) share the sound row (owner request). */}
          {session && (
            <SessionPanel
              runner={session.runner as SessionRunner} bridge={session.bridge} previewSamples={session.bridge.previewSamples}
              resultsTarget={p.historyEl} onResults={onResults} coreStatus={p.coreStatus} toneStyle={p.toneStyle} history={p.history} phone={p.phoneDrills}
            />
          )}
        </div>
        {help && <p className="hero__alert" role="alert">{help}</p>}
      </section>

      <div className="work">
        <section className="chartp" aria-labelledby="h-chart" ref={setChartEl}>
          <h2 id="h-chart" className="sr-only">Target vs actual</h2>
          <DeviationHeader dev={dev} overlap={overlap} />
          <TrainChart
            channels={channels} drill={drill} durationMs={durationMs} targetCurve={targetCurve} tolerance={tolerance} trace={trace}
            live={p.visible} playhead={state === 'ACTIVE' || holding ? 'live' : state === 'REST' || state === 'COMPLETE' || state === 'ABORTED' ? 'none' : 'zero'} currentPhase={phase}
          />
          <details className="disclose chartp__details" onToggle={(e) => setDetailsOpen(e.currentTarget.open)}>
            <summary>Chart details<Chev /></summary>
            <div className="disclose__body">
            <ul className="legend" aria-label="Legend">
              <li><svg className="legend__sw" viewBox="0 0 24 8" aria-hidden="true"><line className="lg-target" x1="0" y1="4" x2="24" y2="4" /></svg>Target (dashed)</li>
              <li><svg className="legend__sw" viewBox="0 0 24 8" aria-hidden="true"><line className="lg-actual" x1="0" y1="4" x2="24" y2="4" /></svg>You (solid)</li>
              {targetCurve && <li><span className="legend__band" aria-hidden="true" />Tolerance band</li>}
              {channels.map((a) => <li key={a}><span className={`ch ch--${a[0]}`} aria-hidden="true">{a[0]!.toUpperCase()}</span>{NAME[a]}</li>)}
            </ul>
            {table && table.cols.length > 0 ? (
              <div className="values" role="region" aria-label="Values table" tabIndex={0}>
                <table className="table">
                  <caption className="values__cap">Values every {table.stepMs / 1000} s (this round)</caption>
                  <thead><tr><th scope="col">Time (s)</th>{table.cols.map((t) => <th key={t} scope="col">{(t / 1000).toFixed(1)}</th>)}</tr></thead>
                  <tbody>{table.rows.map(([h, ...vs]) => <tr key={h}><th scope="row">{h}</th>{vs.map((v, i) => <td key={i}>{v}</td>)}</tr>)}</tbody>
                </table>
              </div>
            ) : <p className="hint">No values yet: they appear once a round runs.</p>}
            </div>
          </details>
          <p className="sr-only" role="status">{summary}</p>
        </section>
        <InputsPanel channels={channels} values={values} targets={targets} overlap={overlap} />
      </div>

      {!session && (
        <section className="nocore" aria-labelledby="session-h">
          <h2 id="session-h">Session</h2>
          <p>Sessions need the training core (WASM). It is loading, or it failed: see Core (WASM) below for the reason and Retry.</p>
          {p.coreStatus}
        </section>
      )}
    </div>
  );
}

function splitEm(text: string, em: string): [string, string] {
  const i = text.indexOf(em);
  return i < 0 ? [text, ''] : [text.slice(0, i), text.slice(i + em.length)];
}
