// Google sign-in (ADR 0024): OIDC authorization code + PKCE (S256) + state + nonce, ID token
// verified with jose. A known google_sub signs in. An email Google is authoritative for (Gmail
// or a Workspace hd domain) links by email. Anything else must be confirmed by email first.
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import { apiEmpty, apiJson } from '../http';
import { MailError, mailConfig } from '../mail/mailgun';
import { GCONF_COOKIE, consumeChallenge, clearChallengeCookie, createChallenge } from './challenge';
import { readCookie } from './cookies';
import { randomSecret, sha256, timingSafeEqual } from './crypto';
import type { AccountEnv } from './gate';
import { emailAllowed, ipAllowed, startAllowed } from './limits';
import { EMAIL_LINK_TTL_MS, sendSignInLink } from './links';
import { startSession } from './session';
import { findOrCreateUser, normalizeEmail } from './users';

const OAUTH_TTL_MS = 10 * 60_000;
const TOKEN_TIMEOUT_MS = 5000;
const ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];
const DEFAULTS = {
  auth: 'https://accounts.google.com/o/oauth2/v2/auth',
  token: 'https://oauth2.googleapis.com/token',
  jwks: 'https://www.googleapis.com/oauth2/v3/certs',
};
const jwksByUrl = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

/** Google's endpoints; the overrides exist for tests only and are unset in production. */
export function googleEndpoints(env: AccountEnv): typeof DEFAULTS {
  return { auth: env.GOOGLE_AUTH_URL ?? DEFAULTS.auth, token: env.GOOGLE_TOKEN_URL ?? DEFAULTS.token, jwks: env.GOOGLE_JWKS_URL ?? DEFAULTS.jwks };
}

function jwks(url: string): ReturnType<typeof createRemoteJWKSet> {
  let set = jwksByUrl.get(url);
  if (!set) {
    set = createRemoteJWKSet(new URL(url));
    jwksByUrl.set(url, set);
  }
  return set;
}

const redirect = (location: string, cookies: string[] = []): Response =>
  apiEmpty(302, [['Location', location], ...cookies.map((c): [string, string] => ['Set-Cookie', c])]);
const failure = (): Response => redirect('/account?error=google', [clearChallengeCookie()]);

export async function handleGoogleStart(req: Request, env: AccountEnv): Promise<Response> {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !(await startAllowed(env, req))) return redirect('/account?error=google');
  const now = Date.now();
  const state = randomSecret();
  const verifier = randomSecret();
  const nonce = randomSecret();
  const chal = await createChallenge(env, 'oauth', state, { verifier, nonce }, OAUTH_TTL_MS, now);
  const url = new URL(googleEndpoints(env).auth);
  url.search = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: `${env.SITE_ORIGIN}/api/auth/google/callback`,
    response_type: 'code',
    scope: 'openid email',
    state,
    nonce,
    code_challenge: await sha256(verifier),
    code_challenge_method: 'S256',
  }).toString();
  return redirect(url.toString(), [chal.setCookie]);
}

/** Exchanges the code and returns the verified ID token claims, or null on any failure (network, non-JSON, bad token). */
async function verifiedClaims(env: AccountEnv, code: string, verifier: string, nonce: string): Promise<JWTPayload | null> {
  const ep = googleEndpoints(env);
  try {
    const res = await fetch(ep.token, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        client_id: env.GOOGLE_CLIENT_ID ?? '',
        client_secret: env.GOOGLE_CLIENT_SECRET ?? '',
        redirect_uri: `${env.SITE_ORIGIN}/api/auth/google/callback`,
        code_verifier: verifier,
      }),
      signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const idToken = ((await res.json()) as { id_token?: unknown }).id_token;
    if (typeof idToken !== 'string') return null;
    const { payload } = await jwtVerify(idToken, jwks(ep.jwks), {
      issuer: ISSUERS,
      audience: env.GOOGLE_CLIENT_ID,
      algorithms: ['RS256'],
      requiredClaims: ['exp', 'sub'],
    });
    if (typeof payload.nonce !== 'string' || !timingSafeEqual(payload.nonce, nonce)) return null;
    // jose only checks that our client id is among the audiences; also pin the authorized party.
    if (Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp === undefined) return null;
    if (payload.azp !== undefined && payload.azp !== env.GOOGLE_CLIENT_ID) return null;
    return payload;
  } catch {
    return null;
  }
}

function googleAuthoritative(email: string, hd: unknown): boolean {
  return email.endsWith('@gmail.com') || (typeof hd === 'string' && hd !== '' && email.endsWith(`@${hd.toLowerCase()}`));
}

export async function handleGoogleCallback(req: Request, env: AccountEnv): Promise<Response> {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) return failure();
  const now = Date.now();
  const params = new URL(req.url).searchParams;
  const code = params.get('code');
  const state = params.get('state');
  // Consume first, so a replayed or tampered callback can never be retried.
  const chal = await consumeChallenge(env, req, 'oauth', now);
  if (!chal || !code || !state || !timingSafeEqual(state, chal.value)) return failure();
  const claims = await verifiedClaims(env, code, chal.extra.verifier ?? '', chal.extra.nonce ?? '');
  const email = normalizeEmail(claims?.email);
  if (!claims || typeof claims.sub !== 'string' || claims.email_verified !== true || !email) return failure();

  let userId = (await env.DB.prepare('SELECT id FROM users WHERE google_sub = ?').bind(claims.sub).first<{ id: string }>())?.id;
  if (!userId && googleAuthoritative(email, claims.hd)) {
    const candidate = await findOrCreateUser(env, email, now);
    const linked = await env.DB.prepare('UPDATE users SET google_sub = ?1 WHERE id = ?2 AND (google_sub IS NULL OR google_sub = ?1) RETURNING id')
      .bind(claims.sub, candidate)
      .first<{ id: string }>();
    if (linked) userId = linked.id;
  }
  if (!userId) return googleAuthoritative(email, claims.hd) ? failure() : confirmByEmail(env, req, claims.sub, email, now);
  const session = await startSession(env, req, userId, now);
  return redirect('/account', [...session.setCookies, clearChallengeCookie()]);
}

/**
 * Google is not authoritative for this address: mail a google-confirm link that only works in
 * this browser (its __Host-tbt_chal names the challenge holding the sub).
 */
async function confirmByEmail(env: AccountEnv, req: Request, sub: string, email: string, now: number): Promise<Response> {
  const cfg = mailConfig(env);
  if (!cfg || !(await ipAllowed(env, req))) return failure();
  // Over the address limit: no new mail and no new challenge, so an earlier link keeps working.
  if (!(await emailAllowed(env, email, now))) return redirect('/account?google=check-email');
  const chal = await createChallenge(env, 'google-confirm', sub, { email }, EMAIL_LINK_TTL_MS, now);
  try {
    await sendSignInLink(env, cfg, email, 'google-confirm', chal.id, now);
  } catch (err) {
    if (err instanceof MailError) return failure();
    throw err;
  }
  return redirect('/account?google=check-email', [chal.setCookie, clearChallengeCookie()]);
}

/**
 * Finishes a google-confirm link: requires this browser's __Host-tbt_gconf to name the link's
 * challenge, consumes both, links the Google sub to the account with that email and signs in.
 * Refuses (409) if another account already holds the sub or this account holds another one.
 */
export async function finishGoogleConfirm(req: Request, env: AccountEnv, tokenHash: string, challengeId: string | null, now: number): Promise<Response> {
  const notFound = apiJson({ error: 'not_found' }, 404);
  const cookie = readCookie(req, GCONF_COOKIE);
  if (!challengeId || !cookie || !timingSafeEqual(cookie, challengeId)) return notFound;
  const link = await env.DB.prepare(
    "DELETE FROM email_links WHERE token_hash = ? AND purpose = 'google-confirm' AND challenge_id = ? AND expires_at > ? RETURNING email",
  )
    .bind(tokenHash, challengeId, now)
    .first<{ email: string }>();
  if (!link) return notFound;
  const chal = await consumeChallenge(env, req, 'google-confirm', now, challengeId);
  if (!chal || chal.extra.email !== link.email) return notFound;
  const conflict = apiJson({ error: 'conflict' }, 409, [['Set-Cookie', clearChallengeCookie(GCONF_COOKIE)]]);
  const holder = await env.DB.prepare('SELECT id, email FROM users WHERE google_sub = ?').bind(chal.value).first<{ id: string; email: string }>();
  if (holder && holder.email !== link.email) return conflict;
  const userId = holder?.id ?? (await findOrCreateUser(env, link.email, now));
  const linked = await env.DB.prepare('UPDATE users SET google_sub = ?1 WHERE id = ?2 AND (google_sub IS NULL OR google_sub = ?1) RETURNING id')
    .bind(chal.value, userId)
    .first<{ id: string }>();
  if (!linked) return conflict;
  const session = await startSession(env, req, userId, now);
  return apiJson({ ok: true }, 200, [...session.setCookies, clearChallengeCookie(GCONF_COOKIE)].map((c): [string, string] => ['Set-Cookie', c]));
}
