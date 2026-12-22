// Relay Worker + Durable Object in real workerd (Miniflare), driven over real WebSockets
// (R-045, ADR 0021). test/worker.ts plays the main Worker's authenticated forwarder.
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';

const PROTOCOL = 'tbt.companion.v1';
const SCRIPT = 'trail-braking-trainer-relay';
const js = (path: string) => stripTypeScriptTypes(readFileSync(new URL(path, import.meta.url), 'utf8'));

let mf: Miniflare;
let base: URL;

beforeAll(async () => {
  mf = new Miniflare(
    convertV4MiniflareOptions({
      name: SCRIPT,
      compatibilityDate: '2026-11-01',
      modules: [
        { type: 'ESModule', path: 'test/worker.ts', contents: js('./worker.ts') },
        { type: 'ESModule', path: 'src/index.ts', contents: js('../src/index.ts') },
      ],
      durableObjects: { RELAY: { className: 'Relay', useSQLite: true } },
    }),
  );
  base = await mf.ready;
});

afterAll(() => mf?.dispose());

type Msg = Record<string, unknown>;
interface Peer {
  ws: WebSocket;
  next(): Promise<Msg>;
  send(m: Msg | string | Buffer): void;
  closed: Promise<{ code: number; reason: string }>;
}

const user = () => `u-${crypto.randomUUID()}`;

function open(u: string, headers: Record<string, string>, protocols: string[] = [PROTOCOL]): Promise<Peer> {
  const url = new URL(`/u/${u}/api/relay`, base);
  url.protocol = 'ws:';
  // Local workerd keeps the TCP open after a DO-initiated close from a fetch event (replace,
  // revoke) although the close frame and webSocketClose are immediate; stop waiting for it.
  // (closeTimeout is a ws 8.23 option that @types/ws 8.18 does not declare yet.)
  const options = { headers, closeTimeout: 250 };
  const ws = new WebSocket(url, protocols, options);
  const queue: Msg[] = [];
  const waiters: ((m: Msg) => void)[] = [];
  ws.on('message', (data) => {
    const text = String(data);
    const m = (text === 'pong' ? { type: 'pong' } : JSON.parse(text)) as Msg;
    const w = waiters.shift();
    if (w) w(m);
    else queue.push(m);
  });
  const closed = new Promise<{ code: number; reason: string }>((resolve) =>
    ws.on('close', (code, reason) => resolve({ code, reason: String(reason) })),
  );
  return new Promise((resolve, reject) => {
    ws.once('unexpected-response', (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
    ws.once('error', reject);
    ws.once('open', () =>
      resolve({
        ws,
        closed,
        next: () => (queue.length ? Promise.resolve(queue.shift()!) : new Promise((r) => waiters.push(r))),
        send: (m) => ws.send(typeof m === 'string' || Buffer.isBuffer(m) ? m : JSON.stringify(m)),
      }),
    );
  });
}

const ids = (u: string) => ({ 'X-Tbt-User': u });
const browserHeaders = (u: string, browserId: string, session = `s-${browserId}`) => ({
  ...ids(u),
  'X-Tbt-Role': 'browser',
  'X-Tbt-Browser': browserId,
  'X-Tbt-Session': session,
});
const phoneHeaders = (u: string, deviceId: string, browserId: string) => ({
  ...ids(u),
  'X-Tbt-Role': 'phone',
  'X-Tbt-Browser': browserId,
  'X-Tbt-Device': deviceId,
});
const browser = (u: string, browserId: string, session?: string) => open(u, browserHeaders(u, browserId, session));
const phone = (u: string, deviceId: string, browserId: string) => open(u, phoneHeaders(u, deviceId, browserId));

/** A browser and its phone, with the connect-time presence already consumed. */
async function pair(u: string, browserId: string, deviceId: string): Promise<[Peer, Peer]> {
  const b = await browser(u, browserId);
  const p = await phone(u, deviceId, browserId);
  expect(await p.next()).toEqual({ type: 'browser', state: 'online' });
  expect(await b.next()).toEqual({ type: 'peer', deviceId, state: 'online' });
  return [b, p];
}

const revoke = (u: string, body: unknown) =>
  mf.dispatchFetch(new URL(`/u/${u}/internal/revoke`, base), {
    method: 'POST',
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
const skew = (u: string, ms: number) => mf.dispatchFetch(new URL(`/u/${u}/__skew?ms=${ms}`, base));

const offer = { type: 'offer', sdp: 'v=0\r\n' };
const answer = { type: 'answer', sdp: 'v=0\r\n' };
const cand = { candidate: 'candidate:1 1 udp 1 192.168.1.2 5000 typ host', sdpMid: '0', sdpMLineIndex: 0 };

describe('default fetch', () => {
  it('has no public surface', async () => {
    for (const [path, method] of [
      ['/', 'GET'],
      ['/api/relay', 'GET'],
      ['/internal/revoke', 'POST'],
    ]) {
      const res = await mf.dispatchFetch(new URL(path, base), { method });
      expect(res.status, path).toBe(404);
      await res.arrayBuffer();
    }
  });
});

describe('upgrade', () => {
  it('accepts a browser and a phone with 101 and only tbt.companion.v1', async () => {
    const u = user();
    const b = await browser(u, 'b1');
    const p = await open(u, phoneHeaders(u, 'd1', 'b1'), [PROTOCOL, 'other']);
    expect(b.ws.protocol).toBe(PROTOCOL);
    expect(p.ws.protocol).toBe(PROTOCOL);
  });

  it('refuses a request that is not a WebSocket upgrade', async () => {
    const u = user();
    const res = await mf.dispatchFetch(new URL(`/u/${u}/api/relay`, base), { headers: browserHeaders(u, 'b1') });
    expect(res.status).toBe(400);
    await res.arrayBuffer();
  });

  const u = 'u-headers';
  const without = (h: Record<string, string>, name: string) => Object.fromEntries(Object.entries(h).filter(([k]) => k !== name));
  const noSession = without(browserHeaders(u, 'b1'), 'X-Tbt-Session');
  const noDevice = without(phoneHeaders(u, 'd1', 'b1'), 'X-Tbt-Device');
  const noBrowser = without(browserHeaders(u, 'b1'), 'X-Tbt-Browser');
  const noUser = without(browserHeaders(u, 'b1'), 'X-Tbt-User');
  it.each([
    ['unknown role', { ...browserHeaders(u, 'b1'), 'X-Tbt-Role': 'admin' }],
    ['no role', { ...ids(u), 'X-Tbt-Browser': 'b1', 'X-Tbt-Session': 's1' }],
    ['no user', noUser],
    ['no browser', noBrowser],
    ['browser without session', noSession],
    ['browser with only a device', { ...noSession, 'X-Tbt-Device': 'd1' }],
    ['phone without device', noDevice],
    ['phone with only a session', { ...noDevice, 'X-Tbt-Session': 's1' }],
    ['malformed id', browserHeaders(u, 'b 1')],
    ['oversized id', browserHeaders(u, 'b'.repeat(129))],
  ])('400s %s', async (_name, headers) => {
    await expect(open(u, headers)).rejects.toThrow('HTTP 400');
  });

  it('400s without the tbt.companion.v1 subprotocol', async () => {
    await expect(open(u, browserHeaders(u, 'b1'), ['other'])).rejects.toThrow('HTTP 400');
  });
});

describe('presence', () => {
  it('tells each side when the other comes and goes', async () => {
    const u = user();
    const p = await phone(u, 'd1', 'b1');
    expect(await p.next()).toEqual({ type: 'browser', state: 'offline' });

    const b = await browser(u, 'b1');
    expect(await b.next()).toEqual({ type: 'peer', deviceId: 'd1', state: 'online' });
    expect(await p.next()).toEqual({ type: 'browser', state: 'online' });

    const p2 = await phone(u, 'd2', 'b1');
    expect(await p2.next()).toEqual({ type: 'browser', state: 'online' });
    expect(await b.next()).toEqual({ type: 'peer', deviceId: 'd2', state: 'online' });

    p.ws.close();
    expect(await b.next()).toEqual({ type: 'peer', deviceId: 'd1', state: 'offline' });

    b.ws.close();
    expect(await p2.next()).toEqual({ type: 'browser', state: 'offline' });

    const b2 = await browser(u, 'b1');
    expect(await b2.next()).toEqual({ type: 'peer', deviceId: 'd2', state: 'online' });
    expect(await p2.next()).toEqual({ type: 'browser', state: 'online' });
  });

  it("does not report another browser's phones", async () => {
    const u = user();
    await phone(u, 'dB', 'bB');
    const a = await browser(u, 'bA');
    const pA = await phone(u, 'dA', 'bA');
    expect(await pA.next()).toEqual({ type: 'browser', state: 'online' });
    expect(await a.next()).toEqual({ type: 'peer', deviceId: 'dA', state: 'online' });
  });
});

describe('routing', () => {
  it('stamps the phone deviceId and delivers only to its own browser', async () => {
    const u = user();
    const [a, pA] = await pair(u, 'bA', 'dA');
    const [b, pB] = await pair(u, 'bB', 'dB');

    pA.send({ type: 'signal', epoch: 1, sdp: offer });
    expect(await a.next()).toEqual({ type: 'signal', epoch: 1, from: 'dA', sdp: offer });

    pB.send({ type: 'signal', epoch: 1, candidate: cand });
    expect(await b.next()).toEqual({ type: 'signal', epoch: 1, from: 'dB', candidate: cand });

    a.send({ type: 'signal', epoch: 1, to: 'dA', sdp: answer });
    expect(await pA.next()).toEqual({ type: 'signal', epoch: 1, sdp: answer });
  });

  it("drops a browser's signal to another browser's device", async () => {
    const u = user();
    const [a, pA] = await pair(u, 'bA', 'dA');
    const [b, pB] = await pair(u, 'bB', 'dB');

    b.send({ type: 'signal', epoch: 1, to: 'dA', sdp: answer });
    b.send({ type: 'signal', epoch: 1, to: 'dGone', candidate: { candidate: '' } });
    b.send({ type: 'signal', epoch: 1, to: 'dB', candidate: cand });
    // pB receiving proves the relay processed b's earlier messages (one socket, in order).
    expect(await pB.next()).toEqual({ type: 'signal', epoch: 1, candidate: cand });

    a.send({ type: 'signal', epoch: 1, to: 'dA', candidate: cand });
    expect(await pA.next()).toEqual({ type: 'signal', epoch: 1, candidate: cand });
    expect(b.ws.readyState).toBe(WebSocket.OPEN);
  });

  it('tells a phone its browser is offline instead of relaying', async () => {
    const u = user();
    const p = await phone(u, 'd1', 'b1');
    expect(await p.next()).toEqual({ type: 'browser', state: 'offline' });
    p.send({ type: 'signal', epoch: 1, sdp: offer });
    expect(await p.next()).toEqual({ type: 'browser', state: 'offline' });
  });

  it('accepts a candidate with null and omitted optional fields', async () => {
    const u = user();
    const [b, p] = await pair(u, 'b1', 'd1');
    const full = { candidate: 'c', sdpMid: null, sdpMLineIndex: null, usernameFragment: 'uf' };
    p.send({ type: 'signal', epoch: 1, candidate: full });
    expect(await b.next()).toEqual({ type: 'signal', epoch: 1, from: 'd1', candidate: full });
    b.send({ type: 'signal', epoch: 1, to: 'd1', candidate: { candidate: '' } });
    expect(await p.next()).toEqual({ type: 'signal', epoch: 1, candidate: { candidate: '' } });
  });
});

describe('one socket per browser and per device', () => {
  it('closes the older browser socket with 4001 replaced', async () => {
    const u = user();
    const [b1, p] = await pair(u, 'b1', 'd1');
    const b2 = await browser(u, 'b1', 's-other-tab');
    expect(await b1.closed).toEqual({ code: 4001, reason: 'replaced' });
    expect(await b2.next()).toEqual({ type: 'peer', deviceId: 'd1', state: 'online' });
    expect(await p.next()).toEqual({ type: 'browser', state: 'online' });
    p.send({ type: 'signal', epoch: 1, sdp: offer });
    expect(await b2.next()).toEqual({ type: 'signal', epoch: 1, from: 'd1', sdp: offer });
  });

  it('closes the older phone socket with 4001 replaced and does not report it offline', async () => {
    const u = user();
    const [b, p1] = await pair(u, 'b1', 'd1');
    const p2 = await phone(u, 'd1', 'b1');
    expect(await p1.closed).toEqual({ code: 4001, reason: 'replaced' });
    expect(await p2.next()).toEqual({ type: 'browser', state: 'online' });
    expect(await b.next()).toEqual({ type: 'peer', deviceId: 'd1', state: 'online' });
    p2.send({ type: 'signal', epoch: 1, sdp: offer });
    expect(await b.next()).toEqual({ type: 'signal', epoch: 1, from: 'd1', sdp: offer });
  });
});

describe('late closes and keepalive', () => {
  const late = async (u: string, id: Record<string, string>) =>
    expect((await mf.dispatchFetch(new URL(`/u/${u}/__late-close`, base), { method: 'POST', body: JSON.stringify(id) })).status).toBe(204);

  it("an old socket's late close never reports a reconnected phone or browser offline", async () => {
    const u = user();
    const [b, p] = await pair(u, 'b1', 'd1');
    await late(u, { role: 'phone', browserId: 'b1', deviceId: 'd1' });
    await late(u, { role: 'browser', browserId: 'b1', webSessionId: 's-old' });
    p.send({ type: 'signal', epoch: 1, sdp: offer });
    expect(await b.next()).toEqual({ type: 'signal', from: 'd1', epoch: 1, sdp: offer }); // no `peer offline` before it
    b.send({ type: 'signal', epoch: 1, to: 'd1', sdp: answer });
    expect(await p.next()).toEqual({ type: 'signal', epoch: 1, sdp: answer }); // no `browser offline` before it
  });

  it('answers ping with pong (so a dead connection is noticed) without counting it as a message', async () => {
    const u = user();
    const [b, p] = await pair(u, 'b1', 'd1');
    for (let i = 0; i < 60; i++) p.send('ping');
    for (let i = 0; i < 60; i++) expect(await p.next()).toEqual({ type: 'pong' });
    p.send({ type: 'signal', epoch: 1, sdp: offer });
    expect(await b.next()).toMatchObject({ type: 'signal', from: 'd1' });
  });
});

describe('message policy (close 1008)', () => {
  const big = 'x'.repeat(16 * 1024);
  it.each([
    ['phone', 'over 16 KB', { type: 'signal', epoch: 1, sdp: { type: 'offer', sdp: big } }],
    ['phone', 'not JSON', '{nope'],
    ['phone', 'binary', Buffer.from('{"type":"signal"}')],
    ['phone', 'a JSON array', '[]'],
    ['phone', 'an unknown type', { type: 'hello' }],
    ['phone', 'an unknown field', { type: 'signal', epoch: 1, sdp: offer, extra: 1 }],
    ['phone', 'no epoch', { type: 'signal', sdp: offer }],
    ['phone', 'a negative epoch', { type: 'signal', epoch: -1, sdp: offer }],
    ['phone', 'a fractional epoch', { type: 'signal', epoch: 1.5, sdp: offer }],
    ['browser', 'an epoch past the cap', { type: 'signal', epoch: 1e9 + 1, to: 'd1', sdp: answer }],
    ['phone', 'a spoofed from', { type: 'signal', epoch: 1, from: 'd2', sdp: offer }],
    ['phone', 'a to field', { type: 'signal', epoch: 1, to: 'd1', sdp: offer }],
    ['phone', 'neither sdp nor candidate', { type: 'signal', epoch: 1 }],
    ['phone', 'both sdp and candidate', { type: 'signal', epoch: 1, sdp: offer, candidate: cand }],
    ['phone', 'a bad sdp type', { type: 'signal', epoch: 1, sdp: { type: 'pranswer', sdp: '' } }],
    ['phone', 'an sdp with extra fields', { type: 'signal', epoch: 1, sdp: { ...offer, x: 1 } }],
    ['phone', 'a non-string sdp', { type: 'signal', epoch: 1, sdp: { type: 'offer', sdp: 1 } }],
    ['phone', 'a candidate with extra fields', { type: 'signal', epoch: 1, candidate: { ...cand, x: 1 } }],
    ['phone', 'a candidate without candidate', { type: 'signal', epoch: 1, candidate: { sdpMid: '0' } }],
    ['phone', 'a bad sdpMLineIndex', { type: 'signal', epoch: 1, candidate: { candidate: 'c', sdpMLineIndex: -1 } }],
    ['phone', 'a bad sdpMid', { type: 'signal', epoch: 1, candidate: { candidate: 'c', sdpMid: 0 } }],
    ['phone', 'a bad usernameFragment', { type: 'signal', epoch: 1, candidate: { candidate: 'c', usernameFragment: 1 } }],
    ['browser', 'a signal without to', { type: 'signal', epoch: 1, sdp: answer }],
    ['browser', 'a non-string to', { type: 'signal', epoch: 1, to: 1, sdp: answer }],
    ['browser', 'an unknown type', { type: 'peer', deviceId: 'd1', state: 'online' }],
  ] as const)('%s sending %s', async (role, _name, msg) => {
    const u = user();
    const [b, p] = await pair(u, 'b1', 'd1');
    const [sender, other] = role === 'phone' ? [p, b] : [b, p];
    sender.send(msg as Msg | string | Buffer);
    expect((await sender.closed).code).toBe(1008);
    expect(await other.next()).toEqual(
      role === 'phone' ? { type: 'peer', deviceId: 'd1', state: 'offline' } : { type: 'browser', state: 'offline' },
    );
  });

  it('allows 50 messages per 10 s and closes on the 51st', async () => {
    const u = user();
    const [b, p] = await pair(u, 'b1', 'd1');
    const toNobody = { type: 'signal', epoch: 1, to: 'nobody', candidate: cand };
    for (let i = 0; i < 49; i++) b.send(toNobody);
    b.send({ type: 'signal', epoch: 1, to: 'd1', candidate: cand });
    expect(await p.next()).toEqual({ type: 'signal', epoch: 1, candidate: cand });

    await skew(u, 10_001);
    for (let i = 0; i < 49; i++) b.send(toNobody);
    b.send({ type: 'signal', epoch: 1, to: 'd1', sdp: answer });
    expect(await p.next()).toEqual({ type: 'signal', epoch: 1, sdp: answer });

    b.send(toNobody);
    expect((await b.closed).code).toBe(1008);
  });
});

describe('revoke', () => {
  it.each([
    ['not JSON', '{'],
    ['an empty object', {}],
    ['an array', [{ deviceId: 'd1' }]],
    ['two keys', { deviceId: 'd1', browserId: 'b1' }],
    ['an unknown key', { userId: 'u1' }],
    ['an empty id', { deviceId: '' }],
    ['a non-string id', { webSessionId: 1 }],
    ['all: false', { all: false }],
  ])('400s %s', async (_name, body) => {
    const res = await revoke(user(), body);
    expect(res.status).toBe(400);
    await res.arrayBuffer();
  });

  it('by deviceId closes that phone with 4003, tells its browser and refuses it later', async () => {
    const u = user();
    const [b, p1] = await pair(u, 'b1', 'd1');
    const p2 = await phone(u, 'd2', 'b1');
    expect(await b.next()).toEqual({ type: 'peer', deviceId: 'd2', state: 'online' });

    const res = await revoke(u, { deviceId: 'd1' });
    expect(res.status).toBe(204);
    expect(await p1.closed).toEqual({ code: 4003, reason: 'revoked' });
    expect(await b.next()).toEqual({ type: 'revoked', deviceId: 'd1' });
    expect(await b.next()).toEqual({ type: 'peer', deviceId: 'd1', state: 'offline' });
    expect(p2.ws.readyState).toBe(WebSocket.OPEN);

    await expect(phone(u, 'd1', 'b1')).rejects.toThrow('HTTP 403');
    await phone(u, 'd3', 'b1');
  });

  it('by deviceId tells the browser even when that phone has no relay socket (its LAN link may be open)', async () => {
    const u = user();
    const [b, p] = await pair(u, 'b1', 'd1');
    p.ws.close();
    expect(await b.next()).toEqual({ type: 'peer', deviceId: 'd1', state: 'offline' });
    await (await revoke(u, { deviceId: 'd1' })).arrayBuffer();
    expect(await b.next()).toEqual({ type: 'revoked', deviceId: 'd1' });
  });

  it('by webSessionId closes that browser socket and refuses that session only', async () => {
    const u = user();
    const [b, p] = await pair(u, 'b1', 'd1');
    expect((await revoke(u, { webSessionId: 's-b1' })).status).toBe(204);
    expect(await b.closed).toEqual({ code: 4003, reason: 'revoked' });
    expect(await p.next()).toEqual({ type: 'browser', state: 'offline' });
    expect(p.ws.readyState).toBe(WebSocket.OPEN);

    await expect(browser(u, 'b1', 's-b1')).rejects.toThrow('HTTP 403');
    await browser(u, 'b1', 's-new');
    expect(await p.next()).toEqual({ type: 'browser', state: 'online' });
  });

  it('by browserId closes the browser and its phones and refuses both roles', async () => {
    const u = user();
    const [a, pA] = await pair(u, 'bA', 'dA');
    const [b, pB] = await pair(u, 'bB', 'dB');
    expect((await revoke(u, { browserId: 'bA' })).status).toBe(204);
    expect(await a.closed).toEqual({ code: 4003, reason: 'revoked' });
    expect(await pA.closed).toEqual({ code: 4003, reason: 'revoked' });

    pB.send({ type: 'signal', epoch: 1, sdp: offer });
    expect(await b.next()).toEqual({ type: 'signal', epoch: 1, from: 'dB', sdp: offer });

    await expect(browser(u, 'bA', 's-new')).rejects.toThrow('HTTP 403');
    await expect(phone(u, 'dNew', 'bA')).rejects.toThrow('HTTP 403');
  });

  it('all closes every socket and refuses every upgrade for 10 minutes', async () => {
    const u = user();
    const [a, pA] = await pair(u, 'bA', 'dA');
    const b = await browser(u, 'bB');
    expect((await revoke(u, { all: true })).status).toBe(204);
    for (const peer of [a, pA, b]) expect(await peer.closed).toEqual({ code: 4003, reason: 'revoked' });

    await expect(browser(u, 'bC')).rejects.toThrow('HTTP 403');
    await expect(phone(u, 'dC', 'bC')).rejects.toThrow('HTTP 403');
    await skew(u, 10 * 60_000 + 1);
    await browser(u, 'bC');
  });

  it('leaves nothing stored once every revoked id has expired', async () => {
    const u = user();
    const stored = async () => (await mf.dispatchFetch(new URL(`/u/${u}/__stored`, base))).json();
    const alarm = async () => void (await (await mf.dispatchFetch(new URL(`/u/${u}/__alarm`, base))).arrayBuffer());
    await (await revoke(u, { deviceId: 'd1' })).arrayBuffer();
    expect(await stored()).toEqual({ keys: 1, alarm: true });
    await alarm(); // early: still needed
    expect(await stored()).toEqual({ keys: 1, alarm: true });
    await (await skew(u, 10 * 60_000 + 1)).arrayBuffer();
    await alarm();
    expect(await stored()).toMatchObject({ keys: 0 });
  });

  it('forgets a revoked id after 10 minutes', async () => {
    const u = user();
    expect((await revoke(u, { deviceId: 'd1' })).status).toBe(204);
    expect((await revoke(u, { browserId: 'b9' })).status).toBe(204);
    await skew(u, 9 * 60_000);
    await expect(phone(u, 'd1', 'b1')).rejects.toThrow('HTTP 403');
    await skew(u, 60_001);
    const p = await phone(u, 'd1', 'b1');
    expect(await p.next()).toEqual({ type: 'browser', state: 'offline' });
    await browser(u, 'b9');
  });

  it('only affects the account it is sent to', async () => {
    const u1 = user();
    const u2 = user();
    const [, p] = await pair(u1, 'b1', 'd1');
    await revoke(u2, { all: true });
    await phone(u1, 'd2', 'b1');
    expect(p.ws.readyState).toBe(WebSocket.OPEN);
  });
});

describe('hibernation', () => {
  it('routes and revokes by the serialized identity after the instance is evicted', async () => {
    const u = user();
    const [a, pA] = await pair(u, 'bA', 'dA');
    const [b, pB] = await pair(u, 'bB', 'dB');
    const instance = () => mf.dispatchFetch(new URL(`/u/${u}/__instance`, base)).then((r) => r.text());
    const before = await instance();

    await mf.unsafeEvictDurableObject(SCRIPT, 'Relay', { name: u, webSockets: 'hibernate' });
    expect(await instance()).not.toBe(before);

    pA.send({ type: 'signal', epoch: 1, sdp: offer });
    expect(await a.next()).toEqual({ type: 'signal', epoch: 1, from: 'dA', sdp: offer });
    b.send({ type: 'signal', epoch: 1, to: 'dA', sdp: answer });
    b.send({ type: 'signal', epoch: 1, to: 'dB', candidate: cand });
    expect(await pB.next()).toEqual({ type: 'signal', epoch: 1, candidate: cand });
    a.send({ type: 'signal', epoch: 1, to: 'dA', candidate: cand });
    expect(await pA.next()).toEqual({ type: 'signal', epoch: 1, candidate: cand });

    await revoke(u, { deviceId: 'dB' });
    expect(await pB.closed).toEqual({ code: 4003, reason: 'revoked' });
    expect(await b.next()).toEqual({ type: 'revoked', deviceId: 'dB' });
  });
});
