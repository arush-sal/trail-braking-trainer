import { memo, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { Axis } from '../../input/types';
import type { Difficulty, DrillDefinition, Recommendation, SessionBridge, SessionResults, Snapshot } from '../../wasm/sessionBridge';
import { ResultsView } from '../results/ResultsView';
import type { AudioChoice, SessionRunner, Setup } from './sessionRunner';
import { PRESETS } from '../drills/presets';
import { CHANGE_SESSION_EVENT } from '../../controls/bindings';
export { CHANGE_SESSION_EVENT };
import { LEGAL, SHORT, buildDrill, fromDrill, type FormState } from '../drills/form';
import { DrillEditor, FieldError, errId, parseCoreError } from '../drills/DrillEditor';
import { Button, Disclosure, NumberStepper, SegmentedControl, Sheet, Switch } from '../../ui/components';
import { SetupPreview, type PreviewSamples } from '../drills/SetupPreview';
import { useDrillValidation } from '../drills/useDrillValidation';
import type { ToneStyle } from '../../audio/sonify/SonifyEngine';
import type { HistoryEntry } from '../../history/store';
import type { DrillPart } from '../../app/phoneSetup';

// Freeform offers only the legal contiguous selections (spec 3.2); B+T is deliberately absent.
const SELECTIONS: Axis[][] = LEGAL;
const short = SHORT;
const AUDIO_LABEL: Record<AudioChoice, string> = { dual: 'Dual tone', deviation: 'Deviation' };
const REFRESH_MS = 200; // 5 Hz: only watches for finished rounds (results)
const CUSTOM = 'custom';
const EDIT_DEBOUNCE_MS = 150;
// Results are fetched from the core once per finished round / session end (never per refresh).
const resultsKey = (s: Snapshot) => (s.state === 'REST' || s.state === 'COMPLETE' || s.state === 'ABORTED' ? `${s.state}:${s.roundsDone}` : null);
const ENDED = new Set(['IDLE', 'COMPLETE', 'ABORTED']);
/** What is trained is the same: `a` (built by the form) may only add defaults that `b` left out. */
const sameDrill = (a: DrillDefinition, b: DrillDefinition) => Object.entries(b).every(([k, v]) => canonical(a[k as keyof DrillDefinition]) === canonical(v));
/** JSON with sorted keys: key order means nothing. */
const canonical = (v: unknown) => JSON.stringify(v, (_, x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
const historyLabel = (r: SessionResults, s: Snapshot) => (r.mode === 'guided' ? r.drill?.name ?? 'Guided drill' : `Freeform ${s.controls?.length ? SHORT(s.controls) : ''}`.trim());

export type SessionPanelProps = {
  runner: Pick<SessionRunner, 'configure' | 'getSnapshot'>;
  bridge: Pick<SessionBridge, 'presets' | 'validateDrill' | 'results'>;
  /** Core sampler for the setup preview (bridge.previewSamples); without it the preview says it is unavailable. */
  previewSamples?: PreviewSamples;
  /** Where results render (the History view); inline when absent. A portal keeps results state here. */
  resultsTarget?: HTMLElement | null;
  /** Told whether results exist whenever that changes (e.g. for the History empty state). */
  onResults?: (has: boolean, results?: SessionResults | null) => void;
  /** Core (WASM) status, shown under More options in the sheet. */
  coreStatus?: ReactNode;
  /** The session tone style: under Pulse the Guided audio choice only applies to Classic continuous. */
  toneStyle?: ToneStyle;
  /** Browser-local history (ADR 0023): each finished session (complete, or stopped after at least one finished round) is saved once. */
  history?: { save: (e: HistoryEntry) => Promise<boolean> };
  /** Hands the drill choice to the paired phone while mounted (R-047). */
  phone?: (drills: DrillPart | null) => void;
};

/**
 * Session setup owner: freeform, or guided from the preset catalog / parameter editor. Renders the
 * one-line summary plus a Change session sheet. The form state lives here, not in the sheet, so it
 * survives closing the sheet and navigation; the runner is configured whether the sheet is open or not.
 * Results are fetched once per finished round and portalled into History.
 */
export const SessionPanel = memo(function SessionPanel({ runner, bridge, previewSamples, resultsTarget, onResults, coreStatus, toneStyle, history, phone }: SessionPanelProps) {
  const presets = useMemo(() => bridge.presets(), [bridge]);
  const defaults = presets.session ?? {};
  const [mode, setMode] = useState<'freeform' | 'guided'>('freeform');
  const [sel, setSel] = useState(0);
  const [presetId, setPresetId] = useState(PRESETS[0]!.id);
  const [form, setForm] = useState<FormState>(() => ({
    ...fromDrill(PRESETS[0]!.def), rounds: defaults.rounds ?? 8, restS: (defaults.restMs ?? 5000) / 1000, countdownS: (defaults.countdownMs ?? 3000) / 1000,
  }));
  const [audio, setAudio] = useState<AudioChoice>('dual');
  const [fluct, setFluct] = useState(false);
  const [spoken, setSpoken] = useState(true);
  const [roundS, setRoundS] = useState((defaults.roundDurationMs ?? 10000) / 1000);
  const [open, setOpen] = useState(false);
  const line = useRef<HTMLParagraphElement>(null);
  // P (controls/bindings): toggle this sheet. Ignored while the view is hidden or another overlay is open.
  useEffect(() => {
    const toggle = () => {
      if (!line.current || line.current.closest('[hidden]')) return;
      setOpen((o) => (o ? false : !document.querySelector('dialog[open], [role="menu"]')));
    };
    window.addEventListener(CHANGE_SESSION_EVENT, toggle);
    return () => window.removeEventListener(CHANGE_SESSION_EVENT, toggle);
  }, []);
  const drillId = useId();
  const [results, setResults] = useState<SessionResults | null>(null);
  const resKey = useRef<string | null>(null);
  const sessionId = useRef<string | null>(null); // set while a session runs in this mount; the history key
  // Typing in the parameter editor is debounced; presets and the common numbers apply on the next tick.
  const [delayMs, setDelayMs] = useState(0);

  const preset = PRESETS.find((p) => p.id === presetId);
  const { def: drill, pending, error: drillError } = useDrillValidation(buildDrill(form), bridge.validateDrill, delayMs);
  const guided = mode === 'guided';
  const coreError = guided ? parseCoreError(drillError) : null;
  const blocked = guided && (pending || !!drillError);
  const timing = { rounds: form.rounds, restMs: Math.round(form.restS * 1000), countdownMs: Math.round(form.countdownS * 1000) };
  const setup: Setup & { spokenFeedback: boolean } =
    mode === 'freeform'
      ? { name: `Freeform ${SELECTIONS[sel]!.join(' and ')}`, audioMode: audio, spokenFeedback: spoken, config: { controls: SELECTIONS[sel]!, fluctuationAlerts: fluct, session: { ...timing, roundDurationMs: Math.round(roundS * 1000) } } }
      : { name: drill.name ?? 'Guided drill', audioMode: audio, spokenFeedback: spoken, config: { drill, fluctuationAlerts: fluct, ...(drill.timing === 'selfPaced' ? { completion: form.completion } : {}) } };
  const key = JSON.stringify(setup);
  // While the drill is invalid or still validating there is no setup: keys/voice/buttons cannot start a stale one.
  useEffect(() => {
    runner.configure(blocked ? null : (JSON.parse(key) as Setup));
  }, [runner, key, blocked]);

  /** Only after the user confirmed in ResultsView; changes the form, i.e. the NEXT session. */
  const applyRecommendation = (rec: Recommendation) => {
    if (rec.change?.path !== 'difficulty') return;
    setDelayMs(0);
    setPresetId(CUSTOM);
    setForm((f) => ({ ...f, difficulty: rec.change!.to as Difficulty }));
  };

  const choosePreset = (id: string) => {
    const p = PRESETS.find((x) => x.id === id);
    if (!p) return;
    setDelayMs(0);
    setPresetId(id);
    setForm((f) => ({ ...fromDrill(p.def), rounds: f.rounds, restS: f.restS, countdownS: f.countdownS }));
  };

  useEffect(() => {
    phone?.({
      selected: guided && presetId !== CUSTOM ? presetId : null,
      current: guided && !blocked ? drill : null,
      completion: form.completion,
      choose: (id) => { setMode('guided'); choosePreset(id); },
      validate: bridge.validateDrill,
      custom: (d, completion) => {
        const f = fromDrill(d);
        if (!sameDrill(buildDrill(f), d)) return false; // the form cannot hold it: never train something else silently
        setDelayMs(0);
        setMode('guided');
        setPresetId(CUSTOM);
        setForm((old) => ({ ...f, completion: completion ?? old.completion }));
        return true;
      },
    });
    return () => phone?.(null);
  }, [phone, bridge, guided, presetId, blocked, drill, form.completion]);

  useEffect(() => {
    const id = setInterval(() => {
      const s = runner.getSnapshot();
      if (!ENDED.has(s.state)) sessionId.current ??= crypto.randomUUID();
      const k = resultsKey(s);
      if (k !== resKey.current) {
        resKey.current = k;
        const r = k ? bridge.results() : null;
        setResults(r);
        onResults?.(!!r, r);
        const id = sessionId.current;
        if (r && id && (s.state === 'COMPLETE' || s.state === 'ABORTED')) {
          sessionId.current = null;
          if (s.roundsDone > 0) void history?.save({ id, endedAt: Date.now(), mode: r.mode, label: historyLabel(r, s), outcome: s.state === 'COMPLETE' ? 'complete' : 'stopped', results: r });
        }
      }
    }, REFRESH_MS);
    return () => {
      clearInterval(id);
      resKey.current = null;
      onResults?.(false, null); // results unmount with the panel (e.g. core reload)
    };
  }, [runner, bridge, onResults, history]);

  const summary = mode === 'freeform' ? `Freeform ${SELECTIONS[sel]!.join(' and ')}` : (drill.name ?? 'Guided drill');
  const numErr = (path: string) => (coreError?.path === path ? { invalid: true, describedBy: errId(path) } : {});
  return (
    <>
      {/* tabIndex -1: the sheet returns focus here (visible, beside the button, never activated by Space/Enter). */}
      <p className="setline" ref={line} tabIndex={-1}>
        <span className="setline__text"><strong>{summary}</strong>: {form.rounds} {form.rounds === 1 ? 'round' : 'rounds'}, {AUDIO_LABEL[audio].toLowerCase()}</span>
        {blocked && drillError && <span className="setline__warn">Drill rejected: fix it under Change session.</span>}
        <Button variant="outline" kbd="P" aria-keyshortcuts="P" onClick={() => setOpen(true)}>Change session</Button>
      </p>
      <Sheet title="Session" open={open} onClose={() => setOpen(false)} returnFocus={() => line.current}>
        <div className="sheet__group">
          <h3 className="sheet__h">Drill</h3>
          <SegmentedControl legend="Mode" name="mode" value={mode} onChange={setMode} options={[{ value: 'freeform', label: 'Freeform' }, { value: 'guided', label: 'Guided' }]} />
          {mode === 'freeform' ? (
            <>
              <SegmentedControl legend="Controls" name="controls" value={String(sel)} onChange={(v) => setSel(Number(v))} options={SELECTIONS.map((c, i) => ({ value: String(i), label: short(c) }))} />
              <p className="hint">B+T is not offered: overlap is what the trainer warns about.</p>
            </>
          ) : (
            <>
              <span className="field">
                <label className="label" htmlFor={drillId}>Drill</label>
                <select id={drillId} className="input" value={presetId} onChange={(e) => (e.target.value === CUSTOM ? setPresetId(CUSTOM) : choosePreset(e.target.value))}>
                  {PRESETS.map((p) => <option key={p.id} value={p.id}>{p.def.name} ({p.def.timing === 'timed' ? 'timed' : 'self-paced'}, {short(p.def.controls)})</option>)}
                  <option value={CUSTOM}>{form.name} (custom: {form.timing === 'timed' ? 'timed' : 'self-paced'}, {short(LEGAL[form.selection]!)})</option>
                </select>
              </span>
              <p className="hint">{preset?.description ?? 'Custom drill built from the parameters below.'} Preset numbers are starting points, not coaching advice.</p>
              {drill.timing === 'selfPaced' && <p className="hint">Self-paced drill: audio gives position and movement feedback and an end-state cue. No live desired-vs-actual tone exists for a moving self-paced target; choose timed for that.</p>}
              <SetupPreview def={drill} previewSamples={previewSamples} />
            </>
          )}
          {drillError && guided && <p role="alert">Drill rejected by the core: {drillError}</p>}
          {pending && guided && <p role="status">Checking drill...</p>}
        </div>
        {guided && (
          <Disclosure summary="Customize drill parameters">
            <DrillEditor form={form} error={coreError} difficulties={presets.difficulties} onChange={(f) => { setDelayMs(EDIT_DEBOUNCE_MS); setForm(f); setPresetId(CUSTOM); }} />
          </Disclosure>
        )}
        <div className="sheet__group">
          <h3 className="sheet__h">Sound</h3>
          <SegmentedControl legend="Guided audio" name="audio" value={audio} onChange={setAudio} options={[{ value: 'dual', label: AUDIO_LABEL.dual }, { value: 'deviation', label: AUDIO_LABEL.deviation }]} />
          {toneStyle === 'pulse' && <p className="hint">Pulse uses Classic deviation beeps. This choice is for Classic continuous.</p>}
          <Switch label="Spoken feedback" checked={spoken} onChange={setSpoken} />
        </div>
        <div className="sheet__group">
          <h3 className="sheet__h">Rounds</h3>
          <div className="sheet__row">
            <NumberStepper label="Rounds" value={form.rounds} min={1} max={100} onChange={(v) => { setDelayMs(0); setForm((f) => ({ ...f, rounds: v })); }} {...numErr('rounds')}><FieldError error={coreError} path="rounds" /></NumberStepper>
            <NumberStepper label="Rest (s)" value={form.restS} min={0} max={600} step={0.5} onChange={(v) => { setDelayMs(0); setForm((f) => ({ ...f, restS: v })); }} {...numErr('restMs')}><FieldError error={coreError} path="restMs" /></NumberStepper>
          </div>
        </div>
        <Disclosure summary="More options">
          <div className="sheet__row">
            <NumberStepper label="Countdown (s)" value={form.countdownS} min={0} max={60} step={0.5} onChange={(v) => { setDelayMs(0); setForm((f) => ({ ...f, countdownS: v })); }} {...numErr('countdownMs')}><FieldError error={coreError} path="countdownMs" /></NumberStepper>
            {mode === 'freeform' && <NumberStepper label="Round length (s)" value={roundS} min={1} max={600} onChange={setRoundS} />}
          </div>
          <Switch label="Fluctuation alerts" checked={fluct} onChange={setFluct} />
          {coreStatus}
        </Disclosure>
      </Sheet>
      {results && (resultsTarget
        ? createPortal(<ResultsView results={results} onApplyRecommendation={applyRecommendation} />, resultsTarget)
        : <ResultsView results={results} onApplyRecommendation={applyRecommendation} />)}
    </>
  );
});
