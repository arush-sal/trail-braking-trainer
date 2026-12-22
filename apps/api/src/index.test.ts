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

  it('answers unknown pages with the site (index.html from ASSETS), for GET and HEAD', async () => {
    for (const method of ['GET', 'HEAD']) {
      assets.fetch.mockClear();
      const r = await handle(new Request('https://x.test/train?full=1', { method, headers: { 'If-None-Match': '"e"' } }), env, []);
      expect(assets.fetch).toHaveBeenCalledTimes(1);
      const asked = (assets.fetch.mock.calls[0] as unknown as [Request])[0];
      expect(asked.url).toBe('https://x.test/');
      expect(asked.method).toBe(method);
      expect(asked.headers.get('if-none-match')).toBe('"e"');
      expect(r.status).toBe(200); // returned as is, so the _headers rules (CSP, no-cache) stay on it
    }
  });

  it('404s a missing /assets/* file, uncached, instead of index.html', async () => {
    for (const path of ['/assets/App-old123.js', '/assets/core-old.wasm', '/assets/go-old.mp3']) {
      assets.fetch.mockClear();
      const r = await handle(new Request(`https://x.test${path}`), env, []);
      expect(r.status, path).toBe(404);
      expect(r.headers.get('cache-control')).toBe('no-store');
      expect(r.headers.get('content-type')).not.toContain('html');
      expect(assets.fetch).not.toHaveBeenCalled();
    }
  });

  it('405s other methods on pages', async () => {
    assets.fetch.mockClear();
    const r = await handle(new Request('https://x.test/train', { method: 'POST' }), env, []);
    expect(r.status).toBe(405);
    expect(r.headers.get('allow')).toBe('GET, HEAD');
    expect(assets.fetch).not.toHaveBeenCalled();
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
