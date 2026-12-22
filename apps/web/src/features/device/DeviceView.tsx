// Device view, "Set up your rig" (DESIGN.md section 5): three sections, not a wizard, under a
// sticky slim stepper; then one-line settings rows that open sheets. Everything stays reachable.
import { useState, type MouseEvent } from 'react';
import type { SonifyEngine } from '../../audio/sonify/SonifyEngine';
import { AXES } from '../../input/gamepad/adapter';
import type { Gt7Status } from '../../input/gt7/gt7Client';
import { Gt7Panel } from '../../input/gt7/Gt7Panel';
import type { Axis, InputFrame } from '../../input/types';
import { Button, Disclosure } from '../../ui/components';
import { toast } from '../../ui/toast';
import { slowInputHelp } from '../../app/recovery';
import { Link } from '../../app/views';
import { SoundCheck, type SoundCheckState } from './SoundCheck';
import { ChannelCard, type CardPad } from './ChannelCard';
import { DeviceList, GamepadAlerts } from './gamepad';
import { stepsDone, type SourceKind } from './summaries';
import { useCurrentStep } from './useCurrentStep';
import type { GamepadState } from './useGamepad';
import { navigate } from '../../app/route';

const NAME: Record<Axis, string> = { brake: 'Brake', steering: 'Steering', throttle: 'Throttle' };
const SOURCES: { value: 'gamepad' | 'gt7'; name: string; sub: string; tag: string }[] = [
  { value: 'gamepad', name: 'Direct Device', sub: 'Wheel, pedals or gamepad, through the browser.', tag: 'unverified' },
  { value: 'gt7', name: 'GT7 collector', sub: 'PS5 telemetry over the local collector.', tag: 'gt7.inputs.v1, unverified live; no steering' },
];
export const SOURCE_NAME: Record<SourceKind, string> = { gamepad: 'Direct Device', gt7: 'GT7 collector', test: 'Test driver' };
const GT7_STATUS: Partial<Record<Gt7Status | 'idle', string>> = { idle: 'not connected', closed: 'disconnected', live: 'connected' };
const STEPS = [['dv-s1', 'Pick input'], ['dv-s2', 'Calibrate'], ['dv-s3', 'Check sound']] as const;
const Check = () => <svg className="dstep__ok" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" /></svg>;

export type DeviceViewProps = {
  source: SourceKind;
  onSource: (k: 'gamepad' | 'gt7') => void;
  /** Live normalized values (null = n/a) and the frame rate, from the app's single ingestion boundary. */
  values: Record<Axis, number | null>;
  hz: number | null;
  getLatestFrame: () => InputFrame | null;
  /** The page's single gamepad adapter, owned by App so Settings can reach it. */
  g: GamepadState;
  onFrame: (f: InputFrame) => void;
  onOpenSettings: () => void;
  /** The SAME session audio engine Train uses. */
  sonify: SonifyEngine;
  /** Check sound state shared with the Settings Sound sheet (App owns it). */
  sound: SoundCheckState;
  audioState: string;
  /** Saved device setup (ADR 0014). */
  setup: { available: boolean; changed: () => void; keepAwake?: boolean; setKeepAwake?: (v: boolean) => void };
};

function goStep(e: MouseEvent<HTMLAnchorElement>, id: string) {
  e.preventDefault(); // in-page: scroll without touching the route
  const t = document.getElementById(id);
  const reduce = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  t?.scrollIntoView?.({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
  t?.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true });
}

export function DeviceView(p: DeviceViewProps) {
  const g = p.g;
  const [cardsOpen, setCardsOpen] = useState(false);
  const [gt7, setGt7] = useState<Gt7Status | 'idle'>('idle');
  const current = useCurrentStep(STEPS.map(([id]) => id));
  const { adapter, view } = g;
  const pad = p.source === 'gamepad';
  const capturing = AXES.some((a) => adapter.isCapturing(a));
  const done = stepsDone({ source: p.source, values: p.values, mappings: view.mappings, capturing, audio: p.audioState, heard: p.sound.heard, devices: view.devices.map((d) => d.key) });
  const slow = p.hz !== null ? slowInputHelp(p.hz) : null;
  const n = view.devices.length;
  const status = pad ? (n === 0 ? 'no devices yet' : `${n} device${n === 1 ? '' : 's'}`)
    : p.source === 'gt7' ? (GT7_STATUS[gt7] ?? gt7) : 'synthetic test input';
  const allDone = done.every(Boolean);
  const next = (id: string, label: string) => (
    <p className="dsec__next"><a className="btn btn--outline" href={`#${id}`} onClick={(e) => goStep(e, id)}>Next: {label}</a></p>
  );

  const cardPad = (axis: Axis): CardPad => ({
    mapping: view.mappings[axis],
    raw: view.frame?.[axis].rawValue ?? null,
    capturing: adapter.isCapturing(axis),
    seen: adapter.captureRange(axis),
    detecting: g.detecting === axis,
    devices: view.devices,
    onMap: (m) => { adapter.setMapping(axis, m); g.refresh(); },
    onCapture: () => {
      if (!adapter.isCapturing(axis)) adapter.startRangeCapture(axis);
      else if (adapter.stopRangeCapture(axis)) toast({ title: `${NAME[axis]} calibrated`, body: p.setup.available ? 'Range saved in this browser.' : 'Range saved for this tab.' });
      else toast({ title: `${NAME[axis]} range not saved`, body: 'No movement was seen. Try again.', tone: 'warn' });
      g.refresh();
    },
    onCancel: () => { adapter.cancelRangeCapture(axis); g.refresh(); },
    onDetect: () => g.detect(axis),
    onCenter: () => {
      if (adapter.setCenterFromCurrent(axis)) toast({ title: 'Center set', body: 'Straight ahead reads 0%.' });
      else toast({ title: 'Center not set', body: 'No live steering value. Check the device.', tone: 'warn' });
      g.refresh();
    },
  });
  const note = (axis: Axis) => (p.source === 'gt7' ? (axis === 'steering' ? 'Not sent by GT7.' : 'Calibrated by the collector.') : 'Test driver input.');

  return (
    <div className="dv">
      <nav className="dsteps" aria-label="Setup steps">
        <ol className="dsteps__list">
          {STEPS.map(([id, label], i) => (
            <li key={id}>
              <a className={done[i] ? 'dstep is-done' : 'dstep'} href={`#${id}`} aria-current={current === id ? 'step' : undefined} onClick={(e) => goStep(e, id)}
                aria-label={done[i] ? `${label}, done` : label}>
                <span className="dstep__n num" aria-hidden="true">{i + 1}</span><span>{label}</span><Check />
              </a>
            </li>
          ))}
        </ol>
      </nav>

      <section className="dsec" id="dv-s1" aria-labelledby="h-d-src">
        <h2 className="dsec__title" id="h-d-src" tabIndex={-1}><span className="dsec__num num" aria-hidden="true">1</span>Pick input</h2>
        <div className="srcsum">
          <p className="srcsum__text">
            <strong>{SOURCE_NAME[p.source]}</strong> {status}
            {p.hz !== null && <>, input <span className="tnum" data-testid="rate">{p.hz} Hz</span></>}
          </p>
          <Button variant="outline" aria-expanded={cardsOpen} aria-controls="dv-srccards" onClick={() => setCardsOpen(!cardsOpen)}>
            {cardsOpen ? 'Done' : 'Change input'}
          </Button>
        </div>
        <fieldset className="srccards" id="dv-srccards" hidden={!cardsOpen}>
          <legend className="sr-only">Input source</legend>
          {SOURCES.map((s) => (
            <label key={s.value} className="srccard">
              <input type="radio" name="source" checked={p.source === s.value} onChange={() => p.onSource(s.value)}
                aria-labelledby={`src-${s.value}`} aria-describedby={`src-${s.value}-d`} />
              <span className="srccard__name" id={`src-${s.value}`}>{s.name}</span>
              <span className="srccard__sub" id={`src-${s.value}-d`}>{s.sub} <span className="srccard__tag">{s.tag}</span></span>
            </label>
          ))}
        </fieldset>
        {pad && [...new Set(Object.values(view.pending).map((m) => m.deviceId.replace(/#\d+$/, '')))].map((d) => (
          <p key={d} className="hint">Saved setup for {d} not connected.</p>
        ))}
        {slow && <p role="alert">{slow}</p>}
        {pad && n === 0 && (
          <p className="detect-prompt" role="status" aria-label="Detect device">
            Turn the wheel or press a pedal to detect it.
          </p>
        )}
        {pad && <GamepadAlerts g={g} />}
        {pad && (
          <Disclosure summary={<>Details <span className="disclose__what">{n === 0 ? 'how to connect' : 'connected devices'}</span></>} open={n === 0 || undefined}>
            <DeviceList g={g} />
          </Disclosure>
        )}
        {p.source === 'gt7' && <Gt7Panel onFrame={p.onFrame} onStatus={setGt7} />}
        {done[0] && next('dv-s2', 'Calibrate')}
      </section>

      <section className="dsec" id="dv-s2" aria-labelledby="h-d-cal">
        <h2 className="dsec__title" id="h-d-cal" tabIndex={-1}><span className="dsec__num num" aria-hidden="true">2</span>Calibrate</h2>
        {pad && (
          <Disclosure className="howto-d" summary="How calibration works">
            <ol className="howto">
              <li><strong>Detect</strong>, then move only that control.</li>
              <li>Press the pedal. If the gauge falls, turn on <strong>Invert</strong>.</li>
              <li><strong>Calibrate range</strong>: press fully, release, then Stop.</li>
              <li>Steering: hold it straight and <strong>Set center</strong>.</li>
            </ol>
            <p className="hint">Hardware defaults are unverified; public-info suggestions appear under Details.</p>
          </Disclosure>
        )}
        <div className="chcards">
          {AXES.map((a) => <ChannelCard key={a} axis={a} value={p.values[a]} pad={pad ? cardPad(a) : undefined} note={pad ? undefined : note(a)} />)}
        </div>
        {done[1] && next('dv-s3', 'Check sound')}
      </section>

      <section className="dsec" id="dv-s3" aria-labelledby="h-d-snd">
        <h2 className="dsec__title" id="h-d-snd" tabIndex={-1}><span className="dsec__num num" aria-hidden="true">3</span>Check sound</h2>
        <SoundCheck sc={p.sound} sonify={p.sonify} audioState={p.audioState} getLatestFrame={p.getLatestFrame} setup={p.setup}
          okText="Sound checked. Finish the steps above to train." hideOk={allDone}
          after={allDone && (
            <section className="sdone" aria-labelledby="dv-done">
              <h3 className="sdone__title" id="dv-done" tabIndex={-1} data-after-yes><Check />You're set up.</h3>
              <Link to="/train" className="btn btn--primary btn--lg">Go to Train</Link>
              <p className="hint">{p.setup.available ? 'Setup is saved in this browser.' : 'Setup is kept while this tab is open. Reloading the page resets it.'}</p>
            </section>
          )} />
      </section>

      <p className="setline dvhint"><span className="setline__text">Keys, voice and speech are in Settings</span>
        <Button variant="outline" onClick={p.onOpenSettings}>Open Settings</Button></p>
      <p className="setline dvhint"><span className="setline__text">Tell us how your wheel, pedals or controller work here</span>
        <a className="btn btn--outline" href="/feedback?kind=hardware" onClick={(e) => {
          if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
          e.preventDefault(); navigate('/feedback', '?kind=hardware');
        }}>Report this device</a></p>
    </div>
  );
}
