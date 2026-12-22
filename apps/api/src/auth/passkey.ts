// Passkeys (ADR 0024): added to a signed-in account (recent sign-in required), used to sign in
// with a discoverable credential, removed from the Account view. @simplewebauthn/server verifies;
// challenges are single-use auth_challenges rows named by __Host-tbt_chal.
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { apiEmpty, apiJson, readCapped } from '../http';
import { signedOut } from './account';
import { clearChallengeCookie, consumeChallenge, createChallenge } from './challenge';
import { base64url, fromBase64url } from './crypto';
import type { AccountEnv } from './gate';
import { readAuthPost } from './request';
import { startSession } from './session';
import { authBrowser, requireJson, type BrowserAuth } from './verify';

const RP_NAME = 'Trail Braking Trainer';
const CHALLENGE_TTL_MS = 5 * 60_000;
/** Adding a passkey (or deleting the account) needs a sign-in this recent. */
export const RECENT_SIGNIN_MS = 15 * 60_000;
/** WebAuthn responses can carry attestation and extensions; allow more than other auth bodies. */
const PASSKEY_BODY_BYTES = 16384;

const rpID = (env: AccountEnv): string => new URL(env.SITE_ORIGIN).hostname;
const withCookies = (cookies: string[]): [string, string][] => cookies.map((c) => ['Set-Cookie', c]);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A signed-in JSON POST: session (with exact Origin), optional recent-sign-in rule, capped body. */
async function sessionPost(
  req: Request,
  env: AccountEnv,
  recent: boolean,
): Promise<{ ok: true; auth: BrowserAuth; body: Record<string, unknown> } | { ok: false; res: Response }> {
  if (!requireJson(req)) return { ok: false, res: apiJson({ error: 'unsupported_media_type' }, 415) };
  const auth = await authBrowser(env, req);
  if (!auth) return { ok: false, res: signedOut(env) };
  if (recent && Date.now() - auth.sessionCreatedAt > RECENT_SIGNIN_MS) return { ok: false, res: apiJson({ error: 'reauth' }, 403) };
  const text = await readCapped(req, PASSKEY_BODY_BYTES);
  if (text === null) return { ok: false, res: apiJson({ error: 'too_large' }, 413) };
  try {
    const body: unknown = JSON.parse(text);
    if (isObject(body)) return { ok: true, auth, body };
  } catch {
    // fall through
  }
  return { ok: false, res: apiJson({ error: 'bad_request' }, 400) };
}

export async function handlePasskeyRegisterOptions(req: Request, env: AccountEnv): Promise<Response> {
  const sp = await sessionPost(req, env, true);
  if (!sp.ok) return sp.res;
  const now = Date.now();
  const [user, existing] = await env.DB.batch([
    env.DB.prepare('SELECT email FROM users WHERE id = ?').bind(sp.auth.userId),
    env.DB.prepare('SELECT credential_id, transports FROM passkeys WHERE user_id = ?').bind(sp.auth.userId),
  ]);
  const email = (user.results[0] as { email: string } | undefined)?.email;
  if (!email) return signedOut(env);
  const options = await generateRegistrationOptions({
    rpName: RP_NAME,
    rpID: rpID(env),
    userName: email,
    userID: new TextEncoder().encode(sp.auth.userId),
    attestationType: 'none',
    excludeCredentials: (existing.results as { credential_id: string; transports: string }[]).map((p) => ({
      id: p.credential_id,
      transports: JSON.parse(p.transports) as string[],
    })),
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
  });
  const chal = await createChallenge(env, 'webauthn-reg', options.challenge, {}, CHALLENGE_TTL_MS, now, {
    userId: sp.auth.userId,
    browserId: sp.auth.browserId,
  });
  return apiJson(options, 200, withCookies([chal.setCookie]));
}

export async function handlePasskeyRegisterVerify(req: Request, env: AccountEnv): Promise<Response> {
  const sp = await sessionPost(req, env, true);
  if (!sp.ok) return sp.res;
  if (!isObject(sp.body.response)) return apiJson({ error: 'bad_request' }, 400);
  const now = Date.now();
  const chal = await consumeChallenge(env, req, 'webauthn-reg', now);
  const refused = apiJson({ error: 'verification' }, 400, withCookies([clearChallengeCookie()]));
  if (!chal || chal.userId !== sp.auth.userId) return refused;
  let credential;
  try {
    const result = await verifyRegistrationResponse({
      response: sp.body.response as unknown as RegistrationResponseJSON,
      expectedChallenge: chal.value,
      expectedOrigin: env.SITE_ORIGIN,
      expectedRPID: rpID(env),
      requireUserVerification: true,
    });
    if (!result.verified) return refused;
    credential = result.registrationInfo.credential;
  } catch {
    return refused;
  }
  const inserted = await env.DB.prepare(
    `INSERT INTO passkeys (credential_id, user_id, public_key, counter, transports, created_at)
     VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(credential_id) DO NOTHING RETURNING credential_id`,
  )
    .bind(credential.id, sp.auth.userId, base64url(credential.publicKey), credential.counter, JSON.stringify(credential.transports ?? []), now)
    .first<{ credential_id: string }>();
  if (!inserted) return apiJson({ error: 'exists' }, 409, withCookies([clearChallengeCookie()]));
  return apiJson({ id: credential.id }, 200, withCookies([clearChallengeCookie()]));
}

export async function handlePasskeyLoginOptions(req: Request, env: AccountEnv): Promise<Response> {
  const post = await readAuthPost(req, env);
  if (!post.ok) return post.res;
  const options = await generateAuthenticationOptions({ rpID: rpID(env), userVerification: 'required' });
  const chal = await createChallenge(env, 'webauthn-login', options.challenge, {}, CHALLENGE_TTL_MS, Date.now());
  return apiJson(options, 200, withCookies([chal.setCookie]));
}

export async function handlePasskeyLoginVerify(req: Request, env: AccountEnv): Promise<Response> {
  const post = await readAuthPost(req, env, PASSKEY_BODY_BYTES);
  if (!post.ok) return post.res;
  const response = post.body.response;
  if (!isObject(response) || typeof response.id !== 'string') return apiJson({ error: 'bad_request' }, 400);
  const now = Date.now();
  const refused = apiJson({ error: 'unauthorized' }, 401, withCookies([clearChallengeCookie()]));
  const chal = await consumeChallenge(env, req, 'webauthn-login', now);
  if (!chal) return refused;
  const row = await env.DB.prepare('SELECT credential_id, user_id, public_key, counter, transports FROM passkeys WHERE credential_id = ?')
    .bind(response.id)
    .first<{ credential_id: string; user_id: string; public_key: string; counter: number; transports: string }>();
  if (!row) return refused;
  // The library only type-checks userHandle; require it to name this credential's account.
  const handle = isObject(response.response) ? response.response.userHandle : undefined;
  if (handle !== base64url(new TextEncoder().encode(row.user_id))) return refused;
  let newCounter: number;
  try {
    const result = await verifyAuthenticationResponse({
      response: response as unknown as AuthenticationResponseJSON,
      expectedChallenge: chal.value,
      expectedOrigin: env.SITE_ORIGIN,
      expectedRPID: rpID(env),
      credential: {
        id: row.credential_id,
        publicKey: fromBase64url(row.public_key),
        counter: row.counter,
        transports: JSON.parse(row.transports) as string[],
      },
      requireUserVerification: true,
    });
    if (!result.verified) return refused;
    newCounter = result.authenticationInfo.newCounter;
  } catch {
    return refused;
  }
  // Conditional on the counter we verified against: a concurrent sign-in or a removal during
  // verification makes this miss, and then no session starts.
  const updated = await env.DB.prepare(
    'UPDATE passkeys SET counter = ?, last_used_at = ? WHERE credential_id = ? AND counter = ? RETURNING credential_id',
  )
    .bind(newCounter, now, row.credential_id, row.counter)
    .first();
  if (!updated) return refused;
  const session = await startSession(env, req, row.user_id, now);
  return apiJson({ ok: true }, 200, withCookies([...session.setCookies, clearChallengeCookie()]));
}

export async function handlePasskeyRemove(req: Request, env: AccountEnv): Promise<Response> {
  const sp = await sessionPost(req, env, false);
  if (!sp.ok) return sp.res;
  if (typeof sp.body.id !== 'string') return apiJson({ error: 'bad_request' }, 400);
  const removed = await env.DB.prepare('DELETE FROM passkeys WHERE credential_id = ? AND user_id = ? RETURNING credential_id')
    .bind(sp.body.id, sp.auth.userId)
    .first();
  return removed ? apiEmpty(204) : apiJson({ error: 'not_found' }, 404);
}
