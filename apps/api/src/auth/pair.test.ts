import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../env';
import { handle } from '../index';
import { routes } from '../routes';
import { startD1, type TestD1 } from '../test/d1';
import { SESSION_COOKIE } from './cookies';
import { randomSecret, sha256 } from './crypto';
import type { AccountEnv } from './gate';
import { SESSION_TTL_MS } from './session';
import { authPhone } from './verify';

const ORIGIN = 'https://tbt.test';
let t: TestD1;
let base: Env;
const bodies: string[] = [];
beforeAll(async () => {
  t = await startD1();
  base = { ASSETS: { fetch: vi.fn() }, DB: t.db, SITE_ORIGIN: ORIGIN, ACCOUNTS_MODE: 'on' } as unknown as Env;
});
afterAll(async () => {
  await t.close();
});

const S1 = 'session-token-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'; // u1 on browser b1
const S2 = 'session-token-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'; // u1 on browser b2
beforeEach(async () => {
  bodies.length = 0;
  await t.db.prepare('DELETE FROM users').run();
  const now = Date.now();
  const ins = (sql: string, ...v: unknown[]) => t.db.prepare(sql).bind(...v);
  await t.db.batch([
    ins('INSERT INTO users (id, email, created_at, last_active_at) VALUES (?, ?, ?, ?)', 'u1', 'me@x.test', 0, now),
    ins('INSERT INTO browsers (id, user_id, label, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)', 'b1', 'u1', 'x', 0, now),
    ins('INSERT INTO browsers (id, user_id, label, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)', 'b2', 'u1', 'y', 0, now),
    ins(
      'INSERT INTO web_sessions (id, user_id, browser_id, token_hash, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      's1', 'u1', 'b1', await sha256(S1), now, now, now + SESSION_TTL_MS,
    ),
    ins(
      'INSERT INTO web_sessions (id, user_id, browser_id, token_hash, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      's2', 'u1', 'b2', await sha256(S2), now, now, now + SESSION_TTL_MS,
    ),
  ]);
});

async function call(req: Request, env: Env = base) {
  const r = await handle(req, env, routes);
  bodies.push(await r.clone().text());
  return r;
}
const browser = (path: string, body: unknown, session = S1, headers: Record<string, string> = {}) =>
  call(
    new Request(`${ORIGIN}${path}`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: `${SESSION_COOKIE}=${session}`, ...headers },
      body: JSON.stringify(body),
    }),
  );
const phone = (path: string, body: unknown, headers: Record<string, string> = {}, env: Env = base) =>
  call(
    new Request(`${ORIGIN}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.9', ...headers },
      body: JSON.stringify(body),
    }),
    env,
  );
const poll = (codeId: string, session = S1) =>
  call(new Request(`${ORIGIN}/api/pair/poll?codeId=${encodeURIComponent(codeId)}`, { headers: { Cookie: `${SESSION_COOKIE}=${session}` } }));
const status = (token: string) => phone('/api/pair/status', {}, { Authorization: `Bearer ${token}` });
const count = async (sql: string, ...v: unknown[]) => (await t.db.prepare(sql).bind(...v).first<{ n: number }>())!.n;

async function startCode(session = S1) {
  const r = await browser('/api/pair/start', {}, session);
  expect(r.status).toBe(200);
  return (await r.json()) as { codeId: string; code: string; expiresAt: number };
}
async function claim(code: string, name = 'Pixel 9') {
  const token = randomSecret();
  const r = await phone('/api/pair/claim', { code, deviceName: name, tokenHash: await sha256(token) });
  return { r, token };
}

describe('pairing', () => {
  it('start returns a single-use 2-minute code and cancels this browser\'s older codes', async () => {
    const first = await startCode();
    expect(first.code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(first.expiresAt - Date.now()).toBeGreaterThan(110_000);
    expect(first.expiresAt - Date.now()).toBeLessThanOrEqual(120_000);
    const second = await startCode();
    expect((await claim(first.code)).r.status).toBe(404);
    expect((await claim(second.code)).r.status).toBe(200);
  });

  it('claim creates a pending device bound to the code\'s browser and returns the confirm number', async () => {
    const { code } = await startCode();
    const { r } = await claim(code);
    expect(r.status).toBe(200);
    const { confirm } = (await r.json()) as { confirm: string };
    expect(confirm).toMatch(/^\d{4}$/);
    expect(await t.db.prepare('SELECT browser_id, name, status FROM devices').first()).toEqual({ browser_id: 'b1', name: 'Pixel 9', status: 'pending' });
    expect(await t.db.prepare('SELECT state, confirm FROM pairing_codes').first()).toEqual({ state: 'claimed', confirm });
  });

  it('rejects unknown or expired codes, bad names or token hashes, and honors the per-IP limit', async () => {
    const { code } = await startCode();
    expect((await claim('x'.repeat(43))).r.status).toBe(404);
    for (const name of ['', ' ', 'x'.repeat(65), 'Pixel\n9']) expect((await claim(code, name)).r.status, JSON.stringify(name)).toBe(400);
    expect((await phone('/api/pair/claim', { code, deviceName: 'P', tokenHash: 'short' })).status).toBe(400);
    const keys: string[] = [];
    const RL_PAIR = { limit: async ({ key }: { key: string }) => (keys.push(key), { success: false }) };
    expect((await phone('/api/pair/claim', { code, deviceName: 'P', tokenHash: 'h'.repeat(43) }, {}, { ...base, RL_PAIR } as Env)).status).toBe(429);
    expect(keys).toEqual(['203.0.113.9']);
    await t.db.prepare('UPDATE pairing_codes SET expires_at = ?').bind(Date.now() - 1).run();
    expect((await claim(code)).r.status).toBe(404);
    expect(await count('SELECT count(*) AS n FROM devices')).toBe(0);
  });

  it('of two phones claiming one code at once, exactly one wins', async () => {
    const { code } = await startCode();
    const results = await Promise.all([claim(code, 'A'), claim(code, 'B')]);
    expect(results.map(({ r }) => r.status).sort()).toEqual([200, 404]);
    expect(await count('SELECT count(*) AS n FROM devices')).toBe(1);
  });

  it('a repeated claim (same code, same token hash) returns the same confirm, also in parallel', async () => {
    const { codeId, code } = await startCode();
    const tokenHash = await sha256(randomSecret());
    const again = () => phone('/api/pair/claim', { code, deviceName: 'Pixel 9', tokenHash });
    const results = [...(await Promise.all([again(), again(), again()])), await again()];
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    const confirms = new Set(await Promise.all(results.map(async (r) => ((await r.json()) as { confirm: string }).confirm)));
    expect(confirms.size).toBe(1);
    expect(await count('SELECT count(*) AS n FROM devices')).toBe(1);
    // Another phone on the same code stays 404; the same hash on another open code stays 409.
    expect((await claim(code)).r.status).toBe(404);
    const other = await startCode(S2);
    expect((await phone('/api/pair/claim', { code: other.code, deviceName: 'P', tokenHash })).status).toBe(409);
    expect(await t.db.prepare('SELECT state FROM pairing_codes WHERE id = ?').bind(other.codeId).first()).toEqual({ state: 'open' });
    // Once decided or expired, a repeat no longer answers.
    expect((await browser('/api/pair/approve', { codeId })).status).toBe(204);
    expect((await again()).status).toBe(404);
  });

  it('a repeated claim after the code expired is 404', async () => {
    const { code } = await startCode();
    const body = { code, deviceName: 'P', tokenHash: await sha256(randomSecret()) };
    expect((await phone('/api/pair/claim', body)).status).toBe(200);
    await t.db.prepare('UPDATE pairing_codes SET expires_at = ?').bind(Date.now() - 1).run();
    expect((await phone('/api/pair/claim', body)).status).toBe(404);
  });

  it('poll shows the device name and confirm number to the starting browser only', async () => {
    const { codeId, code } = await startCode();
    expect(await (await poll(codeId)).json()).toMatchObject({ state: 'open', deviceName: null, confirm: null });
    const { r } = await claim(code);
    const { confirm } = (await r.json()) as { confirm: string };
    expect(await (await poll(codeId)).json()).toMatchObject({ state: 'claimed', deviceName: 'Pixel 9', confirm });
    expect((await poll(codeId, S2)).status).toBe(404);
    const signedOut = await call(new Request(`${ORIGIN}/api/pair/poll?codeId=${codeId}`));
    expect(signedOut.status).toBe(401);
  });

  it('approve activates the phone; its status turns active and the token works', async () => {
    const { codeId, code } = await startCode();
    const { token } = await claim(code);
    expect(await (await status(token)).json()).toEqual({ state: 'pending' });
    expect(await authPhone(base as AccountEnv, token)).toBeNull();
    expect((await browser('/api/pair/approve', { codeId })).status).toBe(204);
    expect(await authPhone(base as AccountEnv, token)).toMatchObject({ userId: 'u1', browserId: 'b1' });
    expect(await (await status(token)).json()).toEqual({ state: 'active' });
    expect(await (await poll(codeId)).json()).toMatchObject({ state: 'approved' });
    expect((await browser('/api/pair/approve', { codeId })).status).toBe(404);
  });

  it('deny makes the status denied and the device never activates', async () => {
    const { codeId, code } = await startCode();
    const { token } = await claim(code);
    expect((await browser('/api/pair/deny', { codeId })).status).toBe(204);
    expect(await (await status(token)).json()).toEqual({ state: 'denied' });
    expect(await authPhone(base as AccountEnv, token)).toBeNull();
    expect((await browser('/api/pair/approve', { codeId })).status).toBe(404);
  });

  it.each(['approve', 'deny'])('%s is all or nothing: a failed code write leaves the phone pending and can be retried', async (action) => {
    const { codeId, code } = await startCode();
    const { token } = await claim(code);
    for (const [table, column] of [['pairing_codes', 'state'], ['devices', 'status']]) {
      await t.db.prepare(`CREATE TRIGGER fail_write BEFORE UPDATE OF ${column} ON ${table} BEGIN SELECT RAISE(ABORT, 'boom'); END`).run();
      try {
        expect((await browser(`/api/pair/${action}`, { codeId })).status).toBe(500);
      } finally {
        await t.db.prepare('DROP TRIGGER fail_write').run();
      }
      expect(await (await status(token)).json()).toEqual({ state: 'pending' });
      expect(await (await poll(codeId)).json()).toMatchObject({ state: 'claimed' });
    }
    expect((await browser(`/api/pair/${action}`, { codeId })).status).toBe(204);
  });

  it('approve racing deny: one wins and code and phone agree', async () => {
    const { codeId, code } = await startCode();
    const { token } = await claim(code);
    const [a, d] = await Promise.all([browser('/api/pair/approve', { codeId }), browser('/api/pair/deny', { codeId })]);
    expect([a.status, d.status].sort()).toEqual([204, 404]);
    const approved = a.status === 204;
    expect(await (await status(token)).json()).toEqual({ state: approved ? 'active' : 'denied' });
    expect(await (await poll(codeId)).json()).toMatchObject({ state: approved ? 'approved' : 'denied' });
  });

  it('cannot approve a phone that was removed meanwhile', async () => {
    const { codeId, code } = await startCode();
    await claim(code);
    await t.db.prepare('DELETE FROM devices').run();
    expect((await browser('/api/pair/approve', { codeId })).status).toBe(404);
    expect(await (await poll(codeId)).json()).toMatchObject({ state: 'claimed' });
  });

  it('refuses approval from another browser and after the code expired', async () => {
    const { codeId, code } = await startCode();
    const { token } = await claim(code);
    expect((await browser('/api/pair/approve', { codeId }, S2)).status).toBe(404);
    expect((await browser('/api/pair/approve', { codeId }, S1, { Origin: 'https://evil.test' })).status).toBe(401);
    await t.db.prepare('UPDATE pairing_codes SET expires_at = ?').bind(Date.now() - 1).run();
    expect((await browser('/api/pair/approve', { codeId })).status).toBe(404);
    expect(await (await status(token)).json()).toEqual({ state: 'expired' });
    expect(await t.db.prepare('SELECT status FROM devices').first()).toEqual({ status: 'pending' });
  });

  it('status is 401 for an unknown token, and no response ever carries a phone token', async () => {
    expect((await status('unknown')).status).toBe(401);
    expect((await phone('/api/pair/status', {})).status).toBe(401);
    const { codeId, code } = await startCode();
    const { token } = await claim(code);
    await poll(codeId);
    await browser('/api/pair/approve', { codeId });
    await status(token);
    for (const b of bodies) expect(b).not.toContain(token);
  });

  it('unpair from the phone deletes only that phone, tells the relay, and is 401 afterwards', async () => {
    const pairOne = async (session = S1) => {
      const { codeId, code } = await startCode(session);
      const { token } = await claim(code);
      expect((await browser('/api/pair/approve', { codeId }, session)).status).toBe(204);
      return token;
    };
    const mine = await pairOne();
    const other = await pairOne();
    const { id } = (await t.db.prepare('SELECT id FROM devices WHERE token_hash = ?').bind(await sha256(mine)).first<{ id: string }>())!;
    const sent: unknown[] = [];
    const RELAY = { idFromName: (n: string) => n, get: (user: string) => ({ fetch: async (_u: string, i: RequestInit) => (sent.push([user, JSON.parse(String(i.body))]), new Response(null, { status: 204 })) }) };
    const env = { ...base, RELAY } as unknown as Env;
    const unpair = (token: string) => phone('/api/pair/unpair', {}, { Authorization: `Bearer ${token}` }, env);
    const r = await unpair(mine);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({});
    expect(sent).toEqual([['u1', { deviceId: id }]]);
    expect(await authPhone(base as AccountEnv, mine)).toBeNull();
    expect(await authPhone(base as AccountEnv, other)).not.toBeNull();
    expect((await unpair(mine)).status).toBe(401);
    expect((await phone('/api/pair/unpair', {}, {}, env)).status).toBe(401);
    expect(sent).toHaveLength(1);
    const RL_PAIR = { limit: async () => ({ success: false }) };
    expect((await phone('/api/pair/unpair', {}, { Authorization: `Bearer ${other}` }, { ...base, RL_PAIR } as Env)).status).toBe(429);
  });

  it('unpair while waiting for Allow also ends the code, so the browser stops asking', async () => {
    const { codeId, code } = await startCode();
    const { token } = await claim(code);
    expect((await phone('/api/pair/unpair', {}, { Authorization: `Bearer ${token}` })).status).toBe(200);
    expect((await poll(codeId)).status).toBe(404);
    expect((await browser('/api/pair/approve', { codeId })).status).toBe(404);
  });

  it('is gated like every account route', async () => {
    const off = { ...base, ACCOUNTS_MODE: 'off' } as Env;
    expect((await phone('/api/pair/claim', { code: 'x', deviceName: 'P', tokenHash: 'h'.repeat(43) }, {}, off)).status).toBe(404);
  });
});
