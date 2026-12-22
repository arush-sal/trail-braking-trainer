// POST /api/feedback: the site's feedback / bug-report form, mailed to the owner (ADR 0020).
// Stores nothing and logs no message content. Check order: config, origin, content type,
// rate limits, body size, schema, honeypot, send.
import type { Env } from '../env';
import { apiJson, readCapped } from '../http';
import { MailError, mailConfig, sendMail, type Mail } from '../mail/mailgun';

export const LIMITS = { bodyBytes: 32768, message: 4000, email: 254, detailsBytes: 8192 } as const;

export type Kind = 'bug' | 'hardware' | 'idea';
export type Feedback = { kind: Kind; message: string; email?: string; details?: Record<string, unknown>; website?: string };

const KINDS: readonly string[] = ['bug', 'hardware', 'idea'];
// Header-unsafe characters: C0/C1 controls, DEL, Unicode line/paragraph separators.
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const CONTROL = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/;
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const CONTROLS = /[\x00-\x1f\x7f-\x9f\u2028\u2029]+/g;
const EMAIL = /^[^\s@,;<>"()[\]\\]+@[^\s@,;<>"()[\]\\]+\.[^\s@,;<>"()[\]\\]+$/;
const codePoints = (s: string) => [...s].length;
const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export function parseFeedback(raw: unknown): { ok: true; value: Feedback } | { ok: false; error: string } {
  if (!isPlainObject(raw)) return { ok: false, error: 'body must be an object' };
  const { kind, message, email, details, website } = raw;
  if (typeof kind !== 'string' || !KINDS.includes(kind)) return { ok: false, error: 'kind' };
  if (typeof message !== 'string' || message.trim() === '') return { ok: false, error: 'message: required' };
  if (codePoints(message) > LIMITS.message) return { ok: false, error: 'message: too long' };
  const value: Feedback = { kind: kind as Kind, message };
  if (email !== undefined && email !== '') {
    if (typeof email !== 'string' || email.length > LIMITS.email || CONTROL.test(email) || !EMAIL.test(email)) {
      return { ok: false, error: 'email' };
    }
    value.email = email;
  }
  if (details !== undefined) {
    if (!isPlainObject(details)) return { ok: false, error: 'details' };
    if (new TextEncoder().encode(JSON.stringify(details)).byteLength > LIMITS.detailsBytes) return { ok: false, error: 'details: too large' };
    value.details = details;
  }
  if (typeof website === 'string' && website !== '') value.website = website;
  return { ok: true, value };
}

export function composeMail(f: Feedback, to: string, serverVersion: string): Mail {
  const line = f.message.replace(CONTROLS, ' ').replace(/\s+/g, ' ').trim();
  const subject = `[TBT ${f.kind}] ${[...line].slice(0, 60).join('')}`;
  const details = f.details ? JSON.stringify(f.details, null, 2) : 'not included';
  const text = `${f.message}\n\n--\nKind: ${f.kind}\nReply-To: ${f.email ?? 'none'}\nServer version: ${serverVersion}\n\nDetails:\n${details}\n`;
  return { to, subject, text, ...(f.email ? { replyTo: f.email } : {}) };
}

function sameOrigin(req: Request): boolean {
  const origin = req.headers.get('Origin');
  if (!origin) return false;
  try {
    return new URL(origin).origin === new URL(req.url).origin;
  } catch {
    return false; // "null" or garbage
  }
}

export async function handleFeedback(req: Request, env: Env, fetchImpl: typeof fetch = fetch): Promise<Response> {
  const cfg = mailConfig(env);
  if (!cfg || !env.FEEDBACK_TO) return apiJson({ error: 'unavailable' }, 503);
  if (!sameOrigin(req)) return apiJson({ error: 'forbidden' }, 403);
  if (!(req.headers.get('Content-Type') ?? '').toLowerCase().startsWith('application/json')) {
    return apiJson({ error: 'unsupported_media_type' }, 415);
  }
  const ip = req.headers.get('CF-Connecting-IP') ?? 'unknown';
  if (!(await env.RL_FEEDBACK_IP.limit({ key: ip })).success || !(await env.RL_FEEDBACK_GLOBAL.limit({ key: 'global' })).success) {
    return apiJson({ error: 'rate_limited' }, 429, { 'Retry-After': '60' });
  }
  const text = await readCapped(req, LIMITS.bodyBytes);
  if (text === null) return apiJson({ error: 'too_large' }, 413);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return apiJson({ error: 'invalid', detail: 'json' }, 400);
  }
  const parsed = parseFeedback(raw);
  if (!parsed.ok) return apiJson({ error: 'invalid', detail: parsed.error }, 400);
  if (parsed.value.website) return apiJson({ ok: true }, 202); // honeypot: accept silently, send nothing
  try {
    const sender = { ...cfg, from: `Trail Braking Trainer feedback <feedback@${cfg.domain}>` };
    await sendMail(sender, composeMail(parsed.value, env.FEEDBACK_TO, env.APP_VERSION ?? 'unknown'), fetchImpl);
  } catch (e) {
    if (e instanceof MailError) return apiJson({ error: 'mail_failed' }, 502);
    throw e;
  }
  return apiJson({ ok: true }, 202);
}
