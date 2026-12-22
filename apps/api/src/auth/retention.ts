// Daily retention and pruning (ADR 0024), run by the Worker's cron trigger. It runs whatever
// ACCOUNTS_MODE says: turning accounts off must not keep personal data longer.
import type { Env } from '../env';

const HOUR_MS = 3600_000;
const DAY_MS = 24 * HOUR_MS;
/** Accounts with no sign-in and no phone use for longer than this are deleted. */
export const IDLE_ACCOUNT_MS = 365 * DAY_MS;

export async function runRetention(env: Env, now: number): Promise<void> {
  if (!env.DB) return;
  const db = env.DB;
  const idleBefore = now - IDLE_ACCOUNT_MS;
  await db.batch([
    db.prepare('DELETE FROM email_links WHERE expires_at <= ? OR email IN (SELECT email FROM users WHERE last_active_at < ?)').bind(now, idleBefore),
    db
      .prepare("DELETE FROM auth_challenges WHERE kind = 'google-confirm' AND json_extract(extra, '$.email') IN (SELECT email FROM users WHERE last_active_at < ?)")
      .bind(idleBefore),
    db.prepare('DELETE FROM users WHERE last_active_at < ?').bind(idleBefore),
    db.prepare('DELETE FROM web_sessions WHERE expires_at <= ?').bind(now),
    db.prepare('DELETE FROM pairing_codes WHERE expires_at <= ?').bind(now),
    db.prepare('DELETE FROM auth_challenges WHERE expires_at <= ?').bind(now),
    db.prepare("DELETE FROM devices WHERE status IN ('pending', 'denied') AND created_at < ?").bind(now - HOUR_MS),
    db.prepare('DELETE FROM email_sends WHERE sent_at < ?').bind(now - DAY_MS),
  ]);
}
