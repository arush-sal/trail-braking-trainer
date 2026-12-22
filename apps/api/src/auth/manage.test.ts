import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../env';
import { handle } from '../index';
import { routes } from '../routes';
import { startD1, type TestD1 } from '../test/d1';
import { SESSION_COOKIE } from './cookies';
import { sha256 } from './crypto';
import { SESSION_TTL_MS } from './session';

const ORIGIN = 'https://tbt.test';
let t: TestD1;
let base: Env;
const revokes: { user: string; body: unknown }[] = [];
const RELAY = {
  idFromName: (name: string) => ({ name }),
  get: (id: { name: string }) => ({
    fetch: async (_url: string, init: RequestInit) => {
      revokes.push({ user: id.name, body: JSON.parse(String(init.body)) });
      return new Response(null, { status: 204 });
    },
  }),
};
beforeAll(async () => {
  t = await startD1();
  base = { ASSETS: { fetch: vi.fn() }, DB: t.db, SITE_ORIGIN: ORIGIN, ACCOUNTS_MODE: 'on', RELAY } as unknown as Env;
});
afterAll(async () => {
  await t.close();
});

const S1 = 'session-token-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'; // u1 on b1
const S9 = 'session-token-zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz'; // u9 on b9
async function seed(signedInAt = Date.now()) {
  revokes.length = 0;
  for (const table of ['users', 'email_links', 'auth_challenges']) await t.db.prepare(`DELETE FROM ${table}`).run();
  const now = Date.now();
  const ins = (sql: string, ...v: unknown[]) => t.db.prepare(sql).bind(...v);
  const user = (id: string, email: string) => ins('INSERT INTO users (id, email, created_at, last_active_at) VALUES (?, ?, ?, ?)', id, email, 0, now);
  const brow = (id: string, uid: string) => ins('INSERT INTO browsers (id, user_id, label, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)', id, uid, 'x', 0, now);
  const sess = async (id: string, uid: string, bid: string, token: string) =>
    ins(
      'INSERT INTO web_sessions (id, user_id, browser_id, token_hash, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      id, uid, bid, await sha256(token), signedInAt, now, now + SESSION_TTL_MS,
    );
  const dev = (id: string, uid: string, bid: string) =>
    ins('INSERT INTO devices (id, user_id, browser_id, name, token_hash, status, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', id, uid, bid, 'Pixel', `th-${id}`, 'active', 0, now);
  await t.db.batch([
    user('u1', 'me@x.test'), user('u9', 'other@x.test'),
    brow('b1', 'u1'), brow('b2', 'u1'), brow('b9', 'u9'),
    await sess('s1', 'u1', 'b1', S1), await sess('s9', 'u9', 'b9', S9),
    dev('d1', 'u1', 'b1'), dev('d2', 'u1', 'b2'), dev('d9', 'u9', 'b9'),
    ins('INSERT INTO email_links (token_hash, email, purpose, expires_at) VALUES (?, ?, ?, ?)', 'l1', 'me@x.test', 'signin', now + 60_000),
    ins('INSERT INTO email_links (token_hash, email, purpose, expires_at) VALUES (?, ?, ?, ?)', 'l9', 'other@x.test', 'signin', now + 60_000),
    // google-confirm challenges name the account only by email, so they never cascade.
    ins("INSERT INTO auth_challenges (id, kind, value, extra, expires_at) VALUES (?, 'google-confirm', ?, ?, ?)", 'g1', 'sub-1', '{"email":"me@x.test"}', now + 60_000),
    ins("INSERT INTO auth_challenges (id, kind, value, extra, expires_at) VALUES (?, 'google-confirm', ?, ?, ?)", 'g9', 'sub-9', '{"email":"other@x.test"}', now + 60_000),
    ins("INSERT INTO auth_challenges (id, kind, value, user_id, browser_id, expires_at) VALUES (?, 'webauthn-reg', 'v', 'u1', 'b1', ?)", 'w1', now + 60_000),
    ins("INSERT INTO passkeys (credential_id, user_id, public_key, created_at) VALUES ('pk1', 'u1', 'k', 0), ('pk9', 'u9', 'k', 0)"),
    ins("INSERT INTO pairing_codes (id, code_hash, user_id, browser_id, state, expires_at) VALUES ('p1', 'c1', 'u1', 'b1', 'open', ?), ('p9', 'c9', 'u9', 'b9', 'open', ?)", now + 60_000, now + 60_000),
  ]);
}
beforeEach(() => seed());

const post = (path: string, body: unknown, headers: Record<string, string> = {}, session = S1) =>
  handle(
    new Request(`${ORIGIN}${path}`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: `${SESSION_COOKIE}=${session}`, ...headers },
      body: JSON.stringify(body),
    }),
    base,
    routes,
  );
const ids = async (table: string) => (await t.db.prepare(`SELECT id FROM ${table} ORDER BY id`).all<{ id: string }>()).results.map((r) => r.id);
const cleared = (r: Response) => r.headers.getSetCookie().filter((c) => c.endsWith('Max-Age=0')).map((c) => c.split('=')[0]).sort();

describe('POST /api/devices/phone/remove', () => {
  it('unpairs the own phone and tells the relay', async () => {
    expect((await post('/api/devices/phone/remove', { id: 'd2' })).status).toBe(204);
    expect(await ids('devices')).toEqual(['d1', 'd9']);
    expect(revokes).toEqual([{ user: 'u1', body: { deviceId: 'd2' } }]);
  });

  it("404s another user's phone, keeps it and revokes nothing", async () => {
    expect((await post('/api/devices/phone/remove', { id: 'd9' })).status).toBe(404);
    expect(await ids('devices')).toEqual(['d1', 'd2', 'd9']);
    expect(revokes).toEqual([]);
  });
});

describe('POST /api/devices/browser/remove', () => {
  it('removes another own browser with its phones and keeps this session', async () => {
    const r = await post('/api/devices/browser/remove', { id: 'b2' });
    expect(r.status).toBe(204);
    expect(cleared(r)).toEqual([]);
    expect(await ids('browsers')).toEqual(['b1', 'b9']);
    expect(await ids('devices')).toEqual(['d1', 'd9']);
    expect(await ids('web_sessions')).toEqual(['s1', 's9']);
    expect(revokes).toEqual([{ user: 'u1', body: { browserId: 'b2' } }]);
  });

  it('removing the current browser signs it out and clears its cookies', async () => {
    const r = await post('/api/devices/browser/remove', { id: 'b1' });
    expect(r.status).toBe(204);
    expect(cleared(r)).toEqual(['__Host-tbt_browser', '__Host-tbt_session']);
    expect(await ids('web_sessions')).toEqual(['s9']);
    expect(await ids('devices')).toEqual(['d2', 'd9']);
  });

  it("404s another user's browser and keeps it", async () => {
    expect((await post('/api/devices/browser/remove', { id: 'b9' })).status).toBe(404);
    expect(await ids('browsers')).toEqual(['b1', 'b2', 'b9']);
    expect(revokes).toEqual([]);
  });
});

describe('POST /api/account/delete', () => {
  it('deletes only this account, everything it owns and its email links, and clears every cookie', async () => {
    const r = await post('/api/account/delete', { email: ' ME@x.test ' });
    expect(r.status).toBe(204);
    expect(cleared(r)).toEqual(['__Host-tbt_browser', '__Host-tbt_chal', '__Host-tbt_gconf', '__Host-tbt_session']);
    expect(await ids('users')).toEqual(['u9']);
    for (const [table, left] of [['browsers', ['b9']], ['web_sessions', ['s9']], ['devices', ['d9']], ['pairing_codes', ['p9']], ['auth_challenges', ['g9']]] as const) expect(await ids(table), table).toEqual(left);
    expect((await t.db.prepare('SELECT credential_id FROM passkeys').all()).results).toEqual([{ credential_id: 'pk9' }]);
    expect((await t.db.prepare('SELECT token_hash FROM email_links').all()).results).toEqual([{ token_hash: 'l9' }]);
    expect(revokes).toEqual([{ user: 'u1', body: { all: true } }]);
  });

  it('needs the typed email to match and a sign-in within 15 minutes', async () => {
    for (const email of ['other@x.test', '', undefined]) expect((await post('/api/account/delete', { email })).status, String(email)).toBe(400);
    await seed(Date.now() - 16 * 60_000);
    const r = await post('/api/account/delete', { email: 'me@x.test' });
    expect(r.status).toBe(403);
    expect(await r.json()).toEqual({ error: 'reauth' });
    expect(await ids('users')).toEqual(['u1', 'u9']);
    expect(revokes).toEqual([]);
  });
});

describe('guards', () => {
  it.each([
    ['/api/devices/phone/remove', { id: 'd1' }],
    ['/api/devices/browser/remove', { id: 'b1' }],
    ['/api/account/delete', { email: 'me@x.test' }],
  ])('%s needs the exact Origin, JSON and a well-formed body', async (path, body) => {
    expect((await post(path, body, { Origin: 'https://evil.test' })).status).toBe(401);
    expect((await post(path, body, { 'Content-Type': 'text/plain' })).status).toBe(415);
    expect((await post(path, { id: 7, email: 7 })).status).toBe(400);
    expect(await ids('users')).toEqual(['u1', 'u9']);
    expect(await ids('devices')).toEqual(['d1', 'd2', 'd9']);
  });
});
