// The phone's relay socket (ADR 0021 "Signaling relay", apps/relay): signaling for the LAN link and whether
// the paired browser is online. The token travels as a subprotocol, never in a URL. Mirrors the browser side
// (companion/host.ts): ping, close codes, and backoff that resets only after a connection stayed up. Each
// lost connection asks /api/pair/status first, because a refused upgrade looks like a plain close.
import { PING_MS, RELAY_BACKOFF_MS } from '@web/companion/host';
import type { SignalMsg } from '@web/companion/link';
import { PROTOCOL } from '@web/companion/protocol';
import { fromRelay, toRelay } from '@web/companion/relaySignal';
import type { PairStatus } from './pairing';

/** A connection that has not opened, or not answered a ping, by then is replaced. */
export const CONNECT_MS = 15_000;
export const PONG_MS = 5000;
const STABLE_MS = 30_000;
const REPLACED = 4001;
const REVOKED = 4003;

export type Presence = 'online' | 'offline';
type Socket = Pick<WebSocket, 'send' | 'close' | 'onopen' | 'onmessage' | 'onclose'>;
export type SocketClass = new (url: string, protocols: string[]) => Socket;
export type RelayDeps = {
  url: string;
  token: string;
  WebSocket: SocketClass;
  /** /api/pair/status for this token. */
  check: () => Promise<PairStatus>;
  /** A link signal; the link validates it. */
  onSignal: (m: unknown) => void;
  /** browser or failed changed; the browser's presence when the relay just said it. */
  onChange: (said?: Presence) => void;
  /** Terminal: another copy of this phone took over, or this phone is no longer paired. */
  onEnd: (why: 'replaced' | 'unpaired') => void;
};
export type Relay = ReturnType<typeof createRelay>;

export function createRelay(d: RelayDeps) {
  let ws: Socket | null = null;
  let up = Infinity; // when this socket opened
  let browser: Presence | null = null;
  let failed = false;
  let retries = 0;
  let ended = false;
  let run = 0; // a stale token check sees another run and quits
  let retry: ReturnType<typeof setTimeout> | undefined;
  let limit: ReturnType<typeof setTimeout> | undefined; // to open, then to answer a ping
  let ping: ReturnType<typeof setInterval> | undefined;

  function open() {
    const s = (ws = new d.WebSocket(d.url, [PROTOCOL, `bearer.${d.token}`]));
    up = Infinity;
    limit = setTimeout(dead, CONNECT_MS);
    ping = setInterval(probe, PING_MS);
    s.onopen = () => {
      up = Date.now();
      failed = false;
      answered();
      d.onChange();
    };
    s.onmessage = ({ data }) => {
      answered();
      if (typeof data === 'string') received(data);
    };
    s.onclose = ({ code }) => lost(code);
  }
  const answered = () => {
    clearTimeout(limit);
    limit = undefined;
  };

  function probe() {
    if (!ws || up === Infinity || limit !== undefined) return;
    limit = setTimeout(dead, PONG_MS);
    ws.send('ping');
  }

  /** Lets go of the socket without waiting for its close event. */
  function drop() {
    clearInterval(ping);
    answered();
    if (!ws) return;
    ws.onopen = ws.onmessage = ws.onclose = null;
    ws.close(1000);
    ws = null;
    browser = null;
  }
  const dead = () => lost(1006);

  function lost(code: number) {
    drop();
    const opened = up !== Infinity;
    if (opened && Date.now() - up >= STABLE_MS) retries = 0;
    if (code === REPLACED || code === REVOKED) return end(code === REPLACED ? 'replaced' : 'unpaired');
    if (!opened) failed = true;
    d.onChange();
    void reconnect(++run, RELAY_BACKOFF_MS[Math.min(retries++, RELAY_BACKOFF_MS.length - 1)]!);
  }

  async function reconnect(r: number, delay: number) {
    const status = await d.check();
    if (r !== run || ended) return;
    if (status === 'gone') return end('unpaired');
    if (status === 'down' && !failed) {
      failed = true;
      d.onChange();
    }
    retry = setTimeout(open, delay);
  }

  function end(why: 'replaced' | 'unpaired') {
    close();
    d.onEnd(why);
  }
  function close() {
    ended = true;
    clearTimeout(retry);
    drop();
  }

  function received(raw: string) {
    let m: { type?: unknown; state?: unknown } | null;
    try {
      m = JSON.parse(raw);
    } catch {
      return; // 'pong'
    }
    if (m?.type === 'browser' && (m.state === 'online' || m.state === 'offline')) {
      browser = m.state;
      d.onChange(browser);
      return;
    }
    const signal = fromRelay(m);
    if (signal) d.onSignal(signal);
  }

  open();
  return {
    /** The paired browser, as the relay last said; null while the socket is down. */
    get browser() {
      return browser;
    },
    /** The last try to connect failed: the site is out of reach. */
    get failed() {
      return failed;
    },
    send(m: SignalMsg) {
      if (up !== Infinity) ws?.send(JSON.stringify(toRelay(m)));
    },
    /** The app is in front again, or the user asked: check the socket or connect now, without waiting for a timer. */
    wake() {
      if (ended) return;
      if (ws) return probe();
      run++;
      clearTimeout(retry);
      retries = 0;
      open();
    },
    close,
  };
}
