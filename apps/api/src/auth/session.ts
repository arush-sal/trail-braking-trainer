// Browser sessions and the stable browser identity (ADR 0024). A browser id survives sign-out
// so a paired phone stays bound to it; it grants nothing without a session.
import { BROWSER_COOKIE, COOKIE_MAX_AGE_S, SESSION_COOKIE, readCookie, setCookie } from './cookies';
import { randomSecret, sha256 } from './crypto';
import type { AccountEnv } from './gate';
import { revoke } from './revoke';

export const SESSION_TTL_MS = 30 * 86400_000;
/** Session last_seen/expiry and users.last_active_at are bumped at most this often. */
export const REFRESH_EVERY_MS = 86400_000;

const BROWSERS: [RegExp, string][] = [
  [/Edg\//, 'Edge'],
  [/OPR\//, 'Opera'],
  [/Firefox\//, 'Firefox'],
  [/Chrome\//, 'Chrome'],
  [/Version\/[\d.]+.*Safari\//, 'Safari'],
];
const SYSTEMS: [RegExp, string][] = [
  [/Android/, 'Android'],
  [/iPhone|iPad|iPod/, 'iOS'],
  [/CrOS/, 'ChromeOS'],
  [/Windows/, 'Windows'],
  [/Macintosh|Mac OS X/, 'macOS'],
  [/Linux/, 'Linux'],
];

/** "<Browser> on <OS>" for the device list, or "Browser" when unknown. */
export function browserLabel(ua: string | null): string {
  if (!ua) return 'Browser';
  const browser = BROWSERS.find(([re]) => re.test(ua))?.[1];
  const os = SYSTEMS.find(([re]) => re.test(ua))?.[1];
  if (!browser) return 'Browser';
  return os ? `${browser} on ${os}` : browser;
}

/**
 * The browser row for this user: reuses the `__Host-tbt_browser` id when it belongs to the
 * same user, otherwise (absent, unknown, or another user's on a shared PC) creates a new one
 * and returns its Set-Cookie.
 */
export async function ensureBrowser(
  env: AccountEnv,
  req: Request,
  userId: string,
  now = Date.now(),
): Promise<{ browserId: string; setCookie?: string }> {
  const existing = readCookie(req, BROWSER_COOKIE);
  if (existing) {
    const reused = await env.DB.prepare('UPDATE browsers SET last_seen_at = ? WHERE id = ? AND user_id = ? RETURNING id')
      .bind(now, existing, userId)
      .first<{ id: string }>();
    if (reused) return { browserId: reused.id };
  }
  const browserId = crypto.randomUUID();
  await env.DB.prepare('INSERT INTO browsers (id, user_id, label, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)')
    .bind(browserId, userId, browserLabel(req.headers.get('User-Agent')), now, now)
    .run();
  return { browserId, setCookie: setCookie(BROWSER_COOKIE, browserId, COOKIE_MAX_AGE_S) };
}

/**
 * Signs this browser in as `userId`: browser row, session row, user activity, cookies. A session
 * cookie the browser still presents (its own or, on a shared PC, another user's) is ended first.
 */
export async function startSession(
  env: AccountEnv,
  req: Request,
  userId: string,
  now = Date.now(),
): Promise<{ sessionId: string; browserId: string; setCookies: string[] }> {
  const presented = readCookie(req, SESSION_COOKIE);
  if (presented) {
    const old = await env.DB.prepare('DELETE FROM web_sessions WHERE token_hash = ? RETURNING id, user_id')
      .bind(await sha256(presented))
      .first<{ id: string; user_id: string }>();
    if (old) await revoke(env, old.user_id, { webSessionId: old.id });
  }
  const browser = await ensureBrowser(env, req, userId, now);
  const token = randomSecret();
  const sessionId = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      'INSERT INTO web_sessions (id, user_id, browser_id, token_hash, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).bind(sessionId, userId, browser.browserId, await sha256(token), now, now, now + SESSION_TTL_MS),
    env.DB.prepare('UPDATE users SET last_active_at = ? WHERE id = ?').bind(now, userId),
  ]);
  const setCookies = [setCookie(SESSION_COOKIE, token, COOKIE_MAX_AGE_S)];
  if (browser.setCookie) setCookies.push(browser.setCookie);
  return { sessionId, browserId: browser.browserId, setCookies };
}
