// Browser companion host (ADR 0021, R-045/R-046): the one tab holding the Web Lock `tbt.companion.host`
// keeps the relay socket, answers each paired phone with a browser-role link, enforces the device lease
// and bridges phone commands into the session dispatcher (source 'phone'). Signed out, accounts off or
// nothing paired, it makes one GET /api/devices and stays idle: no relay socket, no WebRTC (R-001).
//
// Lease: while a phone is online it re-checks GET /api/devices every CHECK_MS, on a `revoked` push, on
// visibilitychange (to visible), `online` and wake from sleep (a poll firing WAKE_MS late). A device that
// is no longer active loses its link; 401/403/404 stops the host. Network errors never extend it: every
// link drops LEASE_MS after the last successful check, and none is made again until a check succeeds.
import type { Command, DispatchResult } from '../controls/dispatcher';
import { COMMANDS } from '../controls/dispatcher';
import type { RunnerSnapshot, SessionRunner } from '../features/session/sessionRunner';
import type { Values } from '../features/train/live';
import { compactResults, type HistoryStore } from '../history/store';
import type { RoundResult, SessionResults, SessionState } from '../wasm/sessionBridge';
import { BACKOFF_MS, createLink, type Link, type LinkOptions, type UnknownOp } from './link';
import { fromRelay, toRelay } from './relaySignal';
import { PROTOCOL, parseBrowserMessage, type BrowserMessage, type Live, type Op, type PhoneMessage, type ResultsSummary, type RoundSummary, type SetupMsg, type SnapshotMsg } from './protocol';

export const LOCK = 'tbt.companion.host';
export const CHECK_MS = 5 * 60_000;
export const LEASE_MS = 10 * 60_000;
/** A failed or unanswered device check is repeated this soon, well inside the lease. */
export const RETRY_MS = 30_000;
const CHECK_TIMEOUT_MS = 10_000;
/** The relay answers each ping; none by the next one means the connection is dead. */
export const PING_MS = 30_000;
/** A relay socket up this long was healthy: the next reconnect starts quickly again. */
const STABLE_MS = 30_000;
const MAX_EARLY = 64; // candidates kept with a phone's early offer
/** ready/snapshot change detection, deadline and wake checks while a phone is online: at most 5 sends/s. */
export const POLL_MS = 200;
/** Live values to an open phone link (the site's own display rate), only in the LIVE states. */
export const LIVE_MS = 100;
const LIVE: readonly SessionState[] = ['COUNTDOWN', 'ACTIVE', 'REST'];
/** A poll this much later than scheduled means the machine slept (more than background-tab throttling). */
export const WAKE_MS = 60_000;
/** Relay reconnect delays: the link's, then slower (each attempt re-checks the devices first). */
export const RELAY_BACKOFF_MS = [...BACKOFF_MS, 30_000, 60_000];
const REPLACED = 4001;
const REVOKED = 4003;

export type HostState = 'idle' | 'other-tab' | 'waiting' | 'connected' | 'disconnected' | 'replaced' | 'error';
/** peers: the open links (connected only). disconnected: the user cut off a phone that is still online. */
export type HostStatus = { readonly state: HostState; readonly peers: readonly { deviceId: string; lanVerified: boolean }[] };

type Socket = Pick<WebSocket, 'send' | 'close' | 'onopen' | 'onmessage' | 'onclose'>;
export type HostRunner = Pick<SessionRunner, 'getSnapshot' | 'allowed'> & { readonly setup: { name: string } | null; readonly active: { name: string } | null };

export type Outcome = { ok: boolean; reason?: string };
/** The ops that change this PC's setup, everything but live values and past sessions. */
export type SetupOp = Exclude<Op, { kind: 'liveIdle' | 'historyList' | 'historyGet' | 'historyDelete' }>;
/** What a phone may see and change of the setup (R-047); app/phoneSetup.ts. */
export type SetupPort = {
  /** null until the page parts that own it are there. */
  read: () => Omit<SetupMsg, 'type'> | null;
  run: (op: SetupOp) => Outcome | Promise<Outcome>;
};

export type HostDeps = {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  WebSocket: new (url: string, protocols: string[]) => Socket;
  locks: {
    request(name: string, opts: { signal: AbortSignal }, cb: () => Promise<void>): Promise<unknown>;
    query(): Promise<{ held?: { name?: string }[] }>;
  };
  createLink?: (o: LinkOptions<'browser'>) => Link<'browser'>;
  /** document: visibilityState and visibilitychange. */
  doc: EventTarget & { readonly visibilityState: DocumentVisibilityState };
  /** window: online, pagehide, pageshow. */
  win: EventTarget;
  /** ws(s)://<origin>/api/relay */
  relayUrl: string;
  runner: () => HostRunner | null;
  dispatch: (cmd: Command, source: 'phone') => DispatchResult;
  audio: () => 'on' | 'locked';
  /** The shown view, as in data-view: main, device, train, history, guide. */
  view: () => string;
  navigate: (path: '/train') => void;
  appVersion: string;
  /** The latest inputs; null = no reading. */
  values: () => Values;
  /** Whole seconds left in a countdown or a rest, else null. */
  seconds: () => number | null;
  /** A number that changes with every session state change, also while no phone is there to see it. */
  stage: () => number;
  /** The core's results(false) at this moment. */
  results: () => SessionResults | null;
  /** This browser's past sessions (ADR 0023). */
  history: Pick<HistoryStore, 'error' | 'list' | 'get' | 'remove'>;
  setup: SetupPort;
  now?: () => number;
  timers?: Pick<typeof globalThis, 'setTimeout' | 'clearTimeout' | 'setInterval' | 'clearInterval'>;
};

/** The round or session that just finished, while its state lasts. */
type Ended = { id: string; whole: boolean; results: SessionResults };
/** The charts of one session, sent a round at a time. */
type Charts = { id: string; rounds: SessionResults['rounds']; next: number };
/** `sent` belongs to one open link: what it took, what is still to come, and whether that phone wants live values while idle. */
/** `waiting`: how to cancel what this phone started and has not ended, by op and axis. */
type Peer = { link: Link<'browser'>; signal: Set<(m: unknown) => void>; waiting: Map<string, SetupOp>; sent: { ready?: string; snapshot?: string; setup?: string; ended?: Ended; charts?: Charts; past?: Charts; idle?: boolean } };
const OK: Outcome = { ok: true };
const no = (reason: string): Outcome => ({ ok: false, reason });
type Relayed = { type?: unknown; deviceId?: unknown; from?: unknown; state?: unknown };
const NO_RUNNER: RunnerSnapshot = { apiVersion: 1, state: 'IDLE', round: 0, rounds: 0, roundsDone: 0 };

const clamp = (v: number | null | undefined, min: number, max: number) => (v == null ? null : Math.round(Math.min(max, Math.max(min, v)) * 1000) / 1000);
/** Chart points to 0.01%: less than half the size of full doubles. */
const short = (r: Partial<Record<string, Record<string, unknown[]>>>) =>
  JSON.parse(JSON.stringify(r, (_, v: unknown) => (typeof v === 'number' ? Math.round(v * 1e4) / 1e4 : v))) as typeof r;
const roundSummary = (r: RoundResult): RoundSummary => {
  const s: Partial<RoundResult> = { ...r };
  delete s.traces;
  delete s.display;
  delete s.shape;
  return s as RoundSummary;
};
const resultsSummary = (r: SessionResults): ResultsSummary => {
  const s = { ...r, rounds: r.rounds.map(roundSummary) };
  delete s.error;
  if (s.drill?.name) s.drill = { ...s.drill, name: s.drill.name.slice(0, 256) }; // the core allows longer ones, the protocol does not
  return s;
};

export function createCompanionHost(d: HostDeps) {
  const now = d.now ?? Date.now;
  const T = d.timers ?? globalThis;
  const makeLink = d.createLink ?? createLink;
  const subs = new Set<() => void>();
  const revokedSubs = new Set<() => void>();
  let status: HostStatus = { state: 'idle', peers: [] };
  let mode: 'idle' | 'other-tab' | 'running' | 'replaced' | 'error' = 'idle';
  let started = false;
  let gen = 0; // bumped by start and stop: a stale async step sees another generation and quits
  let holding = false;
  let release: (() => void) | null = null;
  let abort: AbortController | null = null;
  let ws: Socket | null = null;
  let retries = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let poll: ReturnType<typeof setInterval> | undefined;
  let liveTimer: ReturnType<typeof setInterval> | undefined;
  let endedAt = -1;
  let ended: Ended | null = null;
  let ping: ReturnType<typeof setInterval> | undefined;
  let lastPoll = 0;
  let lastCheck = 0;
  let lastOk = -Infinity;
  let checking: Promise<void> | null = null;
  let again = false; // asked while a check was out: its answer may predate the reason to ask
  let active = new Set<string>();
  const online = new Set<string>();
  const ignored = new Set<string>(); // disconnect(): until reload
  const peers = new Map<string, Peer>();
  const early = new Map<string, unknown[]>(); // a phone's latest offer and its candidates, until it has a link
  let revive = false;

  function update() {
    const open = mode === 'running' ? [...peers].filter(([, p]) => p.link.state === 'open').map(([deviceId, p]) => ({ deviceId, lanVerified: p.link.lanVerified })) : [];
    const cut = [...online].some((id) => ignored.has(id));
    const next: HostStatus = { state: mode !== 'running' ? mode : open.length ? 'connected' : cut ? 'disconnected' : 'waiting', peers: open };
    if (JSON.stringify(next) === JSON.stringify(status)) return;
    status = next;
    subs.forEach((f) => f());
  }
  const setMode = (m: typeof mode) => {
    mode = m;
    update();
  };

  const leased = () => now() - lastOk < LEASE_MS;
  /** This phone may have a link and be obeyed. */
  const may = (id: string) => leased() && active.has(id) && !ignored.has(id);

  /** Active device ids; 'stop' when signed out or accounts are off (401, 403, 404); null when unknown. */
  async function devices(): Promise<Set<string> | 'stop' | null> {
    const at = (lastCheck = now());
    const ac = new AbortController();
    const limit = T.setTimeout(() => ac.abort(), CHECK_TIMEOUT_MS);
    try {
      const r = await d.fetch('/api/devices', { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' }, signal: ac.signal });
      if (r.status === 401 || r.status === 403 || r.status === 404) return 'stop';
      const body: unknown = r.ok ? await r.json() : null;
      if (!Array.isArray(body)) return null;
      lastOk = at;
      return new Set(body.flatMap((x) => (x && typeof x === 'object' && x.status === 'active' && typeof x.deviceId === 'string' ? [x.deviceId as string] : [])));
    } catch {
      return null; // network error, no answer in time, or not JSON (an HTML fallback page)
    } finally {
      T.clearTimeout(limit);
    }
  }

  async function start() {
    if (started) return;
    started = true;
    await begin(++gen);
  }

  async function begin(g: number): Promise<void> {
    const r = await devices();
    if (g !== gen) return;
    if (!r) {
      retryTimer = T.setTimeout(() => void begin(g), backoff());
      return;
    }
    if (r === 'stop' || !r.size) {
      started = false;
      return setMode('idle');
    }
    active = r;
    const ac = (abort = new AbortController());
    d.locks
      .request(LOCK, { signal: ac.signal }, () => new Promise<void>((res) => {
        if (g !== gen) return res();
        release = res;
        holding = true;
        setMode('running');
        if (now() - lastOk < CHECK_MS) open();
        else void connect(); // waited behind another tab: check again first
      }))
      .catch(() => undefined); // AbortError: stopped while waiting
    void d.locks.query().then((q) => {
      if (g === gen && !holding && q.held?.some((l) => l.name === LOCK)) setMode('other-tab');
    }, () => undefined);
  }

  function stop(state: 'idle' | 'error' = 'idle') {
    started = false;
    gen++;
    abort?.abort();
    abort = null;
    release?.();
    release = null;
    holding = false;
    checking = null; // a hung check of this run must not block the next one
    retries = 0;
    T.clearTimeout(retryTimer);
    if (ws) {
      const s = ws;
      ws = null;
      s.onopen = s.onmessage = s.onclose = null;
      s.close(1000);
    }
    closeAll();
    setMode(state);
  }

  /** No phone stays connected: stopped, or another tab took this browser's place. */
  function closeAll() {
    online.clear();
    active = new Set();
    sync();
  }

  const backoff = () => RELAY_BACKOFF_MS[Math.min(retries++, RELAY_BACKOFF_MS.length - 1)];
  /** (Re)open the relay socket once the devices say this browser is still signed in and paired. */
  async function connect() {
    const g = gen;
    const r = await devices();
    if (g !== gen) return;
    if (r === 'stop' || r?.size === 0) return stop();
    if (!r) {
      retryTimer = T.setTimeout(connect, backoff());
      return;
    }
    active = r;
    sync(); // a phone revoked during the outage loses its open link now
    open();
  }

  function open() {
    let s: Socket;
    try {
      s = new d.WebSocket(d.relayUrl, [PROTOCOL]);
    } catch {
      return stop('error');
    }
    ws = s;
    let up = Infinity;
    let heard = true; // anything since the last ping
    s.onopen = () => {
      up = now();
    };
    s.onmessage = (e) => {
      heard = true;
      if (typeof e.data === 'string') relayed(e.data);
    };
    const closed = (code: number) => {
      if (ws !== s) return;
      ws = null;
      T.clearInterval(ping);
      online.clear();
      early.clear();
      if (now() - up >= STABLE_MS) retries = 0;
      if (code === REPLACED) {
        closeAll();
        return setMode('replaced'); // never reconnect; keep the lock so no tab here fights back
      }
      if (code === REVOKED) return stop();
      sync(); // open LAN links stay: the lease still guards them
      retryTimer = T.setTimeout(connect, backoff());
    };
    s.onclose = (e) => closed(e.code);
    T.clearInterval(ping);
    ping = T.setInterval(() => {
      if (up === Infinity) return; // still connecting
      if (!heard) {
        s.close(1000);
        return closed(1006);
      }
      heard = false;
      s.send('ping');
    }, PING_MS);
  }

  function relayed(raw: string) {
    let m: Relayed;
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }
    if (!m || typeof m !== 'object') return;
    const id = typeof m.deviceId === 'string' ? m.deviceId : typeof m.from === 'string' ? m.from : null;
    if (id === null) return;
    if (m.type === 'peer') {
      if (m.state === 'online') {
        online.add(id);
        if (!active.has(id) || !leased()) void check(); // paired since the last check, or long idle
      } else if (m.state === 'offline') {
        online.delete(id);
        early.delete(id);
      }
      sync();
    } else if (m.type === 'signal') {
      const s = fromRelay(m);
      const p = peers.get(id);
      if (!s || !online.has(id)) return;
      if (p) p.signal.forEach((f) => f(s)); // the link validates it
      else if ((s as { kind?: unknown }).kind === 'offer') early.set(id, [s]);
      else if ((early.get(id)?.length ?? MAX_EARLY) < MAX_EARLY) early.get(id)!.push(s);
    } else if (m.type === 'revoked') {
      revokedSubs.forEach((f) => f());
      active.delete(id);
      sync();
      void check();
    }
  }

  function check(): Promise<void> {
    if (checking) {
      again = true;
      return checking;
    }
    again = false;
    const g = gen;
    const c = devices()
      .then((r) => {
        if (g !== gen || mode !== 'running') return;
        if (r === 'stop' || r?.size === 0) return stop();
        if (r) active = r;
        sync();
      })
      .finally(() => {
        if (checking !== c) return;
        checking = null;
        if (again && mode === 'running') void check();
      });
    return (checking = c);
  }

  /**
   * A phone may have a link while it is active, not disconnected and the lease holds. New links need it
   * online at the relay; an open one outlives relay outages (a redeploy, a phone socket in the background).
   */
  function sync() {
    for (const [id, p] of [...peers]) {
      if (may(id) && (p.link.state === 'open' || online.has(id))) continue;
      peers.delete(id);
      p.link.close();
    }
    for (const id of online) if (may(id) && !peers.has(id)) add(id);
    if (online.size || peers.size) {
      if (poll === undefined) {
        lastPoll = now();
        poll = T.setInterval(tick, POLL_MS);
        liveTimer = T.setInterval(live, LIVE_MS);
      }
    } else {
      T.clearInterval(poll);
      T.clearInterval(liveTimer);
      poll = undefined;
    }
    update();
  }

  function add(id: string) {
    const signal = new Set<(m: unknown) => void>();
    const link = makeLink({
      role: 'browser',
      appVersion: d.appVersion,
      signal: {
        send: (m) => ws?.send(JSON.stringify(toRelay(m, id))),
        onMessage: (cb) => {
          signal.add(cb);
          return () => void signal.delete(cb);
        },
      },
    });
    const p: Peer = { link, signal, waiting: new Map(), sent: {} };
    peers.set(id, p);
    link.onMessage((m) => fromPhone(id, p, m));
    link.onState((s) => {
      if (s === 'closed' && peers.get(id) === p) peers.delete(id);
      if (s !== 'open') cancelWaiting(p); // its own cancel can't arrive any more
      if (s === 'open') {
        p.sent = {}; // a fresh session on the phone: tell it everything again
        push(p);
      }
      if (!online.has(id)) sync(); // the LAN link ended and the relay can't restart it
      else update();
    });
    const queued = early.get(id);
    early.delete(id);
    queued?.forEach((m) => signal.forEach((f) => f(m)));
  }

  function tick() {
    const t = now();
    const woke = t - lastPoll > POLL_MS + WAKE_MS;
    lastPoll = t;
    if (!leased() && peers.size) sync(); // hard deadline: drop every link
    if (woke || t - lastCheck >= (lastOk >= lastCheck ? CHECK_MS : RETRY_MS)) void check();
    for (const p of peers.values()) {
      if (!resting()) cancelWaiting(p); // a session started on this PC
      push(p);
    }
    update(); // lanVerified may have changed
  }

  function snapshot(): SnapshotMsg {
    const r = d.runner();
    const s = r?.getSnapshot() ?? NO_RUNNER;
    const setup = s.state === 'IDLE' ? r?.setup : (r?.active ?? r?.setup);
    return {
      type: 'snapshot', state: s.state, round: s.round, rounds: s.rounds, roundsDone: s.roundsDone,
      mode: s.mode, controls: s.controls?.length ? s.controls : undefined, primary: s.primary, selfPaced: s.selfPaced, seconds: d.seconds() ?? undefined, held: s.held, retrying: s.retrying,
      label: (setup?.name ?? '').slice(0, 256),
      allowed: Object.fromEntries(COMMANDS.map((c) => [c, r?.allowed(c) ?? false])) as Record<Command, boolean>,
    };
  }

  function live() {
    const s = d.runner()?.getSnapshot() ?? NO_RUNNER;
    const on = LIVE.includes(s.state);
    const to = [...peers.values()].filter((p) => p.link.state === 'open' && (on || p.sent.idle));
    if (!to.length || !leased()) return;
    const v = d.values();
    const g = on ? (s.target?.values ?? s.terminalTargets) : undefined;
    const target = g && { b: clamp(g.brake, 0, 1) ?? undefined, s: clamp(g.steering, -1, 1) ?? undefined, t: clamp(g.throttle, 0, 1) ?? undefined };
    const m: Live = { type: 'live', b: clamp(v.brake, 0, 1), s: clamp(v.steering, -1, 1), t: clamp(v.throttle, 0, 1), ...(target && { target }) };
    for (const p of to) p.link.send(m);
  }

  /** Read from the core once per state change, so results always belong to the state the phone was told. */
  function finished(): Ended | null {
    const at = d.stage();
    if (at === endedAt) return ended;
    endedAt = at;
    ended = null;
    const state = d.runner()?.getSnapshot().state;
    const whole = state === 'COMPLETE' || state === 'ABORTED';
    try {
      const r = whole || state === 'REST' ? d.results() : null;
      if (r && !r.error && r.rounds.length) ended = { id: crypto.randomUUID(), whole, results: compactResults(r) };
    } catch {
      // the core failed: the PC says so itself
    }
    return ended;
  }

  /**
   * ready and snapshot, each only when it changed since the last one this link took; then the results, once.
   * One round's traces per call: a long session neither blocks the page nor fills the link's queue.
   */
  function push(p: Peer) {
    if (p.link.state !== 'open' || !leased()) return;
    const send = (key: 'ready' | 'snapshot' | 'setup', m: Parameters<Peer['link']['send']>[0]) => {
      const j = JSON.stringify(m);
      if (p.sent[key] !== j && p.link.send(m)) p.sent[key] = j;
    };
    send('ready', { type: 'ready', audio: d.audio(), visible: d.doc.visibilityState === 'visible', view: d.view() });
    const setup = d.setup.read();
    if (setup) send('setup', { type: 'setup', ...setup });
    send('snapshot', snapshot());
    const e = finished();
    if (p.sent.ended !== (e ?? undefined)) {
      p.sent.ended = e ?? undefined;
      p.sent.charts = undefined;
      if (e?.whole) {
        p.sent.charts = { id: e.id, rounds: e.results.rounds, next: 0 };
        p.link.send({ type: 'sessionResults', id: e.id, results: resultsSummary(e.results) });
      } else if (e) p.link.send({ type: 'roundResult', result: roundSummary(e.results.rounds.at(-1)!) });
      return;
    }
    const c = [p.sent.charts, p.sent.past].find((x) => x && x.next < x.rounds.length);
    if (!c) return;
    const index = c.next++;
    const { display, shape } = c.rounds[index]!;
    p.link.send({ type: 'roundTraces', id: c.id, index, display: short(display) as RoundResult['display'], ...(shape && { shape: short(shape) as RoundResult['shape'] }) });
  }

  function fromPhone(id: string, p: Peer, m: Exclude<PhoneMessage, { type: 'hello' | 'incompatible' }> | UnknownOp) {
    /** Also after a wait: this phone may have been unpaired or replaced meanwhile. */
    const here = () => peers.get(id) === p && may(id);
    if (!here()) return sync(); // e.g. after sleep, a message can beat every timer
    const reply = (r: Outcome) => void (here() && p.link.send({ type: 'result', id: m.id, ...r }));
    if (m.type === 'command') reply(command(m.cmd));
    else if (m.type === 'unknown') reply(no('unsupported'));
    else op(p, m, here).then(reply, () => reply(no('failed')));
  }

  async function op(p: Peer, m: Extract<PhoneMessage, { type: 'op' }>, here: () => boolean): Promise<Outcome> {
    const gone = () => d.history.error() === 'unavailable'; // full storage only stops saving: reading and deleting still work
    switch (m.kind) {
      case 'liveIdle':
        p.sent.idle = m.on;
        return OK;
      case 'historyList': {
        const items = (await d.history.list()).map(({ id, endedAt, mode: how, label, rounds, outcome }) => ({ id, endedAt, mode: how, label: label.slice(0, 256), rounds, outcome }));
        if (gone()) return no('history-unavailable');
        if (here()) p.link.send({ type: 'historyList', items });
        return OK;
      }
      case 'historyGet': {
        const e = await d.history.get(m.session);
        if (!e) return no(gone() ? 'history-unavailable' : 'not-found');
        if (e.results.apiVersion !== 1) return no('newer');
        if (!here()) return no('failed');
        const item: BrowserMessage = { type: 'historyItem', id: e.id, results: resultsSummary(e.results) };
        if (parseBrowserMessage(item)?.type !== 'historyItem') return no('failed'); // the phone would drop it and wait
        p.sent.past = { id: e.id, rounds: e.results.rounds, next: 0 };
        p.link.send(item);
        return OK;
      }
      case 'historyDelete':
        await d.history.remove(m.session);
        if (await d.history.get(m.session)) return no('failed'); // remove() does not say when the browser refused
        return gone() ? no('history-unavailable') : OK;
      case 'detect': case 'invert': case 'captureRange': case 'setCenter': case 'deadzone':
        if ((m.kind === 'detect' && m.cancel) || (m.kind === 'captureRange' && m.step === 'cancel')) break;
        // A new calibration mid-round would change what the round is measured against.
        if (!resting()) return no('session-running');
        break;
      default: // sound: now. A drill: for the next session.
    }
    const r = await calibrating(p, m);
    if (here()) push(p); // the new setup goes before the answer
    return r;
  }

  /** No session, or one that is over. */
  function resting() {
    const state = d.runner()?.getSnapshot().state ?? 'IDLE';
    return state === 'IDLE' || state === 'COMPLETE' || state === 'ABORTED';
  }

  /** Runs the op and remembers how to cancel it while it waits for a movement. */
  async function calibrating(p: Peer, m: SetupOp): Promise<Outcome> {
    if (m.kind !== 'detect' && m.kind !== 'captureRange') return d.setup.run(m);
    const key = `${m.kind} ${m.axis}`;
    const undo: SetupOp | null = m.kind === 'detect' ? (m.cancel ? null : { ...m, cancel: true }) : m.step === 'start' ? { ...m, step: 'cancel' } : null;
    if (undo) p.waiting.set(key, undo);
    else p.waiting.delete(key);
    const r = await d.setup.run(m);
    if ((m.kind === 'detect' || !r.ok) && p.waiting.get(key) === undo) p.waiting.delete(key);
    return r;
  }

  function cancelWaiting(p: Peer) {
    const ops = [...p.waiting.values()];
    p.waiting.clear();
    for (const o of ops) void d.setup.run(o);
  }

  /** start, resume and retry all set a round running, so the PC must be able to show and sound it. */
  function command(cmd: Command): Outcome {
    if (cmd === 'start' || cmd === 'resume' || cmd === 'retry') {
      if (d.doc.visibilityState !== 'visible') return { ok: false, reason: 'hidden' };
      if (d.audio() !== 'on') return { ok: false, reason: 'audio-locked' };
      if (d.runner()?.allowed(cmd)) d.navigate('/train');
    }
    return d.dispatch(cmd, 'phone');
  }

  const recheck = () => {
    if (mode === 'running' && (online.size || peers.size)) void check();
  };
  d.doc.addEventListener('visibilitychange', () => {
    if (d.doc.visibilityState === 'visible') recheck();
  });
  d.win.addEventListener('online', recheck);
  d.win.addEventListener('pagehide', () => {
    revive = started;
    stop();
  });
  d.win.addEventListener('pageshow', (e) => {
    if ((e as PageTransitionEvent).persisted && revive) void start();
  });

  return {
    /** Check the devices and, with one active, run once this tab holds the host lock. */
    start,
    stop: () => stop(),
    /** Re-check now (after sign-in, pairing or an account change); starts an idle host. */
    refresh() {
      if (!started) void start();
      else if (mode === 'running') void check();
    },
    /** Close that phone's link and ignore it until reload. */
    disconnect(deviceId: string) {
      ignored.add(deviceId);
      sync();
    },
    get status() {
      return status;
    },
    /** A phone was unpaired somewhere, possibly by itself: the Account page is out of date. */
    onRevoked(cb: () => void) {
      revokedSubs.add(cb);
      return () => void revokedSubs.delete(cb);
    },
    subscribe(cb: () => void) {
      subs.add(cb);
      return () => void subs.delete(cb);
    },
  };
}
export type CompanionHost = ReturnType<typeof createCompanionHost>;
