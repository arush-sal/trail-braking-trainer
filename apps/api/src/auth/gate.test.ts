import { describe, expect, it, vi } from 'vitest';
import type { Env } from '../env';
import { API_HEADERS, apiEmpty } from '../http';
import { handle } from '../index';
import type { Route } from '../routes';
import { accountRoute, accountsMode } from './gate';

const ok: Route['handler'] = async () => new Response('ok', { status: 200 });
const assets = { fetch: vi.fn(async (req: Request) => new Response(`asset:${new URL(req.url).pathname}`)) };
const envWith = (vars: Partial<Env>) => ({ ASSETS: assets, DB: {}, SITE_ORIGIN: 'https://tbt.test', ...vars }) as unknown as Env;
const table: Route[] = [
  { path: '/api/me', methods: ['GET'], handler: accountRoute(ok) },
  { path: '/api/other', methods: ['GET'], handler: ok },
];
const get = (url: string, env: Env) => handle(new Request(url), env, table);

describe('accountsMode', () => {
  it('is off unless explicitly hidden or on', () => {
    expect(accountsMode(envWith({}))).toBe('off');
    expect(accountsMode(envWith({ ACCOUNTS_MODE: 'off' }))).toBe('off');
    expect(accountsMode(envWith({ ACCOUNTS_MODE: 'yes' as Env['ACCOUNTS_MODE'] }))).toBe('off');
    expect(accountsMode(envWith({ ACCOUNTS_MODE: 'hidden' }))).toBe('hidden');
    expect(accountsMode(envWith({ ACCOUNTS_MODE: 'on' }))).toBe('on');
  });
});

describe('accountRoute gate', () => {
  it('404s account routes with API headers when off or unset', async () => {
    for (const mode of [undefined, 'off'] as const) {
      const r = await get('https://tbt.test/api/me', envWith({ ACCOUNTS_MODE: mode }));
      expect(r.status).toBe(404);
      for (const [k, v] of Object.entries(API_HEADERS)) expect(r.headers.get(k)).toBe(v);
      expect(await r.json()).toEqual({ error: 'not_found' });
    }
  });

  it('serves account routes when hidden or on', async () => {
    for (const mode of ['hidden', 'on'] as const) {
      const r = await get('https://tbt.test/api/me', envWith({ ACCOUNTS_MODE: mode }));
      expect(r.status).toBe(200);
    }
  });

  it('404s account routes on any other origin, or with no SITE_ORIGIN', async () => {
    for (const url of ['https://evil.test/api/me', 'http://tbt.test/api/me', 'https://tbt.test:8443/api/me']) {
      expect((await get(url, envWith({ ACCOUNTS_MODE: 'on' }))).status, url).toBe(404);
    }
    const noOrigin = envWith({ ACCOUNTS_MODE: 'on', SITE_ORIGIN: undefined });
    expect((await get('https://tbt.test/api/me', noOrigin)).status).toBe(404);
  });

  it('404s account routes when the DB binding is missing', async () => {
    const noDb = envWith({ ACCOUNTS_MODE: 'on', DB: undefined });
    expect((await get('https://tbt.test/api/me', noDb)).status).toBe(404);
  });

  it('leaves other api routes and static paths alone when off', async () => {
    const env = envWith({ ACCOUNTS_MODE: 'off' });
    expect((await get('https://tbt.test/api/other', env)).status).toBe(200);
    for (const path of ['/', '/train', '/account', '/assets/a.js']) {
      const r = await get(`https://tbt.test${path}`, env);
      expect(await r.text()).toBe(`asset:${path}`);
    }
  });
});

describe('apiEmpty', () => {
  it('has no body, the API headers and any extra headers', async () => {
    const r = apiEmpty(204, { 'Set-Cookie': 'a=b' });
    expect(r.status).toBe(204);
    expect(await r.text()).toBe('');
    for (const [k, v] of Object.entries(API_HEADERS)) expect(r.headers.get(k)).toBe(v);
    expect(r.headers.get('set-cookie')).toBe('a=b');
  });
});
