// GET /api/me and POST /api/auth/signout (ADR 0024).
import { apiEmpty, apiJson } from '../http';
import { SESSION_COOKIE, setCookie } from './cookies';
import { accountsMode, type AccountEnv } from './gate';
import { revoke } from './revoke';
import { authBrowser, requireJson } from './verify';

/** 401 that tells the SPA whether to show Sign-in (`on`) or not (`hidden`). */
export function signedOut(env: AccountEnv): Response {
  return apiJson({ error: 'signed_out', mode: accountsMode(env) }, 401);
}

export async function handleMe(req: Request, env: AccountEnv): Promise<Response> {
  const auth = await authBrowser(env, req);
  if (!auth) return signedOut(env);
  const [user, passkeys, browsers, phones] = await env.DB.batch([
    env.DB.prepare('SELECT email FROM users WHERE id = ?').bind(auth.userId),
    env.DB.prepare('SELECT credential_id AS id, created_at AS createdAt, last_used_at AS lastUsedAt FROM passkeys WHERE user_id = ? ORDER BY created_at').bind(auth.userId),
    env.DB.prepare('SELECT id, label, last_seen_at AS lastSeenAt FROM browsers WHERE user_id = ? ORDER BY last_seen_at DESC').bind(auth.userId),
    env.DB.prepare(
      "SELECT id, browser_id AS browserId, name, last_seen_at AS lastSeenAt FROM devices WHERE user_id = ? AND status = 'active' ORDER BY created_at",
    ).bind(auth.userId),
  ]);
  const email = (user.results[0] as { email: string } | undefined)?.email;
  if (!email) return signedOut(env);
  const phoneRows = phones.results as { id: string; browserId: string; name: string; lastSeenAt: number }[];
  return apiJson(
    {
      email,
      passkeys: passkeys.results,
      browsers: (browsers.results as { id: string; label: string; lastSeenAt: number }[]).map((b) => ({
        ...b,
        current: b.id === auth.browserId,
        phones: phoneRows.filter((p) => p.browserId === b.id).map(({ id, name, lastSeenAt }) => ({ id, name, lastSeenAt })),
      })),
    },
    200,
  );
}

/**
 * Signs this browser out: deletes the session and cancels this browser's open or claimed
 * pairing codes (and their pending devices). Paired phones and the browser id stay.
 */
export async function handleSignout(req: Request, env: AccountEnv): Promise<Response> {
  if (!requireJson(req)) return apiJson({ error: 'unsupported_media_type' }, 415);
  const auth = await authBrowser(env, req);
  if (!auth) return signedOut(env);
  const openCodes = "browser_id = ? AND state IN ('open', 'claimed')";
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM devices WHERE status = 'pending' AND id IN (SELECT device_id FROM pairing_codes WHERE ${openCodes})`).bind(auth.browserId),
    env.DB.prepare(`DELETE FROM pairing_codes WHERE ${openCodes}`).bind(auth.browserId),
    env.DB.prepare('DELETE FROM web_sessions WHERE id = ?').bind(auth.webSessionId),
  ]);
  await revoke(env, auth.userId, { webSessionId: auth.webSessionId });
  return apiEmpty(204, { 'Set-Cookie': setCookie(SESSION_COOKIE, '', 0) });
}
