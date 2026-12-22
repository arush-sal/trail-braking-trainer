// Account cookies (ADR 0024). Both are `__Host-` cookies with fixed attributes. Max-Age is the
// browser cap (400 days); the session's real lifetime is its D1 `expires_at`.

export const SESSION_COOKIE = '__Host-tbt_session';
export const BROWSER_COOKIE = '__Host-tbt_browser';
export const COOKIE_MAX_AGE_S = 400 * 86400;

/** A Set-Cookie value; `maxAgeS = 0` clears the cookie. */
export function setCookie(name: string, value: string, maxAgeS: number): string {
  return `${name}=${value}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAgeS}`;
}

export function readCookie(req: Request, name: string): string | null {
  const header = req.headers.get('Cookie');
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}
