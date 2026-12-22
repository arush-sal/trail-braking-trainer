import { describe, expect, it, vi } from 'vitest';
import type { Env } from '../env';
import { MailError, mailConfig, sendMail, type MailConfig } from './mailgun';

const cfg: MailConfig = { apiKey: 'k', domain: 'mg.example', apiBase: 'https://api.mailgun.net', from: 'App <noreply@mg.example>' };
const capture = (status = 200) => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response('{}', { status });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
};

describe('sendMail', () => {
  it('posts form data with basic auth and tracking off', async () => {
    const { calls, fetchImpl } = capture();
    await sendMail(cfg, { to: 'owner@example.com', subject: 'S', text: 'T', replyTo: 'v@example.com' }, fetchImpl);
    expect(calls).toHaveLength(1);
    const { url, init } = calls[0];
    expect(url).toBe('https://api.mailgun.net/v3/mg.example/messages');
    expect(init.method).toBe('POST');
    expect(new Headers(init.headers).get('authorization')).toBe(`Basic ${btoa('api:k')}`);
    const body = init.body as URLSearchParams;
    expect(body).toBeInstanceOf(URLSearchParams);
    expect(Object.fromEntries(body)).toEqual({
      from: 'App <noreply@mg.example>', to: 'owner@example.com', subject: 'S', text: 'T',
      'h:Reply-To': 'v@example.com', 'o:tracking': 'no', 'o:tracking-clicks': 'no', 'o:tracking-opens': 'no',
    });
    expect(body.has('html')).toBe(false);
    expect(init.redirect).toBe('manual'); // a redirect is a failure, never followed with the key
    expect(init.signal).toBeInstanceOf(AbortSignal); // bounded wait
  });

  it('treats a redirect as a failure', async () => {
    const { fetchImpl } = capture(302);
    expect(await sendMail(cfg, { to: 'o@example.com', subject: 'S', text: 'T' }, fetchImpl).catch((e: unknown) => (e as MailError).status)).toBe(302);
  });

  it('omits Reply-To when none is given', async () => {
    const { calls, fetchImpl } = capture();
    await sendMail(cfg, { to: 'o@example.com', subject: 'S', text: 'T' }, fetchImpl);
    expect((calls[0].init.body as URLSearchParams).has('h:Reply-To')).toBe(false);
  });

  it('throws MailError with the status on a non-2xx answer', async () => {
    const { fetchImpl } = capture(401);
    const err = await sendMail(cfg, { to: 'o@example.com', subject: 'S', text: 'T' }, fetchImpl).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MailError);
    expect((err as MailError).status).toBe(401);
  });

  it('throws MailError(0) when the request itself fails', async () => {
    const fetchImpl = vi.fn(async () => { throw new TypeError('network'); }) as unknown as typeof fetch;
    const err = await sendMail(cfg, { to: 'o@example.com', subject: 'S', text: 'T' }, fetchImpl).catch((e: unknown) => e);
    expect((err as MailError).status).toBe(0);
  });
});

describe('mailConfig', () => {
  const full = { MAILGUN_API_KEY: 'k', MAILGUN_DOMAIN: 'mg.example', MAILGUN_API_BASE: 'https://api.eu.mailgun.net' } as Env;

  it('builds the config from env with a default sender', () => {
    expect(mailConfig(full)).toEqual({ apiKey: 'k', domain: 'mg.example', apiBase: 'https://api.eu.mailgun.net', from: 'Trail Braking Trainer <noreply@mg.example>' });
  });

  it('is null when a value is missing or empty', () => {
    expect(mailConfig({ ...full, MAILGUN_API_KEY: undefined })).toBeNull();
    expect(mailConfig({ ...full, MAILGUN_DOMAIN: '' })).toBeNull();
    expect(mailConfig({ ...full, MAILGUN_API_BASE: undefined })).toBeNull();
  });

  it('is null for an API base that is not Mailgun (keys never go elsewhere)', () => {
    expect(mailConfig({ ...full, MAILGUN_API_BASE: 'https://evil.example' })).toBeNull();
    expect(mailConfig({ ...full, MAILGUN_API_BASE: 'https://api.mailgun.net/' })).toBeNull();
  });

  it('is null for a domain that could change the request path', () => {
    expect(mailConfig({ ...full, MAILGUN_DOMAIN: 'mg.example/../x' })).toBeNull();
  });
});
