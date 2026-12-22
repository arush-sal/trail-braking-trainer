// Exact-origin check for account requests (CSRF guard with the JSON content-type check).
import type { AccountEnv } from './gate';

export function sameOrigin(req: Request, env: AccountEnv): boolean {
  return req.headers.get('Origin') === env.SITE_ORIGIN;
}
