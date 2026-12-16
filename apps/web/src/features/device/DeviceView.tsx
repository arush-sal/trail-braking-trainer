// Device view, "Set up your rig" (DESIGN.md section 5): three sections, not a wizard, under a
// sticky slim stepper; then one-line settings rows that open sheets. Everything stays reachable.
import { useEffect, useRef, useState, type MouseEvent } from 'react';
import type { Bindings } from '../../controls/bindings';
import type { Voice } from '../../controls/voice';
import type { Announcer } from '../../audio/speech/announcer';
import { TEST_TONE_MS, type SonifyEngine } from '../../audio/sonify/SonifyEngine';
import { MAX_GAIN } from '../../audio/synth/mapping';
import { fmtLatency } from '../../audio/synth/env';
import type { DeviceInfo, Mappings } from '../../input/gamepad/adapter';
import { AXES } from '../../input/gamepad/adapter';
import type { Gt7Status } from '../../input/gt7/gt7Client';
import { Gt7Panel } from '../../input/gt7/Gt7Panel';
import type { Axis, InputFrame } from '../../input/types';
import { Badge, Button, Disclosure, Sheet, Slider } from '../../ui/components';
import { toast } from '../../ui/toast';
import { slowInputHelp } from '../../app/recovery';
import { Link } from '../../app/views';
import { AudioCheck, LatTiles } from '../audio/AudioCheck';
import { SonifyCheck } from '../audio/SonifyCheck';
import { KeysPanel, SpeechPanel, VoicePanel } from '../controls/ControlsPanel';
import { TOGGLEABLE } from '../../audio/speech/announcer';
import { ChannelCard, type CardPad } from './ChannelCard';
import { DeviceList, Diagnostics, GamepadAlerts } from './gamepad';
import { keysSummary, speechSummary, stepsDone, voiceSummary, type SourceKind } from './summaries';
import { useCurrentStep } from './useCurrentStep';
import type { Setup } from '../../app/setupStore';
import { useGamepad } from './useGamepad';

const NAME: Record<Axis, string> = { brake: 'Brake', steering: 'Steering', throttle: 'Throttle' };
const SOURCES: { value: 'gamepad' | 'gt7'; name: string; sub: string; tag: string }[] = [
  { value: 'gamepad', name: 'Gamepad / wheel', sub: 'Wheel and pedals, through the browser.', tag: 'unverified' },
  { value: 'gt7', name: 'GT7 collector', sub: 'PS5 telemetry over the local collector.', tag: 'gt7.inputs.v1, unverified live; no steering' },
];
export const SOURCE_NAME: Record<SourceKind, string> = { gamepad: 'Gamepad / wheel', gt7: 'GT7 collector', test: 'Test driver' };
const GT7_STATUS: Partial<Record<Gt7Status | 'idle', string>> = { idle: 'not connected', closed: 'disconnected', live: 'connected' };
const STEPS = [['dv-s1', 'Pick input'], ['dv-s2', 'Calibrate'], ['dv-s3', 'Check sound']] as const;
const Check = () => <svg className="dstep__ok" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" /></svg>;
type SheetId = 'keys' | 'voice' | 'speech' | 'diag' | null;
/** Sound check: the tone plays, then we ask; "no" shows help. */
type Ask = 'idle' | 'playing' | 'ask' | 'no';

export type DeviceViewProps = {
  source: SourceKind;
  onSource: (k: 'gamepad' | 'gt7') => void;
  /** Live normalized values (null = n/a) and the frame rate, from the app's single ingestion boundary. */
  values: Record<Axis, number | null>;
  hz: number | null;
  onFrame: (f: InputFrame) => void;
  onPads: (pads: readonly DeviceInfo[], maps: Mappings) => void;
  getLatestFrame: () => InputFrame | null;
  bindings: Bindings;
  voice: Voice;
  announcer: Announcer;
  /** The SAME session audio engine Train uses. */
  sonify: SonifyEngine;
  audioState: string;
  /** Saved device setup (ADR 0014). */
  setup: { saved: Setup | null; available: boolean; setMappings: (m: Mappings) => void; changed: () => void; forget: () => boolean };
};

/** Callback-ref helper: focus `el` once when `flag` was raised (after the render that shows it). */
function focusOnce(el: HTMLElement | null, flag: { current: boolean }) {
  if (el && flag.current) { flag.current = false; el.focus(); }
}

function goStep(e: MouseEvent<HTMLAnchorElement>, id: string) {
  e.preventDefault(); // in-page: scroll without touching the route
  const t = document.getElementById(id);
  const reduce = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  t?.scrollIntoView?.({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
  t?.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true });
}

export function DeviceView(p: DeviceViewProps) {
  const g = useGamepad({ active: p.source === 'gamepad', onFrame: p.onFrame, onPads: p.onPads, saved: p.setup.saved?.mappings, onMappings: p.setup.setMappings });
  const [askForget, setAskForget] = useState(false);
  const focusForget = useRef(false); // back on "Forget saved setup" after the confirm closes
  const focusCancel = useRef(false); // the confirm opens on its safe choice
  const forgetRef = (el: HTMLElement | null) => focusOnce(el, focusForget);
  const cancelRef = (el: HTMLElement | null) => focusOnce(el, focusCancel);
  const [cardsOpen, setCardsOpen] = useState(false);
  const [sheet, setSheet] = useState<SheetId>(null);
  const [gt7, setGt7] = useState<Gt7Status | 'idle'>('idle');
  const [vol, setVol] = useState(p.sonify.volume);
  const current = useCurrentStep(STEPS.map(([id]) => id));
  const [heard, setHeard] = useState(false);
  const [ask, setAsk] = useState<Ask>('idle');
  const yesRef = useRef<HTMLButtonElement>(null);
  const focusOk = useRef(false); // after "Yes": focus the "Sound checked" line or the completion heading
  const forget = () => {
    setAskForget(false);
    focusForget.current = true;
    if (!p.setup.forget()) { // storage first: if it refuses, nothing in memory changes
      toast({ title: "Couldn't clear saved setup", body: 'This browser refused. Your setup is unchanged.', tone: 'warn' });
      return;
    }
    g.forget();
    p.onSource('gamepad');
    setVol(p.sonify.volume);
    toast({ title: 'Saved setup forgotten', body: 'Keys, calibration, speech and volume are back to defaults.' });
  };
  const focusHelp = useRef(false); // after "No": focus Play again, not the page
  const helpRef = (el: HTMLElement | null) => focusOnce(el, focusHelp);
  const takeFocus = (el: HTMLElement | null) => focusOnce(el, focusOk);
  useEffect(() => {
    if (ask === 'ask') yesRef.current?.focus();
    if (ask !== 'playing') return;
    const t = setTimeout(() => setAsk('ask'), TEST_TONE_MS);
    return () => clearTimeout(t);
  }, [ask]);
  const { adapter, view } = g;
  const pad = p.source === 'gamepad';
  const capturing = AXES.some((a) => adapter.isCapturing(a));
  const done = stepsDone({ source: p.source, values: p.values, mappings: view.mappings, capturing, audio: p.audioState, heard, devices: view.devices.map((d) => d.key) });
  const slow = p.hz !== null ? slowInputHelp(p.hz) : null;
  const n = view.devices.length;
  const status = pad ? (n === 0 ? 'no devices yet' : `${n} device${n === 1 ? '' : 's'}`)
    : p.source === 'gt7' ? (GT7_STATUS[gt7] ?? gt7) : 'synthetic test input';
  const running = p.audioState === 'running';
  const allDone = done.every(Boolean);
  // One click: Test tone also enables sound (the click is the user gesture resume() needs).
  const play = async () => {
    setHeard(false); // asking again: only the latest answer counts
    if (p.sonify.state !== 'running') await p.sonify.unlock();
    if (p.sonify.testTone() && p.sonify.state === 'running') setAsk('playing');
  };
  const next = (id: string, label: string) => (
    <p className="dsec__next"><a className="btn btn--outline" href={`#${id}`} onClick={(e) => goStep(e, id)}>Next: {label}</a></p>
  );
  const lat = p.sonify.latency.summary();
  const enabled = Object.fromEntries(TOGGLEABLE.map((c) => [c, p.announcer.isEnabled(c)])) as Parameters<typeof speechSummary>[0]['enabled'];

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
        <div className="snd">
          {!running && <Button size="lg" variant="primary" onClick={() => void p.sonify.unlock()}>Enable sound</Button>}
          <Button size="lg" variant={running ? 'primary' : 'outline'} aria-disabled={ask === 'playing'} onClick={() => void play()}>
            {ask === 'playing' ? 'Playing...' : 'Test tone'}
          </Button>
          <Badge tone={running ? 'ok' : p.audioState === 'locked' ? undefined : 'warn'}>
            <span className="lamp" aria-hidden="true" />{running ? 'Sound on' : `Sound ${p.audioState}`}
          </Badge>
        </div>
        <span className="snd__vol">
          <Slider label="Volume" value={vol} min={0} max={MAX_GAIN} step={0.01} format={(v) => v.toFixed(2)}
            onChange={(v) => { p.sonify.setVolume(v); setVol(p.sonify.volume); p.setup.changed(); }} />
        </span>
        <div className="snd__ask" aria-live="polite">
          {ask === 'ask' && (
            <div className="ask" role="group" aria-labelledby="dv-ask">
              <p className="ask__q" id="dv-ask">Did you hear the tone?</p>
              <div className="ask__btns">
                <Button ref={yesRef} variant="primary" onClick={() => { setHeard(true); setAsk('idle'); focusOk.current = true; }}>Yes, I heard it</Button>
                <Button variant="outline" onClick={() => { setHeard(false); setAsk('no'); focusHelp.current = true; }}>No</Button>
              </div>
            </div>
          )}
          {ask === 'no' && (
            <div className="ask">
              <p className="ask__q" id="dv-help">If you heard nothing</p>
              <ul className="ask__help" aria-labelledby="dv-help">
                <li>Unmute your computer and this browser tab.</li>
                <li>Check the output device: headphones or speakers.</li>
                <li>Raise the Volume slider.</li>
              </ul>
              <div className="ask__btns"><Button ref={helpRef} variant="primary" onClick={() => void play()}>Play again</Button></div>
            </div>
          )}
        </div>
        {done[2] && !allDone && ask === 'idle' && (
          <p className="snd__ok" tabIndex={-1} ref={takeFocus}><Check />Sound checked. Finish the steps above to train.</p>
        )}
        {allDone && (
          <section className="sdone" aria-labelledby="dv-done">
            <h3 className="sdone__title" id="dv-done" tabIndex={-1} ref={takeFocus}><Check />You're set up.</h3>
            <Link to="/train" className="btn btn--primary btn--lg">Go to Train</Link>
            <p className="hint">{p.setup.available ? 'Setup is saved in this browser.' : 'Setup is kept while this tab is open. Reloading the page resets it.'}</p>
          </section>
        )}
        <Disclosure summary="More options">
          <div className="sndmore">
            <div className="sndmore__lat">
              <h3 className="scard__h">Session latency</h3>
              <LatTiles stats={lat} extra={[['Output (reported)', fmtLatency(p.sonify.audioLatency().totalMs ?? null)]]} />
              <p className="hint">Reported latency is not acoustic end-to-end. The checks below use their own audio.</p>
            </div>
            <div className="sndmore__cards">
              <AudioCheck getLatestFrame={p.getLatestFrame} />
              <SonifyCheck />
            </div>
          </div>
        </Disclosure>
      </section>

      <section className="dvrows" aria-label="Keys, voice and speech">
        <p className="setline"><span className="setline__text"><strong>Keys</strong> <span>{keysSummary(p.bindings.list())}</span></span>
          <Button variant="outline" onClick={() => setSheet('keys')}>Customize keys</Button></p>
        <p className="setline"><span className="setline__text"><strong>Voice</strong> <span>{voiceSummary(p.voice.status, p.voice.supported)}</span></span>
          <Button variant="outline" onClick={() => setSheet('voice')}>Set up voice</Button></p>
        <p className="setline"><span className="setline__text"><strong>Speech</strong> <span>{speechSummary({ supported: p.announcer.supported, style: p.announcer.style, enabled })}</span></span>
          <Button variant="outline" onClick={() => setSheet('speech')}>Change speech</Button></p>
        <p className="dvfoot"><Button variant="link" onClick={() => setSheet('diag')}>Diagnostics</Button>
          {p.setup.available && !askForget && <Button ref={forgetRef} variant="link" className="dvfoot__quiet" onClick={() => { setAskForget(true); focusCancel.current = true; }}>Forget saved setup</Button>}
          <span className="hint">Hardware is unverified until recorded in docs/validation-log.md.</span></p>
        {askForget && (
          <div className="forget" role="group" aria-label="Forget saved setup">
            <p>Forget the keys, calibration, speech and volume saved in this browser?</p>
            <Button variant="danger" size="sm" onClick={forget}>Forget</Button>
            <Button variant="ghost" size="sm" ref={cancelRef} onClick={() => { setAskForget(false); focusForget.current = true; }}>Cancel</Button>
          </div>
        )}
      </section>

      <Sheet title="Keys" wide open={sheet === 'keys'} onClose={() => { p.bindings.cancelLearn(); setSheet(null); }}>
        <KeysPanel bindings={p.bindings} />
      </Sheet>
      <Sheet title="Voice commands" open={sheet === 'voice'} onClose={() => setSheet(null)}>
        <VoicePanel voice={p.voice} />
      </Sheet>
      <Sheet title="Speech" open={sheet === 'speech'} onClose={() => setSheet(null)}>
        <SpeechPanel announcer={p.announcer} />
      </Sheet>
      <Sheet title="Diagnostics" wide open={sheet === 'diag'} onClose={() => setSheet(null)}>
        <Diagnostics g={g} hz={p.hz} />
      </Sheet>
    </div>
  );
}
