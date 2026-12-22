// Worker entry for trail-braking-trainer. Only /api/* reaches this code (assets
// `run_worker_first: ['/api/*']`); everything else is served as static assets (ADR 0020).
import { runRetention } from './auth/retention';
import type { Env } from './env';
import { apiJson } from './http';
import { routes, type Route } from './routes';

export async function handle(req: Request, env: Env, table: readonly Route[]): Promise<Response> {
  const { pathname } = new URL(req.url);
  if (pathname !== '/api' && !pathname.startsWith('/api/')) return env.ASSETS.fetch(req);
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
