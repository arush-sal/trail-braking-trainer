// Single-use sign-in links (ADR 0024).
import { sendMail, type MailConfig } from '../mail/mailgun';
import { randomSecret, sha256 } from './crypto';
import type { AccountEnv } from './gate';

export const EMAIL_LINK_TTL_MS = 15 * 60_000;
/** Stores a single-use link and mails it. Throws MailError when Mailgun refuses. */
export async function sendSignInLink(
  env: AccountEnv,
  cfg: MailConfig,
  email: string,
  now: number,
): Promise<void> {
  const token = randomSecret();
  await env.DB.prepare('INSERT INTO email_links (token_hash, email, expires_at) VALUES (?, ?, ?)')
    .bind(await sha256(token), email, now + EMAIL_LINK_TTL_MS)
    .run();
  const link = `${env.SITE_ORIGIN}/account/email#t=${token}`;
  await sendMail(cfg, {
    to: email,
    subject: 'Sign in to Trail Braking Trainer',
    text: `Sign in to Trail Braking Trainer with this link:\n\n${link}\n\nThe link expires in 15 minutes and works once.\nIf you didn't ask for this, ignore this email.\n`,
  });
}
