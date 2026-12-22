// Cross-Worker integration (R-045, ADR 0021): the main Worker (apps/api, real D1) and the relay
// Durable Object both run in workerd (Miniflare), joined by the same cross-Worker RELAY binding
// production uses. Browsers and phones are real WebSocket clients on GET /api/relay; revokes go
// through the accounts revoke helper. A test-only Relay subclass records the headers each upgrade
// reached the DO with.
import { readFileSync, readdirSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import type { D1Database, DurableObjectNamespace } from '@cloudflare/workers-types';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { transformWithOxc } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { SESSION_COOKIE } from '../../api/src/auth/cookies.ts';
import { sha256 } from '../../api/src/auth/crypto.ts';
import { revoke } from '../../api/src/auth/revoke.ts';
import type { Env } from '../../api/src/env.ts';
import { migrate } from '../../api/src/test/d1.ts';

const ORIGIN = 'https://tbt.test';
const PROTOCOL = 'tbt.companion.v1';
const API_SRC = new URL('../../api/src/', import.meta.url);
const RELAY_SRC = new URL('../src/index.ts', import.meta.url);

// Test-only, never shipped: every upgrade's headers as the DO received them, read via /__seen.
const RECORDER = `
import relay, { Relay as Base } from './index.ts';
export class Relay extends Base {
  async fetch(req) {
    if (new URL(req.url).pathname === '/__seen') return Response.json((await this.ctx.storage.get('seen')) ?? []);
    if (req.method === 'GET') await this.ctx.storage.put('seen', [...((await this.ctx.storage.get('seen')) ?? []), [...req.headers]]);
    return super.fetch(req);
  }
}
export default relay;
`;

let mf: Miniflare;
let base: URL;
let db: D1Database;
let relayNs: DurableObjectNamespace;

beforeAll(async () => {
  // The api's TS modules under extensionless names, so its `./x` imports resolve. Compiled with
  // vite's oxc: the api has a parameter property, which plain type stripping refuses.
  const files = readdirSync(API_SRC, { recursive: true, encoding: 'utf8' }).filter(
    (f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && !f.startsWith('test/') && f !== 'index.ts',
  );
  const apiModules = await Promise.all(
    ['index.ts', ...files].map(async (f) => ({
      type: 'ESModule' as const,
      path: `src/${f.slice(0, -3)}`,
      contents: (
        await transformWithOxc(readFileSync(new URL(f, API_SRC), 'utf8'), f, { typescript: { onlyRemoveTypeImports: true } })
      ).code,
    })),
  );
  mf = new Miniflare(
    convertV4MiniflareOptions({
      upstream: ORIGIN, // request.url carries SITE_ORIGIN, as behind the real route
      workers: [
        {
          name: 'trail-braking-trainer',
          compatibilityDate: '2026-11-01',
          modules: apiModules,
          bindings: { SITE_ORIGIN: ORIGIN, ACCOUNTS_MODE: 'on' },
          d1Databases: ['DB'],
          durableObjects: { RELAY: { className: 'Relay', scriptName: 'trail-braking-trainer-relay' } },
        },
        {
          name: 'trail-braking-trainer-relay',
          compatibilityDate: '2026-11-01',
          modules: [
            { type: 'ESModule', path: 'recorder.js', contents: RECORDER },
            { type: 'ESModule', path: 'index.ts', contents: stripTypeScriptTypes(readFileSync(RELAY_SRC, 'utf8')) },
          ],
          durableObjects: { RELAY: { className: 'Relay', useSQLite: true } },
        },
      ],
    }),
  );
  base = await mf.ready;
  db = (await mf.getD1Database('DB')) as unknown as D1Database;
  await migrate(db);
  // The main Worker's own RELAY binding, proxied into Node, for the revoke helper and /__seen.
  relayNs = (await mf.getDurableObjectNamespace('RELAY')) as unknown as DurableObjectNamespace;
});

afterAll(() => mf?.dispose());

type Msg = Record<string, unknown>;
interface Peer {
  ws: WebSocket;
  upgrade: { statusCode?: number; headers: Record<string, unknown> };
  next(): Promise<Msg>;
  send(m: Msg): void;
  closed: Promise<number>;
}

function open(headers: Record<string, string>, protocols: string[]): Promise<Peer> {
  const url = new URL('/api/relay', base);
  url.protocol = 'ws:';
  // Local workerd keeps the TCP open after a DO-initiated close from a fetch event (revoke);
  // the close frame is immediate, so stop waiting for the TCP close. (ws 8.23 option, untyped.)
  const options = { headers, closeTimeout: 250 };
  const ws = new WebSocket(url, protocols, options);
  const queue: Msg[] = [];
  const waiters: ((m: Msg) => void)[] = [];
  ws.on('message', (data) => {
    const m = JSON.parse(String(data)) as Msg;
    const w = waiters.shift();
    if (w) w(m);
    else queue.push(m);
  });
  const closed = new Promise<number>((resolve) => ws.on('close', (code) => resolve(code)));
  let upgrade: Peer['upgrade'];
  ws.once('upgrade', (res) => (upgrade = res));
  return new Promise((resolve, reject) => {
    ws.on('error', reject); // e.g. "Unexpected server response: 401"
    ws.once('open', () =>
      resolve({
        ws,
        upgrade,
        closed,
        next: () => (queue.length ? Promise.resolve(queue.shift()!) : new Promise((r) => waiters.push(r))),
        send: (m) => ws.send(JSON.stringify(m)),
      }),
    );
  });
}

/**
 * A fresh account (own relay DO): browsers b1, b2 with sessions s1, s2; active phones d1 (paired
 * to b1) and d2 (paired to b2). Ids are `<user>-<name>`.
 */
async function account() {
  const u = `u-${crypto.randomUUID()}`;
  const id = (k: string) => `${u}-${k}`;
  const token = (k: string) => `token-${id(k)}`;
  const now = Date.now();
  const q = (sql: string, ...v: unknown[]) => db.prepare(sql).bind(...v);
  const browser = (b: string) =>
    q('INSERT INTO browsers (id, user_id, label, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)', id(b), u, b, now, now);
  const session = async (s: string, b: string) =>
    q(
      'INSERT INTO web_sessions (id, user_id, browser_id, token_hash, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      id(s), u, id(b), await sha256(token(s)), now, now, now + 86_400_000,
    );
  const device = async (d: string, b: string) =>
    q(
      'INSERT INTO devices (id, user_id, browser_id, name, token_hash, status, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      id(d), u, id(b), d, await sha256(token(d)), 'active', now, now,
    );
  await db.batch([
    q('INSERT INTO users (id, email, created_at, last_active_at) VALUES (?, ?, ?, ?)', u, `${u}@x.test`, now, now),
    browser('b1'),
    browser('b2'),
    await session('s1', 'b1'),
    await session('s2', 'b2'),
    await device('d1', 'b1'),
    await device('d2', 'b2'),
  ]);
  const stub = relayNs.get(relayNs.idFromName(u));
  return {
    u,
    id,
    token,
    browser: (s: string, headers: Record<string, string> = {}) =>
      open({ Cookie: `${SESSION_COOKIE}=${token(s)}`, Origin: ORIGIN, ...headers }, [PROTOCOL]),
    phone: (d: string, headers: Record<string, string> = {}) => open(headers, [PROTOCOL, `bearer.${token(d)}`]),
    /** Header lists of every upgrade that reached this account's DO. */
    seen: async () => (await (await stub.fetch('https://relay/__seen')).json()) as [string, string][][],
    revoke: (payload: Parameters<typeof revoke>[2]) => revoke({ RELAY: relayNs } as unknown as Env, u, payload),
  };
}

type Account = Awaited<ReturnType<typeof account>>;

/** A browser (by session) and its phone, connect-time presence consumed. */
async function pair(a: Account, s = 's1', d = 'd1'): Promise<[Peer, Peer]> {
  const browser = await a.browser(s);
  const phone = await a.phone(d);
  expect(await phone.next()).toEqual({ type: 'browser', state: 'online' });
  expect(await browser.next()).toEqual({ type: 'peer', deviceId: a.id(d), state: 'online' });
  return [browser, phone];
}

const offer = { type: 'offer', sdp: 'v=0\r\n' };
const answer = { type: 'answer', sdp: 'v=0\r\n' };
const cand = { candidate: 'candidate:1 1 udp 1 192.168.1.2 5000 typ host', sdpMid: '0', sdpMLineIndex: 0 };

describe('GET /api/relay -> relay Durable Object', () => {
  it('upgrades a browser and a phone with 101 and tbt.companion.v1 echoed back', async () => {
    const a = await account();
    const [browser, phone] = await pair(a);
    for (const peer of [browser, phone]) {
      expect(peer.upgrade.statusCode).toBe(101);
      expect(peer.upgrade.headers['sec-websocket-protocol']).toBe(PROTOCOL);
      expect(peer.ws.protocol).toBe(PROTOCOL);
    }
  });

  it('passes no cookie, authorization, bearer token or client X-Tbt-* to the DO', async () => {
    const a = await account();
    const forged = { 'X-Tbt-User': 'evil', 'X-Tbt-Browser': a.id('b2'), 'X-Tbt-Device': a.id('d2'), 'X-Tbt-Extra': 'evil' };
    await a.browser('s1', { ...forged, 'X-Tbt-Role': 'phone', Authorization: 'Bearer secret' });
    await a.phone('d1', {
      ...forged,
      'X-Tbt-Session': a.id('s2'),
      Cookie: `${SESSION_COOKIE}=${a.token('s2')}`,
      Authorization: 'Bearer secret',
    });

    const seen = await a.seen();
    expect(seen).toHaveLength(2);
    const tbt = (h: [string, string][]) => Object.fromEntries(h.filter(([k]) => k.startsWith('x-tbt-')));
    expect(tbt(seen[0])).toEqual({
      'x-tbt-role': 'browser',
      'x-tbt-user': a.u,
      'x-tbt-browser': a.id('b1'),
      'x-tbt-session': a.id('s1'),
    });
    expect(tbt(seen[1])).toEqual({
      'x-tbt-role': 'phone',
      'x-tbt-user': a.u,
      'x-tbt-browser': a.id('b1'),
      'x-tbt-device': a.id('d1'),
    });
    for (const h of seen) {
      const names = h.map(([k]) => k);
      expect(names).not.toContain('cookie');
      expect(names).not.toContain('authorization');
      expect(h.filter(([k]) => k === 'sec-websocket-protocol')).toEqual([['sec-websocket-protocol', PROTOCOL]]);
      const all = JSON.stringify(h);
      for (const secret of ['evil', 'secret', 'bearer', a.token('s1'), a.token('s2'), a.token('d1')]) {
        expect(all).not.toContain(secret);
      }
    }
  });

  it("relays a phone's signal to its own browser only, with from: <deviceId>", async () => {
    const a = await account();
    const [b1, d1] = await pair(a);
    const [b2, d2] = await pair(a, 's2', 'd2');

    d2.send({ type: 'signal', epoch: 1, sdp: offer });
    expect(await b2.next()).toEqual({ type: 'signal', epoch: 1, from: a.id('d2'), sdp: offer });
    d1.send({ type: 'signal', epoch: 1, candidate: cand });
    // b1's first message: d2's signal, delivered before d1 sent, never reached it.
    expect(await b1.next()).toEqual({ type: 'signal', epoch: 1, from: a.id('d1'), candidate: cand });

    // Nor can b1 address b2's phone.
    b1.send({ type: 'signal', epoch: 1, to: a.id('d2'), sdp: answer });
    b1.send({ type: 'signal', epoch: 1, to: a.id('d1'), sdp: answer });
    expect(await d1.next()).toEqual({ type: 'signal', epoch: 1, sdp: answer });
    b2.send({ type: 'signal', epoch: 1, to: a.id('d2'), candidate: cand });
    expect(await d2.next()).toEqual({ type: 'signal', epoch: 1, candidate: cand });
  });

  it('a device revoke closes the phone with 4003 and refuses its next upgrade with 403', async () => {
    const a = await account();
    const [browser, phone] = await pair(a);
    await a.revoke({ deviceId: a.id('d1') });
    expect(await phone.closed).toBe(4003);
    expect(await browser.next()).toEqual({ type: 'revoked', deviceId: a.id('d1') });
    await expect(a.phone('d1')).rejects.toThrow('Unexpected server response: 403');
  });

  it('a web-session revoke closes the browser with 4003 and refuses its next upgrade with 403', async () => {
    const a = await account();
    const [browser, phone] = await pair(a);
    await a.revoke({ webSessionId: a.id('s1') });
    expect(await browser.closed).toBe(4003);
    expect(await phone.next()).toEqual({ type: 'browser', state: 'offline' });
    await expect(a.browser('s1')).rejects.toThrow('Unexpected server response: 403');
  });

  it('401s a browser upgrade with the wrong Origin before the DO', async () => {
    const a = await account();
    await expect(a.browser('s1', { Origin: 'https://evil.test' })).rejects.toThrow('Unexpected server response: 401');
    expect(await a.seen()).toEqual([]);
  });
});
