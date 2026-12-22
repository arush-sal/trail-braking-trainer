// Single-use sign-in links (ADR 0024), shared by email sign-in and Google email confirmation.
import { sendMail, type MailConfig } from '../mail/mailgun';
import { randomSecret, sha256 } from './crypto';
import type { AccountEnv } from './gate';

export const EMAIL_LINK_TTL_MS = 15 * 60_000;
export type LinkPurpose = 'signin' | 'google-confirm';

const MAILS: Record<LinkPurpose, { subject: string; intro: string; outro: string }> = {
  signin: {
    subject: 'Sign in to Trail Braking Trainer',
    intro: 'Sign in to Trail Braking Trainer with this link:',
    outro: "If you didn't ask for this, ignore this email.",
  },
  'google-confirm': {
    subject: 'Confirm your Google sign-in',
    intro: 'Confirm signing in to Trail Braking Trainer with Google. Open this link in the browser where you chose Google:',
    outro: "If you didn't try to sign in with Google, ignore this email.",
  },
};

/** Stores a single-use link and mails it. Throws MailError when Mailgun refuses. */
export async function sendSignInLink(
  env: AccountEnv,
  cfg: MailConfig,
  email: string,
  purpose: LinkPurpose,
  challengeId: string | null,
  now: number,
): Promise<void> {
  const token = randomSecret();
  await env.DB.prepare('INSERT INTO email_links (token_hash, email, purpose, challenge_id, expires_at) VALUES (?, ?, ?, ?, ?)')
    .bind(await sha256(token), email, purpose, challengeId, now + EMAIL_LINK_TTL_MS)
    .run();
  const m = MAILS[purpose];
  const link = `${env.SITE_ORIGIN}/account/email#t=${token}`;
  await sendMail(cfg, { to: email, subject: m.subject, text: `${m.intro}\n\n${link}\n\nThe link expires in 15 minutes and works once.\n${m.outro}\n` });
}
