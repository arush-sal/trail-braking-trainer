// Single-use, server-side auth challenges (OAuth state + PKCE + nonce, WebAuthn challenges,
// Google email confirmation). The browser only holds the row id: in __Host-tbt_chal, or for a
// google-confirm challenge in its own __Host-tbt_gconf, so a later Google round trip (which
// rewrites __Host-tbt_chal) cannot strand an earlier confirmation link.
import { readCookie, setCookie } from './cookies';
import { randomSecret } from './crypto';
import type { AccountEnv } from './gate';

export const CHAL_COOKIE = '__Host-tbt_chal';
export const GCONF_COOKIE = '__Host-tbt_gconf';
export type ChallengeKind = 'oauth' | 'webauthn-reg' | 'webauthn-login' | 'google-confirm';
export type Challenge = { id: string; value: string; extra: Record<string, string>; userId: string | null; browserId: string | null };

export const cookieFor = (kind: ChallengeKind): string => (kind === 'google-confirm' ? GCONF_COOKIE : CHAL_COOKIE);
export const clearChallengeCookie = (name = CHAL_COOKIE): string => setCookie(name, '', 0);

export async function createChallenge(
  env: AccountEnv,
  kind: ChallengeKind,
  value: string,
  extra: Record<string, string>,
  ttlMs: number,
  now: number,
  owner: { userId?: string; browserId?: string } = {},
): Promise<{ id: string; setCookie: string }> {
  const id = randomSecret();
  await env.DB.prepare('INSERT INTO auth_challenges (id, kind, value, extra, user_id, browser_id, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(id, kind, value, JSON.stringify(extra), owner.userId ?? null, owner.browserId ?? null, now + ttlMs)
    .run();
  return { id, setCookie: setCookie(cookieFor(kind), id, Math.floor(ttlMs / 1000)) };
}

/** Consumes the cookie's challenge of this kind (one conditional DELETE), or null. */
export async function consumeChallenge(
  env: AccountEnv,
  req: Request,
  kind: ChallengeKind,
  now: number,
  id = readCookie(req, cookieFor(kind)),
): Promise<Challenge | null> {
  if (!id) return null;
  const row = await env.DB.prepare(
    'DELETE FROM auth_challenges WHERE id = ? AND kind = ? AND expires_at > ? RETURNING id, value, extra, user_id, browser_id',
  )
    .bind(id, kind, now)
    .first<{ id: string; value: string; extra: string | null; user_id: string | null; browser_id: string | null }>();
  if (!row) return null;
  return { id: row.id, value: row.value, extra: row.extra ? (JSON.parse(row.extra) as Record<string, string>) : {}, userId: row.user_id, browserId: row.browser_id };
}
