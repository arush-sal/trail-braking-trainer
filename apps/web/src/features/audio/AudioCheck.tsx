import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { Axis, InputFrame } from '../../input/types';
import { MAX_GAIN } from '../../audio/synth/mapping';
import { fmtLatency } from '../../audio/synth/env';
import { ToneEngine, type EngineState } from '../../audio/synth/ToneEngine';
import { Button, Slider, Switch } from '../../ui/components';

type Props = { getLatestFrame: () => InputFrame | null; engine?: ToneEngine; /** Shared controls and loop (App's); omitted: this card runs its own. */ preview?: TonePreview };
type Stats = { count: number; p50: number; p95: number; max: number };
const ms = (n: number) => `${n.toFixed(1)} ms`;

/** Latency as small metric tiles; "Not measured yet" instead of zeros when there are no samples. */
export function LatTiles({ stats, extra, samples }: { stats: Stats; extra: [string, string][]; samples?: boolean }) {
  const rows: [string, string][] = stats.count === 0 ? [['Update latency', 'Not measured yet']]
    : [...(samples ? [['Samples', String(stats.count)] as [string, string]] : []), ['p50', ms(stats.p50)], ['p95', ms(stats.p95)], ['max', ms(stats.max)]];
  return (
    <dl className="tiles">
      {[...rows, ...extra].map(([k, v]) => <div key={k} className={stats.count === 0 && k === rows[0]![0] ? 'tile tile--empty' : 'tile'}><dt>{k}</dt><dd className="num">{v}</dd></div>)}
    </dl>
  );
}

/** Preview audio on/off: off suspends the engine (unlock resumes). `off` = the user turned it off. */
export function usePreview(engine: { state: EngineState; unlock: () => Promise<void>; suspend: () => Promise<void> }, state: EngineState, shared?: readonly [boolean, (b: boolean) => void]) {
  const own = useState(false);
  const [off, setOff] = shared ?? own;
  const on = state === 'running';
  const toggle = () => { setOff(on); void (on ? engine.suspend() : engine.unlock()); };
  const label = on ? 'Turn preview audio off' : 'Turn preview audio on';
  const warn = state === 'closed' || (state === 'suspended' && !off);
  return { on, toggle, label, warn };
}

/**
 * The Pitch check's controls and its ONE 16 ms update loop (no React render per sample). App owns one
 * (useSoundCheck) so Device and the Settings Sound sheet show and drive the same preview; a standalone
 * AudioCheck makes its own.
 */
export function useTonePreview(engine: ToneEngine, getLatestFrame: () => InputFrame | null, active = true) {
  const [axis, setAxis] = useState<Axis>('brake');
  const [vol, setVol] = useState(engine.volume);
  const [muted, setMuted] = useState(false);
  const off = useState(false);
  const frame = useRef(getLatestFrame);
  useEffect(() => { frame.current = getLatestFrame; });
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => {
      const f = frame.current();
      if (f) engine.setFrame(f, axis);
      else engine.silence();
    }, 16);
    return () => { clearInterval(t); engine.silence(); };
  }, [engine, axis, active]);
  return { axis, setAxis, vol, setVol: (v: number) => { setVol(v); engine.setVolume(v); }, muted, setMuted: (m: boolean) => { setMuted(m); engine.setMuted(m); }, off };
}
export type TonePreview = ReturnType<typeof useTonePreview>;

export function AudioCheck({ getLatestFrame, engine: injected, preview }: Props) {
  const engine = useMemo(() => injected ?? new ToneEngine(), [injected]);
  const id = useId();
  const [state, setState] = useState<EngineState>(engine.state);
  const own = useTonePreview(engine, getLatestFrame, !preview);
  const { axis, setAxis, vol, setVol, muted, setMuted } = preview ?? own;
  const [stats, setStats] = useState(() => engine.latency.summary());
  const pv = usePreview(engine, state, (preview ?? own).off);

  const [bg, setBg] = useState(engine.backgroundRisk ?? false);
  useEffect(() => engine.onState(setState), [engine]);
  useEffect(() => engine.onBackgroundRisk?.(setBg), [engine]);
  useEffect(() => () => { if (!injected) void engine.dispose(); }, [engine, injected]);

  useEffect(() => {
    const t = setInterval(() => setStats(engine.latency.summary()), 500);
    return () => clearInterval(t);
  }, [engine]);

  const lat = engine.audioLatency();
  const fmt = (n: number | null) => (n === null ? 'n/a' : `${n} ms`);
  return (
    <section className="scard" aria-label="Audio check">
      <h3 className="scard__title">Pitch check</h3>
      <p className="scard__sub">Pitch follows your live input. A prototype, not the final sound.</p>
      <div className="scard__acts">
        <Button variant={pv.on ? 'outline' : 'primary'} onClick={pv.toggle}>{pv.label}</Button>
        <Button variant="outline" onClick={() => engine.playTestTone()} disabled={!pv.on}>Play preview tone</Button>
      </div>
      <p className="scard__state">Preview audio: <strong data-testid="audio-state">{state}</strong></p>
      {pv.warn && <p role="alert">Audio is {state}. Turn preview audio on again; the browser or OS may have interrupted it.</p>}
      <div className="scard__grid">
        <Slider label="Preview volume" value={vol} min={0} max={MAX_GAIN} step={0.01} format={(v) => v.toFixed(2)}
          onChange={setVol} />
        <span className="field">
          <label className="label" htmlFor={`${id}-axis`}>Axis</label>
          <select id={`${id}-axis`} value={axis} onChange={(e) => setAxis(e.target.value as Axis)}>
            <option value="brake">brake</option>
            <option value="steering">steering</option>
            <option value="throttle">throttle</option>
          </select>
        </span>
        <Switch label="Preview mute" checked={muted} onChange={setMuted} />
      </div>
      {bg && <p role="status">Tab is hidden: audio and input updates may be throttled in background tabs (unverified). Keep this tab visible.</p>}
      <h4 className="scard__h">Control-update latency</h4>
      <p className="hint">Input frame to audio update. NOT acoustic end-to-end latency; that needs a manual loopback test.</p>
      <LatTiles stats={stats} samples extra={[['Base', fmt(lat.baseLatencyMs)], ['Output', fmt(lat.outputLatencyMs)], ['Base + output (reported)', fmtLatency(lat.totalMs ?? null)]]} />
    </section>
  );
}
