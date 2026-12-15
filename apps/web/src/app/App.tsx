import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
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
import { Button, Chev, Sheet } from '../ui/components';
import { Toaster } from '../ui/toast';
import type { SessionState } from '../wasm/sessionBridge';

const VERSION = import.meta.env.VITE_APP_VERSION ?? 'dev';
const COMMIT = (import.meta.env.VITE_APP_COMMIT ?? 'unknown').slice(0, 7);
const DISPLAY_MS = 100; // ~10 Hz display refresh; samples never trigger renders
const RATE_MS = 1000; // frame rate window: long enough that timer jitter does not fake a slow source
// A frame older than this is treated as no input (source stopped/lost), so audio
// and readout never present stale values as live (spec 4.4). ponytail: fixed
// threshold; tune from hardware poll-rate evidence.
const STALE_MS = 250;

// 'test' is only reachable from the e2e-mode test driver (src/testing/driver.ts); it has no UI option.
type SourceKind = 'gamepad' | 'gt7' | 'test';
const SOURCE_LABEL: Record<SourceKind, string> = { gamepad: 'Gamepad / wheel', gt7: 'GT7 collector', test: 'Test driver' };
const RUNNING: SessionState[] = ['PREPARE', 'COUNTDOWN', 'ACTIVE', 'PAUSED', 'REST', 'SOURCE_LOST'];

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
    <section className="view" data-view={at === '/' ? 'main' : at.slice(1)} aria-labelledby={id} hidden={at !== path}>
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

/** The single source pill. Real sources stay "unverified"; the e2e test driver is marked "test". */
export function SourcePill({ source }: { source: SourceKind }) {
  return (
    <span className="badge" data-testid="source-pill">
      <span className="lamp" aria-hidden="true" />
      {SOURCE_LABEL[source]}
      <span className="badge__suffix">{source === 'test' ? 'test' : 'unverified'}</span>
    </span>
  );
}

export function App() {
  const [source, setSource] = useState<SourceKind>('gamepad');
  const [menuOpen, setMenuOpen] = useState(false);
  const [runState, setRunState] = useState<SessionState>('IDLE');
  const [view, setView] = useState<View | null>(null);
  const [svc] = useState(() => createServices());
  const [session, setSession] = useState<{ runner: SessionRunner; bridge: SessionBridge } | null>(null);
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
  const audioState = useSyncExternalStore(
    (cb) => svc.sonify.onState(cb),
    () => svc.sonify.state,
  );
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
    svc.hook?.driver?.stop(); // e2e only: a real source replaces the test driver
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
      setRunState(svc.runnerRef.current?.getSnapshot().state ?? 'IDLE');
    }, DISPLAY_MS);
    return () => clearInterval(tick);
  }, [source, getLatestFrame, svc]);

  // e2e build only: the synthetic input driver on window.__tbtTest. MODE is replaced at build time,
  // so production drops this branch and the dynamic import with it (make test-e2e greps dist).
  useEffect(() => {
    if (import.meta.env.MODE === 'e2e' && svc.hook) {
      const hook = svc.hook;
      let off: (() => void) | undefined;
      let live = true;
      void import('../testing/driver').then(({ installDriver }) => {
        if (!live) return;
        off = installDriver(hook, {
          onFrame,
          select: () => { setSource('test'); setView(null); },
          target: () => {
            const s = svc.runnerRef.current?.getSnapshot();
            return s?.state === 'ACTIVE' ? (s.target?.values ?? (s.selfPaced ? s.terminalTargets : undefined)) : undefined;
          },
        });
      });
      return () => { live = false; off?.(); };
    }
  }, [svc, onFrame]);

  const dispatch = (c: 'pause' | 'resume' | 'stop') => svc.runnerRef.current?.dispatcher.dispatch(c, 'ui');
  const closeMenu = () => setMenuOpen(false);
  const pill = <SourcePill source={source} />;

  return (
    <>
      <a className="skip" href="#content">Skip to content</a>
      <header className="hdr">
        <div className="hdr__in">
          <Link to="/" className="brand" label={`${APP_NAME}, Main`}>
            <svg className="brand__mark" viewBox="0 0 32 32" aria-hidden="true">
              <path className="brand__road" d="M5 27 C 5 15, 10 8, 27 6" />
              <path className="brand__trail" d="M5 27 C 5 15, 10 8, 27 6" />
              <circle className="brand__dot" cx="27" cy="6" r="2.6" />
            </svg>
            <span className="brand__name">{APP_NAME}</span>
          </Link>
          <nav className="nav" aria-label="Primary">
            <ul className="nav__list">
              {ROUTES.map((r) => (
                <li key={r.path}>
                  <Link to={r.path} current={r.path === path}>{r.label}</Link>
                </li>
              ))}
            </ul>
          </nav>
          <div className="hdr__status">{pill}</div>
          <Button variant="outline" size="sm" className="hdr__menu" onClick={() => setMenuOpen(true)}>
            <svg className="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" /></svg>Menu
          </Button>
        </div>
        <details className="notice">
          <summary className="notice__strip">
            <span className="notice__text"><strong>Pre-release:</strong> hardware unverified; results stay in this tab only.</span>
            <span className="notice__more">Full note<Chev /></span>
          </summary>
          <p className="notice__full">
            Wheels, pedals, speech and sounds are unverified until recorded in docs/validation-log.md. GT7 uses the
            gt7-telemetry-collector v0.3.0 stream (gt7.inputs.v1), not yet verified with a live PS5, and GT7 steering is
            unavailable. Session results stay in this tab's memory only and are gone on reload.
          </p>
        </details>
      </header>
      <Sheet title="Menu" side="left" open={menuOpen} onClose={closeMenu}>
        <nav aria-label="Views (menu)">
          <ul className="navsheet">
            {ROUTES.map((r) => (
              <li key={r.path}>
                <Link to={r.path} current={r.path === path} onNavigate={closeMenu}>{r.label}</Link>
              </li>
            ))}
          </ul>
        </nav>
        <div className="navsheet__status">{pill}</div>
      </Sheet>
      <main id="content">
        <View at="/" path={path} title={APP_NAME}>
          <MainContent />
        </View>

        <View at="/device" path={path} title="Device">
          <fieldset className="sources">
            <legend>Input source</legend>
            <label>
              <input type="radio" name="source" checked={source === 'gamepad'} onChange={() => selectSource('gamepad')} />
              Gamepad / wheel
            </label>
            <label>
              <input type="radio" name="source" checked={source === 'gt7'} onChange={() => selectSource('gt7')} />
              GT7 collector (gt7.inputs.v1, unverified live)
            </label>
          </fieldset>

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
      <footer className="foot">
        <p className="tnum" data-testid="app-version">Version {VERSION} ({COMMIT})</p>
      </footer>
      {RUNNING.includes(runState) && (
        <div className="cmdbar" role="group" aria-label="Session commands">
          {runState === 'PAUSED'
            ? <Button keycap="signal" onClick={() => dispatch('resume')}>Resume</Button>
            : <Button keycap="signal" onClick={() => dispatch('pause')}>Pause</Button>}
          <Button keycap="danger" onClick={() => dispatch('stop')}>Stop</Button>
        </div>
      )}
      <Toaster />
    </>
  );
}
