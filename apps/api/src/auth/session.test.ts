/// <reference types="node" />
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startD1, type TestD1 } from '../test/d1';
import { BROWSER_COOKIE, COOKIE_MAX_AGE_S, SESSION_COOKIE, readCookie, setCookie } from './cookies';
import { randomSecret, sha256, timingSafeEqual } from './crypto';
import type { AccountEnv } from './gate';
import { SESSION_TTL_MS, browserLabel, startSession } from './session';

let t: TestD1;
let env: AccountEnv;
beforeAll(async () => {
  t = await startD1();
  env = { DB: t.db, SITE_ORIGIN: 'https://tbt.test' } as unknown as AccountEnv;
});
afterAll(async () => {
  await t.close();
});
beforeEach(async () => {
  await t.db.prepare('DELETE FROM users').run();
});

const NOW = 1_800_000_000_000;
async function addUser(id: string, lastActive = 0): Promise<void> {
  await t.db.prepare('INSERT INTO users (id, email, created_at, last_active_at) VALUES (?, ?, ?, ?)').bind(id, `${id}@x.test`, 0, lastActive).run();
}
const cookieValue = (setCookies: string[], name: string) =>
  setCookies.find((c) => c.startsWith(`${name}=`))?.split(';')[0].slice(name.length + 1);
const reqWith = (cookie?: string, ua = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/159.0 Safari/537.36') =>
  new Request('https://tbt.test/api/x', { headers: { ...(cookie ? { Cookie: cookie } : {}), 'User-Agent': ua } });

describe('crypto', () => {
  it('randomSecret is 43 base64url chars and unique', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 1000; i++) {
      const s = randomSecret();
      expect(s).toMatch(/^[A-Za-z0-9_-]{43}$/);
      seen.add(s);
    }
    expect(seen.size).toBe(1000);
  });

  it('sha256 is base64url SHA-256, matching node crypto', async () => {
    expect(await sha256('abc')).toBe(createHash('sha256').update('abc').digest('base64url'));
  });

  it('timingSafeEqual compares exactly', () => {
    expect(timingSafeEqual('abc', 'abc')).toBe(true);
    expect(timingSafeEqual('abc', 'abd')).toBe(false);
    expect(timingSafeEqual('abc', 'abcd')).toBe(false);
  });
});

describe('cookies', () => {
  it('setCookie has the fixed attributes', () => {
    expect(setCookie(SESSION_COOKIE, 'v', COOKIE_MAX_AGE_S)).toBe('__Host-tbt_session=v; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=34560000');
    expect(setCookie(SESSION_COOKIE, '', 0)).toBe('__Host-tbt_session=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0');
  });

  it('readCookie finds one cookie among many and ignores lookalikes', () => {
    const req = reqWith('x=1; __Host-tbt_session=abc; __Host-tbt_sessionx=zzz');
    expect(readCookie(req, SESSION_COOKIE)).toBe('abc');
    expect(readCookie(req, BROWSER_COOKIE)).toBeNull();
    expect(readCookie(reqWith(), SESSION_COOKIE)).toBeNull();
  });
});

describe('startSession', () => {
  it('stores only the token hash, sets both cookies and a 30-day expiry', async () => {
    await addUser('u1');
    const s = await startSession(env, reqWith(), 'u1', NOW);
    const token = cookieValue(s.setCookies, SESSION_COOKIE);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(cookieValue(s.setCookies, BROWSER_COOKIE)).toBe(s.browserId);
    for (const c of s.setCookies) expect(c).toContain('; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=34560000');
    const row = await t.db.prepare('SELECT * FROM web_sessions WHERE id = ?').bind(s.sessionId).first<Record<string, unknown>>();
    expect(row).not.toBeNull();
    expect(Object.values(row!)).not.toContain(token);
    expect(row!.token_hash).toBe(await sha256(token!));
    expect(row!.expires_at).toBe(NOW + SESSION_TTL_MS);
    expect(row!.browser_id).toBe(s.browserId);
  });

  it('bumps users.last_active_at so a returning idle user is not pruned', async () => {
    await addUser('u1', 5);
    await startSession(env, reqWith(), 'u1', NOW);
    const u = await t.db.prepare('SELECT last_active_at FROM users WHERE id = ?').bind('u1').first<{ last_active_at: number }>();
    expect(u!.last_active_at).toBe(NOW);
  });

  it('reuses the browser cookie of the same user without setting it again', async () => {
    await addUser('u1');
    const first = await startSession(env, reqWith(), 'u1', NOW);
    const again = await startSession(env, reqWith(`${BROWSER_COOKIE}=${first.browserId}`), 'u1', NOW + 1000);
    expect(again.browserId).toBe(first.browserId);
    expect(cookieValue(again.setCookies, BROWSER_COOKIE)).toBeUndefined();
    const b = await t.db.prepare('SELECT last_seen_at FROM browsers WHERE id = ?').bind(first.browserId).first<{ last_seen_at: number }>();
    expect(b!.last_seen_at).toBe(NOW + 1000);
  });

  it('shared PC: a browser cookie of another user gets a new id', async () => {
    await addUser('ua');
    await addUser('ub');
    const a = await startSession(env, reqWith(), 'ua', NOW);
    const b = await startSession(env, reqWith(`${BROWSER_COOKIE}=${a.browserId}`), 'ub', NOW);
    expect(b.browserId).not.toBe(a.browserId);
    expect(cookieValue(b.setCookies, BROWSER_COOKIE)).toBe(b.browserId);
    const owner = await t.db.prepare('SELECT user_id FROM browsers WHERE id = ?').bind(a.browserId).first<{ user_id: string }>();
    expect(owner!.user_id).toBe('ua');
  });

  it('an unknown browser cookie value gets a new id', async () => {
    await addUser('u1');
    const s = await startSession(env, reqWith(`${BROWSER_COOKIE}=not-a-real-id`), 'u1', NOW);
    expect(s.browserId).not.toBe('not-a-real-id');
    expect(cookieValue(s.setCookies, BROWSER_COOKIE)).toBe(s.browserId);
  });

  it('signing in again deletes the session this browser presented, even another user\'s', async () => {
    await addUser('ua');
    await addUser('ub');
    const a = await startSession(env, reqWith(), 'ua', NOW);
    const aToken = cookieValue(a.setCookies, SESSION_COOKIE);
    const b = await startSession(env, reqWith(`${SESSION_COOKIE}=${aToken}; ${BROWSER_COOKIE}=${a.browserId}`), 'ub', NOW);
    const ids = (await t.db.prepare('SELECT id FROM web_sessions ORDER BY id').all<{ id: string }>()).results.map((r) => r.id);
    expect(ids).toEqual([b.sessionId]);
  });

  it('labels the browser from its User-Agent', async () => {
    await addUser('u1');
    const s = await startSession(env, reqWith(undefined, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0'), 'u1', NOW);
    const b = await t.db.prepare('SELECT label FROM browsers WHERE id = ?').bind(s.browserId).first<{ label: string }>();
    expect(b!.label).toBe('Firefox on Windows');
  });
});

describe('browserLabel', () => {
  it.each([
    ['Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36', 'Chrome on Linux'],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36 Edg/159.0.0.0', 'Edge on Windows'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Safari/605.1.15', 'Safari on macOS'],
    ['Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0', 'Firefox on Linux'],
    ['Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36', 'Chrome on Android'],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Mobile/15E148 Safari/604.1', 'Safari on iOS'],
    ['Mozilla/5.0 (X11; CrOS x86_64 15000.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36', 'Chrome on ChromeOS'],
  ])('%s -> %s', (ua, label) => {
    expect(browserLabel(ua)).toBe(label);
  });

  it('falls back to Browser', () => {
    expect(browserLabel(null)).toBe('Browser');
    expect(browserLabel('curl/8.0')).toBe('Browser');
  });
});
