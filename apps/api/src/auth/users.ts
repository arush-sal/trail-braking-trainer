// Account identity by verified email (ADR 0024). Emails are stored lowercased.
import type { AccountEnv } from './gate';

const MAX_EMAIL = 254;
// One @, a dotted domain, no whitespace, controls or header/list separators.
// eslint-disable-next-line no-control-regex -- excluding control characters is the point
const EMAIL = /^[^\s@,;<>"()[\]\\\x00-\x1f\x7f]+@[^\s@,;<>"()[\]\\\x00-\x1f\x7f]+\.[^\s@,;<>"()[\]\\\x00-\x1f\x7f]+$/;

/** Trimmed, lowercased address, or null when it is not a plausible single address. */
export function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const email = raw.trim().toLowerCase();
  if (email.length === 0 || email.length > MAX_EMAIL || !EMAIL.test(email)) return null;
  return email;
}

/** The id of the user with this (normalized) email, creating the user if needed. */
export async function findOrCreateUser(env: AccountEnv, email: string, now: number): Promise<string> {
  const [, found] = await env.DB.batch([
    env.DB.prepare('INSERT INTO users (id, email, created_at, last_active_at) VALUES (?, ?, ?, ?) ON CONFLICT(email) DO NOTHING').bind(
      crypto.randomUUID(),
      email,
      now,
      now,
    ),
    env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(email),
  ]);
  return (found.results[0] as { id: string }).id;
}
