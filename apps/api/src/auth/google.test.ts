import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../env';
import { handle } from '../index';
import { routes } from '../routes';
import { startD1, type TestD1 } from '../test/d1';
import { MAIL_ENV, fakeMailgun, installFakeFetch, type Mailed } from '../test/fakeFetch';
import { GOOGLE_ENV, fakeGoogle } from '../test/google';
import { CHAL_COOKIE, GCONF_COOKIE } from './challenge';

const ORIGIN = 'https://tbt.test';
const REDIRECT = `${ORIGIN}/api/auth/google/callback`;
let t: TestD1;
let base: Env;
let idp: Awaited<ReturnType<typeof fakeGoogle>>;
let mails: Mailed[];
let fake: { restore(): void };

beforeAll(async () => {
  t = await startD1();
  idp = await fakeGoogle(REDIRECT);
  base = { ASSETS: { fetch: vi.fn() }, DB: t.db, SITE_ORIGIN: ORIGIN, ACCOUNTS_MODE: 'on', ...MAIL_ENV, ...GOOGLE_ENV } as unknown as Env;
});
afterAll(async () => {
  await t.close();
});
beforeEach(async () => {
  mails = [];
  idp.setTokenStatus(200);
  idp.setTokenFault('none');
  fake = installFakeFetch({ ...idp.routes, 'https://api.mailgun.net/v3/': fakeMailgun(mails) });
  for (const table of ['users', 'auth_challenges', 'email_links', 'email_sends']) await t.db.prepare(`DELETE FROM ${table}`).run();
});
afterEach(() => fake.restore());

const get = (path: string, cookie = '', env: Env = base) =>
  handle(new Request(`${ORIGIN}${path}`, { headers: cookie ? { Cookie: cookie } : {} }), env, routes);
const cookieNamed = (r: Response, name: string) => r.headers.getSetCookie().find((c) => c.startsWith(`${name}=`))?.split(';')[0] ?? '';
const chalCookie = (r: Response) => cookieNamed(r, CHAL_COOKIE);
const gconfCookie = (r: Response) => cookieNamed(r, GCONF_COOKIE);
const count = async (sql: string, ...v: unknown[]) => (await t.db.prepare(sql).bind(...v).first<{ n: number }>())!.n;

/** start -> Google consent with `claims` -> callback. Returns the callback response. */
async function signIn(claims: Record<string, unknown> = {}, tamper: { state?: string; dropCookie?: boolean } = {}) {
  const s = await get('/api/auth/google/start');
  const { code, state } = idp.authorize(s.headers.get('location')!, claims);
  const cookie = tamper.dropCookie ? '' : chalCookie(s);
  return get(`/api/auth/google/callback?code=${code}&state=${tamper.state ?? state}`, cookie);
}
const isSignedIn = (r: Response) => r.headers.getSetCookie().some((c) => c.startsWith('__Host-tbt_session=') && !c.includes('Max-Age=0'));

describe('GET /api/auth/google/start', () => {
  it('redirects to Google with PKCE S256, state, nonce and scope, and sets the challenge cookie', async () => {
    const r = await get('/api/auth/google/start');
    expect(r.status).toBe(302);
    expect(r.headers.get('cache-control')).toBe('no-store');
    const url = new URL(r.headers.get('location')!);
    expect(url.origin + url.pathname).toBe(GOOGLE_ENV.GOOGLE_AUTH_URL);
    const p = url.searchParams;
    expect(p.get('client_id')).toBe(GOOGLE_ENV.GOOGLE_CLIENT_ID);
    expect(p.get('redirect_uri')).toBe(REDIRECT);
    expect(p.get('response_type')).toBe('code');
    expect(p.get('scope')).toBe('openid email');
    expect(p.get('code_challenge_method')).toBe('S256');
    for (const k of ['state', 'nonce', 'code_challenge']) expect(p.get(k), k).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(r.headers.getSetCookie().find((c) => c.startsWith(`${CHAL_COOKIE}=`))).toMatch(/HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=600$/);
    const row = await t.db.prepare('SELECT kind, value FROM auth_challenges').first<{ kind: string; value: string }>();
    expect(row).toEqual({ kind: 'oauth', value: p.get('state') });
  });

  it('a client over the per-IP limit is sent back and writes nothing', async () => {
    const keys: string[] = [];
    const RL_AUTH = { limit: async ({ key }: { key: string }) => (keys.push(key), { success: false }) };
    const r = await handle(new Request(`${ORIGIN}/api/auth/google/start`, { headers: { 'CF-Connecting-IP': '198.51.100.7' } }), { ...base, RL_AUTH } as Env, routes);
    expect(r.headers.get('location')).toBe('/account?error=google');
    expect(keys).toEqual(['198.51.100.7']);
    expect(await count('SELECT count(*) AS n FROM auth_challenges')).toBe(0);
  });

  it('redirects with an error when Google is not configured', async () => {
    const r = await get('/api/auth/google/start', '', { ...base, GOOGLE_CLIENT_ID: undefined } as Env);
    expect(r.status).toBe(302);
    expect(r.headers.get('location')).toBe('/account?error=google');
  });
});

describe('GET /api/auth/google/callback', () => {
  it('signs in a new Gmail user, links the sub and redirects to /account', async () => {
    const r = await signIn();
    expect(r.status).toBe(302);
    expect(r.headers.get('location')).toBe('/account');
    expect(isSignedIn(r)).toBe(true);
    const u = await t.db.prepare('SELECT email, google_sub FROM users').first();
    expect(u).toEqual({ email: 'racer@gmail.com', google_sub: 'g-sub-1' });
    expect(await count('SELECT count(*) AS n FROM auth_challenges')).toBe(0);
  });

  it('a known sub signs in even after the Google email changed', async () => {
    await signIn();
    const r = await signIn({ email: 'renamed@gmail.com' });
    expect(isSignedIn(r)).toBe(true);
    expect(await count('SELECT count(*) AS n FROM users')).toBe(1);
  });

  it('a Workspace (hd) email links to the existing user with that email', async () => {
    await t.db.prepare('INSERT INTO users (id, email, created_at, last_active_at) VALUES (?, ?, ?, ?)').bind('u1', 'me@team.test', 0, 0).run();
    const r = await signIn({ sub: 'g-ws', email: 'me@team.test', hd: 'team.test' });
    expect(isSignedIn(r)).toBe(true);
    expect(await t.db.prepare('SELECT google_sub FROM users WHERE id = ?').bind('u1').first()).toEqual({ google_sub: 'g-ws' });
  });

  it('does not replace a different Google account already linked to that email', async () => {
    await t.db.prepare('INSERT INTO users (id, email, google_sub, created_at, last_active_at) VALUES (?, ?, ?, ?, ?)').bind('u1', 'racer@gmail.com', 'g-old', 0, 0).run();
    const r = await signIn({ sub: 'g-new' });
    expect(r.headers.get('location')).toBe('/account?error=google');
    expect(isSignedIn(r)).toBe(false);
    expect(await t.db.prepare('SELECT google_sub FROM users').first()).toEqual({ google_sub: 'g-old' });
  });

  it('rejects a bad state, a missing challenge cookie and a replayed callback', async () => {
    for (const tamper of [{ state: 'x'.repeat(43) }, { dropCookie: true }]) {
      const r = await signIn({}, tamper);
      expect(r.headers.get('location'), JSON.stringify(tamper)).toBe('/account?error=google');
      expect(isSignedIn(r)).toBe(false);
    }
    const s = await get('/api/auth/google/start');
    const { code, state } = idp.authorize(s.headers.get('location')!);
    const first = await get(`/api/auth/google/callback?code=${code}&state=${state}`, chalCookie(s));
    expect(isSignedIn(first)).toBe(true);
    const replay = await get(`/api/auth/google/callback?code=${code}&state=${state}`, chalCookie(s));
    expect(replay.headers.get('location')).toBe('/account?error=google');
    expect(await count('SELECT count(*) AS n FROM users')).toBe(1);
  });

  it.each([
    ['wrong aud', { aud: 'someone-else' }],
    ['wrong iss', { iss: 'https://evil.test' }],
    ['wrong nonce', { nonce: 'n'.repeat(43) }],
    ['foreign azp', { azp: 'other-client.apps.googleusercontent.com' }],
    ['several audiences without azp', { aud: [GOOGLE_ENV.GOOGLE_CLIENT_ID, 'other-client'] }],
    ['unverified email', { email_verified: false }],
    ['missing email', { email: undefined }],
    ['expired token', { _sign: { expired: true } }],
    ['foreign signing key', { _sign: { foreignKey: true } }],
  ])('rejects an ID token with %s', async (_name, claims) => {
    const r = await signIn(claims);
    expect(r.headers.get('location')).toBe('/account?error=google');
    expect(isSignedIn(r)).toBe(false);
    expect(await count('SELECT count(*) AS n FROM users')).toBe(0);
  });

  it('sends the user back with an error when the token endpoint fails', async () => {
    idp.setTokenStatus(500);
    const r = await signIn();
    expect(r.headers.get('location')).toBe('/account?error=google');
    expect(await count('SELECT count(*) AS n FROM users')).toBe(0);
  });

  it.each(['network', 'html'] as const)('redirects with an error and clears the cookie on a token-endpoint %s fault', async (fault) => {
    idp.setTokenFault(fault);
    const r = await signIn();
    expect(r.status).toBe(302);
    expect(r.headers.get('location')).toBe('/account?error=google');
    expect(r.headers.getSetCookie().some((c) => c.startsWith(`${CHAL_COOKIE}=;`) && c.endsWith('Max-Age=0'))).toBe(true);
  });

  it('consumes the challenge even when the state is wrong (no retry with the right state)', async () => {
    const s = await get('/api/auth/google/start');
    const { code, state } = idp.authorize(s.headers.get('location')!);
    const bad = await get(`/api/auth/google/callback?code=${code}&state=${'x'.repeat(43)}`, chalCookie(s));
    expect(bad.headers.get('location')).toBe('/account?error=google');
    const retry = await get(`/api/auth/google/callback?code=${code}&state=${state}`, chalCookie(s));
    expect(retry.headers.get('location')).toBe('/account?error=google');
    expect(await count('SELECT count(*) AS n FROM users')).toBe(0);
  });

  it('treats an hd that does not match the email domain as non-authoritative', async () => {
    await t.db.prepare('INSERT INTO users (id, email, created_at, last_active_at) VALUES (?, ?, ?, ?)').bind('u1', 'me@corp.test', 0, 0).run();
    const r = await signIn({ sub: 'g-h', email: 'me@corp.test', hd: 'evil.test' });
    expect(r.headers.get('location')).toBe('/account?google=check-email');
    expect(isSignedIn(r)).toBe(false);
    expect(await t.db.prepare('SELECT google_sub FROM users WHERE id = ?').bind('u1').first()).toEqual({ google_sub: null });
  });

  it('is gated like every account route', async () => {
    expect((await get('/api/auth/google/start', '', { ...base, ACCOUNTS_MODE: 'off' } as Env)).status).toBe(404);
  });
});

describe('google-confirm (non-authoritative email)', () => {
  const tokenFrom = (m: Mailed) => /#t=([A-Za-z0-9_-]{43})/.exec(m.text)?.[1] ?? '';
  const finish = (token: string, cookie: string) =>
    handle(
      new Request(`${ORIGIN}/api/auth/email/finish`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
        body: JSON.stringify({ token }),
      }),
      base,
      routes,
    );
  const corp = { sub: 'g-corp', email: 'me@corp.test' };

  it('mails a confirm link instead of signing in', async () => {
    const r = await signIn(corp);
    expect(r.headers.get('location')).toBe('/account?google=check-email');
    expect(isSignedIn(r)).toBe(false);
    expect(gconfCookie(r)).not.toBe('');
    expect(mails).toHaveLength(1);
    expect(mails[0].to).toBe('me@corp.test');
    expect(mails[0].subject).toBe('Confirm your Google sign-in');
    expect(await count('SELECT count(*) AS n FROM users')).toBe(0);
  });

  it('confirming in the starting browser links the sub and signs in', async () => {
    const r = await signIn(corp);
    const f = await finish(tokenFrom(mails[0]), gconfCookie(r));
    expect(f.status).toBe(200);
    expect(f.headers.getSetCookie().some((c) => c.startsWith('__Host-tbt_session='))).toBe(true);
    expect(await t.db.prepare('SELECT email, google_sub FROM users').first()).toEqual({ email: 'me@corp.test', google_sub: 'g-corp' });
    expect(await count('SELECT count(*) AS n FROM auth_challenges')).toBe(0);
  });

  it('links to an existing account with that email', async () => {
    await t.db.prepare('INSERT INTO users (id, email, created_at, last_active_at) VALUES (?, ?, ?, ?)').bind('u1', 'me@corp.test', 0, 0).run();
    const r = await signIn(corp);
    expect((await finish(tokenFrom(mails[0]), gconfCookie(r))).status).toBe(200);
    expect(await t.db.prepare('SELECT google_sub FROM users WHERE id = ?').bind('u1').first()).toEqual({ google_sub: 'g-corp' });
  });

  it('the link opened in another browser (no or wrong challenge cookie) links nothing', async () => {
    const r = await signIn(corp);
    const token = tokenFrom(mails[0]);
    expect((await finish(token, '')).status).toBe(404);
    expect((await finish(token, `${GCONF_COOKIE}=${'w'.repeat(43)}`)).status).toBe(404);
    expect(await count('SELECT count(*) AS n FROM users')).toBe(0);
    expect(await count('SELECT count(*) AS n FROM email_links')).toBe(1);
    expect((await finish(token, gconfCookie(r))).status).toBe(200);
  });

  it('after confirming, the next Google sign-in uses the sub directly', async () => {
    const r = await signIn(corp);
    await finish(tokenFrom(mails[0]), gconfCookie(r));
    const again = await signIn(corp);
    expect(again.headers.get('location')).toBe('/account');
    expect(isSignedIn(again)).toBe(true);
    expect(mails).toHaveLength(1);
  });

  it('applies the per-IP mail limit before creating a confirm challenge', async () => {
    const keys: string[] = [];
    const env = { ...base, RL_EMAIL: { limit: async ({ key }: { key: string }) => (keys.push(key), { success: false }) } } as unknown as Env;
    const s = await get('/api/auth/google/start', '', env);
    const { code, state } = idp.authorize(s.headers.get('location')!, corp);
    const r = await handle(
      new Request(`${ORIGIN}/api/auth/google/callback?code=${code}&state=${state}`, { headers: { Cookie: chalCookie(s), 'CF-Connecting-IP': '198.51.100.9' } }),
      env,
      routes,
    );
    expect(r.headers.get('location')).toBe('/account?error=google');
    expect(keys).toEqual(['198.51.100.9']);
    expect(mails).toHaveLength(0);
    expect(await count("SELECT count(*) AS n FROM auth_challenges WHERE kind = 'google-confirm'")).toBe(0);
  });

  it('refuses to replace a different Google account already linked to that email', async () => {
    await t.db.prepare('INSERT INTO users (id, email, google_sub, created_at, last_active_at) VALUES (?, ?, ?, ?, ?)').bind('u1', 'me@corp.test', 'g-old', 0, 0).run();
    const r = await signIn(corp);
    expect((await finish(tokenFrom(mails[0]), gconfCookie(r))).status).toBe(409);
    expect(await t.db.prepare('SELECT google_sub FROM users WHERE id = ?').bind('u1').first()).toEqual({ google_sub: 'g-old' });
  });

  it('a rate-limited Google retry keeps the earlier confirm link working (cookie jar applies every response)', async () => {
    const jar = new Map<string, string>();
    const keep = (r: Response) => {
      for (const c of r.headers.getSetCookie()) {
        const [pair] = c.split(';');
        const [name, value] = [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)];
        if (c.includes('Max-Age=0')) jar.delete(name);
        else jar.set(name, value);
      }
      return r;
    };
    const cookies = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const viaJar = async () => {
      const s = keep(await get('/api/auth/google/start', cookies()));
      const { code, state } = idp.authorize(s.headers.get('location')!, corp);
      return keep(await get(`/api/auth/google/callback?code=${code}&state=${state}`, cookies()));
    };
    expect((await viaJar()).headers.get('location')).toBe('/account?google=check-email');
    for (let i = 0; i < 3; i++) await t.db.prepare('INSERT INTO email_sends (email_hash, sent_at) SELECT email_hash, sent_at FROM email_sends').run();
    expect((await viaJar()).headers.get('location')).toBe('/account?google=check-email');
    expect(mails).toHaveLength(1);
    expect((await finish(tokenFrom(mails[0]), cookies())).status).toBe(200);
  });

  it('refuses to move a sub that another account already holds', async () => {
    const r = await signIn(corp);
    await t.db.prepare('INSERT INTO users (id, email, google_sub, created_at, last_active_at) VALUES (?, ?, ?, ?, ?)').bind('u9', 'other@x.test', 'g-corp', 0, 0).run();
    expect((await finish(tokenFrom(mails[0]), gconfCookie(r))).status).toBe(409);
    expect(await count("SELECT count(*) AS n FROM users WHERE email = 'me@corp.test'")).toBe(0);
  });
});
