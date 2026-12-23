import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHECK_MS, LEASE_MS, LIVE_MS, LOCK, PING_MS, POLL_MS, RELAY_BACKOFF_MS, RETRY_MS, WAKE_MS, createCompanionHost, type HostDeps, type HostRunner } from './host';
import type { Link, LinkOptions, LinkState, UnknownOp } from './link';
import type { BrowserMessage, PhoneMessage } from './protocol';
import type { Command, DispatchResult } from '../controls/dispatcher';
import type { RunnerSnapshot } from '../features/session/sessionRunner';
import type { Values } from '../features/train/live';
import type { HistoryEntry } from '../history/store';
import type { RoundResult, SessionResults } from '../wasm/sessionBridge';
import { parseBrowserMessage } from './protocol';
import { PRESETS } from '../features/drills/presets';

/** WebSocket stand-in: records what the host sends; the test plays the relay. */
class FakeWS {
  static all: FakeWS[] = [];
  sent: Record<string, unknown>[] = [];
  closed: number | null = null;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  constructor(readonly url: string, readonly protocols: string[]) {
    FakeWS.all.push(this);
  }
  mute = false; // a dead connection: no pong, no close event
  send(d: string) {
    if (d !== 'ping') this.sent.push(JSON.parse(d));
    else if (!this.mute) this.onmessage?.({ data: 'pong' }); // the relay's auto-response
  }
  close(code = 1000) {
    this.closed = code;
  }
  push(m: unknown) {
    this.onmessage?.({ data: JSON.stringify(m) });
  }
  drop(code: number) {
    this.onclose?.({ code });
  }
}
const sockets = () => FakeWS.all;
const relay = () => FakeWS.all.at(-1)!;

/** One Web Locks manager shared by every host in a test (= tabs of one browser). */
function fakeLocks() {
  let held = false;
  const queue: { cb: () => Promise<void>; done: () => void; fail: (e: unknown) => void; signal: AbortSignal }[] = [];
  const grant = () => {
    if (held || !queue.length) return;
    const w = queue.shift()!;
    held = true;
    void w.cb().then(() => {
      held = false;
      w.done();
      grant();
    });
  };
  return {
    get held() {
      return held;
    },
    request(_name: string, opts: { signal: AbortSignal }, cb: () => Promise<void>) {
      return new Promise<void>((done, fail) => {
        const w = { cb, done, fail, signal: opts.signal };
        opts.signal.addEventListener('abort', () => {
          const i = queue.indexOf(w);
          if (i < 0) return;
          queue.splice(i, 1);
          fail(new DOMException('aborted', 'AbortError'));
        });
        queue.push(w);
        grant();
      });
    },
    query: async () => ({ held: held ? [{ name: LOCK }] : [], pending: queue.map(() => ({ name: LOCK })) }),
  };
}

type FakeLink = Link<'browser'> & {
  opts: LinkOptions<'browser'>;
  sent: BrowserMessage[];
  signals: unknown[];
  closed: boolean;
  setState(s: LinkState): void;
  recv(m: PhoneMessage | UnknownOp): void;
  lan: boolean;
};
let links: FakeLink[] = [];
function fakeCreateLink(opts: LinkOptions<'browser'>): Link<'browser'> {
  let state: LinkState = 'idle';
  const msgs = new Set<(m: PhoneMessage | UnknownOp) => void>();
  const states = new Set<(s: LinkState) => void>();
  const l: FakeLink = {
    opts, sent: [], signals: [], closed: false, lan: false,
    get state() { return state; },
    get lanVerified() { return l.lan; },
    incompatible: null,
    send: (m) => state === 'open' && (l.sent.push(m as BrowserMessage), true),
    onMessage: (cb) => (msgs.add(cb as never), () => void msgs.delete(cb as never)),
    onState: (cb) => (states.add(cb), () => void states.delete(cb)),
    close: () => {
      l.closed = true;
      l.setState('closed');
    },
    setState: (s) => {
      if (s === state) return;
      state = s;
      states.forEach((f) => f(s));
    },
    recv: (m) => msgs.forEach((f) => f(m)),
  };
  opts.signal.onMessage((m) => l.signals.push(m));
  links.push(l);
  return l;
}
const live = () => links.filter((l) => l.state !== 'closed');

const json = (status: number, body: unknown) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const ACTIVE = [{ deviceId: 'd1', status: 'active' }];

function env(o: { reply?: () => Promise<Response> | Response; locks?: ReturnType<typeof fakeLocks> } = {}) {
  let reply = o.reply ?? (() => json(200, ACTIVE));
  const fetch = vi.fn<HostDeps['fetch']>(async () => reply());
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState });
  const win = new EventTarget();
  let snap: RunnerSnapshot = { apiVersion: 1, state: 'IDLE', round: 0, rounds: 0, roundsDone: 0 };
  let allowed = new Set<Command>(['start']);
  const runner: HostRunner = { getSnapshot: () => snap, allowed: (c) => allowed.has(c), setup: { name: 'Brake hold 40%' }, active: null };
  const dispatch = vi.fn<(c: Command, s: 'phone') => DispatchResult>(() => ({ ok: true }));
  const navigate = vi.fn();
  let audio: 'on' | 'locked' = 'on';
  let view = 'train';
  let values: Values = { brake: null, steering: null, throttle: null };
  let seconds: number | null = null;
  let results: SessionResults | null = null;
  let stage = 0;
  let saved: HistoryEntry[] = [];
  let historyWorks = true;
  const history: HostDeps['history'] = {
    error: () => (historyWorks ? null : 'unavailable'),
    list: async () => saved.map(({ results: r, ...e }) => ({ ...e, rounds: r.rounds.length, bytes: 1 })),
    get: async (id) => saved.find((e) => e.id === id) ?? null,
    remove: async (id) => void (saved = saved.filter((e) => e.id !== id)),
  };
  let setup: ReturnType<HostDeps['setup']['read']> = null;
  const runSetup = vi.fn<HostDeps['setup']['run']>(() => ({ ok: true }));
  const locks = o.locks ?? fakeLocks();
  const deps: HostDeps = {
    fetch, WebSocket: FakeWS, locks, createLink: fakeCreateLink, doc, win, relayUrl: 'wss://tbt.test/api/relay',
    runner: () => runner, dispatch, audio: () => audio, view: () => view, navigate, appVersion: 'v1.2.3',
    values: () => values, seconds: () => seconds, results: () => results, stage: () => stage, history,
    setup: { read: () => setup, run: runSetup },
  };
  const host = createCompanionHost(deps);
  return {
    host, fetch, doc, win, dispatch, navigate, locks, deps,
    setReply: (r: () => Promise<Response> | Response) => void (reply = r),
    setSnap: (s: Partial<RunnerSnapshot>) => {
      if (s.state && s.state !== snap.state) stage++;
      snap = { ...snap, ...s };
    },
    setAllowed: (c: Command[]) => void (allowed = new Set(c)),
    setAudio: (a: 'on' | 'locked') => void (audio = a),
    setView: (v: string) => void (view = v),
    setValues: (v: Partial<Values>) => void (values = { ...values, ...v }),
    setSeconds: (n: number | null) => void (seconds = n),
    setResults: (r: SessionResults | null) => void (results = r),
    setSaved: (e: HistoryEntry[]) => void (saved = e),
    saved: () => saved.map((e) => e.id),
    setHistoryWorks: (v: boolean) => void (historyWorks = v),
    history, runSetup,
    setSetup: (v: typeof setup) => void (setup = v),
    setVisible: (v: boolean) => {
      doc.visibilityState = v ? 'visible' : 'hidden';
      doc.dispatchEvent(new Event('visibilitychange'));
    },
  };
}
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

/** A running host whose relay reported phone d1 online and whose link to it is open. */
async function connected(o: Parameters<typeof env>[0] = {}) {
  const e = env(o);
  await e.host.start();
  await tick();
  relay().onopen?.();
  relay().push({ type: 'peer', deviceId: 'd1', state: 'online' });
  const link = live()[0]!;
  link.setState('open');
  return { ...e, link };
}
const results = (l: FakeLink) => l.sent.filter((m) => m.type === 'result');
const of = <T extends BrowserMessage['type']>(l: FakeLink, t: T) => l.sent.filter((m): m is Extract<BrowserMessage, { type: T }> => m.type === t);

beforeEach(() => {
  vi.useFakeTimers();
  FakeWS.all = [];
  links = [];
});
afterEach(() => {
  vi.useRealTimers();
});

describe('start', () => {
  it.each([
    ['accounts off (404)', () => json(404, { error: 'not_found' })],
    ['signed out (401)', () => json(401, { error: 'signed_out' })],
    ['no device paired', () => json(200, [])],
    ['only pending or denied devices', () => json(200, [{ deviceId: 'd1', status: 'pending' }, { deviceId: 'd2', status: 'denied' }])],
  ])('stays idle on %s: no lock, no relay socket, no WebRTC', async (_name, reply) => {
    const e = env({ reply });
    await e.host.start();
    await tick(60_000);
    expect(e.fetch).toHaveBeenCalledTimes(1);
    expect(e.fetch).toHaveBeenCalledWith('/api/devices', expect.objectContaining({ credentials: 'same-origin', cache: 'no-store' }));
    expect(e.locks.held).toBe(false);
    expect(sockets()).toEqual([]);
    expect(links).toEqual([]);
    expect(e.host.status).toEqual({ state: 'idle', peers: [] });
  });

  it.each([
    ['an HTML page (SPA fallback)', () => new Response('<!doctype html>', { status: 200 })],
    ['a server error', () => json(500, { error: 'x' })],
    ['a network error', () => Promise.reject(new TypeError('offline'))],
  ])('%s at the start: idle, asks again with growing delays, and runs once it gets an answer', async (_name, reply) => {
    const e = env({ reply });
    await e.host.start();
    await tick(1000 + 2000 + 5000 + 10_000);
    expect(e.fetch).toHaveBeenCalledTimes(5);
    expect(e.locks.held).toBe(false);
    expect(sockets()).toEqual([]);
    expect(e.host.status).toEqual({ state: 'idle', peers: [] });
    e.setReply(() => json(200, ACTIVE));
    await tick(30_000);
    expect(sockets()).toHaveLength(1);
  });

  it('stop() ends the retries', async () => {
    const e = env({ reply: () => Promise.reject(new TypeError('offline')) });
    await e.host.start();
    e.host.stop();
    await tick(120_000);
    expect(e.fetch).toHaveBeenCalledTimes(1);
  });

  it('with an active device takes the host lock and opens the relay socket with the protocol', async () => {
    const e = env();
    await e.host.start();
    await tick();
    expect(e.locks.held).toBe(true);
    expect(sockets()).toHaveLength(1);
    expect(relay().url).toBe('wss://tbt.test/api/relay');
    expect(relay().protocols).toEqual(['tbt.companion.v1']);
    expect(e.host.status.state).toBe('waiting');
  });

  it('refresh() re-checks while idle (after sign-in or pairing) and starts once a device is active', async () => {
    const e = env({ reply: () => json(200, []) });
    await e.host.start();
    expect(e.host.status.state).toBe('idle');
    e.setReply(() => json(200, ACTIVE));
    e.host.refresh();
    await tick();
    expect(e.fetch).toHaveBeenCalledTimes(2);
    expect(sockets()).toHaveLength(1);
  });

  it('start() twice and a stop during the first check never run two hosts', async () => {
    const e = env();
    const a = e.host.start();
    e.host.stop();
    const b = e.host.start();
    void e.host.start();
    await Promise.all([a, b]);
    await tick();
    expect(sockets()).toHaveLength(1);
  });
});

describe('one host tab', () => {
  it('only the tab holding the lock runs; the other shows other-tab and takes over when it stops', async () => {
    const locks = fakeLocks();
    const a = env({ locks });
    const b = env({ locks });
    await a.host.start();
    await tick();
    await b.host.start();
    await tick();
    expect(sockets()).toHaveLength(1);
    expect(a.host.status.state).toBe('waiting');
    expect(b.host.status.state).toBe('other-tab');

    a.host.stop();
    await tick();
    expect(sockets()[0]!.closed).toBe(1000);
    expect(a.host.status.state).toBe('idle');
    expect(sockets()).toHaveLength(2);
    expect(b.host.status.state).toBe('waiting');
  });

  it('pagehide stops and releases the lock; a back-forward cache restore starts again', async () => {
    const e = env();
    await e.host.start();
    await tick();
    e.win.dispatchEvent(new Event('pagehide'));
    await tick();
    expect(e.locks.held).toBe(false);
    expect(relay().closed).toBe(1000);
    expect(e.host.status.state).toBe('idle');
    e.win.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    await tick();
    expect(sockets()).toHaveLength(2);
  });

  it('a waiting tab that stops gives up its place in the queue', async () => {
    const locks = fakeLocks();
    const a = env({ locks });
    const b = env({ locks });
    await a.host.start();
    await tick();
    await b.host.start();
    await tick();
    b.host.stop();
    a.host.stop();
    await tick();
    expect(sockets()).toHaveLength(1);
    expect(locks.held).toBe(false);
  });
});

describe('relay socket', () => {
  it('reconnects with backoff after an unexpected close, re-checking the devices first', async () => {
    const e = env();
    await e.host.start();
    await tick();
    relay().drop(1006);
    await tick(RELAY_BACKOFF_MS[0]! - 1);
    expect(sockets()).toHaveLength(1);
    await tick(1);
    expect(e.fetch).toHaveBeenCalledTimes(2);
    expect(sockets()).toHaveLength(2);
    relay().drop(1006);
    await tick(RELAY_BACKOFF_MS[1]!);
    expect(sockets()).toHaveLength(3);
  });

  it('an open LAN link survives a relay outage; one that is not open does not', async () => {
    const e = await connected();
    relay().drop(1006);
    expect(e.link.closed).toBe(false);
    expect(e.host.status.state).toBe('connected');
    e.link.recv({ type: 'command', id: 'c1', cmd: 'start' });
    expect(e.dispatch).toHaveBeenCalledWith('start', 'phone');
    e.link.setState('idle');
    expect(e.link.closed).toBe(true);
  });

  it('a phone revoked during a relay outage loses its open link at the reconnect check', async () => {
    const e = await connected();
    relay().drop(1006);
    e.setReply(() => json(200, [{ deviceId: 'd1', status: 'denied' }, { deviceId: 'd2', status: 'active' }]));
    await tick(1000); // the reconnect re-checks first
    expect(sockets()).toHaveLength(2);
    expect(e.link.closed).toBe(true);
  });

  it('4001 replaced and stop() do close an open link', async () => {
    const a = await connected();
    relay().drop(4001);
    expect(a.link.closed).toBe(true);
    const b = await connected();
    b.host.stop();
    expect(b.link.closed).toBe(true);
  });

  it('a socket that opens and drops at once keeps backing off', async () => {
    const e = env();
    await e.host.start();
    await tick();
    for (const wait of [1000, 2000, 5000]) {
      const n = sockets().length;
      relay().onopen?.();
      relay().drop(1008);
      await tick(wait - 1);
      expect(sockets()).toHaveLength(n);
      await tick(1);
      expect(sockets()).toHaveLength(n + 1);
    }
  });

  it('replaces a silently dead connection: no pong to the last ping', async () => {
    await connected();
    await tick(5 * PING_MS);
    expect(sockets()).toHaveLength(1); // healthy: pongs arrive
    relay().mute = true;
    await tick(2 * PING_MS + 1000);
    expect(sockets()[0]!.closed).not.toBeNull();
    expect(sockets()).toHaveLength(2);
  });

  it('never reconnects after 4001 replaced', async () => {
    const e = env();
    await e.host.start();
    await tick();
    relay().drop(4001);
    await tick(10 * 60_000);
    expect(sockets()).toHaveLength(1);
    expect(e.host.status.state).toBe('replaced');
  });

  it('stops when the re-check says signed out (a refused upgrade looks like a plain close)', async () => {
    const e = env();
    await e.host.start();
    await tick();
    e.setReply(() => json(401, { error: 'signed_out' }));
    relay().drop(1006);
    await tick(60_000);
    expect(sockets()).toHaveLength(1);
    expect(e.host.status.state).toBe('idle');
    expect(e.locks.held).toBe(false);
  });

  it('stops on 4003 revoked', async () => {
    const e = env();
    await e.host.start();
    await tick();
    relay().drop(4003);
    await tick(60_000);
    expect(sockets()).toHaveLength(1);
    expect(e.host.status.state).toBe('idle');
  });
});

describe('peers', () => {
  it('peer online for an active device creates one browser-role link; offline drops it unless the LAN link is open', async () => {
    const e = env();
    await e.host.start();
    await tick();
    relay().push({ type: 'peer', deviceId: 'd1', state: 'online' });
    relay().push({ type: 'peer', deviceId: 'd1', state: 'online' });
    expect(links).toHaveLength(1);
    expect(links[0]!.opts).toMatchObject({ role: 'browser', appVersion: 'v1.2.3' });
    links[0]!.setState('open');
    expect(e.host.status).toEqual({ state: 'connected', peers: [{ deviceId: 'd1', lanVerified: false }] });
    relay().push({ type: 'peer', deviceId: 'd1', state: 'offline' }); // its relay socket went, the LAN link did not
    expect(links[0]!.closed).toBe(false);
    links[0]!.setState('idle'); // now the link went too
    expect(links[0]!.closed).toBe(true);
    expect(e.host.status).toEqual({ state: 'waiting', peers: [] });
    relay().push({ type: 'peer', deviceId: 'd1', state: 'online' });
    relay().push({ type: 'peer', deviceId: 'd1', state: 'offline' });
    expect(links).toHaveLength(2);
    expect(links[1]!.closed).toBe(true); // never opened: nothing to keep
  });

  it("keeps a just-paired phone's first offer until the check says it is active", async () => {
    const e = env();
    await e.host.start();
    await tick();
    relay().push({ type: 'peer', deviceId: 'd2', state: 'online' });
    relay().push({ type: 'signal', from: 'd2', epoch: 1, sdp: { type: 'offer', sdp: 'old' } });
    relay().push({ type: 'signal', from: 'd2', epoch: 2, sdp: { type: 'offer', sdp: 'o' } });
    relay().push({ type: 'signal', from: 'd2', epoch: 2, candidate: { candidate: 'c' } });
    e.setReply(() => json(200, [{ deviceId: 'd2', status: 'active' }])); // Allow lands while the check is still out
    e.host.refresh();
    await tick();
    expect(live()[0]!.signals).toEqual([
      { kind: 'offer', epoch: 2, sdp: 'o' },
      { kind: 'candidate', epoch: 2, candidate: 'c', sdpMid: null, sdpMLineIndex: null },
    ]);
  });

  it('a peer that is not active yet (just paired) is checked first and linked only once active', async () => {
    const e = env();
    await e.host.start();
    await tick();
    relay().push({ type: 'peer', deviceId: 'd2', state: 'online' });
    expect(links).toEqual([]);
    expect(e.fetch).toHaveBeenCalledTimes(2);
    e.setReply(() => json(200, [...ACTIVE, { deviceId: 'd2', status: 'active' }]));
    await tick();
    expect(links).toEqual([]); // that check said pending (the old reply)
    relay().push({ type: 'peer', deviceId: 'd2', state: 'offline' });
    relay().push({ type: 'peer', deviceId: 'd2', state: 'online' });
    await tick();
    expect(links.map((l) => l.opts.role)).toEqual(['browser']);
  });

  it('a link that closes itself is dropped and the next peer online makes a new one', async () => {
    const { link } = await connected();
    link.setState('closed');
    relay().push({ type: 'peer', deviceId: 'd1', state: 'offline' });
    relay().push({ type: 'peer', deviceId: 'd1', state: 'online' });
    expect(live()).toHaveLength(1);
    expect(live()[0]).not.toBe(link);
  });

  it('translates relay signals to link signals and back, keeping the attempt epoch', async () => {
    const { link } = await connected();
    relay().push({ type: 'signal', from: 'd1', epoch: 4, sdp: { type: 'offer', sdp: 'o1' } });
    relay().push({ type: 'signal', from: 'd1', epoch: 4, candidate: { candidate: 'c1', sdpMid: '0', sdpMLineIndex: 0 } });
    relay().push({ type: 'signal', from: 'd1', epoch: 4, candidate: { candidate: 'c2' } });
    relay().push({ type: 'signal', from: 'd9', epoch: 4, sdp: { type: 'offer', sdp: 'x' } });
    relay().push({ type: 'signal', from: 'd1', epoch: 5, sdp: { type: 'offer', sdp: 'o2' } });
    expect(link.signals).toEqual([
      { kind: 'offer', epoch: 4, sdp: 'o1' },
      { kind: 'candidate', epoch: 4, candidate: 'c1', sdpMid: '0', sdpMLineIndex: 0 },
      { kind: 'candidate', epoch: 4, candidate: 'c2', sdpMid: null, sdpMLineIndex: null },
      { kind: 'offer', epoch: 5, sdp: 'o2' },
    ]);
    link.opts.signal.send({ kind: 'answer', epoch: 5, sdp: 'a2' });
    link.opts.signal.send({ kind: 'candidate', epoch: 5, candidate: 'c3', sdpMid: null, sdpMLineIndex: 0 });
    expect(relay().sent).toEqual([
      { type: 'signal', to: 'd1', epoch: 5, sdp: { type: 'answer', sdp: 'a2' } },
      { type: 'signal', to: 'd1', epoch: 5, candidate: { candidate: 'c3', sdpMid: null, sdpMLineIndex: 0 } },
    ]);
  });

  it('ignores malformed relay messages', async () => {
    const { link } = await connected();
    for (const junk of ['nope', 'null', '42', '{"type":"peer","state":"online"}', '{"type":"signal","from":7}']) relay().onmessage?.({ data: junk });
    expect(live()).toEqual([link]);
  });

  it('disconnect() closes that link and ignores the device until reload', async () => {
    const { host, link } = await connected();
    host.disconnect('d1');
    expect(link.closed).toBe(true);
    expect(host.status).toEqual({ state: 'disconnected', peers: [] }); // still online, but ignored
    relay().push({ type: 'peer', deviceId: 'd1', state: 'offline' });
    expect(host.status.state).toBe('waiting');
    relay().push({ type: 'peer', deviceId: 'd1', state: 'online' });
    expect(live()).toEqual([]);
  });
});

describe('second screen (R-048)', () => {
  const of = <T extends BrowserMessage['type']>(l: FakeLink, type: T) => l.sent.filter((m): m is Extract<BrowserMessage, { type: T }> => m.type === type);
  /** As the phone reads it: null when its validator refuses the message. */
  const wire = (m: unknown) => parseBrowserMessage(JSON.parse(JSON.stringify(m)));
  const trace = (n: number) => ({ t: Array.from({ length: n }, (_, i) => i), actual: Array<number>(n).fill(0.5), valid: Array<boolean>(n).fill(true) });
  const round = (n: number, over: Partial<RoundResult> = {}): RoundResult => ({
    round: n, attempt: 1, outcome: 'completedTimed', selfPaced: false, durationMs: 5000, phases: [], display: { brake: trace(3) }, accuracy: [], smoothness: [], timing: [], ...over,
  });
  const results = (rounds: RoundResult[], over: Partial<SessionResults> = {}): SessionResults => ({ apiVersion: 1, mode: 'guided', rounds, consistency: [], recommendations: [], ...over });

  it('sends the live values and the target ten times a second, only while a round runs, counts down or rests', async () => {
    const { link: l, ...e } = await connected();
    e.setValues({ brake: 0.41237, steering: -0.2, throttle: null });
    await tick(1000);
    expect(of(l, 'live')).toEqual([]);
    e.setSnap({ state: 'ACTIVE', round: 1, rounds: 3, target: { values: { brake: 0.4 } } as RunnerSnapshot['target'] });
    await tick(1000);
    expect(of(l, 'live')).toHaveLength(10);
    expect(of(l, 'live')[0]).toEqual({ type: 'live', b: 0.412, s: -0.2, t: null, target: { b: 0.4 } });
    for (const [state, sends] of [['COUNTDOWN', true], ['REST', true], ['PAUSED', false], ['SOURCE_LOST', false], ['COMPLETE', false]] as const) {
      e.setSnap({ state, target: undefined });
      l.sent.length = 0;
      await tick(500);
      expect(of(l, 'live').length > 0, state).toBe(sends);
    }
  });
  it('an input a little outside its range still reaches the phone', async () => {
    const { link: l, ...e } = await connected();
    e.setValues({ brake: 1.0004, steering: -1.02, throttle: -0.001 });
    e.setSnap({ state: 'ACTIVE' });
    await tick(POLL_MS);
    expect(of(l, 'live')[0]).toEqual({ type: 'live', b: 1, s: -1, t: 0 });
    expect(wire(of(l, 'live')[0])).toEqual(of(l, 'live')[0]);
  });
  it('the snapshot carries the seconds left in a countdown or a rest', async () => {
    const { link: l, ...e } = await connected();
    expect(of(l, 'snapshot')[0]!.seconds).toBeUndefined();
    e.setSnap({ state: 'COUNTDOWN' });
    e.setSeconds(3);
    await tick(POLL_MS);
    e.setSeconds(2);
    await tick(POLL_MS);
    expect(of(l, 'snapshot').slice(1).map((m) => m.seconds)).toEqual([3, 2]);
  });
  it('after a round: its metrics, once, without traces', async () => {
    const { link: l, ...e } = await connected();
    e.setSnap({ state: 'REST', round: 3, rounds: 3, roundsDone: 2 });
    e.setResults(results([round(1), round(2)]));
    await tick(1000);
    expect(of(l, 'roundResult')).toEqual([{ type: 'roundResult', result: { ...round(2), display: undefined } }]);
    expect(wire(of(l, 'roundResult')[0])).toEqual(of(l, 'roundResult')[0]);
    expect(of(l, 'sessionResults')).toEqual([]);
  });
  it('after the session: all metrics, then the traces of each round, under one id', async () => {
    const { link: l, ...e } = await connected();
    e.setSnap({ state: 'COMPLETE', round: 2, rounds: 2, roundsDone: 2 });
    const u = Array.from({ length: 5000 }, (_, i) => i / 4999);
    e.setResults(results([round(1), round(2, { display: {}, shape: { brake: { u, actual: u, desired: u } } })]));
    await tick(1000);
    const [all, ...more] = of(l, 'sessionResults');
    expect(more).toEqual([]);
    expect(all!.results.rounds.map((r) => [r.round, 'display' in r, 'shape' in r])).toEqual([[1, false, false], [2, false, false]]);
    const traces = of(l, 'roundTraces');
    expect(traces.map((t) => [t.id, t.index])).toEqual([[all!.id, 0], [all!.id, 1]]);
    expect(traces[0]!.display.brake!.t).toHaveLength(3);
    expect(traces[1]!.shape!.brake!.u).toHaveLength(1000);
    for (const m of [all!, ...traces]) expect(wire(m)).toEqual(m);
    expect(l.sent.indexOf(all!)).toBeLessThan(l.sent.indexOf(traces[0]!));
  });
  it('a phone that connects after the session gets the results too, and an empty or failed one sends none', async () => {
    const { link: l, ...e } = await connected();
    e.setResults(results([], { error: 'no session' }));
    e.setSnap({ state: 'ABORTED', roundsDone: 0 });
    await tick(1000);
    e.setSnap({ state: 'ACTIVE' });
    await tick(1000);
    e.setResults(results([]));
    e.setSnap({ state: 'ABORTED' });
    await tick(1000);
    expect(of(l, 'sessionResults')).toEqual([]);
    e.setResults(results([round(1)]));
    e.setSnap({ state: 'COMPLETE', roundsDone: 1 });
    await tick(POLL_MS);
    l.setState('connecting');
    l.setState('open');
    expect(of(l, 'sessionResults')).toHaveLength(2);
  });
  it('a session that ran while the phone was away is not mistaken for the one before it', async () => {
    const { link: l, ...e } = await connected();
    e.setResults(results([round(1)]));
    e.setSnap({ state: 'COMPLETE', roundsDone: 1 });
    await tick(POLL_MS);
    l.setState('connecting');
    e.setSnap({ state: 'ACTIVE' });
    e.setSnap({ state: 'COMPLETE' }); // the same state and round count, between two looks
    e.setResults(results([round(1, { durationMs: 7000 })]));
    l.setState('open');
    const [first, second] = of(l, 'sessionResults');
    expect(second!.id).not.toBe(first!.id);
    expect(second!.results.rounds[0]!.durationMs).toBe(7000);
  });
  it('a new session stops the traces of the last one', async () => {
    const { link: l, ...e } = await connected();
    e.setResults(results(Array.from({ length: 50 }, (_, i) => round(i + 1))));
    e.setSnap({ state: 'COMPLETE', roundsDone: 50 });
    await tick(5 * POLL_MS);
    e.setSnap({ state: 'PREPARE', roundsDone: 0 });
    await tick(20 * POLL_MS);
    expect(of(l, 'roundTraces')).toHaveLength(4);
  });
  it('a core that fails to give results leaves the rest working', async () => {
    const { link: l, ...e } = await connected();
    e.deps.results = () => { throw new Error('core'); };
    e.setSnap({ state: 'COMPLETE' });
    await tick(1000);
    expect(of(l, 'snapshot').at(-1)!.state).toBe('COMPLETE');
  });
});

describe('lease (ADR 0021)', () => {
  it('re-checks every 5 minutes while a phone is online', async () => {
    const e = await connected();
    expect(e.fetch).toHaveBeenCalledTimes(1);
    await tick(CHECK_MS - POLL_MS);
    expect(e.fetch).toHaveBeenCalledTimes(1);
    await tick(POLL_MS);
    expect(e.fetch).toHaveBeenCalledTimes(2);
    await tick(CHECK_MS);
    expect(e.fetch).toHaveBeenCalledTimes(3);
  });

  it('drops a device that is no longer active at the next check', async () => {
    const e = await connected();
    e.setReply(() => json(200, [{ deviceId: 'd1', status: 'denied' }, { deviceId: 'd2', status: 'active' }]));
    await tick(CHECK_MS);
    expect(e.link.closed).toBe(true);
    expect(e.host.status.state).toBe('waiting');
  });

  it('a revoked push drops that link at once and re-checks', async () => {
    const e = await connected();
    relay().push({ type: 'revoked', deviceId: 'd1' });
    expect(e.link.closed).toBe(true);
    expect(e.fetch).toHaveBeenCalledTimes(2);
  });

  it('re-checks when the tab becomes visible, on online, and on wake from sleep', async () => {
    const e = await connected();
    e.setVisible(false);
    expect(e.fetch).toHaveBeenCalledTimes(1);
    e.setVisible(true);
    await tick();
    expect(e.fetch).toHaveBeenCalledTimes(2);
    e.win.dispatchEvent(new Event('online'));
    await tick();
    expect(e.fetch).toHaveBeenCalledTimes(3);
    // Sleep: the wall clock jumps while no timer runs; the next poll fires far later than scheduled.
    vi.setSystemTime(Date.now() + WAKE_MS + 1000);
    await tick(POLL_MS);
    expect(e.fetch).toHaveBeenCalledTimes(4);
  });

  it('network errors never extend it: all links drop 10 minutes after the last successful check', async () => {
    const e = await connected();
    e.setReply(() => Promise.reject(new TypeError('offline')));
    await tick(LEASE_MS - POLL_MS);
    expect(e.fetch.mock.calls.length).toBeGreaterThan(1);
    expect(e.link.closed).toBe(false);
    await tick(POLL_MS);
    expect(e.link.closed).toBe(true);
    // No new link while the lease is out, until a check succeeds again.
    relay().push({ type: 'peer', deviceId: 'd1', state: 'offline' });
    relay().push({ type: 'peer', deviceId: 'd1', state: 'online' });
    expect(live()).toEqual([]);
    e.setReply(() => json(200, ACTIVE));
    e.win.dispatchEvent(new Event('online'));
    await tick();
    expect(live()).toHaveLength(1);
  });

  it('a failed check is retried well before the lease runs out', async () => {
    const e = await connected();
    let fail = true;
    e.setReply(() => (fail ? Promise.reject(new TypeError('offline')) : json(200, ACTIVE)));
    await tick(CHECK_MS + POLL_MS);
    fail = false;
    await tick(RETRY_MS + POLL_MS);
    const n = e.fetch.mock.calls.length;
    await tick(LEASE_MS - CHECK_MS);
    expect(e.link.closed).toBe(false);
    expect(e.fetch.mock.calls.length - n).toBeLessThanOrEqual(2); // back to every 5 minutes
  });

  it('a check that never answers times out, and stop() and start() do not wait for it', async () => {
    const e = await connected();
    e.setReply(() => new Promise<Response>((_, rej) => e.fetch.mock.calls.at(-1)![1].signal!.addEventListener('abort', () => rej(new DOMException('', 'AbortError')))));
    await tick(CHECK_MS + POLL_MS);
    const n = e.fetch.mock.calls.length;
    await tick(RETRY_MS + POLL_MS);
    expect(e.fetch.mock.calls.length).toBe(n + 1); // the hung one gave up, so a retry went out
    e.host.stop();
    e.setReply(() => json(200, ACTIVE));
    await e.host.start();
    await tick();
    relay().push({ type: 'revoked', deviceId: 'dX' });
    expect(e.fetch.mock.calls.length).toBe(n + 3); // start's check and the one after the push
  });

  it('a command after the lease ran out is not executed, even before any timer noticed', async () => {
    const e = await connected();
    const sent = e.link.sent.length;
    vi.setSystemTime(Date.now() + LEASE_MS);
    e.link.recv({ type: 'command', id: 'c1', cmd: 'start' });
    expect(e.dispatch).not.toHaveBeenCalled();
    expect(e.link.sent).toHaveLength(sent);
    expect(e.link.closed).toBe(true);
  });

  it('a lease expired during sleep drops the links on wake, before any check answers', async () => {
    const e = await connected();
    e.setReply(() => new Promise<Response>(() => undefined)); // the check never answers
    vi.setSystemTime(Date.now() + LEASE_MS);
    await tick(POLL_MS);
    expect(e.link.closed).toBe(true);
  });

  it.each([401, 403, 404])('a %i on a check drops every link and stops', async (status) => {
    const e = await connected();
    e.setReply(() => json(status, { error: 'x' }));
    relay().push({ type: 'revoked', deviceId: 'd2' });
    await tick();
    expect(e.link.closed).toBe(true);
    expect(relay().closed).toBe(1000);
    expect(e.host.status.state).toBe('idle');
    expect(e.locks.held).toBe(false);
  });
});

describe('commands from the phone', () => {
  it('dispatches as source phone and answers with the result', async () => {
    const { link, dispatch } = await connected();
    link.recv({ type: 'command', id: 'c1', cmd: 'pause' });
    expect(dispatch).toHaveBeenCalledWith('pause', 'phone');
    expect(results(link)).toEqual([{ type: 'result', id: 'c1', ok: true }]);
  });

  it.each(['not-allowed', 'duplicate', 'sink-error'] as const)('maps a %s rejection', async (reason) => {
    const { link, dispatch } = await connected();
    dispatch.mockReturnValue({ ok: false, reason });
    link.recv({ type: 'command', id: 'c1', cmd: 'stop' });
    expect(results(link)).toEqual([{ type: 'result', id: 'c1', ok: false, reason }]);
  });

  it('refuses Start, Resume and Retry while the tab is hidden; other commands still work', async () => {
    const { link, dispatch, setVisible, navigate } = await connected();
    setVisible(false);
    link.recv({ type: 'command', id: 'c1', cmd: 'start' });
    link.recv({ type: 'command', id: 'c2', cmd: 'resume' });
    link.recv({ type: 'command', id: 'c3', cmd: 'pause' });
    link.recv({ type: 'command', id: 'c4', cmd: 'retry' });
    expect(results(link)).toEqual([
      { type: 'result', id: 'c1', ok: false, reason: 'hidden' },
      { type: 'result', id: 'c2', ok: false, reason: 'hidden' },
      { type: 'result', id: 'c3', ok: true },
      { type: 'result', id: 'c4', ok: false, reason: 'hidden' },
    ]);
    expect(dispatch.mock.calls).toEqual([['pause', 'phone']]);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('refuses Start, Resume and Retry while session audio is locked', async () => {
    const { link, dispatch, setAudio } = await connected();
    setAudio('locked');
    link.recv({ type: 'command', id: 'c1', cmd: 'start' });
    link.recv({ type: 'command', id: 'c2', cmd: 'resume' });
    link.recv({ type: 'command', id: 'c3', cmd: 'retry' });
    expect(results(link).map((r) => r.reason)).toEqual(['audio-locked', 'audio-locked', 'audio-locked']);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it.each(['start', 'resume', 'retry'] as const)('a remote %s switches the PC to Train first, if it can run', async (cmd) => {
    const { link, dispatch, navigate, setAllowed } = await connected();
    setAllowed([]);
    link.recv({ type: 'command', id: 'c0', cmd });
    expect(navigate).not.toHaveBeenCalled(); // the dispatcher refuses it aloud; the view stays
    setAllowed([cmd]);
    link.recv({ type: 'command', id: 'c1', cmd });
    expect(navigate.mock.calls).toEqual([['/train']]);
    expect(navigate.mock.invocationCallOrder[0]!).toBeLessThan(dispatch.mock.invocationCallOrder[1]!);
  });

  it('answers an op it does not know, by id, as unsupported', async () => {
    const { link, dispatch } = await connected();
    link.recv({ type: 'unknown', id: 'o3' });
    await tick();
    expect(results(link)).toEqual([{ type: 'result', id: 'o3', ok: false, reason: 'unsupported' }]);
    expect(dispatch).not.toHaveBeenCalled();
  });
});

describe('ready and snapshot to the phone', () => {
  it('sends ready and a snapshot when the link opens, then only on change', async () => {
    const { link } = await connected();
    expect(link.sent).toEqual([
      { type: 'ready', audio: 'on', visible: true, view: 'train' },
      {
        type: 'snapshot', state: 'IDLE', round: 0, rounds: 0, roundsDone: 0, label: 'Brake hold 40%',
        allowed: { start: true, pause: false, resume: false, complete: false, skip: false, stop: false, retry: false },
      },
    ]);
    await tick(5000);
    expect(link.sent).toHaveLength(2);
  });

  it('follows the runner: state, round, optional fields, allowed flags', async () => {
    const e = await connected();
    e.setSnap({ state: 'ACTIVE', round: 2, rounds: 5, roundsDone: 1, mode: 'guided', controls: ['brake'], primary: 'brake', selfPaced: false, elapsedMs: 123 });
    e.setAllowed(['pause', 'stop', 'skip']);
    await tick(POLL_MS);
    expect(of(e.link, 'snapshot').at(-1)).toEqual({
      type: 'snapshot', state: 'ACTIVE', round: 2, rounds: 5, roundsDone: 1, mode: 'guided', controls: ['brake'], primary: 'brake', selfPaced: false,
      label: 'Brake hold 40%', allowed: { start: false, pause: true, resume: false, complete: false, skip: true, stop: true, retry: false },
    });
  });

  it('sends ready again when visibility, audio or the view change', async () => {
    const e = await connected();
    e.setVisible(false);
    await tick(POLL_MS);
    e.setAudio('locked');
    e.setView('device');
    await tick(POLL_MS);
    expect(of(e.link, 'ready').slice(1)).toEqual([
      { type: 'ready', audio: 'on', visible: false, view: 'train' },
      { type: 'ready', audio: 'locked', visible: false, view: 'device' },
    ]);
  });

  it('throttles snapshots to at most 5 per second', async () => {
    const e = await connected();
    for (let i = 0; i < 100; i++) {
      e.setSnap({ roundsDone: i % 2, round: i % 50 });
      await tick(10);
    }
    expect(of(e.link, 'snapshot').length).toBeLessThanOrEqual(1 + 5);
  });

  it('a link that reopens (phone reconnected) gets ready and the snapshot again', async () => {
    const { link } = await connected();
    link.setState('idle');
    link.setState('open');
    expect(of(link, 'ready')).toHaveLength(2);
    expect(of(link, 'snapshot')).toHaveLength(2);
  });

  it('with no core loaded yet sends an idle snapshot with every command disabled', async () => {
    const host = createCompanionHost({ ...env().deps, runner: () => null });
    await host.start();
    await tick();
    relay().push({ type: 'peer', deviceId: 'd1', state: 'online' });
    live().at(-1)!.setState('open');
    expect(of(live().at(-1)!, 'snapshot')[0]).toMatchObject({ state: 'IDLE', label: '', allowed: { start: false, stop: false } });
  });
});

describe('live values while idle (the phone calibrates)', () => {
  it('sends them only while that phone asks, and not after it reconnects', async () => {
    const { link, setValues } = await connected();
    setValues({ brake: 0.5 });
    await tick(LIVE_MS * 3);
    expect(of(link, 'live')).toEqual([]);

    link.recv({ type: 'op', id: 'o1', kind: 'liveIdle', on: true });
    await tick(LIVE_MS * 2);
    expect(results(link)).toEqual([{ type: 'result', id: 'o1', ok: true }]);
    expect(of(link, 'live').at(-1)).toEqual({ type: 'live', b: 0.5, s: null, t: null });

    link.recv({ type: 'op', id: 'o2', kind: 'liveIdle', on: false });
    const n = of(link, 'live').length;
    await tick(LIVE_MS * 3);
    expect(of(link, 'live')).toHaveLength(n);

    link.recv({ type: 'op', id: 'o3', kind: 'liveIdle', on: true });
    link.setState('connecting');
    link.setState('open');
    const m = of(link, 'live').length;
    await tick(LIVE_MS * 3);
    expect(of(link, 'live')).toHaveLength(m);
  });
});

describe('past sessions for the phone (R-049)', () => {
  const pastRound = (round: number) => ({
    round, attempt: 1, outcome: 'completedTimed', selfPaced: false, durationMs: 1000, phases: [], accuracy: [], smoothness: [], timing: [],
    display: { brake: { t: [0, 1000], actual: [0.123456, 0.4] } },
  }) as unknown as SessionResults['rounds'][number];
  const entry = (id: string, endedAt = 1): HistoryEntry => ({
    id, endedAt, mode: 'freeform', label: 'Freeform B', outcome: 'stopped',
    results: { apiVersion: 1, mode: 'freeform', rounds: [pastRound(1), pastRound(2)], consistency: [], recommendations: [] } as SessionResults,
  });

  it('lists them, with how each ended', async () => {
    const { link, setSaved } = await connected();
    setSaved([entry('h1', 5)]);
    link.recv({ type: 'op', id: 'o1', kind: 'historyList' });
    await tick();
    expect(of(link, 'historyList')).toEqual([{ type: 'historyList', items: [{ id: 'h1', endedAt: 5, mode: 'freeform', label: 'Freeform B', rounds: 2, outcome: 'stopped' }] }]);
    expect(results(link)).toEqual([{ type: 'result', id: 'o1', ok: true }]);
  });

  it('sends one with its charts, a round at a time', async () => {
    const { link, setSaved } = await connected();
    setSaved([entry('h1')]);
    link.recv({ type: 'op', id: 'o1', kind: 'historyGet', session: 'h1' });
    await tick();
    const [item] = of(link, 'historyItem');
    expect(item).toMatchObject({ id: 'h1', results: { mode: 'freeform', rounds: [{ round: 1 }, { round: 2 }] } });
    expect(item!.results.rounds[0]).not.toHaveProperty('display');
    await tick(POLL_MS);
    expect(of(link, 'roundTraces').map((m) => [m.id, m.index])).toEqual([['h1', 0]]);
    expect(of(link, 'roundTraces')[0]!.display.brake!.actual).toEqual([0.1235, 0.4]);
    await tick(POLL_MS * 5);
    expect(of(link, 'roundTraces').map((m) => m.index)).toEqual([0, 1]);
  });

  it('sends one with a very long drill name, and refuses what the phone would drop', async () => {
    const { link, setSaved } = await connected();
    const drill = PRESETS[0]!.def;
    const having = (id: string, d: typeof drill) => ({ ...entry(id), results: { ...entry(id).results, drill: d } });
    setSaved([having('h1', { ...drill, name: 'x'.repeat(300) }), having('h2', { ...drill, phases: Array(40).fill(drill.phases[0]) })]);
    link.recv({ type: 'op', id: 'o1', kind: 'historyGet', session: 'h1' });
    await tick();
    const [item] = of(link, 'historyItem');
    expect(item!.results.drill!.name).toBe('x'.repeat(256));
    expect(parseBrowserMessage(JSON.parse(JSON.stringify(item)))).toMatchObject({ type: 'historyItem', id: 'h1' });
    link.recv({ type: 'op', id: 'o2', kind: 'historyGet', session: 'h2' });
    await tick();
    expect(of(link, 'historyItem')).toHaveLength(1);
    expect(results(link)).toEqual([{ type: 'result', id: 'o1', ok: true }, { type: 'result', id: 'o2', ok: false, reason: 'failed' }]);
  });

  it('opening another one stops the charts of the first', async () => {
    const { link, setSaved } = await connected();
    setSaved([entry('h1'), entry('h2')]);
    link.recv({ type: 'op', id: 'o1', kind: 'historyGet', session: 'h1' });
    await tick(POLL_MS);
    link.recv({ type: 'op', id: 'o2', kind: 'historyGet', session: 'h2' });
    await tick(POLL_MS * 5);
    expect(of(link, 'roundTraces').map((m) => `${m.id}:${m.index}`)).toEqual(['h1:0', 'h2:0', 'h2:1']);
  });

  it('deletes one, and says so only once it is gone', async () => {
    const { link, setSaved, saved, history } = await connected();
    setSaved([entry('h1'), entry('h2')]);
    link.recv({ type: 'op', id: 'o1', kind: 'historyDelete', session: 'h1' });
    await tick();
    expect(saved()).toEqual(['h2']);
    history.remove = async () => undefined; // the browser refused
    link.recv({ type: 'op', id: 'o2', kind: 'historyDelete', session: 'h2' });
    await tick();
    expect(results(link)).toEqual([{ type: 'result', id: 'o1', ok: true }, { type: 'result', id: 'o2', ok: false, reason: 'failed' }]);
  });

  it('says why it has nothing to show', async () => {
    const { link, setHistoryWorks, setSaved } = await connected();
    link.recv({ type: 'op', id: 'o1', kind: 'historyGet', session: 'gone' });
    await tick();
    setSaved([{ ...entry('h9'), results: { ...entry('h9').results, apiVersion: 2 } as unknown as SessionResults }]);
    link.recv({ type: 'op', id: 'o2', kind: 'historyGet', session: 'h9' }); // saved by a newer version of the site
    await tick();
    setHistoryWorks(false);
    link.recv({ type: 'op', id: 'o3', kind: 'historyList' });
    await tick();
    expect(results(link).map((r) => r.reason)).toEqual(['not-found', 'newer', 'history-unavailable']);
    expect(of(link, 'historyItem')).toEqual([]);
  });

  it('a phone that was unpaired while the browser read gets nothing', async () => {
    const { link, setSaved, history, setReply } = await connected();
    setSaved([entry('h1')]);
    let answer!: (e: HistoryEntry) => void;
    history.get = () => new Promise((r) => { answer = r; });
    link.recv({ type: 'op', id: 'o1', kind: 'historyGet', session: 'h1' });
    setReply(() => json(200, []));
    relay().push({ type: 'revoked', deviceId: 'd1' });
    link.setState('open'); // even if the closed link still took messages
    answer(entry('h1'));
    await tick(POLL_MS);
    expect(of(link, 'historyItem')).toEqual([]);
  });
});

describe('setup from the phone (R-047)', () => {
  const SETUP: NonNullable<ReturnType<HostDeps['setup']['read']>> = {
    channels: { brake: 'mapped', steering: 'none', throttle: 'calibrated' },
    sound: { volume: 0.15, toneStyle: 'pulse', speech: { countdown: true } },
    drills: { presets: [{ id: 'hold-brake-40', name: '40% brake hold' }], selected: null },
  };

  it('sends the setup once it is known, again when it changes, and again to a phone that reconnects', async () => {
    const { link, setSetup } = await connected();
    await tick(POLL_MS * 2);
    expect(of(link, 'setup')).toEqual([]);
    setSetup(SETUP);
    await tick(POLL_MS * 3);
    expect(of(link, 'setup')).toEqual([{ type: 'setup', ...SETUP }]);
    setSetup({ ...SETUP, drills: { ...SETUP.drills, selected: 'hold-brake-40' } });
    await tick(POLL_MS * 2);
    expect(of(link, 'setup')).toHaveLength(2);
    link.setState('connecting');
    link.setState('open');
    await tick(POLL_MS);
    expect(of(link, 'setup')).toHaveLength(3);
    for (const m of of(link, 'setup')) expect(parseBrowserMessage(JSON.parse(JSON.stringify(m)))).toMatchObject({ type: 'setup' });
  });

  it('passes a change on and answers with its outcome', async () => {
    const { link, runSetup } = await connected();
    link.recv({ type: 'op', id: 'o1', kind: 'volume', value: 0.1 });
    runSetup.mockReturnValueOnce({ ok: false, reason: 'no-movement' });
    await tick();
    link.recv({ type: 'op', id: 'o2', kind: 'captureRange', axis: 'brake', step: 'stop' });
    await tick();
    expect(runSetup.mock.calls.map(([o]) => o.kind)).toEqual(['volume', 'captureRange']);
    expect(results(link)).toEqual([{ type: 'result', id: 'o1', ok: true }, { type: 'result', id: 'o2', ok: false, reason: 'no-movement' }]);
  });

  it.each(['PREPARE', 'COUNTDOWN', 'ACTIVE', 'REST', 'PAUSED', 'SOURCE_LOST'] as const)('refuses calibration in %s, not sound or the next drill', async (state) => {
    const { link, setSnap, runSetup } = await connected();
    setSnap({ state });
    link.recv({ type: 'op', id: 'a', kind: 'detect', axis: 'brake' });
    link.recv({ type: 'op', id: 'b', kind: 'invert', axis: 'brake', on: true });
    link.recv({ type: 'op', id: 'c', kind: 'captureRange', axis: 'brake', step: 'start' });
    link.recv({ type: 'op', id: 'd', kind: 'setCenter', axis: 'steering' });
    link.recv({ type: 'op', id: 'e', kind: 'deadzone', axis: 'brake', value: 0.1 });
    await tick();
    expect(runSetup).not.toHaveBeenCalled();
    expect(results(link)).toEqual(['a', 'b', 'c', 'd', 'e'].map((id) => ({ type: 'result', id, ok: false, reason: 'session-running' })));
    link.recv({ type: 'op', id: 'f', kind: 'volume', value: 0.1 });
    link.recv({ type: 'op', id: 'g', kind: 'selectDrill', preset: 'hold-brake-40' });
    await tick();
    expect(runSetup).toHaveBeenCalledTimes(2);
  });

  it('lets a running wait be cancelled whatever the session does', async () => {
    const { link, setSnap, runSetup } = await connected();
    setSnap({ state: 'ACTIVE' });
    link.recv({ type: 'op', id: 'a', kind: 'detect', axis: 'brake', cancel: true });
    link.recv({ type: 'op', id: 'b', kind: 'captureRange', axis: 'brake', step: 'cancel' });
    await tick();
    expect(results(link).map((r) => r.ok)).toEqual([true, true]);
    expect(runSetup).toHaveBeenCalledTimes(2);
  });

  it('sends the changed setup before the answer, so the phone never shows the old value again', async () => {
    const { link, setSetup, runSetup } = await connected();
    setSetup(SETUP);
    await tick(POLL_MS);
    link.sent.length = 0;
    runSetup.mockImplementation(() => (setSetup({ ...SETUP, sound: { ...SETUP.sound, volume: 0.1 } }), { ok: true }));
    link.recv({ type: 'op', id: 'a', kind: 'volume', value: 0.1 });
    await tick();
    expect(link.sent.map((m) => m.type)).toEqual(['setup', 'result']);
  });

  // What the phone started waits on this PC. The next press must not count once nobody can see it, or mid-round.
  describe.each([
    ['a detection', { kind: 'detect', axis: 'brake' }, { kind: 'detect', axis: 'brake', cancel: true }],
    ['a range', { kind: 'captureRange', axis: 'brake', step: 'start' }, { kind: 'captureRange', axis: 'brake', step: 'cancel' }],
  ] as const)('%s left open', (_what, start, cancel) => {
    const waiting = async () => {
      const e = await connected();
      if (start.kind === 'detect') e.runSetup.mockReturnValueOnce(new Promise(() => undefined));
      e.link.recv({ type: 'op', id: 'a', ...start });
      await tick(POLL_MS * 2);
      expect(e.runSetup).toHaveBeenCalledTimes(1);
      return e;
    };
    it.each([
      ['a session starts here', (e) => e.setSnap({ state: 'PREPARE' })],
      ['the phone is gone', (e) => e.link.setState('connecting')],
      ['the phone is disconnected', (e) => e.host.disconnect('d1')],
      ['the host stops', (e) => e.host.stop()],
    ] as [string, (e: Awaited<ReturnType<typeof waiting>>) => void][])('ends, once, when %s', async (_when, happen) => {
      const e = await waiting();
      happen(e);
      await tick(POLL_MS * 3);
      expect(e.runSetup).toHaveBeenCalledTimes(2);
      expect(e.runSetup).toHaveBeenLastCalledWith(expect.objectContaining(cancel));
    });
  });

  it('cancels nothing that has ended by itself', async () => {
    const { link, setSnap, runSetup } = await connected();
    link.recv({ type: 'op', id: 'a', kind: 'detect', axis: 'brake' }); // found at once
    link.recv({ type: 'op', id: 'b', kind: 'captureRange', axis: 'brake', step: 'start' });
    link.recv({ type: 'op', id: 'c', kind: 'captureRange', axis: 'brake', step: 'stop' });
    runSetup.mockReturnValueOnce({ ok: false, reason: 'not-mapped' });
    link.recv({ type: 'op', id: 'd', kind: 'captureRange', axis: 'steering', step: 'start' });
    await tick();
    setSnap({ state: 'PREPARE' });
    await tick(POLL_MS * 2);
    link.setState('closed');
    expect(runSetup).toHaveBeenCalledTimes(4);
  });

  it('calibration works again once the session is over', async () => {
    const { link, setSnap, runSetup } = await connected();
    setSnap({ state: 'COMPLETE' });
    link.recv({ type: 'op', id: 'a', kind: 'detect', axis: 'brake' });
    await tick();
    expect(runSetup).toHaveBeenCalledTimes(1);
  });
});
