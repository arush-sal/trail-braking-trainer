import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ATTEMPT_TIMEOUT_MS, BACKOFF_MS, CHECK_WAIT_MS, RECHECK_MS, UNREACHABLE_MS, createLink, type LinkState, type SignalMsg, type SignalTransport, type UnknownOp } from './link';
import { FRAME_MAX_BYTES, HIGH_WATER } from './framing';
import { PROTOCOL, type BrowserMessage, type PhoneMessage } from './protocol';

const bytes = (s: string) => new TextEncoder().encode(s).length;
const cand = (addr: string) => `candidate:1 1 udp 2122260223 ${addr} 50000 typ host generation 0`;
const sdp = (kind: string) => ['v=0', 'o=- 1 2 IN IP4 127.0.0.1', 's=-', 't=0 0', 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', `a=${cand('192.168.1.7')}`, `a=${cand('81.2.69.160')}`, `a=fingerprint:sha-256 ${kind}`, ''].join('\r\n');
const LAN_ONLY = (kind: string) => sdp(kind).replace(`a=${cand('81.2.69.160')}\r\n`, '');

/** RTCDataChannel stand-in. Delivers to its peer in a microtask; `hold` keeps bytes buffered until drain(). */
class FakeDC {
  readyState: RTCDataChannelState = 'connecting';
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  onopen: ((e: Event) => void) | null = null;
  onclose: ((e: Event) => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onbufferedamountlow: ((e: Event) => void) | null = null;
  peer: FakeDC | null = null;
  sent: string[] = [];
  held: string[] = [];
  hold = false;
  rewrite?: (d: string) => string;
  constructor(readonly label: string, readonly init?: RTCDataChannelInit) {}
  send(d: string) {
    if (this.readyState !== 'open') throw new DOMException('not open', 'InvalidStateError');
    if (bytes(d) > 262_144) throw new TypeError('too large');
    this.sent.push(d);
    if (this.hold) {
      this.held.push(d);
      this.bufferedAmount += bytes(d);
    } else this.deliver(d);
  }
  deliver(d: string) {
    const p = this.peer, out = this.rewrite ? this.rewrite(d) : d;
    queueMicrotask(() => p?.readyState === 'open' && p.onmessage?.({ data: out }));
  }
  drain() {
    this.held.splice(0).forEach((d) => this.deliver(d));
    const before = this.bufferedAmount;
    this.bufferedAmount = 0;
    if (before > this.bufferedAmountLowThreshold) this.onbufferedamountlow?.(new Event('bufferedamountlow'));
  }
  open() {
    this.readyState = 'open';
    this.onopen?.(new Event('open'));
  }
  close() {
    if (this.readyState === 'closed') return;
    this.readyState = 'closed';
    queueMicrotask(() => this.onclose?.(new Event('close')));
    queueMicrotask(() => this.peer?.close()); // after messages already in flight, like a real channel
  }
}

class FakePC {
  static all: FakePC[] = [];
  localDescription: RTCSessionDescriptionInit | null = null;
  remoteDescription: RTCSessionDescriptionInit | null = null;
  connectionState: RTCPeerConnectionState = 'new';
  onicecandidate: ((e: { candidate: RTCIceCandidateInit | null }) => void) | null = null;
  ondatachannel: ((e: { channel: FakeDC }) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  channels: FakeDC[] = [];
  added: RTCIceCandidateInit[] = [];
  closed = false;
  stats: Record<string, unknown>[] = [];
  /** getStats waits for this when set (a slow or hanging getStats). */
  statsGate: Promise<void> | null = null;
  sctp = { transport: { iceTransport: { onselectedcandidatepairchange: null as (() => void) | null } } };
  constructor(readonly config?: RTCConfiguration) {
    FakePC.all.push(this);
    this.selectRemote(''); // default: the remote address is hidden (mDNS / prflx), as the phone side sees it
  }
  createDataChannel(label: string, init?: RTCDataChannelInit) {
    const c = new FakeDC(label, init);
    this.channels.push(c);
    return c;
  }
  async createOffer() { return { type: 'offer' as const, sdp: sdp('offer') }; }
  async createAnswer() { return { type: 'answer' as const, sdp: sdp('answer') }; }
  async setLocalDescription(d: RTCSessionDescriptionInit) { this.localDescription = d; }
  async setRemoteDescription(d: RTCSessionDescriptionInit) { this.remoteDescription = d; }
  async addIceCandidate(c: RTCIceCandidateInit) { this.added.push(c); }
  async getStats() {
    if (this.statsGate) await this.statsGate;
    return new Map(this.stats.map((s) => [s.id as string, s]));
  }
  /** The browser picked another pair (RTCIceTransport selectedcandidatepairchange). */
  pairChanged(address: string) {
    this.selectRemote(address);
    this.sctp.transport.iceTransport.onselectedcandidatepairchange?.();
  }
  close() {
    this.closed = true;
    this.connectionState = 'closed';
    this.channels.forEach((c) => c.close());
  }
  fail() {
    this.connectionState = 'failed';
    this.onconnectionstatechange?.();
  }
  ice(addr: string) {
    this.onicecandidate?.({ candidate: { candidate: cand(addr), sdpMid: '0', sdpMLineIndex: 0 } });
  }
  /** Selected pair whose remote candidate has this address ('' = hidden, as for mDNS/prflx). */
  selectRemote(address: string) {
    this.stats = [{ id: 'T', type: 'transport', selectedCandidatePairId: 'CP' }, { id: 'CP', type: 'candidate-pair', remoteCandidateId: 'RC' }, { id: 'RC', type: 'remote-candidate', address }];
  }
}

/** Both ends of the relay. Delivery is async (microtask), like a socket. */
function relay() {
  const handlers = { phone: [] as ((m: unknown) => void)[], browser: [] as ((m: unknown) => void)[] };
  const log: { from: 'phone' | 'browser'; m: SignalMsg }[] = [];
  const state = { up: true };
  const deliver = (to: 'phone' | 'browser', m: unknown) => queueMicrotask(() => handlers[to].forEach((f) => f(structuredClone(m))));
  const end = (from: 'phone' | 'browser'): SignalTransport => ({
    send: (m) => {
      log.push({ from, m });
      deliver(from === 'phone' ? 'browser' : 'phone', m);
    },
    onMessage: (cb) => {
      handlers[from].push(cb);
      return () => void handlers[from].splice(handlers[from].indexOf(cb), 1);
    },
    up: () => state.up,
  });
  return { phone: end('phone'), browser: end('browser'), log, state, deliver };
}

const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const pcs = () => FakePC.all;

type Rewrite = (d: string) => string;
/** Wire the latest phone and browser connections together and open the channel (ICE + DTLS done). */
async function connect(o: { phone?: Rewrite; browser?: Rewrite } = {}) {
  const phonePc = pcs().findLast((p) => p.localDescription?.type === 'offer')!;
  const browserPc = pcs().findLast((p) => p.localDescription?.type === 'answer')!;
  const pdc = phonePc.channels[0]!;
  const bdc = new FakeDC(pdc.label, pdc.init);
  pdc.peer = bdc;
  bdc.peer = pdc;
  pdc.rewrite = o.phone;
  bdc.rewrite = o.browser;
  browserPc.channels.push(bdc);
  phonePc.connectionState = browserPc.connectionState = 'connected';
  browserPc.ondatachannel?.({ channel: bdc });
  pdc.open();
  bdc.open();
  await tick();
  return { pdc, bdc };
}
const v = (n: number): Rewrite => (d) => d.replace('"protocol":1', `"protocol":${n}`);

const states = (link: { onState(cb: (s: LinkState) => void): () => void }) => {
  const seen: LinkState[] = [];
  link.onState((s) => seen.push(s));
  return seen;
};

const command: PhoneMessage = { type: 'command', id: 'c1', cmd: 'start' };
const snapshot: BrowserMessage = { type: 'snapshot', state: 'IDLE', round: 0, rounds: 0, roundsDone: 0, label: '', allowed: { start: true, pause: false, resume: false, complete: false, skip: false, stop: false, retry: false } };

async function pair() {
  const r = relay();
  const browser = createLink({ role: 'browser', appVersion: 'v0.1.2', signal: r.browser });
  const phone = createLink({ role: 'phone', appVersion: '0.1.0', signal: r.phone });
  await tick();
  const fromPhone: (PhoneMessage | UnknownOp)[] = [], fromBrowser: BrowserMessage[] = [];
  browser.onMessage((m) => fromPhone.push(m));
  phone.onMessage((m) => fromBrowser.push(m));
  return { r, browser, phone, fromPhone, fromBrowser, phonePc: pcs()[0]!, browserPc: pcs()[1]! };
}

beforeEach(() => {
  FakePC.all = [];
  vi.useFakeTimers();
  vi.stubGlobal('RTCPeerConnection', FakePC);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('offer/answer', () => {
  it('phone offers a tbt.companion.v1 ordered channel, browser answers; both open after hello', async () => {
    const { r, browser, phone, phonePc, browserPc, fromPhone, fromBrowser } = await pair();
    expect(phonePc.config).toEqual({ iceServers: [] });
    expect(browserPc.config).toEqual({ iceServers: [] });
    expect(phonePc.channels[0]!.label).toBe(PROTOCOL);
    expect(phonePc.channels[0]!.init).toEqual({ ordered: true });
    expect(r.log.map((l) => `${l.from}:${l.m.kind}`)).toEqual(['phone:offer', 'browser:answer']);
    expect(phonePc.remoteDescription).toEqual({ type: 'answer', sdp: LAN_ONLY('answer') });
    expect(browser.state).toBe('connecting');
    expect(phone.state).toBe('connecting');

    const { pdc, bdc } = await connect();
    expect(JSON.parse(pdc.sent[0]!)).toEqual({ type: 'hello', protocol: 1, side: 'phone', appVersion: '0.1.0' });
    expect(JSON.parse(bdc.sent[0]!)).toEqual({ type: 'hello', protocol: 1, side: 'browser', appVersion: 'v0.1.2' });
    expect(browser.state).toBe('open');
    expect(phone.state).toBe('open');

    expect(phone.send(command)).toBe(true);
    expect(browser.send(snapshot)).toBe(true);
    await tick();
    expect(fromPhone).toEqual([command]);
    expect(fromBrowser).toEqual([snapshot]);
  });

  it('starts the browser idle until an offer arrives', () => {
    const r = relay();
    const browser = createLink({ role: 'browser', appVersion: 'v1', signal: r.browser });
    expect(browser.state).toBe('idle');
    expect(pcs()).toEqual([]);
    expect(browser.send(snapshot)).toBe(false);
  });

  it('uses an injected RTCPeerConnection factory', async () => {
    const r = relay();
    const made: FakePC[] = [];
    createLink({ role: 'phone', appVersion: '1', signal: r.phone, rtc: () => { const p = new FakePC(); made.push(p); return p as unknown as RTCPeerConnection; } });
    await tick();
    expect(made).toHaveLength(1);
    expect(made[0]!.config).toBeUndefined();
  });
});

describe('LAN enforcement', () => {
  it('filters remote candidates in SDP and trickled, both directions', async () => {
    const { r, phonePc, browserPc } = await pair();
    expect(browserPc.remoteDescription).toEqual({ type: 'offer', sdp: LAN_ONLY('offer') });
    expect(r.log[0]!.m).toMatchObject({ kind: 'offer', sdp: LAN_ONLY('offer') }); // local SDP filtered before sending too
    r.deliver('browser', { kind: 'candidate', epoch: 1, candidate: cand('203.0.113.9'), sdpMid: '0', sdpMLineIndex: 0 });
    r.deliver('browser', { kind: 'candidate', epoch: 1, candidate: cand('100.101.102.103'), sdpMid: '0', sdpMLineIndex: 0 });
    r.deliver('browser', { kind: 'candidate', epoch: 1, candidate: cand('abc.local'), sdpMid: '0', sdpMLineIndex: 0 });
    r.deliver('phone', { kind: 'candidate', epoch: 1, candidate: cand('2001:db8::1'), sdpMid: '0', sdpMLineIndex: 0 });
    r.deliver('phone', { kind: 'candidate', epoch: 1, candidate: cand('fe80::2'), sdpMid: '0', sdpMLineIndex: 0 });
    await tick();
    expect(browserPc.added.map((c) => c.candidate)).toEqual([cand('abc.local')]);
    expect(phonePc.added.map((c) => c.candidate)).toEqual([cand('fe80::2')]);
  });

  it('passes only the candidate rebuilt from validated fields to addIceCandidate, never the original', async () => {
    const { r, browserPc } = await pair();
    r.deliver('browser', { kind: 'candidate', epoch: 1, candidate: 'candidate:1 1 UDP 0212226022 10.0.0.3 50000 typ host', sdpMid: '0', sdpMLineIndex: 0 });
    r.deliver('browser', { kind: 'candidate', epoch: 1, candidate: 'candidate:2 1 udp 1 10.0.0.4  50000 typ host', sdpMid: '0', sdpMLineIndex: 0 });
    await tick();
    expect(browserPc.added).toEqual([{ candidate: 'candidate:1 1 udp 212226022 10.0.0.3 50000 typ host', sdpMid: '0', sdpMLineIndex: 0 }]);
  });

  it('never signals a local candidate that fails the filter', async () => {
    const { r, phonePc, browserPc } = await pair();
    phonePc.ice('8.8.8.8');
    phonePc.ice('192.168.1.7');
    browserPc.ice('100.64.0.5');
    browserPc.ice('x.local');
    browserPc.onicecandidate?.({ candidate: null });
    const sent = r.log.filter((l) => l.m.kind === 'candidate').map((l) => `${l.from}:${(l.m as { candidate: string }).candidate}`);
    expect(sent).toEqual([`phone:${cand('192.168.1.7')}`, `browser:${cand('x.local')}`]);
  });

  it('queues remote candidates that arrive before the remote description', async () => {
    const r = relay();
    createLink({ role: 'phone', appVersion: '1', signal: r.phone }); // no browser: no answer yet
    await tick();
    r.deliver('phone', { kind: 'candidate', epoch: 1, candidate: cand('10.0.0.3'), sdpMid: '0', sdpMLineIndex: 0 });
    await tick();
    expect(pcs()[0]!.added).toEqual([]);
    r.deliver('phone', { kind: 'answer', epoch: 1, sdp: sdp('answer') });
    await tick();
    expect(pcs()[0]!.added.map((c) => c.candidate)).toEqual([cand('10.0.0.3')]);
  });

  it('closes on a visible non-LAN selected pair before ever opening or dispatching', async () => {
    const { browser, phone, browserPc, fromPhone } = await pair();
    const seen = states(browser);
    browserPc.selectRemote('81.2.69.160');
    await connect();
    phone.send(command);
    await tick();
    expect(browserPc.closed).toBe(true);
    expect(seen).toEqual(['idle']);
    expect(fromPhone).toEqual([]);
    expect(phone.state).toBe('connecting'); // the phone sees its channel close and reconnects
  });

  it('holds open and all app-message dispatch until the first selected-pair check resolves', async () => {
    const { browser, phone, browserPc, fromPhone } = await pair();
    let release = () => {};
    browserPc.statsGate = new Promise((r) => (release = r));
    browserPc.selectRemote('192.168.240.112');
    await connect();
    expect(phone.state).toBe('open'); // hidden address on the phone side: not blocked
    expect(phone.lanVerified).toBe(false);
    expect(phone.send(command)).toBe(true);
    await tick(CHECK_WAIT_MS / 2);
    expect(browser.state).toBe('connecting');
    expect(browser.send(snapshot)).toBe(false);
    expect(fromPhone).toEqual([]);
    release();
    await tick();
    expect(browser.state).toBe('open');
    expect(browser.lanVerified).toBe(true);
    expect(fromPhone).toEqual([command]); // held, then delivered in order
  });

  it('proceeds unverified when no pair is selected within 2 s', async () => {
    const { browser, browserPc } = await pair();
    browserPc.stats = [];
    await connect();
    await tick(CHECK_WAIT_MS - 1);
    expect(browser.state).toBe('connecting');
    await tick(1);
    expect(browser.state).toBe('open');
    expect(browser.lanVerified).toBe(false);
  });

  it('proceeds unverified when getStats hangs past 2 s', async () => {
    const { browser, browserPc } = await pair();
    browserPc.statsGate = new Promise(() => {});
    await connect();
    await tick(CHECK_WAIT_MS);
    expect(browser.state).toBe('open');
    expect(browser.lanVerified).toBe(false);
  });

  it('closes when getStats reports a public address only after the deadline', async () => {
    const { browser, browserPc } = await pair();
    let release = () => {};
    browserPc.statsGate = new Promise((r) => (release = r));
    browserPc.selectRemote('81.2.69.160');
    await connect();
    await tick(CHECK_WAIT_MS);
    expect(browser.state).toBe('open'); // opened unverified at the deadline
    release();
    await tick();
    expect(browserPc.closed).toBe(true);
    expect(browser.state).toBe('idle');
  });

  it('keeps polling after the deadline and closes on a non-LAN pair selected late', async () => {
    const { browser, browserPc } = await pair();
    browserPc.stats = [];
    await connect();
    await tick(CHECK_WAIT_MS);
    expect(browser.state).toBe('open');
    browserPc.selectRemote('81.2.69.160');
    await tick(250);
    expect(browser.state).toBe('idle');
  });

  it('flips lanVerified to true when a LAN verdict arrives after the deadline', async () => {
    const { browser, browserPc } = await pair();
    let release = () => {};
    browserPc.statsGate = new Promise((r) => (release = r));
    browserPc.selectRemote('192.168.1.40');
    await connect();
    await tick(CHECK_WAIT_MS);
    expect(browser.lanVerified).toBe(false);
    release();
    await tick();
    expect(browser.state).toBe('open');
    expect(browser.lanVerified).toBe(true);
  });

  it('stays open with lanVerified false while the address stays hidden', async () => {
    const { browser } = await pair();
    await connect();
    await tick(3 * RECHECK_MS);
    expect(browser.state).toBe('open');
    expect(browser.lanVerified).toBe(false);
  });

  it('opens with lanVerified false when the remote address is hidden, true when it is LAN', async () => {
    const { browser, phone, browserPc } = await pair();
    browserPc.selectRemote('192.168.240.112');
    await connect();
    expect(browser.state).toBe('open');
    expect(browser.lanVerified).toBe(true);
    expect(phone.state).toBe('open');
    expect(phone.lanVerified).toBe(false);
  });

  it('closes when a later selected-pair change is not LAN', async () => {
    const { browser, browserPc } = await pair();
    browserPc.selectRemote('192.168.240.112');
    await connect();
    browserPc.pairChanged('203.0.113.50');
    await tick();
    expect(browserPc.closed).toBe(true);
    expect(browser.state).toBe('idle');
    expect(browser.lanVerified).toBe(false);
  });

  it('re-checks the selected pair every 30 s while open', async () => {
    const { browser, browserPc } = await pair();
    browserPc.selectRemote('192.168.240.112');
    await connect();
    browserPc.selectRemote('2001:db8::7'); // changed without an event (no RTCIceTransport support)
    await tick(RECHECK_MS - 1);
    expect(browser.state).toBe('open');
    await tick(1);
    expect(browser.state).toBe('idle');
  });

  it('ignores malformed and stale signaling', async () => {
    const { r, browserPc, phonePc } = await pair();
    for (const m of [null, 'x', { kind: 'offer' }, { kind: 'candidate', epoch: 1, candidate: 5 }, { kind: 'answer', epoch: 1, sdp: 'x'.repeat(70_000) }, { kind: 'candidate', epoch: 1, candidate: cand('10.0.0.1'), sdpMid: '0', sdpMLineIndex: 0, extra: 1 }]) {
      r.deliver('browser', m);
      r.deliver('phone', m);
    }
    r.deliver('phone', { kind: 'candidate', epoch: 9, candidate: cand('10.0.0.2'), sdpMid: '0', sdpMLineIndex: 0 });
    await tick();
    expect(browserPc.added).toEqual([]);
    expect(phonePc.added).toEqual([]);
    expect(pcs()).toHaveLength(2);
  });
});

describe('handshake', () => {
  it('drops app messages that arrive before the peer hello', async () => {
    const { browser, phone, fromPhone } = await pair();
    await connect({ phone: (d) => (d.includes('"hello"') ? JSON.stringify(command) : d) }); // the phone hello never arrives
    expect(phone.state).toBe('open');
    expect(phone.send(command)).toBe(true);
    await tick();
    expect(browser.state).toBe('connecting');
    expect(fromPhone).toEqual([]);
  });

  it('drops invalid messages after the handshake and stays open', async () => {
    const { browser, fromPhone } = await pair();
    const { bdc } = await connect();
    for (const junk of ['{"type":"command","id":"c1","cmd":7}', '{not json', '{"type":"op","kind":"allowNetworkVoices"}', '{"type":"futureThing","id":"x"}', '{"type":"hello","protocol":1,"side":"phone","appVersion":"2"}', 42]) bdc.onmessage?.({ data: junk });
    await tick();
    expect(fromPhone).toEqual([]);
    expect(browser.state).toBe('open');
  });

  it('delivers an unknown op that has an id to the browser, so the host can answer it', async () => {
    const { browser, fromPhone } = await pair();
    const { bdc } = await connect();
    bdc.onmessage?.({ data: '{"type":"op","id":"x","kind":"allowNetworkVoices","on":true}' });
    await tick();
    expect(fromPhone).toEqual([{ type: 'unknown', id: 'x' }]);
    expect(browser.state).toBe('open');
  });

  it('browser answers another major with incompatible and waits for the next offer', async () => {
    const { browser, phone, browserPc } = await pair();
    const { bdc } = await connect({ phone: v(2) });
    await tick();
    expect(JSON.parse(bdc.sent[1]!)).toEqual({ type: 'incompatible', need: 1 });
    expect(browserPc.closed).toBe(true);
    expect(browser.state).toBe('idle');
    expect(browser.incompatible).toBe(2);
    expect(phone.state).toBe('closed'); // it got incompatible{need: 1}: terminal, no retry
    expect(phone.incompatible).toBe(1);
  });

  it('phone answers another major with incompatible and closes for good', async () => {
    const { phone } = await pair();
    const seen = states(phone);
    const { pdc } = await connect({ browser: v(3) });
    expect(JSON.parse(pdc.sent[1]!)).toEqual({ type: 'incompatible', need: 1 });
    expect(phone.state).toBe('closed');
    expect(phone.incompatible).toBe(3);
    expect(seen).toEqual(['closed']);
    await tick(60_000);
    expect(pcs()).toHaveLength(2); // no reconnect
  });
});

describe('framing over the link', () => {
  const big = (): Extract<BrowserMessage, { type: 'roundTraces' }> => ({
    type: 'roundTraces', id: 's1', index: 0,
    display: Object.fromEntries((['brake', 'steering', 'throttle'] as const).map((a) => [a, { t: Array.from({ length: 1000 }, (_, i) => i * 16.68), actual: Array.from({ length: 1000 }, (_, i) => (i * 0.618033988749) % 1), valid: Array<boolean>(1000).fill(true) }])),
  });

  it('chunks a large message into frames of at most 16 KB and delivers it whole', async () => {
    const { browser, fromBrowser } = await pair();
    const { bdc } = await connect();
    const m = big();
    expect(bytes(JSON.stringify(m))).toBeGreaterThan(4 * FRAME_MAX_BYTES);
    expect(browser.send(m)).toBe(true);
    await tick();
    expect(bdc.sent.length).toBeGreaterThan(4);
    for (const f of bdc.sent) expect(bytes(f)).toBeLessThanOrEqual(FRAME_MAX_BYTES);
    expect(fromBrowser).toEqual([m]);
  });

  it('honours backpressure on the data channel', async () => {
    const { browser, fromBrowser } = await pair();
    const { bdc } = await connect();
    bdc.hold = true;
    const msgs = Array.from({ length: 20 }, (_, k) => ({ ...big(), index: k }));
    for (const m of msgs) expect(browser.send(m)).toBe(true);
    const first = bdc.sent.length;
    expect(bdc.bufferedAmount).toBeGreaterThan(HIGH_WATER);
    expect(bdc.bufferedAmount).toBeLessThanOrEqual(HIGH_WATER + FRAME_MAX_BYTES);
    while (bdc.held.length > 0) {
      bdc.drain();
      await tick();
    }
    expect(bdc.sent.length).toBeGreaterThan(first);
    expect(fromBrowser).toEqual(msgs);
  });

  it('a control message overtakes traces that are still queued', async () => {
    const { browser, fromBrowser } = await pair();
    const { bdc } = await connect();
    bdc.hold = true;
    const msgs = Array.from({ length: 20 }, (_, k) => ({ ...big(), index: k }));
    for (const m of msgs) browser.send(m);
    const answer = { type: 'result', id: 'c1', ok: true } as const;
    browser.send(answer);
    while (bdc.held.length > 0) {
      bdc.drain();
      await tick();
    }
    expect(fromBrowser.indexOf(fromBrowser.find((m) => m.type === 'result')!)).toBeLessThan(msgs.length);
    expect(fromBrowser.filter((m) => m.type === 'roundTraces')).toEqual(msgs);
  });

  it('refuses a message over 8 MB', async () => {
    const { browser } = await pair();
    await connect();
    expect(browser.send({ type: 'result', id: 'x', ok: false, reason: 'x'.repeat(9 * 1024 * 1024) })).toBe(false);
  });
});

describe('phone reconnect', () => {
  it('treats a closed data channel (e.g. after an oversized message on WebView) as a reconnect', async () => {
    const { phonePc, phone, browser } = await pair();
    const { pdc } = await connect();
    const seen = states(phone);
    pdc.close();
    await tick();
    expect(seen).toEqual(['connecting']);
    expect(phonePc.closed).toBe(true);
    expect(browser.state).toBe('idle');
    await tick(BACKOFF_MS[0]! - 1);
    expect(pcs()).toHaveLength(2);
    await tick(1);
    expect(pcs()).toHaveLength(4); // new phone attempt, answered by the browser
    await connect();
    expect(phone.state).toBe('open');
    expect(browser.state).toBe('open');
  });

  it('backs off 1 s, 2 s, 5 s, then every 10 s, and reports failed (unreachable) after 15 s', async () => {
    const r = relay();
    r.state.up = true;
    const phone = createLink({ role: 'phone', appVersion: '1', signal: r.phone }); // nobody answers
    const seen = states(phone);
    const at: number[] = [];
    let t = 0;
    const failAll = () => pcs().forEach((p) => !p.closed && p.fail());
    await tick();
    at.push(pcs().length);
    for (const step of [1000, 2000, 5000, 10_000, 10_000]) {
      failAll();
      await tick(step - 1);
      expect(pcs()).toHaveLength(at.length);
      await tick(1);
      t += step;
      at.push(pcs().length);
    }
    expect(at).toEqual([1, 2, 3, 4, 5, 6]);
    expect(t).toBe(28_000);
    expect(seen).toEqual(['failed']); // once, at 15 s; retries continue silently
    expect(phone.state).toBe('failed');
  });

  it('reports failed exactly at 15 s without an open channel, then recovers to open', async () => {
    const r = relay();
    const phone = createLink({ role: 'phone', appVersion: '1', signal: r.phone });
    await tick(UNREACHABLE_MS - 1);
    expect(phone.state).toBe('connecting');
    await tick(1);
    expect(phone.state).toBe('failed');
    createLink({ role: 'browser', appVersion: 'v1', signal: r.browser }); // the PC comes back
    await tick(30_000);
    await connect();
    expect(phone.state).toBe('open');
  });

  it('gives up an attempt that does not open within the attempt timeout', async () => {
    const r = relay();
    createLink({ role: 'phone', appVersion: '1', signal: r.phone });
    await tick(ATTEMPT_TIMEOUT_MS - 1);
    expect(pcs()[0]!.closed).toBe(false);
    await tick(1);
    expect(pcs()[0]!.closed).toBe(true);
    await tick(BACKOFF_MS[0]!);
    expect(pcs()).toHaveLength(2);
  });

  it('only attempts while the signaling transport is up', async () => {
    const r = relay();
    r.state.up = false;
    createLink({ role: 'phone', appVersion: '1', signal: r.phone });
    await tick(20_000);
    expect(pcs()).toHaveLength(0);
    r.state.up = true;
    await tick(10_000);
    expect(pcs()).toHaveLength(1);
  });

  it('a new offer replaces the browser connection; stale candidates are ignored', async () => {
    const { r, browserPc, browser } = await pair();
    await connect();
    r.deliver('browser', { kind: 'offer', epoch: 7, sdp: sdp('offer') }); // the phone reconnected
    await tick();
    expect(browserPc.closed).toBe(true);
    const next = pcs()[2]!;
    expect(r.log.at(-1)!.m).toMatchObject({ kind: 'answer', epoch: 7 });
    r.deliver('browser', { kind: 'candidate', epoch: 1, candidate: cand('10.0.0.8'), sdpMid: '0', sdpMLineIndex: 0 });
    r.deliver('browser', { kind: 'candidate', epoch: 7, candidate: cand('10.0.0.9'), sdpMid: '0', sdpMLineIndex: 0 });
    await tick();
    expect(next.added.map((c) => c.candidate)).toEqual([cand('10.0.0.9')]);
    expect(browser.state).toBe('connecting');
  });
});

describe('close()', () => {
  it('closes everything, stops retrying and ignores later signaling', async () => {
    const { r, phonePc, phone, browser } = await pair();
    await connect();
    const seen = states(phone);
    phone.close();
    await tick();
    expect(seen).toEqual(['closed']);
    expect(phonePc.closed).toBe(true);
    expect(phone.send(command)).toBe(false);
    expect(browser.state).toBe('idle');
    browser.close();
    expect(browser.state).toBe('closed');
    r.deliver('browser', { kind: 'offer', epoch: 5, sdp: sdp('offer') });
    await tick(60_000);
    expect(pcs()).toHaveLength(2);
    phone.close(); // idempotent
    expect(seen).toEqual(['closed']);
  });
});
