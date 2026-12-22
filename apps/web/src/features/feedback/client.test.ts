import { describe, expect, it, vi } from 'vitest';
import { kindFrom, submitFeedback, type FeedbackPayload } from './client';

const payload: FeedbackPayload = { kind: 'bug', message: 'Brake stuck', website: '' };
const answer = (status: number, body: unknown = {}) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch;

describe('submitFeedback', () => {
  it('posts JSON to /api/feedback and reports success on 202', async () => {
    const f = answer(202, { ok: true });
    expect(await submitFeedback(payload, f)).toEqual({ ok: true });
    const [url, init] = (f as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toBe('/api/feedback');
    expect(init.method).toBe('POST');
    expect(new Headers(init.headers).get('content-type')).toBe('application/json');
    expect(JSON.parse(init.body)).toEqual(payload);
    expect(init.signal).toBeInstanceOf(AbortSignal); // a stalled network ends in an error, not a spinner
  });

  it.each([
    [400, 'invalid'], [413, 'invalid'], [415, 'invalid'],
    [429, 'rate'], [503, 'unavailable'], [502, 'server'], [500, 'server'], [403, 'server'],
  ] as const)('maps %i to %s', async (status, reason) => {
    const r = await submitFeedback(payload, answer(status));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe(reason);
  });

  it('maps a network failure to network', async () => {
    const f = vi.fn(async () => { throw new TypeError('offline'); }) as unknown as typeof fetch;
    const r = await submitFeedback(payload, f);
    expect(r).toMatchObject({ ok: false, reason: 'network' });
  });

  it('gives the exact copy for rate limits and other failures', async () => {
    expect(await submitFeedback(payload, answer(429))).toEqual({ ok: false, reason: 'rate', message: 'Too many reports from here. Try again in a minute.' });
    expect(await submitFeedback(payload, answer(502))).toEqual({ ok: false, reason: 'server', message: 'Could not send right now. Your text is still here; try again or copy it.' });
  });
});

describe('kindFrom', () => {
  it('reads a known kind from a search string, else undefined', () => {
    expect(kindFrom('?kind=hardware')).toBe('hardware');
    expect(kindFrom('?kind=idea&x=1')).toBe('idea');
    expect(kindFrom('?kind=spam')).toBeUndefined();
    expect(kindFrom('')).toBeUndefined();
  });
});
