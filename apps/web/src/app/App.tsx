import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { followValues, startMockSource } from '../input/mock/mockSource';
import type { InputFrame } from '../input/types';
import { DevicesPanel } from '../features/devices/DevicesPanel';
import { AudioCheck } from '../features/audio/AudioCheck';
import { SonifyCheck } from '../features/audio/SonifyCheck';
import { ControlsPanel } from '../features/controls/ControlsPanel';
import { SessionPanel } from '../features/session/SessionPanel';
import { createSessionRunner, type SessionRunner } from '../features/session/sessionRunner';
import { WasmStatus } from '../wasm/WasmStatus';
import { coreBridge } from '../wasm/coreBridge';
import { createSessionBridge, type SessionBridge } from '../wasm/sessionBridge';
import { createServices } from './services';
import { audioHelp, slowInputHelp } from './recovery';
import { Gt7Panel } from '../input/gt7/Gt7Panel';
import { ROUTES, usePath, type Path } from './route';
import { GuideContent, Link, MainContent } from './views';

const VERSION = import.meta.env.VITE_APP_VERSION ?? 'dev';
const COMMIT = (import.meta.env.VITE_APP_COMMIT ?? 'unknown').slice(0, 7);
const DISPLAY_MS = 100; // ~10 Hz display refresh; samples never trigger renders
const RATE_MS = 1000; // frame rate window: long enough that timer jitter does not fake a slow source
// A frame older than this is treated as no input (source stopped/lost), so audio
// and readout never present stale values as live (spec 4.4). ponytail: fixed
// threshold; tune from hardware poll-rate evidence.
const STALE_MS = 250;

type SourceKind = 'mock' | 'gamepad' | 'gt7';
const OVERLAP_MS = 400; // MOCK injected overlap episode length

type View = { brake: number | null; steering: number | null; throttle: number | null; hz: number };
// Unavailable channels stay null and render as n/a, never 0 (spec 4.1).
const pct = (v: number | null) => (v === null ? null : Math.round(v * 100));
const show = (v: number | null, signed = false) =>
  v === null ? 'n/a' : `${signed && v > 0 ? '+' : ''}${v}%`;
const APP_NAME = 'Trail Braking Trainer';

/** One page of the app. All views stay mounted (sources, session, audio keep running); inactive ones are hidden. */
function View({ at, path, title, children }: { at: Path; path: Path; title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="view" aria-labelledby={id} hidden={at !== path}>
      <h1 id={id} tabIndex={-1}>{title}</h1>
      {children}
    </section>
  );
}

function Readout({ view, rate }: { view: View | null; rate?: boolean }) {
  return (
    <dl className="readout" aria-live="off">
      <dt>Brake</dt>
      <dd>{view ? show(view.brake) : '--'}</dd>
      <dt>Steering</dt>
      <dd>{view ? show(view.steering, true) : '--'}</dd>
      <dt>Throttle</dt>
      <dd>{view ? show(view.throttle) : '--'}</dd>
      {rate && (
        <>
          <dt>Frame rate</dt>
          <dd data-testid="rate">{view ? `${view.hz} Hz` : '--'}</dd>
        </>
      )}
    </dl>
  );
}

export function App() {
  const [source, setSource] = useState<SourceKind>('mock');
  const [mockRunning, setMockRunning] = useState(false);
  const [view, setView] = useState<View | null>(null);
  const [svc] = useState(() => createServices());
  const [session, setSession] = useState<{ runner: SessionRunner; bridge: SessionBridge } | null>(null);
  const [follow, setFollow] = useState({ on: false, offset: 0, noise: 0.02 });
  const path = usePath();
  const shown = useRef(path);
  const [historyEl, setHistoryEl] = useState<HTMLDivElement | null>(null);
  const [hasResults, setHasResults] = useState(false);
  useEffect(() => {
    const label = ROUTES.find((r) => r.path === path)!.label;
    document.title = path === '/' ? APP_NAME : `${label} - ${APP_NAME}`;
    if (shown.current === path) return; // initial load: leave focus alone
    shown.current = path;
    document.querySelector<HTMLElement>('main > .view:not([hidden]) > h1')?.focus();
  }, [path]);
  const followRef = useRef(follow);
  const overlapUntil = useRef(0);
  const audioState = useSyncExternalStore(
    (cb) => svc.sonify.onState(cb),
    () => svc.sonify.state,
  );
  useEffect(() => {
    followRef.current = follow;
  });
  // Single ingestion boundary: every source writes here; consumers read it.
  const latest = useRef<InputFrame | null>(null);
  const count = useRef(0);
  const onFrame = useCallback(
    (f: InputFrame) => {
      latest.current = f;
      count.current++;
      svc.pushFrame(f);
    },
    [svc],
  );

  useEffect(() => svc.bindings.attach(window), [svc]);
  useEffect(() => svc.watchPads(), [svc]);

  const coreReady = useSyncExternalStore(coreBridge.subscribe, () => coreBridge.getState().status === 'ready');
  useEffect(() => {
    if (!coreReady) return; // WasmStatus starts the load and offers Retry on failure
    let off: (() => void) | undefined;
    let cancelled = false;
    coreBridge
      .load()
      .then((core) => {
        if (cancelled) return;
        const bridge = createSessionBridge(core.api);
        const runner = createSessionRunner({
          bridge, sonify: svc.sonify, announcer: svc.announcer, voice: svc.voice,
          trace: svc.trace,
        });
        svc.runnerRef.current = runner;
        setSession({ runner, bridge });
        off = () => {
          runner.dispose();
          bridge.dispose();
          svc.runnerRef.current = null;
        };
      })
      .catch(() => undefined); // shown by WasmStatus
    return () => {
      cancelled = true;
      off?.();
    };
  }, [svc, coreReady]);
  const getLatestFrame = useCallback(() => {
    const f = latest.current;
    return f && performance.now() - f.receivedMonoMs <= STALE_MS ? f : null;
  }, []);
  const selectSource = (k: SourceKind) => {
    setSource(k);
    setView(null);
  };

  useEffect(() => {
    latest.current = null;
    count.current = 0;
    let last = performance.now();
    let hz = 0;
    const tick = setInterval(() => {
      const f = getLatestFrame();
      const now = performance.now();
      if (now - last >= RATE_MS) {
        hz = Math.round((count.current * 1000) / (now - last));
        count.current = 0;
        last = now;
      }
      setView(
        f
          ? { brake: pct(f.brake.normalized), steering: pct(f.steering.normalized), throttle: pct(f.throttle.normalized), hz }
          : { brake: null, steering: null, throttle: null, hz },
      );
    }, DISPLAY_MS);
    return () => clearInterval(tick);
  }, [source, getLatestFrame]);

  useEffect(() => {
    if (source !== 'mock' || !mockRunning) return;
    return startMockSource(onFrame, {
      values: () => {
        const o = followRef.current;
        if (!o.on) return null;
        const s = svc.runnerRef.current?.getSnapshot();
        const target = s?.state === 'ACTIVE' ? (s.target?.values ?? (s.selfPaced ? s.terminalTargets : undefined)) : undefined;
        return followValues(target, { offset: o.offset, noise: o.noise, overlap: performance.now() < overlapUntil.current });
      },
    });
  }, [source, mockRunning, onFrame, svc]);

  return (
    <>
      <header className="site">
        <span className="wordmark">
          <Link to="/">{APP_NAME}</Link>
        </span>
        <nav aria-label="Primary">
          <ul>
            {ROUTES.map((r) => (
              <li key={r.path}>
                <Link to={r.path} current={r.path === path}>{r.label}</Link>
              </li>
            ))}
          </ul>
        </nav>
      </header>
      <main>
        <p className="banner" role="note">
          Pre-release build. Mock input is labelled MOCK. Wheels, pedals, sounds and browser speech are unverified until
          recorded in the validation log. GT7 uses the gt7-telemetry-collector v0.3.0 stream (gt7.inputs.v1), not yet verified with a live PS5, and GT7 steering is
          unavailable. Session results stay in this tab's memory only and are gone on reload.
        </p>
        <View at="/" path={path} title={APP_NAME}>
          <MainContent />
        </View>

        <View at="/device" path={path} title="Device">
          <fieldset>
            <legend>Input source</legend>
            <label>
              <input type="radio" name="source" checked={source === 'mock'} onChange={() => selectSource('mock')} /> MOCK
            </label>
            <label>
              <input type="radio" name="source" checked={source === 'gamepad'} onChange={() => selectSource('gamepad')} />{' '}
              Gamepad / wheel
            </label>
            <label>
              <input type="radio" name="source" checked={source === 'gt7'} onChange={() => selectSource('gt7')} /> GT7
              collector (gt7.inputs.v1, unverified live)
            </label>
          </fieldset>

          {source === 'mock' && (
            <>
              <button type="button" className="toggle" onClick={() => setMockRunning((r) => !r)}>
                {mockRunning ? 'Stop mock input' : 'Start mock input'}
              </button>
              <p>
                <label>
                  <input type="checkbox" checked={follow.on} onChange={(e) => setFollow({ ...follow, on: e.target.checked })} /> MOCK: follow the drill target
                  (hands-off guided session)
                </label>{' '}
                <label>
                  offset{' '}
                  <input type="number" min={-0.5} max={0.5} step={0.01} value={follow.offset} onChange={(e) => setFollow({ ...follow, offset: Number(e.target.value) || 0 })} />
                </label>{' '}
                <label>
                  noise{' '}
                  <input type="number" min={0} max={0.2} step={0.01} value={follow.noise} onChange={(e) => setFollow({ ...follow, noise: Math.max(0, Number(e.target.value) || 0) })} />
                </label>{' '}
                <button type="button" onClick={() => (overlapUntil.current = performance.now() + OVERLAP_MS)}>
                  MOCK: inject overlap
                </button>
              </p>
            </>
          )}

          <Readout view={view} rate />
          {view && slowInputHelp(view.hz) && <p role="alert">{slowInputHelp(view.hz)}</p>}
          {source === 'gamepad' && <DevicesPanel onFrame={onFrame} onPads={(_, maps) => svc.setTrainingMappings(maps)} />}
          {source === 'gt7' && <Gt7Panel onFrame={onFrame} />}
          <ControlsPanel bindings={svc.bindings} voice={svc.voice} announcer={svc.announcer} />
          <AudioCheck getLatestFrame={getLatestFrame} />
          <SonifyCheck />
        </View>

        <View at="/train" path={path} title="Train">
          <p>
            <button type="button" onClick={() => void svc.sonify.unlock()}>
              Enable session audio
            </button>{' '}
            Session audio: <strong data-testid="session-audio">{audioState}</strong>
          </p>
          {audioHelp(audioState, svc.sonify.interrupted) && <p role="alert">{audioHelp(audioState, svc.sonify.interrupted)}</p>}
          <Readout view={view} />
          {hasResults && (
            <p>
              Results are ready: <Link to="/history">open History</Link>.
            </p>
          )}
          {session ? (
            <SessionPanel
              runner={session.runner}
              bridge={session.bridge}
              previewSamples={session.bridge.previewSamples}
              resultsTarget={historyEl}
              onResults={setHasResults}
            />
          ) : (
            <section aria-labelledby="session-h">
              <h2 id="session-h">Session</h2>
              <p>Sessions need the training core (WASM). It is loading, or it failed: see Core (WASM) at the end of this page for the reason and Retry.</p>
            </section>
          )}
          <WasmStatus />
        </View>

        <View at="/history" path={path} title="History">
          <div ref={setHistoryEl} />
          {!hasResults && (
            <p>
              No results yet. Finish a round on <Link to="/train">Train</Link> and its graphs and metrics appear here. They
              are kept in this tab's memory only and are gone when you reload.
            </p>
          )}
        </View>

        <View at="/guide" path={path} title="Guide">
          <GuideContent />
        </View>
      </main>
      <footer data-testid="app-version">Version {VERSION} ({COMMIT})</footer>
    </>
  );
}
