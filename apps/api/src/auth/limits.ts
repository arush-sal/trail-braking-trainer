// Sign-in mail limits (ADR 0024): per IP (RL_EMAIL binding), per address per hour and a
// global daily cap (email_sends ledger). Every mail-sending path checks all three.
import { ipKey } from '../feedback/feedback';
import { sha256 } from './crypto';
import type { AccountEnv } from './gate';

export const PER_ADDRESS_PER_HOUR = 5;
export const DEFAULT_DAILY_CAP = 200;

/**
 * Per-IP limit on starting a Google or passkey sign-in: each start stores a challenge, and anyone
 * can ask for one. Allowed when the binding is absent (local/dev).
 */
export async function startAllowed(env: AccountEnv, req: Request): Promise<boolean> {
  return !env.RL_AUTH || (await env.RL_AUTH.limit({ key: ipKey(req.headers.get('CF-Connecting-IP') ?? 'unknown') })).success;
}

/** Per-IP limit on sign-in mail; allowed when the binding is absent (local/dev). */
export async function ipAllowed(env: AccountEnv, req: Request): Promise<boolean> {
  if (!env.RL_EMAIL) return true;
  const { success } = await env.RL_EMAIL.limit({ key: ipKey(req.headers.get('CF-Connecting-IP') ?? 'unknown') });
  return success;
}

function dailyCap(env: AccountEnv): number {
  const n = Number.parseInt(env.EMAIL_DAILY_CAP ?? '', 10);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_DAILY_CAP;
}

/**
 * True (and recorded) when another sign-in mail to `email` is allowed now. One conditional
 * INSERT checks both caps and records the send atomically, so parallel requests cannot overshoot.
 */
export async function emailAllowed(env: AccountEnv, email: string, now: number): Promise<boolean> {
  const hash = await sha256(email);
  const result = await env.DB.prepare(
    `INSERT INTO email_sends (email_hash, sent_at)
     SELECT ?1, ?2
      WHERE (SELECT count(*) FROM email_sends WHERE email_hash = ?1 AND sent_at > ?3) < ?4
        AND (SELECT count(*) FROM email_sends WHERE sent_at > ?5) < ?6`,
  )
    .bind(hash, now, now - 3600_000, PER_ADDRESS_PER_HOUR, now - 86400_000, dailyCap(env))
    .run();
  return result.meta.changes === 1;
}
