// Shared guard for account POSTs without a session (email start/peek/finish): exact Origin,
// JSON content type, capped body, parseable JSON object.
import { apiJson, readCapped } from '../http';
import type { AccountEnv } from './gate';
import { sameOrigin } from './origin';
import { signedOut } from './account';
import { authBrowser, requireJson, type BrowserAuth } from './verify';

export const AUTH_BODY_BYTES = 4096;

export async function readAuthPost(
  req: Request,
  env: AccountEnv,
  maxBytes = AUTH_BODY_BYTES,
): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false; res: Response }> {
  if (!sameOrigin(req, env)) return { ok: false, res: apiJson({ error: 'origin' }, 403) };
  if (!requireJson(req)) return { ok: false, res: apiJson({ error: 'unsupported_media_type' }, 415) };
  const text = await readCapped(req, maxBytes);
  if (text === null) return { ok: false, res: apiJson({ error: 'too_large' }, 413) };
  try {
    const body: unknown = JSON.parse(text);
    if (typeof body === 'object' && body !== null && !Array.isArray(body)) return { ok: true, body: body as Record<string, unknown> };
  } catch {
    // fall through
  }
  return { ok: false, res: apiJson({ error: 'bad_request' }, 400) };
}

/** Adding a passkey or deleting the account needs a sign-in this recent. */
export const RECENT_SIGNIN_MS = 15 * 60_000;

/**
 * A signed-in JSON POST: JSON content type (415), session with exact Origin (401), optional
 * recent-sign-in rule (403 reauth), capped body (413), JSON object (400).
 */
export async function readSessionPost(
  req: Request,
  env: AccountEnv,
  recent = false,
  maxBytes = AUTH_BODY_BYTES,
): Promise<{ ok: true; auth: BrowserAuth; body: Record<string, unknown> } | { ok: false; res: Response }> {
  if (!requireJson(req)) return { ok: false, res: apiJson({ error: 'unsupported_media_type' }, 415) };
  const auth = await authBrowser(env, req);
  if (!auth) return { ok: false, res: signedOut(env) };
  if (recent && Date.now() - auth.sessionCreatedAt > RECENT_SIGNIN_MS) return { ok: false, res: apiJson({ error: 'reauth' }, 403) };
  const text = await readCapped(req, maxBytes);
  if (text === null) return { ok: false, res: apiJson({ error: 'too_large' }, 413) };
  try {
    const body: unknown = JSON.parse(text);
    if (typeof body === 'object' && body !== null && !Array.isArray(body)) return { ok: true, auth, body: body as Record<string, unknown> };
  } catch {
    // fall through
  }
  return { ok: false, res: apiJson({ error: 'bad_request' }, 400) };
}
