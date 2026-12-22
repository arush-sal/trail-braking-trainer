// Email-link sign-in (ADR 0024): POST /api/auth/email/{start,peek,finish}. The link carries a single-use
// token in the URL fragment, so it never reaches a server log or a link prefetcher.
import { apiJson } from '../http';
import { MailError, mailConfig } from '../mail/mailgun';
import { sha256 } from './crypto';
import type { AccountEnv } from './gate';
import { finishGoogleConfirm } from './google';
import { emailAllowed } from './limits';
import { sendSignInLink, type LinkPurpose } from './links';
import { readAuthPost } from './request';
import { startSession } from './session';
import { findOrCreateUser, normalizeEmail } from './users';

/** Same 202 for every valid address, sent or not (no account enumeration). */
export async function handleEmailStart(req: Request, env: AccountEnv): Promise<Response> {
  const post = await readAuthPost(req, env);
  if (!post.ok) return post.res;
  const email = normalizeEmail(post.body.email);
  if (!email) return apiJson({ error: 'email' }, 400);
  const cfg = mailConfig(env);
  if (!cfg) return apiJson({ error: 'unavailable' }, 503);
  if (env.RL_EMAIL) {
    const { success } = await env.RL_EMAIL.limit({ key: req.headers.get('CF-Connecting-IP') ?? 'unknown' });
    if (!success) return apiJson({ error: 'rate_limited' }, 429);
  }
  const now = Date.now();
  if (await emailAllowed(env, email, now)) {
    try {
      await sendSignInLink(env, cfg, email, 'signin', null, now);
    } catch (err) {
      if (err instanceof MailError) return apiJson({ error: 'mail_failed' }, 502);
      throw err;
    }
  }
  return apiJson({ ok: true }, 202);
}

function tokenOf(body: Record<string, unknown>): string | null {
  return typeof body.token === 'string' && body.token.length > 0 && body.token.length <= 64 ? body.token : null;
}

/** Non-consuming: shows which account a link signs in to, so a login-CSRF link is visible. */
export async function handleEmailPeek(req: Request, env: AccountEnv): Promise<Response> {
  const post = await readAuthPost(req, env);
  if (!post.ok) return post.res;
  const token = tokenOf(post.body);
  if (!token) return apiJson({ error: 'bad_request' }, 400);
  const link = await env.DB.prepare('SELECT email, purpose FROM email_links WHERE token_hash = ? AND expires_at > ?')
    .bind(await sha256(token), Date.now())
    .first<{ email: string; purpose: LinkPurpose }>();
  return link ? apiJson(link, 200) : apiJson({ error: 'not_found' }, 404);
}

/**
 * Consumes a link and signs this browser in. A google-confirm link only works in the browser
 * holding its challenge cookie; anywhere else it is refused without being consumed.
 */
export async function handleEmailFinish(req: Request, env: AccountEnv): Promise<Response> {
  const post = await readAuthPost(req, env);
  if (!post.ok) return post.res;
  const token = tokenOf(post.body);
  if (!token) return apiJson({ error: 'bad_request' }, 400);
  const now = Date.now();
  const hash = await sha256(token);
  const notFound = apiJson({ error: 'not_found' }, 404);
  const peeked = await env.DB.prepare('SELECT purpose, challenge_id FROM email_links WHERE token_hash = ? AND expires_at > ?')
    .bind(hash, now)
    .first<{ purpose: LinkPurpose; challenge_id: string | null }>();
  if (!peeked) return notFound;
  if (peeked.purpose === 'google-confirm') return finishGoogleConfirm(req, env, hash, peeked.challenge_id, now);
  const link = await env.DB.prepare("DELETE FROM email_links WHERE token_hash = ? AND purpose = 'signin' AND expires_at > ? RETURNING email")
    .bind(hash, now)
    .first<{ email: string }>();
  if (!link) return notFound;
  const session = await startSession(env, req, await findOrCreateUser(env, link.email, now), now);
  return apiJson({ ok: true }, 200, session.setCookies.map((c): [string, string] => ['Set-Cookie', c]));
}
