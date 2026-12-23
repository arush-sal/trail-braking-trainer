// The one controller behind the screens (R-044, R-046, ADR 0021): pairing, the relay socket, the LAN link and
// commands, exposed as a single state. The LAN link carries everything once open; the relay is only needed to
// (re)build it, so an open link outlives a relay outage. A link is made when the relay says the PC is online.
import type { Command } from '@web/controls/dispatcher';
import { createLink, type Link, type LinkOptions } from '@web/companion/link';
import { DETECT_MS, PROTOCOL_VERSION, type BrowserMessage, type HistorySummary, type Live, type Op, type ResultsSummary, type RoundSummary, type SetupMsg, type SnapshotMsg } from '@web/companion/protocol';
import type { SessionResults } from '@web/wasm/sessionBridge';
import type { LocalNetworkPlugin } from './native/localNetwork';
import { SITE_ORIGIN, newAttempt, pairStatus, parseQr, runPairing, unpairToken, validName, type Attempt, type Http, type PairFail } from './pairing';
import { createRelay, type Presence, type Relay, type SocketClass } from './relay';
import type { Storage } from './storage';

/** A command or a link check without a result by then has failed. */
export const ANSWER_MS = 3000;
/** The PC must be gone this long before the screen says so: reloading its page is a short gap. */
export const OFFLINE_GRACE_MS = 3000;
/** This long in the background, then the connection closes to save battery. Newer Androids freeze the app sooner (Android 17: 10-15 s). */
export const SLEEP_MS = 60_000;

/** Live values older than this are gone, not shown as if they were current. */
export const LIVE_STALE_MS = 2500;

/** A finished session, the last one or a past one. Its charts arrive round by round, in order: `charts` rounds have theirs. */
export type PhoneResults = { id: string; results: SessionResults; charts: number };
export type Ready = Extract<BrowserMessage, { type: 'ready' }>;
/** What the scanner returned; null: the user closed it. */
export type Scan = { text: string } | { problem: 'camera' | 'scanner' } | null;
/**
 * Why there is no pairing (or none any more). network, busy and server can be retried with the same code.
 * unreadable: this phone may be paired, but its store did not answer; Retry reads it again.
 * unpaired: the server no longer knows this phone. removed: Unpair, done on the server too. left: Unpair, but
 * the server did not confirm, so the phone may still be on the account.
 */
export type Problem = PairFail | 'foreign' | 'camera' | 'scanner' | 'storage' | 'unreadable' | 'unpaired' | 'removed' | 'left';
export const RETRYABLE: readonly (Problem | undefined)[] = ['network', 'busy', 'server', 'unreadable'];

export type State =
  | { view: 'loading' }
  | { view: 'unpaired'; problem?: Problem }
  | { view: 'pairing'; step: 'scan' | 'claim' }
  | { view: 'pairing'; step: 'waiting'; confirm: string; offline: boolean }
  /** Android's local-network permission is missing: not asked yet, or refused. */
  | { view: 'permission'; denied: boolean }
  /** offline: this phone can't reach the site. pc-offline: the PC isn't there. unreachable: no LAN route. All keep trying. */
  | { view: 'connecting'; why: 'searching' | 'offline' | 'pc-offline' | 'unreachable' }
  /**
   * round: the one just finished, while resting. results: the session just finished. setup: null from a site that
   * is too old for it. history: the list, once asked for. past: the opened past session.
   */
  | { view: 'connected'; ready: Ready; snapshot: SnapshotMsg; round: RoundSummary | null; results: PhoneResults | null; setup: SetupMsg | null; history: HistorySummary[] | null; past: PhoneResults | null }
  /** Another copy of this phone took over; Retry takes it back. */
  | { view: 'replaced' }
  | { view: 'unpairing' }
  | { view: 'incompatible'; update: 'app' | 'site' };

export type SessionDeps = {
  http: Http;
  storage: Storage;
  scan: () => Promise<Scan>;
  localNetwork: LocalNetworkPlugin;
  keepAwake: (on: boolean) => void;
  /** Loads the app's page again. The token is stored, so it connects by itself. */
  reload: () => void;
  WebSocket: SocketClass;
  createLink?: (o: LinkOptions<'phone'>) => Link<'phone'>;
  appVersion: string;
  /** Device name until the user sets one. */
  defaultName: string;
};

type Result = { ok: boolean; reason?: string };
const REFUSED: Record<string, string> = {
  hidden: 'Bring the trainer tab to the front on your PC.',
  'audio-locked': 'Click Enable sound on your PC.',
  'not-allowed': 'Not available right now.',
  unsupported: 'Update the trainer site.',
  'session-running': 'Stop the session first.',
  'no-gamepad': 'Choose Direct Device on your PC.',
  'not-mapped': 'Detect this control first.',
  'no-movement': 'No movement seen. Try again.',
  'no-reading': 'No reading from this control.',
  'not-found': "It's no longer on your PC.",
  'history-unavailable': "Your PC can't open its history.",
  newer: 'Reload the trainer on your PC.',
};
const NO_ANSWER = 'No answer from your PC.';
const words = (reason: string | undefined) => (Object.hasOwn(REFUSED, reason ?? '') ? REFUSED[reason!]! : null);
const RUNNING: readonly SnapshotMsg['state'][] = ['PREPARE', 'COUNTDOWN', 'ACTIVE', 'REST', 'PAUSED', 'SOURCE_LOST'];

const LIVE: readonly SnapshotMsg['state'][] = ['COUNTDOWN', 'ACTIVE', 'REST'];
const OVER: readonly SnapshotMsg['state'][] = ['COMPLETE', 'ABORTED'];

const withoutCharts = (id: string, r: ResultsSummary): PhoneResults => ({ id, results: { ...r, rounds: r.rounds.map((x) => ({ ...x, display: {} })) }, charts: 0 });
/** The next round's charts, if they are this session's. */
function withCharts(r: PhoneResults | null, m: Extract<BrowserMessage, { type: 'roundTraces' }>): PhoneResults | null {
  if (r?.id !== m.id || m.index !== r.charts || !r.results.rounds[m.index]) return r;
  const rounds = r.results.rounds.with(m.index, { ...r.results.rounds[m.index]!, display: m.display, shape: m.shape });
  return { id: r.id, results: { ...r.results, rounds }, charts: m.index + 1 };
}

export function createSession(d: SessionDeps) {
  const makeLink = d.createLink ?? createLink;
  const subs = new Set<() => void>();
  let state: State = { view: 'loading' };
  let name = d.defaultName;
  let token: string | null = null;
  let front = true;
  let asleep = false; // out of sight for SLEEP_MS: no connection until the app is back in front
  let sleep: ReturnType<typeof setTimeout> | undefined;
  let awake = false;
  let run = 0; // bumped by every teardown: a stale async step sees another run and quits
  let pairing: AbortController | null = null;
  let attempt: Attempt | null = null;
  let relay: Relay | null = null;
  let pcGone = false;
  let grace: ReturnType<typeof setTimeout> | undefined;
  let link: Link<'phone'> | null = null;
  let address: string | null = null; // this phone's, when the page opened
  let toLink: ((m: unknown) => void) | null = null;
  let ready: Ready | null = null;
  let snapshot: SnapshotMsg | null = null;
  let round: RoundSummary | null = null;
  let results: PhoneResults | null = null;
  let setup: SetupMsg | null = null;
  let history: HistorySummary[] | null = null;
  let past: PhoneResults | null = null;
  let wanted: string | null = null; // the past session on screen; its data may take a while
  let idleLive = false; // a screen shows live values while no session runs
  let live: Live | null = null;
  let liveEnd: ReturnType<typeof setTimeout> | undefined;
  const liveSubs = new Set<() => void>();
  let seq = 0;
  const waiting = new Map<string, (r: Result | null) => void>();

  function set(s: State) {
    state = s;
    const on = front && s.view === 'connected' && RUNNING.includes(s.snapshot.state);
    if (on !== awake) d.keepAwake((awake = on));
    subs.forEach((f) => f());
  }

  // ---- pairing ----

  async function scan() {
    if (state.view !== 'unpaired') return;
    set({ view: 'pairing', step: 'scan' });
    const r = await d.scan();
    if (!r) return set({ view: 'unpaired' });
    if ('problem' in r) return set({ view: 'unpaired', problem: r.problem });
    const code = parseQr(r.text);
    if (!code) return set({ view: 'unpaired', problem: 'foreign' });
    attempt = newAttempt(code, name);
    await pair();
  }

  async function pair() {
    const a = attempt!;
    const { signal } = (pairing = new AbortController());
    if (!a.confirm) set({ view: 'pairing', step: 'claim' });
    const r = await runPairing(a, { http: d.http, signal, onWaiting: (confirm, offline) => set({ view: 'pairing', step: 'waiting', confirm, offline }) });
    // Cancelled: end the pending phone too. Only now, so a claim that was still out has landed first.
    if (!r) return void unpairToken(d.http, a.token);
    if ('fail' in r) return set({ view: 'unpaired', problem: r.fail });
    attempt = null;
    token = r.token; // before the save: Unpair needs it from here on
    const mine = run;
    set({ view: 'connecting', why: 'searching' });
    const saved = await d.storage.setToken(r.token).then(() => true, () => false);
    if (run !== mine) return; // unpaired meanwhile
    if (saved) return connect();
    token = null;
    void unpairToken(d.http, r.token); // allowed on the PC, but lost here
    set({ view: 'unpaired', problem: 'storage' });
  }

  // ---- connection ----

  /**
   * Local-network permission first, then the relay; the link follows once the PC is online. Android's own
   * prompt is alarming ("determine the relative position of nearby devices"), so the app explains it first
   * and asks only on a tap (ask).
   */
  async function connect(ask = false) {
    teardown();
    const r = run;
    if (state.view !== 'permission') set({ view: 'connecting', why: 'searching' });
    // Unreadable counts as granted: a missing permission then only shows as "can't reach".
    const grant = await (ask ? d.localNetwork.request() : d.localNetwork.check()).then((g) => g.state, () => 'granted' as const);
    if (r !== run || asleep) return; // asleep: setActive connects
    if (grant !== 'granted') return set({ view: 'permission', denied: grant === 'denied' });
    set({ view: 'connecting', why: 'searching' });
    relay = createRelay({
      url: `${SITE_ORIGIN.replace(/^http/, 'ws')}/api/relay`, token: token!, WebSocket: d.WebSocket,
      check: () => pairStatus(d.http, token!),
      onSignal: (m) => toLink?.(m),
      onChange: presence,
      onEnd: (why) => {
        if (why === 'unpaired') return void revoked();
        teardown();
        set({ view: 'replaced' });
      },
    });
    refresh();
  }

  function presence(said?: Presence) {
    if (said) {
      clearTimeout(grace);
      pcGone = false;
      if (said === 'offline') grace = setTimeout(() => ((pcGone = true), refresh()), OFFLINE_GRACE_MS);
      else void checkLink();
    }
    refresh();
  }

  /**
   * The WebView can go on offering the address the phone had before Wi-Fi reconnected (seen on Android 17),
   * and the PC then calls a dead one. Only a new page reads the addresses again.
   * ponytail: compares the default network's IPv4 only; Retry starts a new page for anything else that got stale.
   */
  async function checkAddress() {
    const r = run;
    const now = await d.localNetwork.address().then((a) => a.address, () => null);
    if (now === null) return;
    address ??= now;
    if (r !== run) return; // unpairing, replaced or starting over meanwhile
    if (now && now !== address && front) d.reload(); // out of sight: setActive starts a link again
  }

  /** A fresh link offers at once, without waiting for the old one's retry timer. */
  function startLink() {
    dropLink();
    void checkAddress();
    // Every link numbers its attempts from 1: an offset of its own keeps late signals of an earlier link out.
    const base = Math.floor(Math.random() * 9e8);
    const l = (link = makeLink({
      role: 'phone', appVersion: d.appVersion,
      signal: {
        up: () => relay?.browser === 'online',
        send: (m) => relay?.send({ ...m, epoch: m.epoch + base }),
        onMessage: (cb) => {
          const sink = (m: unknown) => {
            const s = m as { epoch?: unknown };
            if (typeof s.epoch === 'number') cb({ ...s, epoch: s.epoch - base });
          };
          toLink = sink;
          return () => {
            if (toLink === sink) toLink = null;
          };
        },
      },
    }));
    l.onMessage((m) => {
      switch (m.type) {
        case 'result': return waiting.get(m.id)?.(m);
        case 'live': return setLive(m);
        case 'ready': ready = m; break;
        case 'snapshot':
          snapshot = m;
          if (!LIVE.includes(m.state)) setLive(null);
          if (m.state !== 'REST') round = null;
          if (!OVER.includes(m.state)) results = null;
          break;
        // Large results can arrive after the snapshot of the next session: then they are not wanted any more.
        case 'roundResult': if (snapshot?.state === 'REST') round = m.result; break;
        case 'sessionResults': if (snapshot && OVER.includes(snapshot.state)) results = withoutCharts(m.id, m.results); break;
        // The session just finished can be open from the list as well: each takes the round it waits for.
        case 'roundTraces': results = withCharts(results, m); past = withCharts(past, m); break;
        case 'setup': setup = m; break;
        case 'historyList': history = m.items; break;
        case 'historyItem': if (m.id === wanted) past = withoutCharts(m.id, m.results); break;
        default: return;
      }
      refresh();
    });
    l.onState((s) => {
      if (link !== l) return;
      if (s !== 'open') forget();
      if (s === 'failed') void checkAddress(); // it tries again by itself, but only with the addresses it knows
      refresh();
    });
  }

  function setLive(m: Live | null) {
    clearTimeout(liveEnd);
    if (m) liveEnd = setTimeout(setLive, LIVE_STALE_MS, null);
    if (m === live) return;
    live = m;
    liveSubs.forEach((f) => f());
  }

  /** What the PC said is stale once its link is gone. */
  function forget() {
    ready = snapshot = round = results = setup = history = past = null;
    wanted = null;
    idleLive = false;
    setLive(null);
    waiting.forEach((settle) => settle(null));
  }
  function dropLink() {
    const l = link;
    link = null;
    l?.close();
    forget();
  }
  function teardown() {
    run++;
    clearTimeout(grace);
    pcGone = false;
    relay?.close();
    relay = null;
    dropLink();
  }

  function refresh() {
    if (!relay) return;
    if (link?.state === 'open' && ready && snapshot) return set({ view: 'connected', ready, snapshot, round, results, setup, history, past });
    if (link && link.incompatible !== null) return set({ view: 'incompatible', update: link.incompatible > PROTOCOL_VERSION ? 'app' : 'site' });
    set({ view: 'connecting', why: relay.failed ? 'offline' : pcGone ? 'pc-offline' : link?.state === 'failed' ? 'unreachable' : 'searching' });
  }

  /** Try everything again now. */
  function kick() {
    relay?.wake();
    if (relay?.browser === 'online') startLink();
    refresh();
  }

  async function start() {
    void checkAddress();
    name = (await d.storage.name().catch(() => null)) ?? name;
    try {
      token = await d.storage.token();
    } catch {
      return set({ view: 'unpaired', problem: 'unreadable' });
    }
    if (token) await connect();
    else set({ view: 'unpaired' });
  }

  /** The server ended this token: if it can't be deleted here, the next start only gets the same 401. */
  async function revoked() {
    teardown();
    token = null;
    set({ view: 'unpaired', problem: 'unpaired' });
    await d.storage.clearToken().catch(() => undefined);
  }

  // ---- messages ----

  /** The PC's result for this id; null when none comes. */
  const answer = (id: string, wait = ANSWER_MS) =>
    new Promise<Result | null>((done) => {
      const settle = (r: Result | null) => {
        clearTimeout(t);
        waiting.delete(id);
        done(r);
      };
      const t = setTimeout(settle, wait, null);
      waiting.set(id, settle);
    });

  /** An open link must still answer (a reloaded PC page, a phone back from sleep); the PC answers any op by id, and this one repeats what it knows. */
  async function checkLink() {
    const l = link;
    if (l?.state !== 'open') return startLink();
    const id = `p${++seq}`;
    l.send({ type: 'op', id, kind: 'liveIdle', on: idleLive });
    if ((await answer(id)) || link !== l || l.state !== 'open') return;
    dropLink();
    kick();
  }

  /** Asks the PC; null when no answer came. */
  async function ask(m: { type: 'command'; cmd: Command } | ({ type: 'op' } & Op), wait?: number): Promise<Result | null> {
    const id = `${m.type[0]}${++seq}`;
    const r = link?.send({ ...m, id }) ? await answer(id, wait) : null;
    if (!r && link?.state === 'open') void checkLink();
    return r;
  }
  /** Resolves once the PC answered: null when it did it, otherwise why not, in plain words. */
  async function op(o: Op): Promise<string | null> {
    const r = await ask({ type: 'op', ...o }, o.kind === 'detect' ? DETECT_MS + ANSWER_MS : undefined);
    if (!r) return NO_ANSWER;
    if (!r.ok) return words(r.reason) ?? (o.kind === 'setDrill' && r.reason ? r.reason : "That didn't work on your PC."); // setDrill: the core names the field
    if (o.kind === 'historyDelete' && history) {
      history = history.filter((h) => h.id !== o.session);
      refresh();
    }
    return null;
  }
  function closePast() {
    wanted = past = null;
    refresh();
  }

  return {
    get state() {
      return state;
    },
    get name() {
      return name;
    },
    subscribe(cb: () => void) {
      subs.add(cb);
      return () => void subs.delete(cb);
    },

    /** Inputs and target now, or null; apart from `state`, because they change ten times a second. */
    live: {
      get: () => live,
      subscribe(cb: () => void) {
        liveSubs.add(cb);
        return () => void liveSubs.delete(cb);
      },
    },

    start,

    scan: () => void scan(),
    /** Leave pairing (Cancel, or Android back). False when there is nothing to leave; the scanner has its own Cancel. */
    cancel(): boolean {
      if (state.view !== 'pairing' || state.step === 'scan') return false;
      pairing?.abort();
      attempt = null;
      set({ view: 'unpaired' });
      return true;
    },
    retry() {
      if (state.view === 'unpaired') void (attempt ? pair() : start());
      else if (state.view === 'permission') void connect(true);
      else if (state.view === 'replaced') void connect();
      else if (link?.state === 'failed') d.reload();
      else kick();
    },
    openSettings: () => void d.localNetwork.openSettings().catch(() => undefined),

    /** Resolves once the PC answered: null when it did it, otherwise why not, in plain words. */
    async command(cmd: Command): Promise<string | null> {
      const r = await ask({ type: 'command', cmd });
      if (!r) return NO_ANSWER;
      if (r.ok || r.reason === 'duplicate') return null; // duplicate: the same command was just taken
      return words(r.reason) ?? "That didn't work on your PC.";
    },

    op,
    /** Live values while no session runs, for as long as a screen shows them. */
    idle(on: boolean) {
      if (link?.state !== 'open') return;
      idleLive = on;
      void ask({ type: 'op', kind: 'liveIdle', on });
    },
    /** Opens a past session: it appears as `past`, its charts follow. */
    async openPast(id: string): Promise<string | null> {
      wanted = id;
      past = null;
      const why = await op({ kind: 'historyGet', session: id });
      if (why && wanted === id) wanted = null;
      return why;
    },
    closePast,

    /**
     * The server first, while the token is still known; then this phone forgets it, whatever the server said.
     * False: neither worked, so a working token remains. The phone is still paired, and connects again.
     */
    async unpair(): Promise<boolean> {
      const t = token;
      if (!t) return true;
      teardown();
      set({ view: 'unpairing' });
      const ended = await unpairToken(d.http, t);
      const forgotten = await d.storage.clearToken().then(() => true, () => false);
      if (!ended && !forgotten) {
        void connect();
        return false;
      }
      token = null;
      set({ view: 'unpaired', problem: ended ? 'removed' : 'left' });
      return true;
    },
    /** Sent at the next pairing. False when the name is not valid or could not be saved. */
    async rename(v: string): Promise<boolean> {
      const n = validName(v);
      if (!n) return false;
      try {
        await d.storage.setName(n);
      } catch {
        return false;
      }
      name = n;
      set({ ...state });
      return true;
    },

    /** The app came to the front or left it. In front: check everything now, without waiting for a timer. */
    setActive(on: boolean) {
      front = on;
      set(state); // screen on or off
      clearTimeout(sleep);
      if (!on) {
        sleep = setTimeout(() => {
          asleep = true;
          if (!relay) return;
          teardown();
          set({ view: 'connecting', why: 'searching' });
        }, SLEEP_MS);
        return;
      }
      const slept = asleep;
      asleep = false;
      // permission: maybe allowed in Android settings
      if (state.view === 'permission' || (slept && state.view === 'connecting')) return void connect();
      relay?.wake();
      if (relay?.browser === 'online' || link?.state === 'open') void checkLink();
    },
  };
}
export type Session = ReturnType<typeof createSession>;
