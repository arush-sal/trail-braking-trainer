// The companion LAN link (ADR 0021 "LAN link", R-045): one WebRTC data channel between the browser host
// and the phone, shared by both. No STUN/TURN (iceServers: []), candidates filtered to LAN addresses in
// both directions, the selected pair checked once after connect, messages framed (framing.ts) and
// validated (protocol.ts). The phone offers and reconnects; the browser answers. There is never a
// cloud fallback: signaling (SDP, candidates) goes through the injected relay transport, data never does.
//
// Selected-pair check: the link stays 'connecting' (no app message is dispatched or sent) until the first
// check resolves, at most CHECK_WAIT_MS; it re-runs on RTCIceTransport selectedcandidatepairchange and every
// RECHECK_MS, and a visible non-LAN remote address closes the link at once. A hidden address (remote mDNS
// or peer-reflexive) does not block; lanVerified stays false. The browser side is the enforcing side: it is
// the data authority (session, results, history) and usually sees the phone's address, while the phone
// side usually sees only a hidden one (Phase 1 spike).
import { filterCandidate, filterSdp, isLanAddress, selectedRemoteAddress, type LanOptions } from './candidates';
import { createReassembler, createSender, type Reassembler, type Sender } from './framing';
import { PROTOCOL, PROTOCOL_VERSION, parseBrowserMessage, parsePhoneMessage, type BrowserMessage, type Hello, type Incompatible, type PhoneMessage, type Side, type Unknown } from './protocol';

/** Phone reconnect delays: 1 s, 2 s, 5 s, then every 10 s. */
export const BACKOFF_MS = [1000, 2000, 5000, 10_000];
/** An attempt that has not completed the hello handshake by then is abandoned. */
export const ATTEMPT_TIMEOUT_MS = 10_000;
/** Phone: no open link for this long -> state 'failed' ("Can't reach your PC on this network"); retries continue. */
export const UNREACHABLE_MS = 15_000;
/** Longest wait for a selected pair before opening unverified (lanVerified false). */
export const CHECK_WAIT_MS = 2000;
/** Selected-pair re-check period while connected. */
export const RECHECK_MS = 30_000;
const CHECK_POLL_MS = 250;
const MAX_SDP = 16 * 1024; // the relay's per-message cap
const PHONE_MAX_BYTES = 256 * 1024; // commands and drill edits are small; only results are big
const MAX_PENDING = 64;
const MAX_HELD = 64; // app messages received while the first check runs

/** Relay payloads. epoch numbers the phone's attempts, so late signals of an old attempt are ignored. */
export type SignalMsg =
  | { kind: 'offer'; epoch: number; sdp: string }
  | { kind: 'answer'; epoch: number; sdp: string }
  | { kind: 'candidate'; epoch: number; candidate: string; sdpMid: string | null; sdpMLineIndex: number | null };
export type SignalTransport = {
  send(m: SignalMsg): void;
  /** Returns an unsubscribe function. Payloads are validated here, so they can be anything. */
  onMessage(cb: (m: unknown) => void): () => void;
  /** Phone: attempts are made only while this is true (the relay socket is up). Absent = always up. */
  up?: () => boolean;
};

/**
 * idle: browser waiting for an offer. connecting: an attempt is in progress or waiting for its retry.
 * open: channel open, hello exchanged and the first selected-pair check resolved. failed: phone only, no open link for UNREACHABLE_MS (retries
 * continue). closed: terminal (close(), or the phone met another protocol major).
 */
export type LinkState = 'idle' | 'connecting' | 'open' | 'closed' | 'failed';

/** The browser also gets an unknown op that carries an id, to answer it `unsupported`. */
type In<R extends Side> = Exclude<R extends 'browser' ? PhoneMessage | UnknownOp : BrowserMessage, Hello | Incompatible>;
export type UnknownOp = Unknown & { id: string };
type Out<R extends Side> = Exclude<R extends 'browser' ? BrowserMessage : PhoneMessage, Hello | Incompatible>;

export type LinkOptions<R extends Side> = {
  role: R;
  /** Sent in hello (the site build version or the app version). */
  appVersion: string;
  signal: SignalTransport;
  rtc?: () => RTCPeerConnection;
  /** allowLoopback takes effect in e2e builds only (candidates.ts). */
  lan?: LanOptions;
};

export type Link<R extends Side> = {
  readonly state: LinkState;
  /** The peer's protocol major after a mismatch (UI: "Update the app" / "Reload the site"); null otherwise. */
  readonly incompatible: number | null;
  /** The last selected-pair check saw a LAN remote address. False when hidden (mDNS/prflx) or unknown. */
  readonly lanVerified: boolean;
  /** False unless open, or when the message is over the 8 MB framing cap. */
  send(m: Out<R>): boolean;
  onMessage(cb: (m: In<R>) => void): () => void;
  onState(cb: (s: LinkState) => void): () => void;
  close(): void;
};

function parseSignal(m: unknown): SignalMsg | null {
  if (typeof m !== 'object' || m === null || Array.isArray(m)) return null;
  const o = m as Record<string, unknown>, n = Object.keys(o).length;
  if (!(Number.isInteger(o.epoch) && (o.epoch as number) >= 0 && (o.epoch as number) <= 1e9)) return null;
  if ((o.kind === 'offer' || o.kind === 'answer') && n === 3 && typeof o.sdp === 'string' && o.sdp.length <= MAX_SDP) return o as SignalMsg;
  const mid = o.sdpMid === null || (typeof o.sdpMid === 'string' && o.sdpMid.length <= 32);
  const line = o.sdpMLineIndex === null || (Number.isInteger(o.sdpMLineIndex) && (o.sdpMLineIndex as number) >= 0 && (o.sdpMLineIndex as number) <= 64);
  return o.kind === 'candidate' && n === 5 && typeof o.candidate === 'string' && o.candidate.length <= 1024 && mid && line ? (o as SignalMsg) : null;
}

/** Large and not urgent. Results come before their traces, so both are in the same lane. */
const BULK: ReadonlySet<string> = new Set(['sessionResults', 'historyItem', 'historyList', 'roundTraces']);

export function createLink<R extends Side>(o: LinkOptions<R>): Link<R> {
  const rtc = o.rtc ?? (() => new RTCPeerConnection({ iceServers: [] }));
  const parse = (o.role === 'browser' ? parsePhoneMessage : parseBrowserMessage) as (m: unknown) => In<R> | Hello | Incompatible | Unknown | null;
  const msgSubs = new Set<(m: In<R>) => void>();
  const stateSubs = new Set<(s: LinkState) => void>();
  let state: LinkState = o.role === 'phone' ? 'connecting' : 'idle';
  let pc: RTCPeerConnection | null = null;
  let dc: RTCDataChannel | null = null;
  let sender: Sender | null = null;
  let rx: Reassembler | null = null;
  let epoch = 0;
  let pending: RTCIceCandidateInit[] = [];
  let greeted = false;
  let checked = false;
  let lanVerified = false;
  let held: In<R>[] = [];
  let recheckTimer: ReturnType<typeof setInterval> | undefined;
  let retries = 0;
  let incompatible: number | null = null;
  const timers: Record<'attempt' | 'retry' | 'unreachable', ReturnType<typeof setTimeout> | undefined> = { attempt: undefined, retry: undefined, unreachable: undefined };
  const stop = (k: keyof typeof timers) => {
    clearTimeout(timers[k]);
    timers[k] = undefined;
  };
  const set = (s: LinkState) => {
    if (s === state) return;
    state = s;
    stateSubs.forEach((f) => f(s));
  };

  function teardown() {
    stop('attempt');
    clearInterval(recheckTimer);
    sender?.clear();
    rx?.clear();
    sender = rx = null;
    if (dc) {
      dc.onopen = dc.onclose = dc.onmessage = null;
      dc.close();
    }
    if (pc) {
      const ice = pc.sctp?.transport?.iceTransport;
      if (ice) ice.onselectedcandidatepairchange = null;
      pc.onicecandidate = pc.ondatachannel = pc.onconnectionstatechange = null;
      pc.close();
    }
    dc = pc = null;
    pending = [];
    held = [];
    greeted = checked = lanVerified = false;
  }

  function shutdown() {
    if (state === 'closed') return;
    stop('retry');
    stop('unreachable');
    teardown();
    unsubscribe();
    set('closed');
  }

  /** The current attempt or open link ended: the browser waits for the next offer, the phone retries. */
  function lost() {
    if (state === 'closed') return;
    teardown();
    if (o.role === 'browser') return set('idle');
    if (state === 'open') {
      set('connecting');
      watchReachable();
    }
    stop('retry');
    timers.retry = setTimeout(attempt, BACKOFF_MS[Math.min(retries++, BACKOFF_MS.length - 1)]);
  }

  function watchReachable() {
    stop('unreachable');
    timers.unreachable = setTimeout(() => {
      if (state === 'connecting') set('failed');
    }, UNREACHABLE_MS);
  }

  function wire(p: RTCPeerConnection, e: number) {
    p.onicecandidate = ({ candidate: c }) => {
      const f = c ? filterCandidate(c, o.lan) : null;
      if (f) o.signal.send({ kind: 'candidate', epoch: e, candidate: f.candidate!, sdpMid: f.sdpMid ?? null, sdpMLineIndex: f.sdpMLineIndex ?? null });
    };
    // ponytail: 'disconnected' waits for ICE 'failed' (consent expiry, ~30 s); add a grace timer if the
    // Phase 7 Wi-Fi-change run needs faster recovery.
    p.onconnectionstatechange = () => {
      if (p.connectionState === 'failed' || p.connectionState === 'closed') lost();
    };
    if (o.role === 'browser')
      p.ondatachannel = ({ channel }) => {
        if (channel.label === PROTOCOL && !dc) attach(channel);
        else channel.close();
      };
  }

  function attach(ch: RTCDataChannel) {
    dc = ch;
    ch.onmessage = (ev) => rx?.push(ev.data);
    ch.onclose = () => {
      if (dc === ch) lost(); // includes WebView closing the channel on an oversized message
    };
    ch.onopen = () => opened(ch);
    if (ch.readyState === 'open') opened(ch);
  }

  function opened(ch: RTCDataChannel) {
    if (dc !== ch || sender) return;
    sender = createSender(ch, lost);
    rx = createReassembler({ onMessage: receive, maxBytes: o.role === 'browser' ? PHONE_MAX_BYTES : undefined });
    sender.send(JSON.stringify({ type: 'hello', protocol: PROTOCOL_VERSION, side: o.role, appVersion: o.appVersion } satisfies Hello));
    const p = pc;
    if (!p) return;
    firstCheck(p);
    const ice = p.sctp?.transport?.iceTransport;
    if (ice) ice.onselectedcandidatepairchange = () => void recheck(p);
    recheckTimer = setInterval(() => void recheck(p), RECHECK_MS);
  }

  type Verdict = 'lan' | 'hidden' | 'none' | 'bad';
  async function inspect(p: RTCPeerConnection): Promise<Verdict> {
    let addr: string | null = null;
    try {
      addr = selectedRemoteAddress(await p.getStats());
    } catch {
      // no stats: treated as no selected pair
    }
    return addr === null ? 'none' : addr === '' ? 'hidden' : isLanAddress(addr, o.lan) ? 'lan' : 'bad';
  }

  /**
   * Polls for the selected pair until a verdict ('lan', 'hidden' or 'bad'). Opening waits for it, or for
   * CHECK_WAIT_MS without one (then opens unverified and keeps polling). 'bad' always closes, however late.
   */
  function firstCheck(p: RTCPeerConnection) {
    const proceed = () => {
      if (checked || pc !== p) return;
      checked = true;
      maybeOpen();
    };
    const deadline = setTimeout(proceed, CHECK_WAIT_MS);
    void (async () => {
      // ponytail: polls every CHECK_POLL_MS for as long as no pair is reported; back off if a platform never reports one.
      while (pc === p) {
        const v = await inspect(p);
        if (pc !== p) return;
        if (v === 'bad') {
          clearTimeout(deadline);
          return lost();
        }
        if (v !== 'none') {
          clearTimeout(deadline);
          lanVerified = v === 'lan';
          return proceed();
        }
        await new Promise((r) => setTimeout(r, CHECK_POLL_MS));
      }
    })();
  }

  async function recheck(p: RTCPeerConnection) {
    const v = await inspect(p);
    if (pc !== p) return;
    if (v === 'bad') return lost();
    if (v !== 'none') lanVerified = v === 'lan';
  }

  /** Open once the peer said hello and the first pair check resolved; deliver what arrived meanwhile. */
  function maybeOpen() {
    if (!greeted || !checked || state === 'open' || state === 'closed') return;
    retries = 0;
    incompatible = null;
    stop('attempt');
    stop('unreachable');
    set('open');
    const q = held;
    held = [];
    for (const m of q) if ((state as LinkState) === 'open') msgSubs.forEach((f) => f(m)); // a subscriber may close()
  }

  function receive(text: string) {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return;
    }
    const m = parse(raw);
    if (!m || (m.type === 'unknown' && m.id === undefined)) return; // invalid, or a newer message type: skip
    if (m.type === 'incompatible') return mismatch(m.need, false);
    if (m.type === 'hello') {
      if (greeted) return;
      if (m.protocol !== PROTOCOL_VERSION) return mismatch(m.protocol, true);
      greeted = true;
      return maybeOpen();
    }
    if (!greeted) return;
    const app = m as In<R>; // what is left: an app message, or (browser) an unknown op with an id
    if (state === 'open') msgSubs.forEach((f) => f(app));
    else if (held.length < MAX_HELD) held.push(app);
  }

  /** Another protocol major: tell the peer (best effort; it also sees our hello) and stop. */
  function mismatch(theirs: number, tell: boolean) {
    incompatible = theirs;
    if (tell) sender?.send(JSON.stringify({ type: 'incompatible', need: PROTOCOL_VERSION } satisfies Incompatible));
    if (o.role === 'phone') shutdown();
    else lost();
  }

  async function flush(p: RTCPeerConnection) {
    const q = pending;
    pending = [];
    for (const c of q) if (pc === p) await p.addIceCandidate(c).catch(() => {});
  }

  /** Only the candidate rebuilt from validated fields reaches the browser, never the received string. */
  function addRemote(c: RTCIceCandidateInit) {
    const p = pc, f = filterCandidate(c, o.lan);
    if (!p || !f) return;
    if (!p.remoteDescription) {
      if (pending.length < MAX_PENDING) pending.push(f);
      return;
    }
    p.addIceCandidate(f).catch(() => {});
  }

  /** Phone: a fresh connection and offer. */
  async function attempt() {
    timers.retry = undefined;
    if (state === 'closed') return;
    if (o.signal.up && !o.signal.up()) {
      timers.retry = setTimeout(attempt, BACKOFF_MS[Math.min(retries++, BACKOFF_MS.length - 1)]);
      return;
    }
    teardown();
    const e = ++epoch;
    const p = (pc = rtc());
    wire(p, e);
    attach(p.createDataChannel(PROTOCOL, { ordered: true }));
    timers.attempt = setTimeout(lost, ATTEMPT_TIMEOUT_MS);
    try {
      await p.setLocalDescription(await p.createOffer());
      if (pc === p) o.signal.send({ kind: 'offer', epoch: e, sdp: filterSdp(p.localDescription?.sdp ?? '', o.lan) });
    } catch {
      if (pc === p) lost();
    }
  }

  /** Browser: every offer replaces the current connection (the phone reconnected). */
  async function answer(m: { epoch: number; sdp: string }) {
    teardown();
    epoch = m.epoch;
    const p = (pc = rtc());
    wire(p, m.epoch);
    set('connecting');
    timers.attempt = setTimeout(lost, ATTEMPT_TIMEOUT_MS);
    try {
      await p.setRemoteDescription({ type: 'offer', sdp: filterSdp(m.sdp, o.lan) });
      await flush(p);
      await p.setLocalDescription(await p.createAnswer());
      if (pc === p) o.signal.send({ kind: 'answer', epoch: m.epoch, sdp: filterSdp(p.localDescription?.sdp ?? '', o.lan) });
    } catch {
      if (pc === p) lost();
    }
  }

  /** Phone: apply the browser's answer to the current attempt. */
  async function applyAnswer(m: { sdp: string }) {
    const p = pc;
    if (!p || p.remoteDescription) return;
    try {
      await p.setRemoteDescription({ type: 'answer', sdp: filterSdp(m.sdp, o.lan) });
      await flush(p);
    } catch {
      if (pc === p) lost();
    }
  }

  const unsubscribe = o.signal.onMessage((raw) => {
    const m = parseSignal(raw);
    if (!m || state === 'closed') return;
    if (m.kind === 'offer') {
      if (o.role === 'browser') void answer(m);
      return;
    }
    if (m.epoch !== epoch || !pc) return;
    if (m.kind === 'answer') {
      if (o.role === 'phone') void applyAnswer(m);
      return;
    }
    addRemote({ candidate: m.candidate, sdpMid: m.sdpMid, sdpMLineIndex: m.sdpMLineIndex });
  });

  if (o.role === 'phone') {
    watchReachable();
    void attempt();
  }

  return {
    get state() {
      return state;
    },
    get incompatible() {
      return incompatible;
    },
    get lanVerified() {
      return lanVerified;
    },
    send: (m) => state === 'open' && sender !== null && sender.send(JSON.stringify(m), BULK.has(m.type)),
    onMessage(cb) {
      msgSubs.add(cb);
      return () => void msgSubs.delete(cb);
    },
    onState(cb) {
      stateSubs.add(cb);
      return () => void stateSubs.delete(cb);
    },
    close: shutdown,
  };
}
