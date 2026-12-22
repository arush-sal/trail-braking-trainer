import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../env';
import { handle } from '../index';
import { routes } from '../routes';
import { startD1, type TestD1 } from '../test/d1';
import { BROWSER_COOKIE, SESSION_COOKIE } from './cookies';
import { sha256 } from './crypto';
import { revoke } from './revoke';
import { SESSION_TTL_MS } from './session';

let t: TestD1;
let env: Env;
const assets = { fetch: vi.fn(async () => new Response('asset')) };
beforeAll(async () => {
  t = await startD1();
  env = { ASSETS: assets, DB: t.db, SITE_ORIGIN: 'https://tbt.test', ACCOUNTS_MODE: 'on' } as unknown as Env;
});
afterAll(async () => {
  await t.close();
});

const NOW = Date.now();
const TOKEN = 'session-token-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
beforeEach(async () => {
  await t.db.prepare('DELETE FROM users').run();
  const ins = (sql: string, ...v: unknown[]) => t.db.prepare(sql).bind(...v);
  await t.db.batch([
    ins('INSERT INTO users (id, email, created_at, last_active_at) VALUES (?, ?, ?, ?)', 'u1', 'me@x.test', 0, NOW),
    ins('INSERT INTO users (id, email, created_at, last_active_at) VALUES (?, ?, ?, ?)', 'u2', 'other@x.test', 0, NOW),
    ins('INSERT INTO browsers (id, user_id, label, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)', 'b1', 'u1', 'Chrome on Linux', 0, NOW),
    ins('INSERT INTO browsers (id, user_id, label, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)', 'b2', 'u1', 'Firefox on Windows', 0, NOW - 5),
    ins('INSERT INTO browsers (id, user_id, label, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)', 'bx', 'u2', 'Other', 0, NOW),
    ins(
      'INSERT INTO web_sessions (id, user_id, browser_id, token_hash, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      's1', 'u1', 'b1', await sha256(TOKEN), NOW, NOW, NOW + SESSION_TTL_MS,
    ),
    ins('INSERT INTO passkeys (credential_id, user_id, public_key, counter, transports, created_at, last_used_at) VALUES (?, ?, ?, ?, ?, ?, ?)', 'c1', 'u1', 'pk', 0, '[]', 10, 20),
    ins('INSERT INTO devices (id, user_id, browser_id, name, token_hash, status, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', 'd1', 'u1', 'b1', 'Pixel 9', 'th1', 'active', 0, 30),
    ins('INSERT INTO devices (id, user_id, browser_id, name, token_hash, status, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', 'd2', 'u1', 'b1', 'Pending', 'th2', 'pending', 0, 0),
    ins('INSERT INTO devices (id, user_id, browser_id, name, token_hash, status, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', 'd3', 'u1', 'b2', 'Pending2', 'th3', 'pending', 0, 0),
    ins('INSERT INTO pairing_codes (id, code_hash, user_id, browser_id, device_id, state, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)', 'p1', 'ch1', 'u1', 'b1', 'd2', 'claimed', NOW + 60_000),
    ins('INSERT INTO pairing_codes (id, code_hash, user_id, browser_id, state, expires_at) VALUES (?, ?, ?, ?, ?, ?)', 'p2', 'ch2', 'u1', 'b1', 'open', NOW + 60_000),
    ins('INSERT INTO pairing_codes (id, code_hash, user_id, browser_id, device_id, state, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)', 'p3', 'ch3', 'u1', 'b2', 'd3', 'claimed', NOW + 60_000),
  ]);
});

const call = (path: string, init: RequestInit & { cookie?: string } = {}) => {
  const headers = new Headers(init.headers);
  if (init.cookie !== '') headers.set('Cookie', init.cookie ?? `${SESSION_COOKIE}=${TOKEN}; ${BROWSER_COOKIE}=b1`);
  return handle(new Request(`https://tbt.test${path}`, { ...init, headers }), env, routes);
};
const signout = (headers: Record<string, string> = { Origin: 'https://tbt.test', 'Content-Type': 'application/json' }) =>
  call('/api/auth/signout', { method: 'POST', headers, body: '{}' });
const count = async (sql: string, ...v: unknown[]) => (await t.db.prepare(sql).bind(...v).first<{ n: number }>())!.n;

describe('GET /api/me', () => {
  it('401 signed out carries the mode', async () => {
    let r = await call('/api/me', { cookie: '' });
    expect(r.status).toBe(401);
    expect(await r.json()).toEqual({ error: 'signed_out', mode: 'on' });
    r = await handle(new Request('https://tbt.test/api/me'), { ...env, ACCOUNTS_MODE: 'hidden' } as Env, routes);
    expect(await r.json()).toEqual({ error: 'signed_out', mode: 'hidden' });
    expect(r.headers.get('cache-control')).toBe('no-store');
  });

  it('lists passkeys and browsers (current first-class flag) with active phones only', async () => {
    const r = await call('/api/me');
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({
      email: 'me@x.test',
      passkeys: [{ id: 'c1', createdAt: 10, lastUsedAt: 20 }],
      browsers: [
        { id: 'b1', label: 'Chrome on Linux', lastSeenAt: NOW, current: true, phones: [{ id: 'd1', name: 'Pixel 9', lastSeenAt: 30 }] },
        { id: 'b2', label: 'Firefox on Windows', lastSeenAt: NOW - 5, current: false, phones: [] },
      ],
    });
  });
});

describe('POST /api/auth/signout', () => {
  it('deletes the session, clears only the session cookie, keeps the browser', async () => {
    const r = await signout();
    expect(r.status).toBe(204);
    expect(r.headers.get('set-cookie')).toBe('__Host-tbt_session=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0');
    expect(await count('SELECT count(*) AS n FROM web_sessions WHERE id = ?', 's1')).toBe(0);
    expect(await count('SELECT count(*) AS n FROM browsers WHERE id = ?', 'b1')).toBe(1);
    expect(await count('SELECT count(*) AS n FROM devices WHERE id = ?', 'd1')).toBe(1);
  });

  it('cancels open and claimed pairing codes and their pending devices for this browser only', async () => {
    await signout();
    expect(await count("SELECT count(*) AS n FROM pairing_codes WHERE browser_id = 'b1'")).toBe(0);
    expect(await count("SELECT count(*) AS n FROM devices WHERE id = 'd2'")).toBe(0);
    expect(await count("SELECT count(*) AS n FROM pairing_codes WHERE id = 'p3'")).toBe(1);
    expect(await count("SELECT count(*) AS n FROM devices WHERE id = 'd3'")).toBe(1);
  });

  it('rejects a missing or foreign Origin (401) and a non-JSON body (415)', async () => {
    expect((await signout({ 'Content-Type': 'application/json' })).status).toBe(401);
    expect((await signout({ Origin: 'https://evil.test', 'Content-Type': 'application/json' })).status).toBe(401);
    expect((await signout({ Origin: 'https://tbt.test', 'Content-Type': 'text/plain' })).status).toBe(415);
    expect(await count('SELECT count(*) AS n FROM web_sessions')).toBe(1);
  });

  it('calls the relay revoke hook with the web session id', async () => {
    const calls: unknown[] = [];
    const relay = {
      idFromName: (n: string) => ({ name: n }),
      get: (id: { name: string }) => ({
        fetch: async (url: string, init: RequestInit) => {
          calls.push({ id: id.name, url, method: init.method, body: init.body });
          return new Response(null, { status: 204 });
        },
      }),
    };
    const r = await handle(
      new Request('https://tbt.test/api/auth/signout', {
        method: 'POST',
        headers: { Cookie: `${SESSION_COOKIE}=${TOKEN}`, Origin: 'https://tbt.test', 'Content-Type': 'application/json' },
        body: '{}',
      }),
      { ...env, RELAY: relay } as unknown as Env,
      routes,
    );
    expect(r.status).toBe(204);
    expect(calls).toEqual([{ id: 'u1', url: 'https://relay/internal/revoke', method: 'POST', body: '{"webSessionId":"s1"}' }]);
  });
});

describe('revoke', () => {
  it('is skipped without RELAY', async () => {
    await expect(revoke(env, 'u1', { deviceId: 'd1' })).resolves.toBeUndefined();
  });

  it('posts the payload to the per-account relay object', async () => {
    const calls: unknown[] = [];
    const relay = {
      idFromName: (n: string) => ({ name: n }),
      get: (id: { name: string }) => ({
        fetch: async (url: string, init: RequestInit) => {
          calls.push({ id: id.name, url, method: init.method, body: init.body });
          return new Response(null, { status: 204 });
        },
      }),
    };
    await revoke({ ...env, RELAY: relay } as unknown as Env, 'u1', { browserId: 'b2' });
    expect(calls).toEqual([{ id: 'u1', url: 'https://relay/internal/revoke', method: 'POST', body: '{"browserId":"b2"}' }]);
  });

  it('bounds the wait with a timeout signal and warns on a non-2xx reply', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let signal: AbortSignal | undefined;
    const relay = {
      idFromName: (n: string) => n,
      get: () => ({
        fetch: async (_url: string, init: RequestInit) => {
          signal = init.signal ?? undefined;
          return new Response(null, { status: 500 });
        },
      }),
    };
    await revoke({ ...env, RELAY: relay } as unknown as Env, 'u1', { deviceId: 'd1' });
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('swallows relay errors (best-effort)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const relay = { idFromName: (n: string) => n, get: () => ({ fetch: async () => { throw new Error('down'); } }) };
    await expect(revoke({ ...env, RELAY: relay } as unknown as Env, 'u1', { all: true })).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
