// The app's screens (R-044, R-046): one shell that shows the session's state. No router; the state decides.
import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { apkUrl } from '@web/companion/apk';
import { Button, Sheet } from '@web/ui/components';
import { History } from './History';
import { Remote } from './Remote';
import { Results } from './SecondScreen';
import { Setup } from './Setup';
import { RETRYABLE, type Problem, type Session, type State } from './session';

const APP_SETTINGS = 'Settings > Apps > Trail Braking Trainer > Permissions';
const PROBLEM: Record<Problem, string> = {
  code: 'This code expired or was already used. Show a new one on your PC.',
  cancelled: 'Pairing was cancelled on your PC. Scan a new code.',
  denied: 'Your PC declined this phone.',
  expired: 'The code timed out. Scan a new one.',
  unpaired: 'Unpaired. Pair again.',
  network: 'No connection. Is this phone online?',
  busy: 'Too many tries. Wait a moment.',
  server: 'Something went wrong.',
  name: "Your PC didn't accept this device name. Change it in Settings.",
  foreign: "That's not a pairing code from the trainer.",
  camera: `Camera access is off. Turn it on in Android ${APP_SETTINGS} > Camera.`,
  scanner: "The camera didn't start. Try again.",
  storage: "This phone couldn't save the pairing. Scan a new code.",
  unreadable: "This phone couldn't read its pairing. Retry, or scan a new code.",
  removed: 'Unpaired.',
  left: 'Unpaired here. Also remove this phone from your account on the PC.',
};

const GRADIENT = [1, 2, 3, 4];
/** The trainer's mark: a braking trail through a corner. `live`: the trail runs while the app is busy. */
function Trail({ live, className }: { live?: boolean; className?: string }) {
  const id = `g${useId().replace(/\W/g, '')}`;
  return (
    <svg className={`trail ${className ?? ''}`} viewBox="0 0 32 32" aria-hidden="true">
      <linearGradient id={id} x1="0" y1="1" x2="1" y2="0">
        {GRADIENT.map((n) => <stop key={n} className={`grad-${n}`} offset={`${(n - 1) * 33}%`} />)}
      </linearGradient>
      <path className="trail__road" d="M5 27 C 5 15, 10 8, 27 6" />
      <path className={live ? 'trail__line is-live' : 'trail__line'} d="M5 27 C 5 15, 10 8, 27 6" stroke={`url(#${id})`} />
      <circle cx="27" cy="6" r="2.6" fill={`url(#${id})`} />
    </svg>
  );
}

/** Title, a few words, and actions within thumb reach. A new title takes the focus, so a screen reader follows along. */
function Screen({ title, art, actions, children }: { title: string; art?: ReactNode; actions?: ReactNode; children?: ReactNode }) {
  const h = useRef<HTMLHeadingElement>(null);
  useEffect(() => h.current?.focus({ preventScroll: true }), [title]);
  return (
    <main className="screen">
      <div className="screen__body">
        {art}
        <h1 ref={h} tabIndex={-1}>{title}</h1>
        {children}
      </div>
      <div className="screen__actions">{actions}</div>
    </main>
  );
}

function Pair({ problem, session }: { problem?: Problem; session: Session }) {
  const retry = RETRYABLE.includes(problem);
  return (
    <Screen
      title="Pair with your PC"
      art={<span className="finder"><Trail /></span>}
      actions={
        <>
          <p className="notice" role="status" data-tone={problem === 'removed' ? 'info' : undefined}>{problem && PROBLEM[problem]}</p>
          {retry && <Button keycap="signal" className="big" onClick={session.retry}>Retry</Button>}
          {problem === 'camera' && <Button keycap="signal" className="big" onClick={session.openSettings}>Open Android settings</Button>}
          <Button keycap={retry || problem === 'camera' ? 'default' : 'signal'} className="big" onClick={session.scan}>Scan code</Button>
        </>
      }
    >
      <p className="lede">In the trainer on your PC, sign in, choose Pair a phone and scan the code.</p>
    </Screen>
  );
}

function Confirm({ confirm, offline, session }: { confirm: string; offline: boolean; session: Session }) {
  return (
    <Screen
      title="Same number?"
      actions={
        <>
          <p className="notice" role="status">{offline && 'No connection. Still trying.'}</p>
          <Button className="big" keycap="default" onClick={session.cancel}>Cancel</Button>
        </>
      }
    >
      {/* Android's text size may make it wider than the screen: shrink it, the number must stay on one line. */}
      <p className="confirm num" role="img" aria-label={[...confirm].join(' ')} ref={(el) => el?.style.setProperty('transform', el.scrollWidth > el.clientWidth ? `scale(${el.clientWidth / el.scrollWidth})` : 'none')}>{confirm}</p>
      <p className="lede">Check that your PC shows the same number, then click Allow.</p>
    </Screen>
  );
}

const WHY: Record<Extract<State, { view: 'connecting' }>['why'], { title: string; body?: ReactNode; stuck?: boolean }> = {
  searching: { title: 'Connecting to your PC' },
  'pc-offline': { title: 'Waiting for your PC', body: <p className="lede">Open the trainer in the browser you paired with.</p> },
  unreachable: {
    title: "Can't reach your PC on this network.",
    body: (
      <ul className="causes">
        <li>Are both on the same Wi-Fi?</li>
        <li>Guest and isolated Wi-Fi block this.</li>
        <li>Is the trainer tab open?</li>
      </ul>
    ),
    stuck: true,
  },
  offline: { title: "Can't reach the trainer site.", body: <p className="lede">Is this phone online?</p>, stuck: true },
};
function Connecting({ why, session }: { why: keyof typeof WHY; session: Session }) {
  const { title, body, stuck } = WHY[why];
  return (
    <Screen title={title} art={<Trail live className="trail--lg" />} actions={stuck && <Button keycap="signal" className="big" onClick={session.retry}>Retry</Button>}>
      {body}
      {stuck && <p className="muted">Still trying.</p>}
    </Screen>
  );
}

/** No session is running. */
const isIdle = (s: { state: string }) => ['IDLE', 'COMPLETE', 'ABORTED'].includes(s.state);

/** The remote, and between sessions what opens from it. */
function Connected({ state, session, reading, onRead }: { state: Extract<State, { view: 'connected' }>; session: Session; reading: string | null; onRead: (id: string | null) => void }) {
  const { snapshot, results, setup, history, past } = state;
  const [open, setOpen] = useState<'setup' | 'history' | null>(null);
  const idle = isIdle(snapshot);
  if (open && !(idle && setup)) setOpen(null); // a session started, maybe from the PC
  const close = () => setOpen(null);
  return (
    <>
      <Remote state={state} session={session} onResults={results ? () => onRead(results.id) : undefined}
        onSetup={setup ? () => setOpen('setup') : undefined} onHistory={setup ? () => setOpen('history') : undefined} />
      <Results results={results} open={reading !== null && reading === results?.id} onClose={() => onRead(null)} />
      {idle && setup && <Setup setup={setup} label={snapshot.label} session={session} open={open === 'setup'} onClose={close} />}
      {idle && setup && <History rows={history} past={past} session={session} open={open === 'history'} onClose={close} />}
    </>
  );
}

function View({ state, session, newer }: { state: State; session: Session; newer: string | null }) {
  const [reading, setReading] = useState<string | null>(null); // results stay open through a reconnect, never for another session
  const retry = (label: string) => <Button keycap="signal" className="big" onClick={session.retry}>{label}</Button>;
  switch (state.view) {
    case 'loading':
      return <main />;
    case 'unpaired':
      return <Pair problem={state.problem} session={session} />;
    case 'pairing':
      return state.step === 'waiting'
        ? <Confirm confirm={state.confirm} offline={state.offline} session={session} />
        : <Screen title={state.step === 'scan' ? 'Scanning' : 'Checking the code'} art={<Trail live className="trail--lg" />} actions={state.step === 'claim' && <Button className="big" keycap="default" onClick={session.cancel}>Cancel</Button>} />;
    case 'permission':
      return (
        <Screen title="Let the app reach your PC" art={<Trail className="trail--lg" />} actions={state.denied
          ? <><Button keycap="signal" className="big" onClick={session.openSettings}>Open Android settings</Button><Button keycap="default" className="big" onClick={session.retry}>Ask again</Button></>
          : retry('Continue')}>
          {state.denied
            ? <p className="lede">Without this permission the app can't connect. Turn it on under Permissions &gt; Nearby devices.</p>
            : <p className="lede">Android will ask about nearby devices. That means your PC, over your Wi-Fi, never your location.</p>}
        </Screen>
      );
    case 'connecting':
      return <Connecting why={state.why} session={session} />;
    case 'connected':
      return (
        <Connected state={state} session={session} reading={reading} onRead={setReading} />
      );
    case 'unpairing':
      return <Screen title="Unpairing" art={<Trail live className="trail--lg" />} />;
    case 'replaced':
      return (
        <Screen title="In use elsewhere" art={<Trail className="trail--lg" />} actions={retry('Use it here')}>
          <p className="lede">Another copy of this app took over the connection.</p>
        </Screen>
      );
    case 'incompatible':
      return state.update === 'app' ? (
        <Screen title="Update this app" art={<Trail className="trail--lg" />} actions={
          <>
            <a className="keycap keycap--signal big" href={apkUrl(newer ?? '')}><span className="keycap__label">Update</span></a>
            <Button className="big" keycap="default" onClick={session.retry}>Retry</Button>
          </>
        }>
          <p className="lede">The trainer on your PC is newer.</p>
        </Screen>
      ) : (
        <Screen title="Reload the trainer on your PC" art={<Trail className="trail--lg" />} actions={retry('Retry')}>
          <p className="lede">This app is newer.</p>
        </Screen>
      );
  }
}

function Settings({ session, paired, version, stuck, unpair }: { session: Session; paired: boolean; version: string; /** The last Unpair failed. */ stuck: boolean; unpair: () => void }) {
  const [name, setName] = useState(session.name);
  const [saved, setSaved] = useState<boolean | null>(null);
  const [asking, setAsking] = useState(stuck);
  const id = useId();
  return (
    <>
      <form
        className="field"
        onSubmit={(e) => {
          e.preventDefault();
          void session.rename(name).then(setSaved);
        }}
      >
        <label className="label" htmlFor={id}>Device name</label>
        <span className="namerow">
          <input id={id} className="input" value={name} maxLength={64} autoComplete="off" aria-invalid={saved === false || undefined} aria-describedby={`${id}h`}
            onChange={(e) => { setName(e.target.value); setSaved(null); }} />
          <Button type="submit" aria-disabled={name === session.name}>Save</Button>
        </span>
        <span className="hint" id={`${id}h`} role="status">{saved === null ? 'Shown on your PC the next time you pair.' : saved ? 'Saved' : 'Use 1 to 64 characters.'}</span>
      </form>
      {paired && (asking ? (
        <div className="ask">
          {stuck
            ? <p className="notice" role="alert" data-tone="err">This phone couldn't forget the pairing. Remove it from your account on the PC.</p>
            : <p>You will need a new code to use this phone again.</p>}
          <Button variant="danger" onClick={unpair}>Unpair this phone</Button>
          {/* Last, where Unpair was: a double tap keeps the pairing. */}
          <Button variant="outline" onClick={() => setAsking(false)}>Keep paired</Button>
        </div>
      ) : (
        <Button variant="outline" onClick={() => setAsking(true)}>Unpair</Button>
      ))}
      <p className="hint">App version {version}</p>
    </>
  );
}

/** The newer version, once there is one: asked when the app opens and each time it comes back to the front. */
function useUpdate(check?: () => Promise<string | null>): string | null {
  const [newer, setNewer] = useState<string | null>(null);
  useEffect(() => {
    if (!check) return;
    let live = true;
    const ask = () => document.visibilityState === 'visible' && void check().then((v) => live && v && setNewer(v));
    ask();
    document.addEventListener('visibilitychange', ask);
    return () => {
      live = false;
      document.removeEventListener('visibilitychange', ask);
    };
  }, [check]);
  return newer;
}

/** `update` must stay the same function: it is asked again whenever it changes. */
export function App({ session, version, update }: { session: Session; version: string; update?: () => Promise<string | null> }) {
  const newer = useUpdate(update);
  const state = useSyncExternalStore(session.subscribe, () => session.state);
  // Kept while the link is lost: the session goes on without the phone.
  const [busy, setBusy] = useState(false);
  if (state.view === 'connected' && busy === isIdle(state.snapshot)) setBusy(!busy);
  const [settings, setSettings] = useState(false);
  const [stuck, setStuck] = useState(false);
  const close = () => {
    setSettings(false);
    setStuck(false);
  };
  async function unpair() {
    close();
    if (await session.unpair()) return;
    setStuck(true);
    setSettings(true); // over the paired screen, with the reason and another try
  }
  return (
    <div className="app">
      <header className="top">
        {state.view === 'connected' ? <span className="top__on"><span className="lamp lamp--ok" />Connected</span> : <span className="top__name">Trail Braking Trainer</span>}
        <button type="button" className="gear" aria-label="Settings" onClick={() => setSettings(true)}>
          <svg className="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h9M17 7h3M4 17h3M11 17h9M15 4.5v5M9 14.5v5" /></svg>
        </button>
      </header>
      {newer && (['connected', 'connecting'].includes(state.view) ? !busy : ['unpaired', 'replaced'].includes(state.view)) && (
        <aside className="update" aria-label="Update">
          <span>Update available: {newer}</span>
          <a className="btn btn--primary" href={apkUrl(newer)}>Update</a>
        </aside>
      )}
      <View state={state} session={session} newer={newer} />
      <Sheet title="Settings" open={settings} onClose={close} side="bottom">
        <Settings session={session} paired={!['loading', 'unpaired', 'unpairing', 'pairing'].includes(state.view)} version={version} stuck={stuck} unpair={() => void unpair()} />
      </Sheet>
    </div>
  );
}

/** Android back: closes the top sheet or question. False when there was none. */
export function closeTopDialog(): boolean {
  const open = [...document.querySelectorAll<HTMLDialogElement>('dialog[open]')].at(-1);
  open?.close();
  return open !== undefined;
}
