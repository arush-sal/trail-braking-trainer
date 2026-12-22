// Sign-in mail limits (ADR 0024): per address per hour and a global daily cap, from the
// email_sends ledger. The per-IP limit is the RL_EMAIL binding, checked by the caller.
import { sha256 } from './crypto';
import type { AccountEnv } from './gate';

export const PER_ADDRESS_PER_HOUR = 5;
export const DEFAULT_DAILY_CAP = 200;

function dailyCap(env: AccountEnv): number {
  const n = Number.parseInt(env.EMAIL_DAILY_CAP ?? '', 10);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_DAILY_CAP;
}

/**
 * True (and recorded) when another sign-in mail to `email` is allowed now.
 * ponytail: check-then-insert, so a burst of parallel requests can overshoot by a few; fine for
 * abuse limits. Use a conditional INSERT ... SELECT if exact caps ever matter.
 */
export async function emailAllowed(env: AccountEnv, email: string, now: number): Promise<boolean> {
  const hash = await sha256(email);
  const row = await env.DB.prepare(
    `SELECT (SELECT count(*) FROM email_sends WHERE email_hash = ? AND sent_at > ?) AS mine,
            (SELECT count(*) FROM email_sends WHERE sent_at > ?) AS total`,
  )
    .bind(hash, now - 3600_000, now - 86400_000)
    .first<{ mine: number; total: number }>();
  if (!row || row.mine >= PER_ADDRESS_PER_HOUR || row.total >= dailyCap(env)) return false;
  await env.DB.prepare('INSERT INTO email_sends (email_hash, sent_at) VALUES (?, ?)').bind(hash, now).run();
  return true;
}
