// Shared authentication for account routes and the companion relay entry (ADR 0024,
// android-app ADR 0021). Token hashing lives only here.
import { SESSION_COOKIE, readCookie } from './cookies';
import { sha256 } from './crypto';
import type { AccountEnv } from './gate';
import { sameOrigin } from './origin';
import { REFRESH_EVERY_MS, SESSION_TTL_MS } from './session';

/** A phone's devices.last_seen_at is bumped at most this often. */
export const DEVICE_SEEN_EVERY_MS = 3600_000;

export type BrowserAuth = { userId: string; webSessionId: string; browserId: string; sessionCreatedAt: number };
export type PhoneAuth = { userId: string; deviceId: string; browserId: string };

function isUpgrade(req: Request): boolean {
  return req.headers.get('Upgrade')?.toLowerCase() === 'websocket';
}

/**
 * The signed-in browser, or null. State-changing requests and WebSocket upgrades must carry
 * `Origin` exactly equal to SITE_ORIGIN. Refreshes the idle expiry at most daily.
 */
export async function authBrowser(env: AccountEnv, req: Request, now = Date.now()): Promise<BrowserAuth | null> {
  const token = readCookie(req, SESSION_COOKIE);
  if (!token) return null;
  if ((req.method !== 'GET' || isUpgrade(req)) && !sameOrigin(req, env)) return null;
  const row = await env.DB.prepare(
    'SELECT id, user_id, browser_id, created_at, last_seen_at FROM web_sessions WHERE token_hash = ? AND expires_at > ?',
  )
    .bind(await sha256(token), now)
    .first<{ id: string; user_id: string; browser_id: string; created_at: number; last_seen_at: number }>();
  if (!row) return null;
  if (now - row.last_seen_at >= REFRESH_EVERY_MS) {
    await env.DB.batch([
      env.DB.prepare('UPDATE web_sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?').bind(now, now + SESSION_TTL_MS, row.id),
      env.DB.prepare('UPDATE users SET last_active_at = ? WHERE id = ?').bind(now, row.user_id),
      env.DB.prepare('UPDATE browsers SET last_seen_at = ? WHERE id = ?').bind(now, row.browser_id),
    ]);
  }
  return { userId: row.user_id, webSessionId: row.id, browserId: row.browser_id, sessionCreatedAt: row.created_at };
}

/** The paired phone for a bearer device token, or null. Only `active` devices count. */
export async function authPhone(env: AccountEnv, token: string, now = Date.now()): Promise<PhoneAuth | null> {
  if (!token) return null;
  const row = await env.DB.prepare(
    `SELECT d.id, d.user_id, d.browser_id, d.last_seen_at, u.last_active_at
       FROM devices d JOIN users u ON u.id = d.user_id
      WHERE d.token_hash = ? AND d.status = 'active'`,
  )
    .bind(await sha256(token))
    .first<{ id: string; user_id: string; browser_id: string; last_seen_at: number; last_active_at: number }>();
  if (!row) return null;
  const bumps = [];
  if (now - row.last_seen_at >= DEVICE_SEEN_EVERY_MS) {
    bumps.push(env.DB.prepare('UPDATE devices SET last_seen_at = ? WHERE id = ?').bind(now, row.id));
  }
  if (now - row.last_active_at >= REFRESH_EVERY_MS) {
    bumps.push(env.DB.prepare('UPDATE users SET last_active_at = ? WHERE id = ?').bind(now, row.user_id));
  }
  if (bumps.length > 0) await env.DB.batch(bumps);
  return { userId: row.user_id, deviceId: row.id, browserId: row.browser_id };
}

/** True when the body is declared as JSON (CSRF guard with the Origin check). */
export function requireJson(req: Request): boolean {
  const type = req.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
  return type === 'application/json';
}
