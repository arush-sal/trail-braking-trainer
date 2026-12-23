import { readFileSync } from 'node:fs';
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

  describe('the analytics script (ADR 0009, R-043)', () => {
    const csp = /^\s*Content-Security-Policy:\s*(.+)$/m.exec(readFileSync(new URL('../../web/public/_headers', import.meta.url), 'utf8'))![1]!;
    const page = async (path: string, status = 200) => {
      const site = { fetch: async () => new Response(status === 304 ? null : 'site', { status, headers: { 'Content-Security-Policy': csp, 'Cache-Control': 'no-cache', ETag: '"e"', 'X-Content-Type-Options': 'nosniff' } }) };
      return handle(new Request(`https://x.test${path}`), { ASSETS: site } as unknown as Env, []);
    };

    it.each(['/account', '/account/', '/account/email', '/pair', '/pair/', '/pair?x=1'])('is neither injected nor allowed on %s, where links carry codes', async (path) => {
      const r = await page(path);
      expect(r.headers.get('cache-control')).toBe('no-cache, no-transform');
      expect(csp).toContain('cloudflareinsights');
      // Everything else in the policy stays as it is.
      expect(r.headers.get('content-security-policy')).toBe(csp.replace(' https://static.cloudflareinsights.com', '').replace(' https://cloudflareinsights.com', ''));
      expect(r.headers.get('content-security-policy')).not.toContain('cloudflareinsights');
      expect([r.status, r.headers.get('etag'), r.headers.get('x-content-type-options'), await r.text()]).toEqual([200, '"e"', 'nosniff', 'site']);
    });

    it('a page the browser still has (304) gets the same headers', async () => {
      const r = await page('/account/email', 304);
      expect(r.status).toBe(304);
      expect(r.headers.get('cache-control')).toBe('no-cache, no-transform');
    });

    it.each(['/train', '/accounts', '/pairing', '/privacy'])('stays on %s', async (path) => {
      const r = await page(path);
      expect(r.headers.get('content-security-policy')).toBe(csp);
      expect(r.headers.get('cache-control')).toBe('no-cache');
    });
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
