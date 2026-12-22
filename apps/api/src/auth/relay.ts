// GET /api/relay: authenticated entry to the companion relay Durable Object (android-app's
// Worker, ADR 0021). Auth happens here so the relay needs no database; it refuses ids it was
// recently told were revoked (revoke.ts). The DO's 101 response is returned unwrapped: a
// WebSocket response cannot be rebuilt with extra headers.
import type { Request as CfRequest } from '@cloudflare/workers-types';
import { apiJson } from '../http';
import type { AccountEnv } from './gate';
import { authBrowser, authPhone } from './verify';

export const RELAY_PROTOCOL = 'tbt.companion.v1';
const BEARER = 'bearer.';

export async function handleRelay(req: Request, env: AccountEnv): Promise<Response> {
  if (req.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return apiJson({ error: 'upgrade_required' }, 426);
  if (!env.RELAY) return apiJson({ error: 'unavailable' }, 503);
  const offered = (req.headers.get('Sec-WebSocket-Protocol') ?? '').split(',').map((p) => p.trim());
  if (!offered.includes(RELAY_PROTOCOL)) return apiJson({ error: 'protocol' }, 400);

  // Phone: bearer device token in the subprotocol list (never in the URL); no Origin check,
  // the token is not ambient. Browser: session cookie + exact Origin.
  const bearer = offered.find((p) => p.startsWith(BEARER));
  const headers = new Headers(req.headers);
  for (const name of [...headers.keys()]) if (name.startsWith('x-tbt-')) headers.delete(name);
  headers.delete('Cookie');
  headers.delete('Authorization');
  headers.set('Sec-WebSocket-Protocol', RELAY_PROTOCOL);

  let userId: string;
  if (bearer !== undefined) {
    const phone = await authPhone(env, bearer.slice(BEARER.length));
    if (!phone) return apiJson({ error: 'unauthorized' }, 401);
    userId = phone.userId;
    headers.set('X-Tbt-Role', 'phone');
    headers.set('X-Tbt-Device', phone.deviceId);
    headers.set('X-Tbt-Browser', phone.browserId);
  } else {
    const browser = await authBrowser(env, req);
    if (!browser) return apiJson({ error: 'unauthorized' }, 401);
    userId = browser.userId;
    headers.set('X-Tbt-Role', 'browser');
    headers.set('X-Tbt-Session', browser.webSessionId);
    headers.set('X-Tbt-Browser', browser.browserId);
  }
  headers.set('X-Tbt-User', userId);

  const stub = env.RELAY.get(env.RELAY.idFromName(userId));
  const forwarded = new Request(req, { headers });
  return (await stub.fetch(forwarded as unknown as CfRequest)) as unknown as Response;
}

/** The current browser's devices and their status, for the relay lease check (ADR 0021). */
export async function handleDevices(req: Request, env: AccountEnv): Promise<Response> {
  const auth = await authBrowser(env, req);
  if (!auth) return apiJson({ error: 'signed_out' }, 401);
  const { results } = await env.DB.prepare('SELECT id AS deviceId, status FROM devices WHERE browser_id = ? ORDER BY created_at')
    .bind(auth.browserId)
    .all<{ deviceId: string; status: string }>();
  return apiJson(results, 200);
}
