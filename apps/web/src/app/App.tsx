import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { MAX_FRAME_GAP_MS, type InputFrame } from '../input/types';
import { GamepadHost, WithGamepad } from '../features/device/GamepadHost';
import { SettingsSheet } from '../features/settings/SettingsSheet';
import { isLive } from './live';
import { useSoundCheck } from '../features/device/SoundCheck';
import { DeviceView, SOURCE_NAME } from '../features/device/DeviceView';
import type { DeviceInfo, Mappings } from '../input/gamepad/adapter';
import { CommandBar, TrainView, keysFor } from '../features/train/TrainView';
import { createSessionRunner, type RunnerSnapshot, type SessionRunner } from '../features/session/sessionRunner';
import { WasmStatus } from '../wasm/WasmStatus';
import { coreBridge } from '../wasm/coreBridge';
import { createSessionBridge, type SessionBridge } from '../wasm/sessionBridge';
import { createServices } from './services';
import { NAV_ROUTES, ROUTES, usePath, useSearch, type Path } from './route';
import { FeedbackView } from '../features/feedback/FeedbackView';
import { collectDetails } from '../features/feedback/details';
import { kindFrom } from '../features/feedback/client';
import { AccountView } from '../features/account/AccountView';
import { EmailView } from '../features/account/EmailView';
import { PairHint } from '../features/account/PairHint';
import { PairNotice, PrivacyContent } from '../features/account/pages';
import { ACCOUNTS_PUBLIC, createAccount, headerLabel, useAccount } from '../features/account/client';
import { PhoneHint } from '../phone/PhoneHint';
import { GuideContent, HistoryEmpty, Link, MainContent } from './views';
import { PastSessions } from '../features/history/PastSessions';
import { Button, Sheet } from '../ui/components';
import { toast, Toaster } from '../ui/toast';
import type { Snapshot } from '../wasm/sessionBridge';

const VERSION = import.meta.env.VITE_APP_VERSION ?? 'dev';
const COMMIT = (import.meta.env.VITE_APP_COMMIT ?? 'unknown').slice(0, 7);
const REPO = 'https://github.com/arush-sal/trail-braking-trainer';
const DISPLAY_MS = 100; // ~10 Hz display refresh; samples never trigger renders
const RATE_MS = 1000; // frame rate window: long enough that timer jitter does not fake a slow source
// A frame older than this is treated as no input (source stopped/lost), so audio
// and readout never present stale values as live (spec 4.4). The core's frame-gap
// limit, so a frame it still accepts is never shown as stale (ADR 0016).
const STALE_MS = MAX_FRAME_GAP_MS;

// 'test' is only reachable from the e2e-mode test driver (src/testing/driver.ts); it has no UI option.
type SourceKind = 'gamepad' | 'gt7' | 'test';

/** Normalized live values (null = unavailable, rendered n/a, never 0: spec 4.1) and the frame rate. */
type View = { brake: number | null; steering: number | null; throttle: number | null; hz: number; live: boolean };
const IDLE_SNAP: Snapshot = { apiVersion: 1, state: 'IDLE', round: 0, rounds: 0, roundsDone: 0 };
const NO_VALUES = { brake: null, steering: null, throttle: null };
const APP_NAME = 'Trail Braking Trainer';

/** One page of the app. All views stay mounted (sources, session, audio keep running); inactive ones are hidden. */
function View({ at, path, title, children }: { at: Path; path: Path; title: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <section className="view" data-view={at === '/' ? 'main' : at.slice(1)} aria-labelledby={id} hidden={at !== path}>
      <h1 id={id} tabIndex={-1}>{title}</h1>
      {children}
    </section>
  );
}

/** Red, orange, yellow, purple (tokens --grad-1..4). Stops are classes, so no inline style (CSP). */
function Grad({ id }: { id: string }) {
  return (
    <defs>
      <linearGradient id={id} x1="0" y1="1" x2="1" y2="0">
        <stop offset="0" className="grad-1" /><stop offset=".35" className="grad-2" /><stop offset=".65" className="grad-3" /><stop offset="1" className="grad-4" />
      </linearGradient>
    </defs>
  );
}
/** useId, minus the colons: each copy of an icon gets its own gradient id. */
const useGradId = () => `g${useId().replaceAll(':', '')}`;

function BrandMark() {
  const id = useGradId();
  return (
    <svg className="brand__mark" viewBox="0 0 32 32" aria-hidden="true" data-testid="brand-mark">
      <Grad id={id} />
      <path className="brand__road" d="M5 27 C 5 15, 10 8, 27 6" />
      <path className="brand__trail" d="M5 27 C 5 15, 10 8, 27 6" stroke={`url(#${id})`} />
      <circle cx="27" cy="6" r="2.6" fill={`url(#${id})`} />
    </svg>
  );
}

function GearIcon() {
  const id = useGradId();
  return (
    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true" data-testid="gear-icon">
      <Grad id={id} />
      <g stroke={`url(#${id})`}>
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
      </g>
    </svg>
  );
}

/** The single source pill: the source and its live state (frames inside the stale window); the e2e test driver says "test". */
const sourceState = (source: SourceKind, live: boolean) => (source === 'test' ? 'test' : live ? 'connected' : source === 'gt7' ? 'not connected' : 'no input');
const sourceLabel = (source: SourceKind, live: boolean) => `Input: ${SOURCE_NAME[source]}, ${sourceState(source, live)}`;
const lampClass = (source: SourceKind, live: boolean) => (live && source !== 'test' ? 'lamp lamp--ok' : 'lamp');

/** Phones (the pill is hidden there): just the status dot, with the same accessible name. */
export function SourceDot({ source, live }: { source: SourceKind; live: boolean }) {
  return <span className={`${lampClass(source, live)} hdr__dot`} role="img" aria-label={sourceLabel(source, live)} data-testid="source-dot" />;
}

export function SourcePill({ source, live }: { source: SourceKind; live: boolean }) {
  const state = sourceState(source, live);
  return (
    <span className="badge" data-testid="source-pill" role="group" aria-label={sourceLabel(source, live)}>
      <span className={lampClass(source, live)} aria-hidden="true" />
      {SOURCE_NAME[source]}
      <span className="badge__suffix">{state}</span>
    </span>
  );
}

export function App() {
  const [svc] = useState(() => createServices());
  const [account] = useState(() => createAccount());
  const acct = useAccount(account);
  const [source, setSource] = useState<SourceKind>(svc.setup.source); // restored from the saved setup
  const [menuOpen, setMenuOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [pairHint, setPairHint] = useState(false); // set by signing in, until dismissed or reloaded
  const [snap, setSnap] = useState<RunnerSnapshot>(IDLE_SNAP);
  const [view, setView] = useState<View | null>(null);
  const [session, setSession] = useState<{ runner: SessionRunner; bridge: SessionBridge } | null>(null);
  const path = usePath();
  useEffect(() => account.load(path.startsWith('/account')), [account, path]);
  const search = useSearch();
  // A cold load of e.g. /guide#privacy: the app mounts after a dynamic import, so scroll once it has.
  useEffect(() => { if (location.hash) requestAnimationFrame(() => document.getElementById(location.hash.slice(1))?.scrollIntoView()); }, []);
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
  const soundOff = useSyncExternalStore((cb) => svc.sonify.onState(cb), () => svc.sonify.muted);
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
  useEffect(() => svc.setup.watch(window), [svc]);
  // Companion host (ADR 0021): runs only while someone is signed in, so a visitor without an account makes
  // no companion request (R-001). Allow, Unpair and Remove browser refresh the account, which gives a new
  // signedIn state: refresh() starts an idle host and re-checks the phones of a running one.
  const [phone] = useState(() => svc.companion());
  useEffect(() => {
    if (acct.status === 'signedIn') phone?.refresh();
    else if (acct.status === 'signedOut' || acct.status === 'off') phone?.stop();
  }, [phone, acct]);
  useEffect(() => phone?.onRevoked(() => void account.refresh()), [phone, account]);
  // No answer about the account yet: ask again, or a signed-in PC would leave its phone waiting until a reload.
  useEffect(() => {
    if (acct.status !== 'error') return;
    const again = () => { if (document.visibilityState === 'visible') void account.refresh(); };
    const t = setInterval(again, 30_000);
    window.addEventListener('online', again);
    document.addEventListener('visibilitychange', again);
    return () => { clearInterval(t); window.removeEventListener('online', again); document.removeEventListener('visibilitychange', again); };
  }, [acct.status, account]);
  useEffect(() => () => phone?.stop(), [phone]);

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
        const offKeep = svc.watchSession(bridge);
        setSession({ runner, bridge });
        off = () => {
          offKeep();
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
  const sound = useSoundCheck(getLatestFrame); // shared by Device step 3 and the Settings Sound sheet
  const onPads = useCallback((_: readonly DeviceInfo[], maps: Mappings) => svc.setTrainingMappings(maps), [svc]);
  const selectSource = (k: SourceKind) => {
    svc.hook?.driver?.stop(); // e2e only: a real source replaces the test driver
    setSource(k);
    svc.setup.setSource(k);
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
          ? { brake: f.brake.available ? f.brake.normalized : null, steering: f.steering.available ? f.steering.normalized : null, throttle: f.throttle.available ? f.throttle.normalized : null, hz, live: isLive(f) }
          : { brake: null, steering: null, throttle: null, hz, live: false },
      );
      setSnap(svc.runnerRef.current?.getSnapshot() ?? IDLE_SNAP);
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

  const dispatch = (c: string) => svc.runnerRef.current?.dispatcher.dispatch(c as 'pause', 'ui');
  const keys = keysFor(svc.bindings);
  const coreStatus = useMemo(() => <WasmStatus />, []);
  const closeMenu = () => setMenuOpen(false);
  const pill = <SourcePill source={source} live={view?.live ?? false} />;
  const accountLabel = headerLabel(acct);

  return (
    <GamepadHost active={source === 'gamepad'} onFrame={onFrame} onPads={onPads} saved={svc.setup.saved?.mappings} onMappings={svc.setup.setMappings} phone={svc.phoneSetup.setPad}>
      <a className="skip" href="#content">Skip to content</a>
      <header className="hdr">
        <div className="hdr__in">
          <Link to="/" className="brand" label={`${APP_NAME}, Main`}>
            <BrandMark />
            <span className="brand__name">{APP_NAME}</span>
          </Link>
          <nav className="nav" aria-label="Primary">
            <ul className="nav__list">
              {NAV_ROUTES.map((r) => (
                <li key={r.path}>
                  <Link to={r.path} current={r.path === path}>{r.label}</Link>
                </li>
              ))}
            </ul>
          </nav>
          <div className="hdr__status">{pill}</div>
          {accountLabel && <Link to="/account" className="btn btn--outline hdr__account" current={path === '/account'}>{accountLabel}</Link>}
          <button type="button" className="btn btn--outline hdr__gear" aria-label="Settings" title="Settings" aria-haspopup="dialog" onClick={() => setSettingsOpen(true)}>
            <GearIcon />
          </button>
          <SourceDot source={source} live={view?.live ?? false} />
          <Button variant="outline" size="sm" className="hdr__menu" onClick={() => setMenuOpen(true)}>
            <svg className="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" /></svg>Menu
          </Button>
        </div>
      </header>
      <Sheet title="Menu" side="left" open={menuOpen} onClose={closeMenu}>
        <nav aria-label="Views (menu)">
          <ul className="navsheet">
            {NAV_ROUTES.map((r) => (
              <li key={r.path}>
                <Link to={r.path} current={r.path === path} onNavigate={closeMenu}>{r.label}</Link>
              </li>
            ))}
            {accountLabel && <li><Link to="/account" current={path === '/account'} onNavigate={closeMenu}>{accountLabel}</Link></li>}
          </ul>
        </nav>
        <div className="navsheet__status">{pill}</div>
      </Sheet>
      <WithGamepad>
        {(g) => (
          <SettingsSheet
            open={settingsOpen} onClose={() => setSettingsOpen(false)} bindings={svc.bindings} voice={svc.voice} announcer={svc.announcer}
            setup={svc.setup} g={g} hz={view ? view.hz : null}
            sound={sound} sonify={svc.sonify} audioState={audioState} getLatestFrame={getLatestFrame} onForgotten={() => selectSource('gamepad')}
            history={svc.history}
            phone={phone}
          />
        )}
      </WithGamepad>
      <PhoneHint />
      <main id="content">
        <View at="/" path={path} title={<>Brake release, <span className="hl">trained by ear.</span></>}>
          <MainContent values={view ?? NO_VALUES} snap={snap} />
        </View>

        <View at="/device" path={path} title="Set up your rig">
          {pairHint && acct.status === 'signedIn' && <PairHint me={acct.me} account={account} onClose={() => setPairHint(false)} />}
          <WithGamepad>{(g) => (
          <DeviceView
            source={source} onSource={selectSource} values={view ?? NO_VALUES} hz={view ? view.hz : null}
            onFrame={onFrame} getLatestFrame={getLatestFrame}
            g={g} onOpenSettings={() => setSettingsOpen(true)} sonify={svc.sonify} audioState={audioState}
            sound={sound} setup={svc.setup}
          />
          )}</WithGamepad>
        </View>

        <View at="/train" path={path} title="Train">
          <TrainView
            session={session} snap={snap} values={view ?? NO_VALUES} getLatestFrame={getLatestFrame} bindings={svc.bindings}
            audioState={audioState} audioInterrupted={svc.sonify.interrupted}
            onEnableSound={() => { svc.sonify.setMuted(false); void svc.sonify.unlock(); }} soundOff={soundOff} onDisableSound={() => { svc.sonify.setMuted(true); sound.previewsOff(); }}
            visible={path === '/train'} hasResults={hasResults} historyEl={historyEl} onResults={setHasResults}
            coreStatus={coreStatus} toneStyle={svc.sonify.tones.style} history={svc.history} phoneDrills={svc.phoneSetup.setDrills}
          />
        </View>

        <View at="/history" path={path} title="Debrief">
          <div ref={setHistoryEl} />
          {!hasResults && <HistoryEmpty />}
          <PastSessions store={svc.history} />
        </View>

        <View at="/guide" path={path} title="Guide">
          <GuideContent />
        </View>

        <View at="/feedback" path={path} title="Feedback">
          <WithGamepad>{(g) => (
            <FeedbackView
              details={collectDetails({ version: VERSION, commit: COMMIT, userAgent: navigator.userAgent, source, devices: g.view.devices, mappings: g.view.mappings })}
              initialKind={kindFrom(search)}
            />
          )}</WithGamepad>
        </View>

        <View at="/account" path={path} title={acct.status === 'signedOut' ? 'Sign in' : 'Account'}>
          <AccountView account={account} />
        </View>

        <View at="/account/email" path={path} title="Sign in">
          <EmailView account={account} visible={path === '/account/email'} onSignedIn={() => { setPairHint(true); toast({ title: 'Signed in.', tone: 'ok' }); }} />
        </View>

        <View at="/pair" path={path} title="Pair a phone">
          <PairNotice />
        </View>

        <View at="/privacy" path={path} title="Privacy">
          <PrivacyContent accounts={ACCOUNTS_PUBLIC || acct.status === 'signedIn' || acct.status === 'signedOut'} />
        </View>
      </main>
      <footer className="foot">
        <p className="tnum" data-testid="app-version">Version {VERSION} ({COMMIT})</p>
        <nav className="foot__links" aria-label="Site">
          <Link to="/feedback">Feedback</Link>
          <a href={REPO} rel="noopener noreferrer">GitHub</a>
          <a href={`${REPO}/blob/master/LICENSE`} rel="noopener noreferrer">Licence (BSL 1.1)</a>
          <Link to="/privacy">Privacy</Link>
        </nav>
      </footer>
      <CommandBar snap={snap} runner={svc.runnerRef.current} keys={keys} dispatch={dispatch} />
      <Toaster />
    </GamepadHost>
  );
}
