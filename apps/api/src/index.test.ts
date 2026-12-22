import { describe, expect, it, vi } from 'vitest';
import type { Env } from './env';
import { handle } from './index';
import type { Route } from './routes';

const assets = { fetch: vi.fn(async () => new Response('asset', { status: 200 })) };
const env = { ASSETS: assets } as unknown as Env;
const ok: Route['handler'] = async () => new Response('ok', { status: 200 });

describe('handle', () => {
  it('404s unknown /api paths with API headers', async () => {
    const r = await handle(new Request('https://x.test/api/nope'), env, []);
    expect(r.status).toBe(404);
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(r.headers.get('content-security-policy')).toBe("default-src 'none'; frame-ancestors 'none'");
    expect(await r.json()).toEqual({ error: 'not_found' });
  });

  it('405s a wrong method with Allow and API headers', async () => {
    const r = await handle(new Request('https://x.test/api/t', { method: 'GET' }), env, [
      { path: '/api/t', methods: ['POST'], handler: ok },
    ]);
    expect(r.status).toBe(405);
    expect(r.headers.get('allow')).toBe('POST');
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('runs the matching route handler', async () => {
    const r = await handle(new Request('https://x.test/api/t', { method: 'POST' }), env, [
      { path: '/api/t', methods: ['POST'], handler: ok },
    ]);
    expect(await r.text()).toBe('ok');
  });

  it('matches paths exactly (no prefix or trailing-slash match)', async () => {
    const table: Route[] = [{ path: '/api/t', methods: ['POST'], handler: ok }];
    expect((await handle(new Request('https://x.test/api/t/', { method: 'POST' }), env, table)).status).toBe(404);
    expect((await handle(new Request('https://x.test/api/tx', { method: 'POST' }), env, table)).status).toBe(404);
  });

  it('passes non-/api paths to ASSETS', async () => {
    assets.fetch.mockClear();
    const r = await handle(new Request('https://x.test/train'), env, []);
    expect(assets.fetch).toHaveBeenCalledTimes(1);
    expect(await r.text()).toBe('asset');
  });

  it('500s with API headers when a handler throws, without leaking the error', async () => {
    const boom: Route['handler'] = async () => { throw new Error('secret detail'); };
    const r = await handle(new Request('https://x.test/api/t', { method: 'POST' }), env, [
      { path: '/api/t', methods: ['POST'], handler: boom },
    ]);
    expect(r.status).toBe(500);
    expect(await r.text()).not.toContain('secret detail');
    expect(r.headers.get('cache-control')).toBe('no-store');
  });
});
