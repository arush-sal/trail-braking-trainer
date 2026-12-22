import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../env';
import { handle } from '../index';
import { routes } from '../routes';
import { softAuthenticator } from '../test/authenticator';
import { startD1, type TestD1 } from '../test/d1';
import { CHAL_COOKIE } from './challenge';
import { SESSION_COOKIE } from './cookies';
import { sha256 } from './crypto';
import { SESSION_TTL_MS } from './session';

const ORIGIN = 'https://tbt.test';
let t: TestD1;
let base: Env;
beforeAll(async () => {
  t = await startD1();
  base = { ASSETS: { fetch: vi.fn() }, DB: t.db, SITE_ORIGIN: ORIGIN, ACCOUNTS_MODE: 'on' } as unknown as Env;
});
afterAll(async () => {
  await t.close();
});

const A = 'session-token-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const B = 'session-token-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
async function seed(created = Date.now()) {
  for (const table of ['users', 'auth_challenges']) await t.db.prepare(`DELETE FROM ${table}`).run();
  const ins = (sql: string, ...v: unknown[]) => t.db.prepare(sql).bind(...v);
  await t.db.batch([
    ins('INSERT INTO users (id, email, created_at, last_active_at) VALUES (?, ?, ?, ?)', 'u1', 'me@x.test', 0, created),
    ins('INSERT INTO users (id, email, created_at, last_active_at) VALUES (?, ?, ?, ?)', 'u2', 'other@x.test', 0, created),
    ins('INSERT INTO browsers (id, user_id, label, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)', 'b1', 'u1', 'x', 0, created),
    ins('INSERT INTO browsers (id, user_id, label, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)', 'b2', 'u2', 'y', 0, created),
    ins(
      'INSERT INTO web_sessions (id, user_id, browser_id, token_hash, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      's1', 'u1', 'b1', await sha256(A), created, created, created + SESSION_TTL_MS,
    ),
    ins(
      'INSERT INTO web_sessions (id, user_id, browser_id, token_hash, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      's2', 'u2', 'b2', await sha256(B), created, created, created + SESSION_TTL_MS,
    ),
  ]);
}
beforeEach(() => seed());

const cookieOf = (r: Response, name: string) => r.headers.getSetCookie().find((c) => c.startsWith(`${name}=`))?.split(';')[0] ?? '';
const post = (path: string, body: unknown, cookie = '', headers: Record<string, string> = {}) =>
  handle(
    new Request(`${ORIGIN}${path}`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...headers },
      body: JSON.stringify(body),
    }),
    base,
    routes,
  );
const count = async (sql: string, ...v: unknown[]) => (await t.db.prepare(sql).bind(...v).first<{ n: number }>())!.n;

/** Registers a new soft authenticator for the session `token`. Returns it and the verify response. */
async function register(token = A, uv = true) {
  const auth = await softAuthenticator(ORIGIN, 'tbt.test');
  const o = await post('/api/auth/passkey/register/options', {}, `${SESSION_COOKIE}=${token}`);
  expect(o.status).toBe(200);
  const options = (await o.json()) as PublicKeyCredentialCreationOptionsJSON;
  const response = await auth.register(options, { uv });
  const v = await post('/api/auth/passkey/register/verify', { response }, `${SESSION_COOKIE}=${token}; ${cookieOf(o, CHAL_COOKIE)}`);
  return { auth, options, response, v, chal: cookieOf(o, CHAL_COOKIE) };
}
async function login(auth: Awaited<ReturnType<typeof softAuthenticator>>, opts: { uv?: boolean; wrongKey?: boolean } = {}) {
  const o = await post('/api/auth/passkey/login/options', {});
  expect(o.status).toBe(200);
  const response = await auth.login((await o.json()) as PublicKeyCredentialRequestOptionsJSON, opts);
  const v = await post('/api/auth/passkey/login/verify', { response }, cookieOf(o, CHAL_COOKIE));
  return { v, response, chal: cookieOf(o, CHAL_COOKIE) };
}

describe('passkey registration', () => {
  it('needs a recent sign-in', async () => {
    await seed(Date.now() - 16 * 60_000);
    const r = await post('/api/auth/passkey/register/options', {}, `${SESSION_COOKIE}=${A}`);
    expect(r.status).toBe(403);
    expect(await r.json()).toEqual({ error: 'reauth' });
  });

  it('needs a session, the exact Origin and JSON', async () => {
    expect((await post('/api/auth/passkey/register/options', {})).status).toBe(401);
    expect((await post('/api/auth/passkey/register/options', {}, `${SESSION_COOKIE}=${A}`, { Origin: 'https://evil.test' })).status).toBe(401);
    expect((await post('/api/auth/passkey/register/options', {}, `${SESSION_COOKIE}=${A}`, { 'Content-Type': 'text/plain' })).status).toBe(415);
  });

  it('offers options for this RP and user, discoverable, UV required, excluding existing keys', async () => {
    const first = await register();
    expect(first.v.status).toBe(200);
    const o = await post('/api/auth/passkey/register/options', {}, `${SESSION_COOKIE}=${A}`);
    const options = (await o.json()) as PublicKeyCredentialCreationOptionsJSON;
    expect(options.rp).toEqual({ name: 'Trail Braking Trainer', id: 'tbt.test' });
    expect(options.user.name).toBe('me@x.test');
    expect(options.user.id).toBe(Buffer.from('u1').toString('base64url'));
    expect(options.authenticatorSelection).toMatchObject({ residentKey: 'required', userVerification: 'required' });
    expect(options.attestation).toBe('none');
    expect(options.excludeCredentials?.map((c) => c.id)).toEqual([first.auth.credentialId]);
    expect(cookieOf(o, CHAL_COOKIE)).not.toBe('');
  });

  it('stores the credential and lists it in /api/me', async () => {
    const { v, auth } = await register();
    expect(await v.json()).toEqual({ id: auth.credentialId });
    const row = await t.db.prepare('SELECT user_id, counter FROM passkeys WHERE credential_id = ?').bind(auth.credentialId).first();
    expect(row).toEqual({ user_id: 'u1', counter: 0 });
    const me = await handle(new Request(`${ORIGIN}/api/me`, { headers: { Cookie: `${SESSION_COOKIE}=${A}` } }), base, routes);
    expect(((await me.json()) as { passkeys: { id: string }[] }).passkeys.map((p) => p.id)).toEqual([auth.credentialId]);
  });

  it('rejects a response without user verification', async () => {
    const { v } = await register(A, false);
    expect(v.status).toBe(400);
    expect(await count('SELECT count(*) AS n FROM passkeys')).toBe(0);
  });

  it("refuses another user's challenge and a replayed response", async () => {
    const auth = await softAuthenticator(ORIGIN, 'tbt.test');
    const o = await post('/api/auth/passkey/register/options', {}, `${SESSION_COOKIE}=${A}`);
    const response = await auth.register((await o.json()) as PublicKeyCredentialCreationOptionsJSON);
    const chal = cookieOf(o, CHAL_COOKIE);
    expect((await post('/api/auth/passkey/register/verify', { response }, `${SESSION_COOKIE}=${B}; ${chal}`)).status).toBe(400);
    expect(await count('SELECT count(*) AS n FROM passkeys')).toBe(0);

    const ok = await register();
    expect(ok.v.status).toBe(200);
    const replay = await post('/api/auth/passkey/register/verify', { response: ok.response }, `${SESSION_COOKIE}=${A}; ${ok.chal}`);
    expect(replay.status).toBe(400);
  });

  it('a credential id already stored is 409', async () => {
    const { auth } = await register();
    const o = await post('/api/auth/passkey/register/options', {}, `${SESSION_COOKIE}=${A}`);
    const response = await auth.register((await o.json()) as PublicKeyCredentialCreationOptionsJSON);
    const r = await post('/api/auth/passkey/register/verify', { response }, `${SESSION_COOKIE}=${A}; ${cookieOf(o, CHAL_COOKIE)}`);
    expect(r.status).toBe(409);
  });
});

describe('passkey sign-in', () => {
  it('signs in with a discoverable passkey and bumps counter and last_used_at', async () => {
    const { auth } = await register();
    const { v } = await login(auth);
    expect(v.status).toBe(200);
    expect(await v.json()).toEqual({ ok: true });
    expect(v.headers.getSetCookie().some((c) => c.startsWith(`${SESSION_COOKIE}=`) && !c.includes('Max-Age=0'))).toBe(true);
    const row = await t.db.prepare('SELECT counter, last_used_at FROM passkeys').first<{ counter: number; last_used_at: number | null }>();
    expect(row!.counter).toBe(1);
    expect(row!.last_used_at).not.toBeNull();
  });

  it('rejects no UV, a wrong key, an unknown credential and a replayed assertion', async () => {
    const { auth } = await register();
    expect((await login(auth, { uv: false })).v.status).toBe(401);
    expect((await login(auth, { wrongKey: true })).v.status).toBe(401);
    const stranger = await softAuthenticator(ORIGIN, 'tbt.test');
    expect((await login(stranger)).v.status).toBe(401);
    const ok = await login(auth);
    expect(ok.v.status).toBe(200);
    const replay = await post('/api/auth/passkey/login/verify', { response: ok.response }, ok.chal);
    expect(replay.status).toBe(401);
    expect(await count("SELECT count(*) AS n FROM web_sessions WHERE user_id = 'u1'")).toBe(2);
  });

  it('of two assertions verified at once, only one signs in (conditional counter update)', async () => {
    const { auth } = await register();
    const pairs = [];
    for (let i = 0; i < 2; i++) {
      const o = await post('/api/auth/passkey/login/options', {});
      pairs.push({ response: await auth.login((await o.json()) as PublicKeyCredentialRequestOptionsJSON), chal: cookieOf(o, CHAL_COOKIE) });
    }
    const results = await Promise.all(pairs.map((p) => post('/api/auth/passkey/login/verify', { response: p.response }, p.chal)));
    expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
    expect(await count("SELECT count(*) AS n FROM web_sessions WHERE user_id = 'u1'")).toBe(2);
  });

  it('requires the user handle and it must match the account', async () => {
    const { auth } = await register();
    for (const userHandle of [undefined, Buffer.from('u2').toString('base64url')]) {
      const o = await post('/api/auth/passkey/login/options', {});
      const response = await auth.login((await o.json()) as PublicKeyCredentialRequestOptionsJSON);
      const tampered = { ...response, response: { ...response.response, userHandle } };
      const r = await post('/api/auth/passkey/login/verify', { response: tampered }, cookieOf(o, CHAL_COOKIE));
      expect(r.status, String(userHandle)).toBe(401);
    }
  });

  it('options are rate limited per IP and then write nothing', async () => {
    const RL_AUTH = { limit: async () => ({ success: false }) };
    const r = await handle(
      new Request(`${ORIGIN}/api/auth/passkey/login/options`, { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json' }, body: '{}' }),
      { ...base, RL_AUTH } as Env,
      routes,
    );
    expect(r.status).toBe(429);
    expect(await count('SELECT count(*) AS n FROM auth_challenges')).toBe(0);
  });

  it('options and verify need the exact Origin', async () => {
    expect((await post('/api/auth/passkey/login/options', {}, '', { Origin: 'https://evil.test' })).status).toBe(403);
    expect((await post('/api/auth/passkey/login/verify', { response: {} }, '', { Origin: 'https://evil.test' })).status).toBe(403);
  });
});

describe('POST /api/auth/passkey/remove', () => {
  it('removes the own passkey', async () => {
    const { auth } = await register();
    const r = await post('/api/auth/passkey/remove', { id: auth.credentialId }, `${SESSION_COOKIE}=${A}`);
    expect(r.status).toBe(204);
    expect(await count('SELECT count(*) AS n FROM passkeys')).toBe(0);
  });

  it("404s another user's passkey and keeps it", async () => {
    const { auth } = await register();
    expect((await post('/api/auth/passkey/remove', { id: auth.credentialId }, `${SESSION_COOKIE}=${B}`)).status).toBe(404);
    expect(await count('SELECT count(*) AS n FROM passkeys')).toBe(1);
  });

  it('needs the exact Origin and JSON', async () => {
    const { auth } = await register();
    expect((await post('/api/auth/passkey/remove', { id: auth.credentialId }, `${SESSION_COOKIE}=${A}`, { Origin: 'https://evil.test' })).status).toBe(401);
    expect((await post('/api/auth/passkey/remove', { id: auth.credentialId }, `${SESSION_COOKIE}=${A}`, { 'Content-Type': 'text/plain' })).status).toBe(415);
    expect(await count('SELECT count(*) AS n FROM passkeys')).toBe(1);
  });
});
