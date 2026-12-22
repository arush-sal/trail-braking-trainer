import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env, RateLimit } from '../env';
import { composeMail, handleFeedback, ipKey, LIMITS, parseFeedback } from './feedback';

const HOST = 'https://trail-braking-trainer.aru.sh';
let mails: URLSearchParams[];
let mailStatus: number;
const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
  mails.push(init?.body as URLSearchParams);
  return new Response('{}', { status: mailStatus });
}) as unknown as typeof fetch;
const limiter = (success = true): RateLimit & { keys: string[] } => {
  const keys: string[] = [];
  return { keys, limit: async ({ key }) => { keys.push(key); return { success }; } };
};
const makeEnv = (over: Partial<Env> = {}): Env => ({
  ASSETS: { fetch: async () => new Response('') },
  RL_FEEDBACK_IP: limiter(), RL_FEEDBACK_GLOBAL: limiter(),
  MAILGUN_API_KEY: 'k', MAILGUN_DOMAIN: 'mg.example', MAILGUN_API_BASE: 'https://api.mailgun.net',
  FEEDBACK_TO: 'owner@example.com', APP_VERSION: '0.2.0', ...over,
});
const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request(`${HOST}/api/feedback`, {
    method: 'POST',
    headers: { Origin: HOST, 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.7', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
const valid = { kind: 'bug', message: 'Brake reads 0 after calibration', email: 'v@example.com', details: { app: '0.2.0' }, website: '' };

beforeEach(() => { mails = []; mailStatus = 200; });

describe('handleFeedback', () => {
  it('202 and one Mailgun call for a valid report', async () => {
    const r = await handleFeedback(post(valid), makeEnv(), fetchImpl);
    expect(r.status).toBe(202);
    expect(await r.json()).toEqual({ ok: true });
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(mails).toHaveLength(1);
    expect(mails[0].get('to')).toBe('owner@example.com');
    expect(mails[0].get('from')).toBe('Trail Braking Trainer feedback <feedback@mg.example>');
    expect(mails[0].get('h:Reply-To')).toBe('v@example.com');
  });

  it('keys the limits on CF-Connecting-IP and a constant global key', async () => {
    const env = makeEnv();
    await handleFeedback(post(valid), env, fetchImpl);
    expect((env.RL_FEEDBACK_IP as ReturnType<typeof limiter>).keys).toEqual(['203.0.113.7']);
    expect((env.RL_FEEDBACK_GLOBAL as ReturnType<typeof limiter>).keys).toEqual(['global']);
  });

  it('503 when Mailgun config or the inbox is missing, no mail', async () => {
    expect((await handleFeedback(post(valid), makeEnv({ MAILGUN_API_KEY: undefined }), fetchImpl)).status).toBe(503);
    expect((await handleFeedback(post(valid), makeEnv({ FEEDBACK_TO: '' }), fetchImpl)).status).toBe(503);
    expect(mails).toHaveLength(0);
  });

  it('403 when Origin is missing or its host differs from the request host', async () => {
    expect((await handleFeedback(post(valid, { Origin: 'https://evil.example' }), makeEnv(), fetchImpl)).status).toBe(403);
    const noOrigin = new Request(`${HOST}/api/feedback`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(valid) });
    expect((await handleFeedback(noOrigin, makeEnv(), fetchImpl)).status).toBe(403);
    expect((await handleFeedback(post(valid, { Origin: 'null' }), makeEnv(), fetchImpl)).status).toBe(403);
  });

  it('accepts the same host on a preview origin', async () => {
    const preview = 'https://v0-2-0-trail-braking-trainer.example.workers.dev';
    const req = new Request(`${preview}/api/feedback`, { method: 'POST', headers: { Origin: preview, 'Content-Type': 'application/json' }, body: JSON.stringify(valid) });
    expect((await handleFeedback(req, makeEnv(), fetchImpl)).status).toBe(202);
  });

  it('415 without application/json', async () => {
    expect((await handleFeedback(post(valid, { 'Content-Type': 'text/plain' }), makeEnv(), fetchImpl)).status).toBe(415);
  });

  it('429 when the per-IP limit fails', async () => {
    const r = await handleFeedback(post(valid), makeEnv({ RL_FEEDBACK_IP: limiter(false) }), fetchImpl);
    expect(r.status).toBe(429);
    expect(mails).toHaveLength(0);
  });

  it('429 when the global limit fails', async () => {
    expect((await handleFeedback(post(valid), makeEnv({ RL_FEEDBACK_GLOBAL: limiter(false) }), fetchImpl)).status).toBe(429);
  });

  it('spends the shared limit only on reports that would be mailed', async () => {
    for (const req of [post('{not json'), post({ kind: 'spam', message: 'x' }), post({ ...valid, website: 'http://spam.example' })]) {
      const env = makeEnv();
      await handleFeedback(req, env, fetchImpl);
      expect((env.RL_FEEDBACK_GLOBAL as ReturnType<typeof limiter>).keys).toEqual([]);
    }
  });

  it('keys the per-IP limit on the /64 for IPv6', async () => {
    const env = makeEnv();
    await handleFeedback(post(valid, { 'CF-Connecting-IP': '2001:db8:1:2:3:4:5:6' }), env, fetchImpl);
    expect((env.RL_FEEDBACK_IP as ReturnType<typeof limiter>).keys).toEqual(['2001:db8:1:2::/64']);
  });

  it('413 for a body over the cap', async () => {
    const big = JSON.stringify({ ...valid, message: 'a'.repeat(LIMITS.bodyBytes) });
    expect((await handleFeedback(post(big), makeEnv(), fetchImpl)).status).toBe(413);
  });

  it('400 for invalid JSON', async () => {
    expect((await handleFeedback(post('{not json'), makeEnv(), fetchImpl)).status).toBe(400);
  });

  it('accepts 4000 emoji', async () => {
    const r = await handleFeedback(post({ ...valid, message: '\u{1F600}'.repeat(4000) }), makeEnv(), fetchImpl);
    expect(r.status).toBe(202);
  });

  it('202 and no mail when the honeypot is filled', async () => {
    const r = await handleFeedback(post({ ...valid, website: 'http://spam.example' }), makeEnv(), fetchImpl);
    expect(r.status).toBe(202);
    expect(mails).toHaveLength(0);
  });

  it('502 when Mailgun fails', async () => {
    mailStatus = 500;
    expect((await handleFeedback(post(valid), makeEnv(), fetchImpl)).status).toBe(502);
  });
});

describe('parseFeedback', () => {
  const bad = (v: unknown) => expect(parseFeedback(v).ok).toBe(false);

  it('accepts a minimal report and trims nothing it should keep', () => {
    expect(parseFeedback({ kind: 'idea', message: 'x' })).toEqual({ ok: true, value: { kind: 'idea', message: 'x' } });
  });

  it('rejects bad kinds, empty or overlong messages and non-objects', () => {
    bad(null); bad('x'); bad([]);
    bad({ kind: 'spam', message: 'x' });
    bad({ kind: 'bug', message: '' });
    bad({ kind: 'bug', message: '   ' });
    bad({ kind: 'bug', message: 'a'.repeat(LIMITS.message + 1) });
    bad({ kind: 'bug', message: '\u{1F600}'.repeat(LIMITS.message + 1) });
    bad({ kind: 'bug', message: 42 });
  });

  it('rejects emails that are not exactly one plain address', () => {
    bad({ kind: 'bug', message: 'x', email: 'a@example.com, b@example.com' });
    bad({ kind: 'bug', message: 'x', email: 'a@example.com\r\nBcc: c@example.com' });
    bad({ kind: 'bug', message: 'x', email: 'not-an-email' });
    bad({ kind: 'bug', message: 'x', email: `${'a'.repeat(250)}@x.io` });
    bad({ kind: 'bug', message: 'x', email: 'Name <a@example.com>' });
  });

  it('treats an empty email as none', () => {
    expect(parseFeedback({ kind: 'bug', message: 'x', email: '' })).toEqual({ ok: true, value: { kind: 'bug', message: 'x' } });
  });

  it('rejects details that are not a plain object or exceed the size cap', () => {
    bad({ kind: 'bug', message: 'x', details: [1] });
    bad({ kind: 'bug', message: 'x', details: 'x' });
    bad({ kind: 'bug', message: 'x', details: { blob: 'a'.repeat(LIMITS.detailsBytes) } });
  });
});

describe('ipKey', () => {
  it('keeps IPv4 and reduces IPv6 to its /64, expanding ::', () => {
    expect(ipKey('203.0.113.7')).toBe('203.0.113.7');
    expect(ipKey('2001:DB8:1:2:3:4:5:6')).toBe('2001:db8:1:2::/64');
    expect(ipKey('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(ipKey('::1')).toBe('0:0:0:0::/64');
    expect(ipKey('2001:db8:aa::')).toBe('2001:db8:aa:0::/64');
    expect(ipKey('::ffff:203.0.113.7')).toBe('203.0.113.7'); // IPv4-mapped: the IPv4 client, not one shared bucket
  });
});

describe('composeMail', () => {
  it('cannot be amplified: deeply nested details stay within the size cap in the mail', () => {
    let deep = '0';
    for (let i = 0; i < 4000; i++) deep = `[${deep}]`;
    const details = { a: JSON.parse(deep) as unknown };
    expect(parseFeedback({ kind: 'bug', message: 'x', details }).ok).toBe(true);
    const m = composeMail({ kind: 'bug', message: 'x', details }, 'o@example.com', 'v');
    expect(m.text.length).toBeLessThan(LIMITS.detailsBytes + 200);
  });

  it('subject strips control chars and caps at 60 code points', () => {
    const m = composeMail({ kind: 'bug', message: `line one\r\nBcc: x@example.com\t${'\u{1F600}'.repeat(80)}` }, 'o@example.com', '0.2.0');
    // eslint-disable-next-line no-control-regex -- asserting no control characters
    expect(m.subject).not.toMatch(/[\x00-\x1f\x7f]/);
    expect(m.subject.startsWith('[TBT bug] line one Bcc: x@example.com ')).toBe(true);
    expect([...m.subject.slice('[TBT bug] '.length)].length).toBe(60);
  });

  it('body carries the message, kind, reply-to, server version and details', () => {
    const m = composeMail({ kind: 'hardware', message: 'Pedals inverted', email: 'v@example.com', details: { app: '0.2.0' } }, 'o@example.com', '0.2.0');
    expect(m.to).toBe('o@example.com');
    expect(m.replyTo).toBe('v@example.com');
    expect(m.text).toBe('Pedals inverted\n\n--\nKind: hardware\nReply-To: v@example.com\nServer version: 0.2.0\n\nDetails:\n{"app":"0.2.0"}\n');
  });

  it('says when no email or details were given', () => {
    const m = composeMail({ kind: 'idea', message: 'More drills' }, 'o@example.com', 'unknown');
    expect(m.replyTo).toBeUndefined();
    expect(m.text).toContain('Reply-To: none\n');
    expect(m.text).toContain('Details:\nnot included\n');
  });
});
