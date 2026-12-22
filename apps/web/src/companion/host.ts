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
import { BACKOFF_MS, createLink, type Link, type LinkOptions, type SignalMsg, type UnknownOp } from './link';
import { PROTOCOL, type PhoneMessage, type SnapshotMsg } from './protocol';

export const LOCK = 'tbt.companion.host';
export const CHECK_MS = 5 * 60_000;
export const LEASE_MS = 10 * 60_000;
/** ready/snapshot change detection, deadline and wake checks while a phone is online: at most 5 sends/s. */
export const POLL_MS = 200;
/** A poll this much later than scheduled means the machine slept (more than background-tab throttling). */
export const WAKE_MS = 60_000;
/** Relay reconnect delays: the link's, then slower (each attempt re-checks the devices first). */
export const RELAY_BACKOFF_MS = [...BACKOFF_MS, 30_000, 60_000];
const REPLACED = 4001;
const REVOKED = 4003;

export type HostState = 'idle' | 'other-tab' | 'waiting' | 'connected' | 'replaced' | 'error';
/** peers: the open links (connected only). */
export type HostStatus = { readonly state: HostState; readonly peers: readonly { deviceId: string; lanVerified: boolean }[] };

type Socket = {
  send(d: string): void;
  close(code?: number): void;
  onopen: (() => void) | null;
  onmessage: ((e: { data: unknown }) => void) | null;
  onclose: ((e: { code: number }) => void) | null;
};
export type HostRunner = Pick<SessionRunner, 'getSnapshot' | 'allowed'> & { readonly setup: { name: string } | null; readonly active: { name: string } | null };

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
  now?: () => number;
  timers?: Pick<typeof globalThis, 'setTimeout' | 'clearTimeout' | 'setInterval' | 'clearInterval'>;
};

type Peer = { link: Link<'browser'>; signal: Set<(m: unknown) => void>; epoch: number; sent: { ready?: string; snapshot?: string } };
type Relayed = { type?: unknown; deviceId?: unknown; from?: unknown; state?: unknown; sdp?: unknown; candidate?: unknown };
const NO_RUNNER: RunnerSnapshot = { apiVersion: 1, state: 'IDLE', round: 0, rounds: 0, roundsDone: 0 };

/** The relay carries no epoch: an outgoing link signal becomes a relay `signal` addressed to the device. */
const toRelay = (to: string, m: SignalMsg) =>
  m.kind === 'candidate'
    ? { type: 'signal', to, candidate: { candidate: m.candidate, sdpMid: m.sdpMid, sdpMLineIndex: m.sdpMLineIndex } }
    : { type: 'signal', to, sdp: { type: m.kind, sdp: m.sdp } };

export function createCompanionHost(d: HostDeps) {
  const now = d.now ?? Date.now;
  const T = d.timers ?? globalThis;
  const makeLink = d.createLink ?? createLink;
  const subs = new Set<() => void>();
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
  let lastPoll = 0;
  let lastCheck = 0;
  let lastOk = -Infinity;
  let checking: Promise<void> | null = null;
  let active = new Set<string>();
  const online = new Set<string>();
  const ignored = new Set<string>(); // disconnect(): until reload
  const peers = new Map<string, Peer>();
  let revive = false;

  function update() {
    const open = mode === 'running' ? [...peers].filter(([, p]) => p.link.state === 'open').map(([deviceId, p]) => ({ deviceId, lanVerified: p.link.lanVerified })) : [];
    const next: HostStatus = { state: mode !== 'running' ? mode : open.length ? 'connected' : 'waiting', peers: open };
    if (JSON.stringify(next) === JSON.stringify(status)) return;
    status = next;
    subs.forEach((f) => f());
  }
  const setMode = (m: typeof mode) => {
    mode = m;
    update();
  };

  /** Active device ids; 'stop' when signed out or accounts are off (401, 403, 404); null when unknown. */
  async function devices(): Promise<Set<string> | 'stop' | null> {
    const at = (lastCheck = now());
    try {
      const r = await d.fetch('/api/devices', { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } });
      if (r.status === 401 || r.status === 403 || r.status === 404) return 'stop';
      const body: unknown = r.ok ? await r.json() : null;
      if (!Array.isArray(body)) return null;
      lastOk = at;
      return new Set(body.flatMap((x) => (x && typeof x === 'object' && x.status === 'active' && typeof x.deviceId === 'string' ? [x.deviceId as string] : [])));
    } catch {
      return null; // network error, or not JSON (an HTML fallback page)
    }
  }

  async function start() {
    if (started) return;
    started = true;
    const g = ++gen;
    const r = await devices();
    if (g !== gen) return;
    if (!(r instanceof Set) || !r.size) {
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
    T.clearTimeout(retryTimer);
    if (ws) {
      const s = ws;
      ws = null;
      s.onopen = s.onmessage = s.onclose = null;
      s.close(1000);
    }
    online.clear();
    sync();
    setMode(state);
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
    s.onopen = () => {
      retries = 0;
    };
    s.onmessage = (e) => {
      if (typeof e.data === 'string') relayed(e.data);
    };
    s.onclose = (e) => {
      if (ws !== s) return;
      ws = null;
      online.clear();
      sync();
      if (e.code === REPLACED) return setMode('replaced'); // never reconnect; keep the lock so no tab here fights back
      if (e.code === REVOKED) return stop();
      retryTimer = T.setTimeout(connect, backoff());
    };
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
        if (!active.has(id)) void check(); // paired since the last check?
      } else if (m.state === 'offline') online.delete(id);
      sync();
    } else if (m.type === 'signal') {
      const p = peers.get(id);
      if (p) deliver(p, m);
    } else if (m.type === 'revoked') {
      active.delete(id);
      sync();
      void check();
    }
  }

  /** Relay -> link signal. Offers number the phone's attempts; candidates belong to the latest offer (the relay keeps order). */
  function deliver(p: Peer, m: Relayed) {
    const sdp = m.sdp as { type?: unknown; sdp?: unknown } | undefined;
    const c = m.candidate as { candidate?: unknown; sdpMid?: unknown; sdpMLineIndex?: unknown } | undefined;
    let s: unknown = null;
    if (sdp && typeof sdp === 'object') s = { kind: sdp.type, epoch: sdp.type === 'offer' ? ++p.epoch : p.epoch, sdp: sdp.sdp };
    else if (c && typeof c === 'object') s = { kind: 'candidate', epoch: p.epoch, candidate: c.candidate, sdpMid: c.sdpMid ?? null, sdpMLineIndex: c.sdpMLineIndex ?? null };
    if (s) p.signal.forEach((f) => f(s)); // the link validates it
  }

  function check(): Promise<void> {
    if (checking) return checking;
    const g = gen;
    return (checking = devices()
      .then((r) => {
        if (g !== gen || mode !== 'running') return;
        if (r === 'stop' || r?.size === 0) return stop();
        if (r) active = r;
        sync();
      })
      .finally(() => {
        checking = null;
      }));
  }

  /** Links follow: online, active, not disconnected, lease valid, socket up. */
  function sync() {
    const leased = now() - lastOk < LEASE_MS;
    for (const [id, p] of [...peers]) {
      if (leased && ws && online.has(id) && active.has(id) && !ignored.has(id)) continue;
      peers.delete(id);
      p.link.close();
    }
    if (leased && ws) for (const id of online) if (active.has(id) && !ignored.has(id) && !peers.has(id)) add(id);
    if (online.size && ws) {
      if (poll === undefined) {
        lastPoll = now();
        poll = T.setInterval(tick, POLL_MS);
      }
    } else {
      T.clearInterval(poll);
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
        send: (m) => ws?.send(JSON.stringify(toRelay(id, m))),
        onMessage: (cb) => {
          signal.add(cb);
          return () => void signal.delete(cb);
        },
      },
    });
    const p: Peer = { link, signal, epoch: 0, sent: {} };
    peers.set(id, p);
    link.onMessage((m) => fromPhone(p, m));
    link.onState((s) => {
      if (s === 'closed' && peers.get(id) === p) peers.delete(id);
      if (s === 'open') {
        p.sent = {}; // a fresh session on the phone: tell it everything again
        push(p);
      }
      update();
    });
  }

  function tick() {
    const t = now();
    const woke = t - lastPoll > POLL_MS + WAKE_MS;
    lastPoll = t;
    if (t - lastOk >= LEASE_MS && peers.size) sync(); // hard deadline: drop every link
    if (woke || t - lastCheck >= CHECK_MS) void check();
    for (const p of peers.values()) push(p);
    update(); // lanVerified may have changed
  }

  function snapshot(): SnapshotMsg {
    const r = d.runner();
    const s = r?.getSnapshot() ?? NO_RUNNER;
    const setup = s.state === 'IDLE' ? r?.setup : (r?.active ?? r?.setup);
    return {
      type: 'snapshot', state: s.state, round: s.round, rounds: s.rounds, roundsDone: s.roundsDone,
      mode: s.mode, controls: s.controls?.length ? s.controls : undefined, primary: s.primary, selfPaced: s.selfPaced, held: s.held, retrying: s.retrying,
      label: (setup?.name ?? '').slice(0, 256),
      allowed: Object.fromEntries(COMMANDS.map((c) => [c, r?.allowed(c) ?? false])) as Record<Command, boolean>,
    };
  }

  /** ready and snapshot, each only when it changed since the last one this link took. */
  function push(p: Peer) {
    if (p.link.state !== 'open') return;
    const send = (key: keyof Peer['sent'], m: Parameters<Peer['link']['send']>[0]) => {
      const j = JSON.stringify(m);
      if (p.sent[key] !== j && p.link.send(m)) p.sent[key] = j;
    };
    send('ready', { type: 'ready', audio: d.audio(), visible: d.doc.visibilityState === 'visible', view: d.view() });
    send('snapshot', snapshot());
  }

  function fromPhone(p: Peer, m: Exclude<PhoneMessage, { type: 'hello' | 'incompatible' }> | UnknownOp) {
    const r = m.type === 'command' ? command(m.cmd) : { ok: false, reason: 'unsupported' }; // ops: Phase 5/6
    p.link.send({ type: 'result', id: m.id, ...r });
  }

  function command(cmd: Command): { ok: boolean; reason?: string } {
    if (cmd === 'start' || cmd === 'resume') {
      if (d.doc.visibilityState !== 'visible') return { ok: false, reason: 'hidden' };
      if (d.audio() !== 'on') return { ok: false, reason: 'audio-locked' };
    }
    if (cmd === 'start') d.navigate('/train');
    return d.dispatch(cmd, 'phone');
  }

  const recheck = () => {
    if (mode === 'running' && online.size) void check();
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
    subscribe(cb: () => void) {
      subs.add(cb);
      return () => void subs.delete(cb);
    },
  };
}
export type CompanionHost = ReturnType<typeof createCompanionHost>;
