// Phone pairing without an app login (ADR 0024, companion ADR 0021). A signed-in browser shows a
// single-use 2-minute code as a QR; the phone claims it with a hash of a token it generated; the
// browser shows the device name and a 4-digit confirm number and must Allow. The phone token
// never appears in a response, and each transition is one conditional UPDATE.
import { ipKey } from '../feedback/feedback';
import { apiEmpty, apiJson, readCapped } from '../http';
import { signedOut } from './account';
import { randomSecret, sha256 } from './crypto';
import type { AccountEnv } from './gate';
import { readSessionPost } from './request';
import { authBrowser, requireJson } from './verify';

export const PAIR_CODE_TTL_MS = 2 * 60_000;
const CLAIM_BODY_BYTES = 1024;
const TOKEN_HASH = /^[A-Za-z0-9_-]{43}$/;
// eslint-disable-next-line no-control-regex -- excluding control characters is the point
const DEVICE_NAME = /^[^\x00-\x1f\x7f]{1,64}$/;

const notFound = (): Response => apiJson({ error: 'not_found' }, 404);

async function pairLimited(env: AccountEnv, req: Request): Promise<Response | null> {
  if (!env.RL_PAIR) return null;
  const { success } = await env.RL_PAIR.limit({ key: ipKey(req.headers.get('CF-Connecting-IP') ?? 'unknown') });
  return success ? null : apiJson({ error: 'rate_limited' }, 429);
}

/** A new code for this browser; its earlier open or claimed codes and their pending phones go. */
export async function handlePairStart(req: Request, env: AccountEnv): Promise<Response> {
  const sp = await readSessionPost(req, env);
  if (!sp.ok) return sp.res;
  const now = Date.now();
  const code = randomSecret();
  const codeId = crypto.randomUUID();
  const unfinished = "browser_id = ? AND state IN ('open', 'claimed')";
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM devices WHERE status = 'pending' AND id IN (SELECT device_id FROM pairing_codes WHERE ${unfinished})`).bind(sp.auth.browserId),
    env.DB.prepare(`DELETE FROM pairing_codes WHERE ${unfinished}`).bind(sp.auth.browserId),
    env.DB.prepare("INSERT INTO pairing_codes (id, code_hash, user_id, browser_id, state, expires_at) VALUES (?, ?, ?, ?, 'open', ?)").bind(
      codeId,
      await sha256(code),
      sp.auth.userId,
      sp.auth.browserId,
      now + PAIR_CODE_TTL_MS,
    ),
  ]);
  return apiJson({ codeId, code, expiresAt: now + PAIR_CODE_TTL_MS }, 200);
}

/** From the phone (native HTTP, no Origin): claims a code with sha256(token), returns confirm. */
export async function handlePairClaim(req: Request, env: AccountEnv): Promise<Response> {
  const limited = await pairLimited(env, req);
  if (limited) return limited;
  if (!requireJson(req)) return apiJson({ error: 'unsupported_media_type' }, 415);
  const text = await readCapped(req, CLAIM_BODY_BYTES);
  if (text === null) return apiJson({ error: 'too_large' }, 413);
  let body: { code?: unknown; deviceName?: unknown; tokenHash?: unknown };
  try {
    body = JSON.parse(text) as typeof body;
  } catch {
    return apiJson({ error: 'bad_request' }, 400);
  }
  const name = typeof body?.deviceName === 'string' ? body.deviceName.trim() : '';
  if (typeof body?.code !== 'string' || typeof body.tokenHash !== 'string' || !TOKEN_HASH.test(body.tokenHash) || !DEVICE_NAME.test(name)) {
    return apiJson({ error: 'bad_request' }, 400);
  }
  const now = Date.now();
  const open = await env.DB.prepare("SELECT id, user_id, browser_id FROM pairing_codes WHERE code_hash = ? AND state = 'open' AND expires_at > ?")
    .bind(await sha256(body.code), now)
    .first<{ id: string; user_id: string; browser_id: string }>();
  if (!open) return notFound();
  const deviceId = crypto.randomUUID();
  const device = await env.DB.prepare(
    `INSERT INTO devices (id, user_id, browser_id, name, token_hash, status, created_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?, 'pending', ?, ?) ON CONFLICT(token_hash) DO NOTHING RETURNING id`,
  )
    .bind(deviceId, open.user_id, open.browser_id, name, body.tokenHash, now, now)
    .first();
  if (!device) return apiJson({ error: 'conflict' }, 409);
  const confirm = String(crypto.getRandomValues(new Uint32Array(1))[0] % 10000).padStart(4, '0');
  const claimed = await env.DB.prepare(
    "UPDATE pairing_codes SET state = 'claimed', device_id = ?, confirm = ? WHERE id = ? AND state = 'open' AND expires_at > ? RETURNING id",
  )
    .bind(deviceId, confirm, open.id, now)
    .first();
  if (!claimed) {
    // Another phone claimed the code between our read and this update.
    await env.DB.prepare('DELETE FROM devices WHERE id = ?').bind(deviceId).run();
    return notFound();
  }
  return apiJson({ confirm }, 200);
}

/** The starting browser's view of its code: state, and once claimed the device name + confirm. */
export async function handlePairPoll(req: Request, env: AccountEnv): Promise<Response> {
  const auth = await authBrowser(env, req);
  if (!auth) return signedOut(env);
  const codeId = new URL(req.url).searchParams.get('codeId') ?? '';
  const row = await env.DB.prepare(
    `SELECT p.state, p.confirm, p.expires_at, d.name FROM pairing_codes p LEFT JOIN devices d ON d.id = p.device_id
      WHERE p.id = ? AND p.browser_id = ?`,
  )
    .bind(codeId, auth.browserId)
    .first<{ state: string; confirm: string | null; expires_at: number; name: string | null }>();
  if (!row) return notFound();
  const unfinished = row.state === 'open' || row.state === 'claimed';
  return apiJson(
    { state: unfinished && row.expires_at <= Date.now() ? 'expired' : row.state, deviceName: row.name, confirm: row.confirm, expiresAt: row.expires_at },
    200,
  );
}

/** Allow or Deny from the starting browser: one conditional UPDATE, then the phone's status. */
async function decide(req: Request, env: AccountEnv, state: 'approved' | 'denied'): Promise<Response> {
  const sp = await readSessionPost(req, env);
  if (!sp.ok) return sp.res;
  if (typeof sp.body.codeId !== 'string') return apiJson({ error: 'bad_request' }, 400);
  const row = await env.DB.prepare(
    "UPDATE pairing_codes SET state = ? WHERE id = ? AND browser_id = ? AND state = 'claimed' AND expires_at > ? RETURNING device_id",
  )
    .bind(state, sp.body.codeId, sp.auth.browserId, Date.now())
    .first<{ device_id: string | null }>();
  if (!row?.device_id) return notFound();
  await env.DB.prepare("UPDATE devices SET status = ? WHERE id = ? AND status = 'pending'")
    .bind(state === 'approved' ? 'active' : 'denied', row.device_id)
    .run();
  return apiEmpty(204);
}

export const handlePairApprove = (req: Request, env: AccountEnv): Promise<Response> => decide(req, env, 'approved');
export const handlePairDeny = (req: Request, env: AccountEnv): Promise<Response> => decide(req, env, 'denied');

/** From the phone: `Authorization: Bearer <token>` -> pending | active | denied | expired. */
export async function handlePairStatus(req: Request, env: AccountEnv): Promise<Response> {
  const limited = await pairLimited(env, req);
  if (limited) return limited;
  const token = /^Bearer (\S+)$/.exec(req.headers.get('Authorization') ?? '')?.[1];
  const row = token
    ? await env.DB.prepare(
        `SELECT d.status, p.expires_at FROM devices d LEFT JOIN pairing_codes p ON p.device_id = d.id WHERE d.token_hash = ?`,
      )
        .bind(await sha256(token))
        .first<{ status: string; expires_at: number | null }>()
    : null;
  if (!row) return apiJson({ error: 'unauthorized' }, 401);
  const expired = row.status === 'pending' && (row.expires_at === null || row.expires_at <= Date.now());
  return apiJson({ state: expired ? 'expired' : row.status }, 200);
}
