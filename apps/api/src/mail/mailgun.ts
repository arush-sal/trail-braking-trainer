// Minimal Mailgun HTTP API client (ADR 0020): plain text only, tracking off. Shared by feedback
// and, later, sign-in mail. The API key is only ever sent to Mailgun's own US or EU endpoint.
import type { Env } from '../env';

export type Mail = { to: string; subject: string; text: string; replyTo?: string };
export type MailConfig = { apiKey: string; domain: string; apiBase: string; from: string };

const API_BASES = new Set(['https://api.mailgun.net', 'https://api.eu.mailgun.net']);
const DOMAIN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;

export class MailError extends Error {
  constructor(readonly status: number) {
    super(`Mailgun request failed (${status || 'network'})`);
    this.name = 'MailError';
  }
}

/** Config from env, or null when anything is missing or not a Mailgun endpoint (route answers 503). */
export function mailConfig(env: Env): MailConfig | null {
  const { MAILGUN_API_KEY: apiKey, MAILGUN_DOMAIN: domain, MAILGUN_API_BASE: apiBase } = env;
  if (!apiKey || !domain || !apiBase || !API_BASES.has(apiBase) || !DOMAIN.test(domain)) return null;
  return { apiKey, domain, apiBase, from: `Trail Braking Trainer <noreply@${domain}>` };
}

export async function sendMail(cfg: MailConfig, mail: Mail, fetchImpl: typeof fetch = fetch): Promise<void> {
  const body = new URLSearchParams({ from: cfg.from, to: mail.to, subject: mail.subject, text: mail.text });
  if (mail.replyTo) body.set('h:Reply-To', mail.replyTo);
  body.set('o:tracking', 'no');
  body.set('o:tracking-clicks', 'no');
  body.set('o:tracking-opens', 'no');
  let res: Response;
  try {
    res = await fetchImpl(`${cfg.apiBase}/v3/${cfg.domain}/messages`, {
      method: 'POST',
      headers: { Authorization: `Basic ${btoa(`api:${cfg.apiKey}`)}` },
      body,
      redirect: 'manual', // a 3xx is a failure (MailError), never followed with the key
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new MailError(0);
  }
  if (!res.ok) throw new MailError(res.status);
}
