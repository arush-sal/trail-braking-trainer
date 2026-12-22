import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startD1, type TestD1 } from '../test/d1';
import { SESSION_COOKIE } from './cookies';
import { sha256 } from './crypto';
import type { AccountEnv } from './gate';
import { REFRESH_EVERY_MS, SESSION_TTL_MS } from './session';
import { DEVICE_SEEN_EVERY_MS, authBrowser, authPhone, requireJson } from './verify';

let t: TestD1;
let env: AccountEnv;
beforeAll(async () => {
  t = await startD1();
  env = { DB: t.db, SITE_ORIGIN: 'https://tbt.test' } as unknown as AccountEnv;
});
afterAll(async () => {
  await t.close();
});

const T0 = 1_800_000_000_000;
const TOKEN = 'session-token-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const PHONE = 'phone-token-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

beforeEach(async () => {
  await t.db.prepare('DELETE FROM users').run();
  await t.db.batch([
    t.db.prepare('INSERT INTO users (id, email, created_at, last_active_at) VALUES (?, ?, ?, ?)').bind('u1', 'a@x.test', 0, T0),
    t.db.prepare('INSERT INTO browsers (id, user_id, label, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)').bind('b1', 'u1', 'x', T0, T0),
    t.db
      .prepare('INSERT INTO web_sessions (id, user_id, browser_id, token_hash, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind('s1', 'u1', 'b1', await sha256(TOKEN), T0, T0, T0 + SESSION_TTL_MS),
    t.db
      .prepare('INSERT INTO devices (id, user_id, browser_id, name, token_hash, status, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind('d1', 'u1', 'b1', 'Pixel', await sha256(PHONE), 'active', T0, T0),
  ]);
});

type Opts = { method?: string; origin?: string; cookie?: string; upgrade?: boolean };
const req = ({ method = 'GET', origin, cookie = `${SESSION_COOKIE}=${TOKEN}`, upgrade }: Opts = {}) =>
  new Request('https://tbt.test/api/x', {
    method,
    headers: { Cookie: cookie, ...(origin ? { Origin: origin } : {}), ...(upgrade ? { Upgrade: 'websocket' } : {}) },
  });
const sessionRow = () => t.db.prepare('SELECT last_seen_at, expires_at FROM web_sessions WHERE id = ?').bind('s1').first<{ last_seen_at: number; expires_at: number }>();
const userActive = async () => (await t.db.prepare('SELECT last_active_at FROM users WHERE id = ?').bind('u1').first<{ last_active_at: number }>())!.last_active_at;

describe('authBrowser', () => {
  it('accepts a valid GET without Origin', async () => {
    expect(await authBrowser(env, req(), T0 + 1)).toEqual({ userId: 'u1', webSessionId: 's1', browserId: 'b1', sessionCreatedAt: T0 });
  });

  it('rejects a missing, unknown or expired session', async () => {
    expect(await authBrowser(env, req({ cookie: '' }), T0)).toBeNull();
    expect(await authBrowser(env, req({ cookie: `${SESSION_COOKIE}=nope` }), T0)).toBeNull();
    expect(await authBrowser(env, req(), T0 + SESSION_TTL_MS)).toBeNull();
  });

  it('origin must match exactly on state-changing requests', async () => {
    for (const origin of [undefined, 'https://tbt.test.evil.com', 'http://tbt.test', 'https://evil.test', 'null']) {
      expect(await authBrowser(env, req({ method: 'POST', origin }), T0), String(origin)).toBeNull();
    }
    expect(await authBrowser(env, req({ method: 'POST', origin: 'https://tbt.test' }), T0)).not.toBeNull();
    expect(await authBrowser(env, req({ method: 'DELETE', origin: 'https://tbt.test' }), T0)).not.toBeNull();
  });

  it('a websocket upgrade needs the exact Origin too', async () => {
    expect(await authBrowser(env, req({ upgrade: true }), T0)).toBeNull();
    expect(await authBrowser(env, req({ upgrade: true, origin: 'https://evil.test' }), T0)).toBeNull();
    expect(await authBrowser(env, req({ upgrade: true, origin: 'https://tbt.test' }), T0)).not.toBeNull();
  });

  it('refreshes last_seen, expiry and user activity at most daily', async () => {
    await authBrowser(env, req(), T0 + REFRESH_EVERY_MS - 1);
    expect(await sessionRow()).toEqual({ last_seen_at: T0, expires_at: T0 + SESSION_TTL_MS });
    expect(await userActive()).toBe(T0);

    const later = T0 + REFRESH_EVERY_MS;
    await authBrowser(env, req(), later);
    expect(await sessionRow()).toEqual({ last_seen_at: later, expires_at: later + SESSION_TTL_MS });
    expect(await userActive()).toBe(later);
  });
});

describe('authPhone', () => {
  it('accepts an active device token', async () => {
    expect(await authPhone(env, PHONE, T0 + 1)).toEqual({ userId: 'u1', deviceId: 'd1', browserId: 'b1' });
  });

  it('rejects unknown, empty, pending and denied tokens', async () => {
    expect(await authPhone(env, 'unknown', T0)).toBeNull();
    expect(await authPhone(env, '', T0)).toBeNull();
    for (const status of ['pending', 'denied']) {
      await t.db.prepare('UPDATE devices SET status = ? WHERE id = ?').bind(status, 'd1').run();
      expect(await authPhone(env, PHONE, T0), status).toBeNull();
    }
  });

  it('bumps device last_seen at most hourly and user activity at most daily', async () => {
    const seen = async () => (await t.db.prepare('SELECT last_seen_at FROM devices WHERE id = ?').bind('d1').first<{ last_seen_at: number }>())!.last_seen_at;
    await authPhone(env, PHONE, T0 + DEVICE_SEEN_EVERY_MS - 1);
    expect(await seen()).toBe(T0);
    await authPhone(env, PHONE, T0 + DEVICE_SEEN_EVERY_MS);
    expect(await seen()).toBe(T0 + DEVICE_SEEN_EVERY_MS);
    expect(await userActive()).toBe(T0);
    await authPhone(env, PHONE, T0 + REFRESH_EVERY_MS);
    expect(await userActive()).toBe(T0 + REFRESH_EVERY_MS);
  });
});

describe('requireJson', () => {
  it('accepts application/json with parameters only', () => {
    const r = (ct?: string) => new Request('https://tbt.test/', { method: 'POST', headers: ct ? { 'Content-Type': ct } : {} });
    expect(requireJson(r('application/json'))).toBe(true);
    expect(requireJson(r('Application/JSON; charset=utf-8'))).toBe(true);
    expect(requireJson(r('text/plain'))).toBe(false);
    expect(requireJson(r('application/jsonp'))).toBe(false);
    expect(requireJson(r())).toBe(false);
  });
});
