import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../env';
import { handle } from '../index';
import { routes } from '../routes';
import { startD1, type TestD1 } from '../test/d1';
import { SESSION_COOKIE } from './cookies';
import { sha256 } from './crypto';
import { SESSION_TTL_MS } from './session';

let t: TestD1;
let base: Env;
const forwarded: { id: string; headers: Record<string, string> }[] = [];
const relay = {
  idFromName: (name: string) => ({ name }),
  get: (id: { name: string }) => ({
    fetch: async (req: Request) => {
      forwarded.push({ id: id.name, headers: Object.fromEntries(req.headers) });
      return new Response('from-relay', { status: 200 });
    },
  }),
};
beforeAll(async () => {
  t = await startD1();
  base = { ASSETS: { fetch: vi.fn() }, DB: t.db, SITE_ORIGIN: 'https://tbt.test', ACCOUNTS_MODE: 'on', RELAY: relay } as unknown as Env;
});
afterAll(async () => {
  await t.close();
});

const NOW = Date.now();
const SESSION = 'session-token-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const PHONE = 'phone-token-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const PENDING = 'phone-token-ccccccccccccccccccccccccccccccccc';
beforeEach(async () => {
  forwarded.length = 0;
  await t.db.prepare('DELETE FROM users').run();
  const ins = (sql: string, ...v: unknown[]) => t.db.prepare(sql).bind(...v);
  await t.db.batch([
    ins('INSERT INTO users (id, email, created_at, last_active_at) VALUES (?, ?, ?, ?)', 'u1', 'me@x.test', 0, NOW),
    ins('INSERT INTO browsers (id, user_id, label, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)', 'b1', 'u1', 'x', 0, NOW),
    ins('INSERT INTO browsers (id, user_id, label, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)', 'b2', 'u1', 'y', 0, NOW),
    ins(
      'INSERT INTO web_sessions (id, user_id, browser_id, token_hash, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      's1', 'u1', 'b1', await sha256(SESSION), NOW, NOW, NOW + SESSION_TTL_MS,
    ),
    ins('INSERT INTO devices (id, user_id, browser_id, name, token_hash, status, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', 'd1', 'u1', 'b1', 'Pixel', await sha256(PHONE), 'active', 1, NOW),
    ins('INSERT INTO devices (id, user_id, browser_id, name, token_hash, status, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', 'd2', 'u1', 'b1', 'New', await sha256(PENDING), 'pending', 2, NOW),
    ins('INSERT INTO devices (id, user_id, browser_id, name, token_hash, status, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', 'd3', 'u1', 'b2', 'Other', 'th3', 'active', 3, NOW),
  ]);
});

const upgrade = (headers: Record<string, string>, env: Env = base) =>
  handle(new Request('https://tbt.test/api/relay', { headers: { Upgrade: 'websocket', ...headers } }), env, routes);
const browserHeaders = { Cookie: `${SESSION_COOKIE}=${SESSION}`, Origin: 'https://tbt.test', 'Sec-WebSocket-Protocol': 'tbt.companion.v1' };

describe('GET /api/relay', () => {
  it('forwards a browser upgrade with role, user, browser and session headers', async () => {
    const r = await upgrade(browserHeaders);
    expect(await r.text()).toBe('from-relay');
    expect(forwarded).toHaveLength(1);
    const { id, headers } = forwarded[0];
    expect(id).toBe('u1');
    expect(headers['x-tbt-role']).toBe('browser');
    expect(headers['x-tbt-user']).toBe('u1');
    expect(headers['x-tbt-browser']).toBe('b1');
    expect(headers['x-tbt-session']).toBe('s1');
    expect(headers['x-tbt-device']).toBeUndefined();
    expect(headers['sec-websocket-protocol']).toBe('tbt.companion.v1');
    expect(headers.cookie).toBeUndefined();
  });

  it('401s a browser upgrade without the exact Origin', async () => {
    expect((await upgrade({ ...browserHeaders, Origin: 'https://evil.test' })).status).toBe(401);
    const { Origin: _omit, ...noOrigin } = browserHeaders;
    void _omit;
    expect((await upgrade(noOrigin)).status).toBe(401);
    expect(forwarded).toHaveLength(0);
  });

  it('forwards a phone upgrade via the bearer subprotocol with no Origin and no token', async () => {
    const r = await upgrade({ 'Sec-WebSocket-Protocol': `tbt.companion.v1, bearer.${PHONE}`, Origin: 'capacitor://localhost' });
    expect(r.status).toBe(200);
    const { headers } = forwarded[0];
    expect(headers['x-tbt-role']).toBe('phone');
    expect(headers['x-tbt-device']).toBe('d1');
    expect(headers['x-tbt-browser']).toBe('b1');
    expect(headers['x-tbt-session']).toBeUndefined();
    expect(headers['sec-websocket-protocol']).toBe('tbt.companion.v1');
    expect(JSON.stringify(headers)).not.toContain(PHONE);
  });

  it('401s pending or unknown phone tokens', async () => {
    for (const token of [PENDING, 'nope']) {
      expect((await upgrade({ 'Sec-WebSocket-Protocol': `tbt.companion.v1, bearer.${token}` })).status, token).toBe(401);
    }
    expect(forwarded).toHaveLength(0);
  });

  it('strips client X-Tbt-* and Authorization headers', async () => {
    await upgrade({ ...browserHeaders, Authorization: 'Bearer secret', 'X-Tbt-User': 'evil', 'X-Tbt-Device': 'evil', 'X-Tbt-Anything': 'evil' });
    const { headers } = forwarded[0];
    expect(headers.authorization).toBeUndefined();
    expect(headers['x-tbt-user']).toBe('u1');
    expect(headers['x-tbt-device']).toBeUndefined();
    expect(headers['x-tbt-anything']).toBeUndefined();
  });

  it('400s without the tbt.companion.v1 subprotocol, 426 without an upgrade, 503 without RELAY', async () => {
    expect((await upgrade({ ...browserHeaders, 'Sec-WebSocket-Protocol': 'other' })).status).toBe(400);
    const plain = await handle(new Request('https://tbt.test/api/relay', { headers: browserHeaders }), base, routes);
    expect(plain.status).toBe(426);
    expect((await upgrade(browserHeaders, { ...base, RELAY: undefined } as Env)).status).toBe(503);
  });

  it('is gated like every account route', async () => {
    expect((await upgrade(browserHeaders, { ...base, ACCOUNTS_MODE: 'off' } as Env)).status).toBe(404);
  });
});

describe('GET /api/devices', () => {
  const devices = (cookie?: string) =>
    handle(new Request('https://tbt.test/api/devices', { headers: cookie ? { Cookie: cookie } : {} }), base, routes);

  it("lists only this browser's devices with their status", async () => {
    const r = await devices(`${SESSION_COOKIE}=${SESSION}`);
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(await r.json()).toEqual([
      { deviceId: 'd1', status: 'active' },
      { deviceId: 'd2', status: 'pending' },
    ]);
  });

  it('401s when signed out', async () => {
    expect((await devices()).status).toBe(401);
  });
});
