import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../env';
import { handle } from '../index';
import { routes } from '../routes';
import { startD1, type TestD1 } from '../test/d1';
import { MAIL_ENV, fakeMailgun, installFakeFetch, type Mailed } from '../test/fakeFetch';

let t: TestD1;
let base: Env;
let mails: Mailed[];
let mailStatus = 200;
let fake: { restore(): void };

beforeAll(async () => {
  t = await startD1();
  base = { ASSETS: { fetch: vi.fn() }, DB: t.db, SITE_ORIGIN: 'https://tbt.test', ACCOUNTS_MODE: 'on', ...MAIL_ENV } as unknown as Env;
});
afterAll(async () => {
  await t.close();
});
beforeEach(async () => {
  mails = [];
  mailStatus = 200;
  fake = installFakeFetch({ 'https://api.mailgun.net/v3/': fakeMailgun(mails, () => mailStatus) });
  for (const table of ['users', 'email_links', 'email_sends', 'auth_challenges']) await t.db.prepare(`DELETE FROM ${table}`).run();
});
afterEach(() => fake.restore());

const post = (path: string, body: unknown, { env = base, headers = {} as Record<string, string> } = {}) =>
  handle(
    new Request(`https://tbt.test${path}`, {
      method: 'POST',
      headers: { Origin: 'https://tbt.test', 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.7', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
    env,
    routes,
  );
const start = (email: unknown, opts?: Parameters<typeof post>[2]) => post('/api/auth/email/start', { email }, opts);
const tokenFrom = (mail: Mailed) => /#t=([A-Za-z0-9_-]{43})/.exec(mail.text)?.[1] ?? '';
const count = async (sql: string, ...v: unknown[]) => (await t.db.prepare(sql).bind(...v).first<{ n: number }>())!.n;

describe('POST /api/auth/email/start', () => {
  it('sends one link mail and stores only the token hash', async () => {
    const r = await start('me@x.test');
    expect(r.status).toBe(202);
    expect(await r.json()).toEqual({ ok: true });
    expect(mails).toHaveLength(1);
    expect(mails[0].to).toBe('me@x.test');
    expect(mails[0].subject).toBe('Sign in to Trail Braking Trainer');
    expect(mails[0].text).toContain('https://tbt.test/account/email#t=');
    expect(mails[0].text).toContain('15 minutes');
    const token = tokenFrom(mails[0]);
    expect(token).toHaveLength(43);
    const rows = (await t.db.prepare('SELECT * FROM email_links').all<Record<string, unknown>>()).results;
    expect(rows).toHaveLength(1);
    expect(Object.values(rows[0])).not.toContain(token);
    expect(rows[0].purpose).toBe('signin');
  });

  it('is 202 for unknown and known addresses alike, and creates no user', async () => {
    await t.db.prepare('INSERT INTO users (id, email, created_at, last_active_at) VALUES (?, ?, ?, ?)').bind('u1', 'known@x.test', 0, 0).run();
    const a = await start('known@x.test');
    const b = await start('unknown@x.test');
    expect([a.status, b.status]).toEqual([202, 202]);
    expect(await a.json()).toEqual(await b.json());
    expect(await count('SELECT count(*) AS n FROM users')).toBe(1);
  });

  it('normalizes the address', async () => {
    await start('  Me@X.Test ');
    expect(mails[0].to).toBe('me@x.test');
  });

  it('rejects a bad address (400), non-JSON (415), foreign Origin (403), oversized body (413)', async () => {
    for (const bad of ['', 'nope', 'a@b', 'a b@x.test', 'a@x.test\nBcc: z@y.test', 42, null, `${'a'.repeat(250)}@x.test`]) {
      expect((await start(bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await post('/api/auth/email/start', 'email=me@x.test', { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } })).status).toBe(415);
    expect((await start('me@x.test', { headers: { Origin: 'https://evil.test' } })).status).toBe(403);
    expect((await post('/api/auth/email/start', { email: 'me@x.test', pad: 'x'.repeat(5000) })).status).toBe(413);
    expect((await post('/api/auth/email/start', '{not json')).status).toBe(400);
    expect(mails).toHaveLength(0);
  });

  it('skips a 6th mail to one address within an hour, still 202', async () => {
    for (let i = 0; i < 6; i++) expect((await start('me@x.test')).status).toBe(202);
    expect(mails).toHaveLength(5);
  });

  it('holds the per-address limit under parallel requests', async () => {
    const statuses = await Promise.all(Array.from({ length: 12 }, () => start('me@x.test')));
    expect(statuses.every((r) => r.status === 202)).toBe(true);
    expect(mails).toHaveLength(5);
  });

  it('skips mail past the daily cap, still 202', async () => {
    const env = { ...base, EMAIL_DAILY_CAP: '2' } as Env;
    for (const e of ['a@x.test', 'b@x.test', 'c@x.test']) expect((await start(e, { env })).status).toBe(202);
    expect(mails.map((m) => m.to)).toEqual(['a@x.test', 'b@x.test']);
  });

  it('429s when the per-IP limit says no, keyed on CF-Connecting-IP', async () => {
    const keys: string[] = [];
    const RL_EMAIL = { limit: async ({ key }: { key: string }) => (keys.push(key), { success: false }) };
    const r = await start('me@x.test', { env: { ...base, RL_EMAIL } as Env });
    expect(r.status).toBe(429);
    expect(keys).toEqual(['203.0.113.7']);
    expect(mails).toHaveLength(0);
  });

  it('keys IPv6 clients by their /64, like feedback', async () => {
    const keys: string[] = [];
    const RL_EMAIL = { limit: async ({ key }: { key: string }) => (keys.push(key), { success: true }) };
    await start('me@x.test', { env: { ...base, RL_EMAIL } as Env, headers: { 'CF-Connecting-IP': '2001:db8:1:2:3:4:5:6' } });
    expect(keys).toEqual(['2001:db8:1:2::/64']);
  });

  it('503 without mail config, 502 when Mailgun fails', async () => {
    const noMail = { ...base, MAILGUN_API_KEY: undefined } as Env;
    expect((await start('me@x.test', { env: noMail })).status).toBe(503);
    mailStatus = 500;
    expect((await start('me@x.test')).status).toBe(502);
  });

  it('is gated like every account route', async () => {
    expect((await start('me@x.test', { env: { ...base, ACCOUNTS_MODE: 'off' } as Env })).status).toBe(404);
  });
});


describe('POST /api/auth/email/peek and /finish', () => {
  const linkFor = async (email: string) => {
    await start(email);
    return tokenFrom(mails[mails.length - 1]);
  };
  const peek = (token: unknown, opts?: Parameters<typeof post>[2]) => post('/api/auth/email/peek', { token }, opts);
  const finish = (token: unknown, opts?: Parameters<typeof post>[2]) => post('/api/auth/email/finish', { token }, opts);

  it('peek shows the email and purpose without consuming the link', async () => {
    const token = await linkFor('me@x.test');
    for (let i = 0; i < 2; i++) {
      const r = await peek(token);
      expect(r.status).toBe(200);
      expect(await r.json()).toEqual({ email: 'me@x.test', purpose: 'signin' });
    }
    expect(await count('SELECT count(*) AS n FROM email_links')).toBe(1);
  });

  it('finish creates the user once and signs in; the link then dies', async () => {
    const token = await linkFor('new@x.test');
    const r = await finish(token);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true });
    const cookies = r.headers.getSetCookie();
    expect(cookies.some((c) => c.startsWith('__Host-tbt_session='))).toBe(true);
    expect(cookies.some((c) => c.startsWith('__Host-tbt_browser='))).toBe(true);
    expect(await count("SELECT count(*) AS n FROM users WHERE email = 'new@x.test'")).toBe(1);
    expect(await count('SELECT count(*) AS n FROM web_sessions')).toBe(1);
    expect((await finish(token)).status).toBe(404);
    expect((await peek(token)).status).toBe(404);
  });

  it('parallel finishes of one link yield exactly one session', async () => {
    const token = await linkFor('me@x.test');
    const statuses = (await Promise.all([finish(token), finish(token), finish(token)])).map((r) => r.status).sort();
    expect(statuses).toEqual([200, 404, 404]);
    expect(await count('SELECT count(*) AS n FROM web_sessions')).toBe(1);
  });

  it('an expired or unknown link is 404', async () => {
    const token = await linkFor('me@x.test');
    await t.db.prepare('UPDATE email_links SET expires_at = ?').bind(Date.now() - 1).run();
    expect((await peek(token)).status).toBe(404);
    expect((await finish(token)).status).toBe(404);
    expect((await finish('x'.repeat(43))).status).toBe(404);
    expect((await finish(42)).status).toBe(400);
  });

  it('a mixed-case address signs in to the same account', async () => {
    await t.db.prepare('INSERT INTO users (id, email, created_at, last_active_at) VALUES (?, ?, ?, ?)').bind('u1', 'me@x.test', 0, 0).run();
    const r = await finish(await linkFor('  ME@X.test'));
    expect(r.status).toBe(200);
    expect(await count('SELECT count(*) AS n FROM users')).toBe(1);
    expect(await count("SELECT count(*) AS n FROM web_sessions WHERE user_id = 'u1'")).toBe(1);
  });

  it('a google-confirm link without the challenge cookie is 404 and stays unused', async () => {
    const { sha256 } = await import('./crypto');
    const token = 'g'.repeat(43);
    await t.db
      .prepare('INSERT INTO email_links (token_hash, email, purpose, expires_at) VALUES (?, ?, ?, ?)')
      .bind(await sha256(token), 'me@x.test', 'google-confirm', Date.now() + 60_000)
      .run();
    expect((await finish(token)).status).toBe(404);
    expect(await count('SELECT count(*) AS n FROM email_links')).toBe(1);
    expect(await count('SELECT count(*) AS n FROM web_sessions')).toBe(0);
  });

  it('peek and finish require the exact Origin and JSON', async () => {
    const token = await linkFor('me@x.test');
    expect((await peek(token, { headers: { Origin: 'https://evil.test' } })).status).toBe(403);
    expect((await finish(token, { headers: { Origin: 'https://evil.test' } })).status).toBe(403);
    expect((await finish(token, { headers: { 'Content-Type': 'text/plain' } })).status).toBe(415);
    expect(await count('SELECT count(*) AS n FROM web_sessions')).toBe(0);
  });
});
