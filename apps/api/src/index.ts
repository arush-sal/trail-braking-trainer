// Worker entry for trail-braking-trainer (ADR 0020). Files that exist are served as static assets
// without running this code. It handles /api/* and requests that match no file: page paths get the
// site's index.html, and a missing /assets/* file gets an uncached 404.
import { runRetention } from './auth/retention';
import type { Env } from './env';
import { API_HEADERS, apiJson } from './http';
import { routes, type Route } from './routes';

/** Pages whose links carry a sign-in token or a pairing code. */
const CODE_PAGES = /^\/(account|pair)(\/|$)/;

/**
 * Keeps Cloudflare's Web Analytics script off a page (ADR 0009, ADR 0024): `no-transform` stops Cloudflare
 * from adding it, and the CSP without its two origins stops the browser from running it if one is added anyway.
 */
function withoutAnalytics(page: Response): Response {
  const r = new Response(page.body, page);
  r.headers.set('Cache-Control', 'no-cache, no-transform');
  const csp = r.headers.get('Content-Security-Policy');
  if (csp) r.headers.set('Content-Security-Policy', csp.replace(/ https:\/\/(static\.)?cloudflareinsights\.com/g, ''));
  return r;
}

/**
 * No file matched. /assets/* names are content-hashed and cached for a year, so index.html must never
 * stand in for one: a browser that asks an edge still on the previous version during a rollout would
 * keep that HTML as its script, core or clip. Pages return the ASSETS response unchanged, which keeps
 * the _headers rules (CSP, no-cache) on it, except for the analytics script above.
 */
async function unmatched(req: Request, env: Env, pathname: string): Promise<Response> {
  if (pathname.startsWith('/assets/')) return new Response('Not found', { status: 404, headers: API_HEADERS });
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return new Response(null, { status: 405, headers: { ...API_HEADERS, Allow: 'GET, HEAD' } });
  }
  const page = await env.ASSETS.fetch(new Request(new URL('/', req.url), { method: req.method, headers: req.headers }));
  return CODE_PAGES.test(pathname) ? withoutAnalytics(page) : page;
}

export async function handle(req: Request, env: Env, table: readonly Route[]): Promise<Response> {
  const { pathname } = new URL(req.url);
  if (pathname !== '/api' && !pathname.startsWith('/api/')) return unmatched(req, env, pathname);
  const route = table.find((r) => r.path === pathname);
  if (!route) return apiJson({ error: 'not_found' }, 404);
  if (!route.methods.includes(req.method)) return apiJson({ error: 'method_not_allowed' }, 405, { Allow: route.methods.join(', ') });
  try {
    return await route.handler(req, env);
  } catch {
    return apiJson({ error: 'internal' }, 500);
  }
}

export default {
  fetch(req: Request, env: Env): Promise<Response> {
    return handle(req, env, routes);
  },
  /** Daily cron trigger: account retention and pruning (ADR 0024). */
  scheduled(_event: unknown, env: Env, ctx: { waitUntil(p: Promise<unknown>): void }): void {
    ctx.waitUntil(runRetention(env, Date.now()));
  },
};
