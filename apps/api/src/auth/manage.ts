// Removing phones and browsers, and deleting the account (ADR 0024). Rows go first, then the
// relay is told to drop live sockets (best-effort, revoke.ts).
import { apiEmpty, apiJson } from '../http';
import { GCONF_COOKIE, clearChallengeCookie } from './challenge';
import { BROWSER_COOKIE, SESSION_COOKIE, setCookie } from './cookies';
import type { AccountEnv } from './gate';
import { readSessionPost } from './request';
import { revoke } from './revoke';
import { normalizeEmail } from './users';

const badRequest = (): Response => apiJson({ error: 'bad_request' }, 400);
const notFound = (): Response => apiJson({ error: 'not_found' }, 404);
const noContent = (cookies: string[] = []): Response => apiEmpty(204, cookies.map((c): [string, string] => ['Set-Cookie', c]));
const signOutCookies = (): string[] => [setCookie(SESSION_COOKIE, '', 0), setCookie(BROWSER_COOKIE, '', 0)];

/** Unpairs one of the caller's phones. */
export async function handlePhoneRemove(req: Request, env: AccountEnv): Promise<Response> {
  const sp = await readSessionPost(req, env);
  if (!sp.ok) return sp.res;
  const { id } = sp.body;
  if (typeof id !== 'string') return badRequest();
  const removed = await env.DB.prepare('DELETE FROM devices WHERE id = ? AND user_id = ? RETURNING id').bind(id, sp.auth.userId).first();
  if (!removed) return notFound();
  await revoke(env, sp.auth.userId, { deviceId: id });
  return noContent();
}

/** Removes one of the caller's browsers; its sessions, codes and phones cascade. */
export async function handleBrowserRemove(req: Request, env: AccountEnv): Promise<Response> {
  const sp = await readSessionPost(req, env);
  if (!sp.ok) return sp.res;
  const { id } = sp.body;
  if (typeof id !== 'string') return badRequest();
  const removed = await env.DB.prepare('DELETE FROM browsers WHERE id = ? AND user_id = ? RETURNING id').bind(id, sp.auth.userId).first();
  if (!removed) return notFound();
  await revoke(env, sp.auth.userId, { browserId: id });
  return noContent(id === sp.auth.browserId ? signOutCookies() : []);
}

/** Deletes the account: recent sign-in plus the typed email. Everything it owns cascades. */
export async function handleAccountDelete(req: Request, env: AccountEnv): Promise<Response> {
  const sp = await readSessionPost(req, env, true);
  if (!sp.ok) return sp.res;
  const typed = normalizeEmail(sp.body.email);
  const user = await env.DB.prepare('SELECT email FROM users WHERE id = ?').bind(sp.auth.userId).first<{ email: string }>();
  if (!typed || typed !== user?.email) return apiJson({ error: 'email' }, 400);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM email_links WHERE email = ?').bind(typed),
    // Names the account only by email, so it does not cascade.
    env.DB.prepare("DELETE FROM auth_challenges WHERE kind = 'google-confirm' AND json_extract(extra, '$.email') = ?").bind(typed),
    env.DB.prepare('DELETE FROM users WHERE id = ?').bind(sp.auth.userId),
  ]);
  await revoke(env, sp.auth.userId, { all: true });
  return noContent([...signOutCookies(), clearChallengeCookie(), clearChallengeCookie(GCONF_COOKIE)]);
}
