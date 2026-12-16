import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { Axis } from '../../input/types';
import { MAX_GAIN } from '../../audio/synth/mapping';
import { fmtLatency } from '../../audio/synth/env';
import type { EngineState } from '../../audio/synth/ToneEngine';
import { ALERT_SPECS } from '../../audio/sonify/plan';
import { SonifyEngine } from '../../audio/sonify/SonifyEngine';
import type { AlertKind, AudioMode, AudioScene } from '../../audio/sonify/types';
import { Button, Slider, Switch } from '../../ui/components';
import { usePreview } from './AudioCheck';

const MODES: AudioMode[] = ['freeform', 'guided-dual', 'guided-deviation', 'guided-selfpaced'];
type Motion = 'static' | 'smooth' | 'jittery';

/** Audition screen (audio setup, spec view 5). Mock values only; never real input. */
/** The audition controls and their ONE 16 ms update loop; see useTonePreview for who owns it. */
export function useSonifyPreview(engine: SonifyEngine, active = true) {
  const [mode, setMode] = useState<AudioMode>('freeform');
  const [axis, setAxis] = useState<Axis>('brake');
  const [actual, setActual] = useState(0.5);
  const [desired, setDesired] = useState(0.5);
  const [terminal, setTerminal] = useState(1);
  const [motion, setMotion] = useState<Motion>('static');
  const [vol, setVol] = useState(engine.volume);
  const [muted, setMuted] = useState(false);
  const [ducked, setDucked] = useState(false);
  const off = useState(false);
  const live = useRef({ mode, axis, actual, desired, terminal, motion });
  useEffect(() => { live.current = { mode, axis, actual, desired, terminal, motion }; });
  useEffect(() => {
    if (!active) return;
    let tick = 0;
    const t = setInterval(() => {
      const s = live.current, now = performance.now();
      const wob = s.motion === 'static' ? 0 : 0.2 * Math.sin(now / 400) + (s.motion === 'jittery' ? (tick++ % 2 ? 0.03 : -0.03) : 0);
      const lo = s.axis === 'steering' ? -1 : 0;
      const a = Math.min(1, Math.max(lo, s.actual + wob));
      const scene: AudioScene = {
        mode: s.mode, primary: s.axis, nowMs: now,
        actual: { brake: null, steering: null, throttle: null, [s.axis]: a },
        desired: { [s.axis]: s.desired }, terminal: { [s.axis]: s.terminal },
      };
      engine.update(scene);
    }, 16);
    return () => { clearInterval(t); engine.silence(); };
  }, [engine, active]);
  return {
    mode, setMode, axis, setAxis, actual, setActual, desired, setDesired, terminal, setTerminal, motion, setMotion, off,
    vol, setVol: (v: number) => { setVol(v); engine.setVolume(v); },
    muted, setMuted: (m: boolean) => { setMuted(m); engine.setMuted(m); },
    ducked, setDucked: (d: boolean) => { setDucked(d); engine.duck(d); },
  };
}
export type SonifyPreview = ReturnType<typeof useSonifyPreview>;

export function SonifyCheck({ engine: injected, preview }: { engine?: SonifyEngine; preview?: SonifyPreview }) {
  const engine = useMemo(() => injected ?? new SonifyEngine(), [injected]);
  const id = useId();
  const [state, setState] = useState<EngineState>(engine.state);
  const own = useSonifyPreview(engine, !preview);
  const { mode, setMode, axis, setAxis, actual, setActual, desired, setDesired, terminal, setTerminal, motion, setMotion, vol, setVol, muted, setMuted, ducked, setDucked } = preview ?? own;
  const pv = usePreview(engine, state, (preview ?? own).off);

  const [bg, setBg] = useState(engine.backgroundRisk ?? false);
  useEffect(() => engine.onState(setState), [engine]);
  useEffect(() => engine.onBackgroundRisk?.(setBg), [engine]);
  useEffect(() => () => { if (!injected) void engine.dispose(); }, [engine, injected]);
  const lo = axis === 'steering' ? -1 : 0;
  const slider = (label: string, v: number, set: (n: number) => void) => (
    <Slider label={label} value={v} min={lo} max={1} step={0.01} format={(n) => n.toFixed(2)} onChange={set} />
  );
  const select = <T extends string>(key: string, label: string, v: T, set: (x: T) => void, opts: [T, string][]) => (
    <span className="field">
      <label className="label" htmlFor={`${id}-${key}`}>{label}</label>
      <select id={`${id}-${key}`} value={v} onChange={(e) => set(e.target.value as T)}>
        {opts.map(([o, name]) => <option key={o} value={o}>{name}</option>)}
      </select>
    </span>
  );
  return (
    <section className="scard" aria-label="Sonification check">
      <h3 className="scard__title">Sonification check</h3>
      <p className="scard__sub">Hear each training mode with sample values. Proposed sounds, to be tuned.</p>
      <div className="scard__acts">
        <Button variant={pv.on ? 'outline' : 'primary'} onClick={pv.toggle}>{pv.label}</Button>
      </div>
      <p className="scard__state">Preview audio: <strong>{state}</strong></p>
      {pv.warn && <p role="alert">Audio is {state}{engine.interrupted ? ' (interrupted by the browser or OS)' : ''}. Turn preview audio on again.</p>}
      {bg && <p role="status">Tab is hidden: audio and input updates may be throttled in background tabs (unverified). Keep this tab visible.</p>}
      <p className="hint">Output latency (base + output, as reported, not measured): {fmtLatency(engine.audioLatency?.().totalMs ?? null)}</p>
      <div className="scard__grid">
        {select('mode', 'Mode', mode, setMode, MODES.map((m) => [m, m]))}
        {select('axis', 'Axis', axis, setAxis, [['brake', 'brake'], ['steering', 'steering'], ['throttle', 'throttle']])}
        {select('motion', 'Movement', motion, setMotion, [['static', 'static'], ['smooth', 'smooth sweep'], ['jittery', 'jittery sweep']])}
        {slider('Actual', actual, setActual)}
        {(mode === 'guided-dual' || mode === 'guided-deviation') && slider('Desired (timed only)', desired, setDesired)}
        {mode === 'guided-selfpaced' && slider('Terminal (end state)', terminal, setTerminal)}
      </div>
      {mode === 'guided-selfpaced' && (
        <p className="hint">Self-paced: no live desired-vs-actual delta exists. You hear position, movement and an end-state cue near the terminal value only.</p>
      )}
      <h4 className="scard__h">Alerts</h4>
      <div className="alerts">
        {(Object.keys(ALERT_SPECS) as AlertKind[]).map((k) => (
          <Button key={k} variant="outline" size="sm" disabled={!pv.on} onClick={() => engine.alert({ kind: k, atMs: performance.now() })}>{k}</Button>
        ))}
      </div>
      <div className="scard__grid">
        <Slider label="Preview volume" value={vol} min={0} max={MAX_GAIN} step={0.01} format={(v) => v.toFixed(2)}
          onChange={setVol} />
        <Switch label="Preview mute" checked={muted} onChange={setMuted} />
        <span className="scard__wide">
          <Switch label="Duck tones (simulates speech; alerts stay audible)" checked={ducked} onChange={setDucked} />
        </span>
      </div>
    </section>
  );
}
