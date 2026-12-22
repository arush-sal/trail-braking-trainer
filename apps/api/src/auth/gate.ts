// Kill switch and origin gate for every account route (ADR 0024). Other /api routes
// (feedback, ADR 0020) are not gated. `hidden` serves the routes but the site shows no
// Sign-in link, so the owner can test on production before going public.
import type { D1Database } from '@cloudflare/workers-types';
import type { Env } from '../env';
import { apiJson } from '../http';
import type { Handler } from '../routes';

export type AccountsMode = 'off' | 'hidden' | 'on';
/** The environment an account handler sees: the gate has checked DB and SITE_ORIGIN. */
export type AccountEnv = Env & { DB: D1Database; SITE_ORIGIN: string };
export type AccountHandler = (req: Request, env: AccountEnv) => Promise<Response>;

export function accountsMode(env: Env): AccountsMode {
  return env.ACCOUNTS_MODE === 'hidden' || env.ACCOUNTS_MODE === 'on' ? env.ACCOUNTS_MODE : 'off';
}

function isAccountEnv(env: Env): env is AccountEnv {
  return env.DB !== undefined && typeof env.SITE_ORIGIN === 'string' && env.SITE_ORIGIN !== '';
}

/**
 * Wraps an account handler: 404 unless the mode is hidden/on, the DB binding exists and the
 * request origin is exactly SITE_ORIGIN (fails closed on missing config).
 */
export function accountRoute(handler: AccountHandler): Handler {
  return (req, env) => {
    if (accountsMode(env) === 'off' || !isAccountEnv(env) || new URL(req.url).origin !== env.SITE_ORIGIN) {
      return Promise.resolve(apiJson({ error: 'not_found' }, 404));
    }
    return handler(req, env);
  };
}
