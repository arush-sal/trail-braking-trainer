import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SITE_ORIGIN, newAttempt, newToken, pairStatus, parseQr, runPairing, tokenHash, unpairToken, validName, type Http } from './pairing';

const CODE = 'A'.repeat(20) + 'b-_'.repeat(7) + '09';
type Answer = { status: number; data?: unknown } | 'lost';

/** The server: answers claim and status calls in order (the last one repeats). */
function server(claims: Answer[], statuses: Answer[] = []) {
  const seen: { path: string; data?: Record<string, string>; auth?: string }[] = [];
  const http: Http = async (o) => {
    const path = o.url.replace(SITE_ORIGIN, '');
    seen.push({ path, data: o.data, auth: o.headers?.Authorization });
    const q = path === '/api/pair/claim' ? claims : statuses;
    const a = q.length > 1 ? q.shift()! : q[0]!;
    if (a === 'lost') throw new Error('network');
    return { status: a.status, data: a.data ?? {} };
  };
  return { http, seen, count: (p: string) => seen.filter((s) => s.path === p).length };
}
const ok = (confirm = '0427') => ({ status: 200, data: { confirm } });
const st = (state: string) => ({ status: 200, data: { state } });

async function run(s: ReturnType<typeof server>, a = newAttempt(CODE, 'Pixel'), signal = new AbortController().signal) {
  const waiting = vi.fn();
  let result: unknown;
  void runPairing(a, { http: s.http, signal, onWaiting: waiting }).then((r) => (result = r));
  return { a, waiting, result: () => result, until };

  async function until() {
    for (let i = 0; i < 240 && result === undefined; i++) await vi.advanceTimersByTimeAsync(250);
    return result;
  }
}

describe('the QR code', () => {
  it('is exactly the site origin, /pair and a 43-character code', () => {
    expect(CODE).toHaveLength(43);
    expect(parseQr(`${SITE_ORIGIN}/pair#c=${CODE}`)).toBe(CODE);
  });
  it.each([
    ['another origin', `https://evil.example/pair#c=${CODE}`],
    ['a look-alike origin', `${SITE_ORIGIN}.evil.example/pair#c=${CODE}`],
    ['http', `${SITE_ORIGIN.replace('https', 'http')}/pair#c=${CODE}`],
    ['another path', `${SITE_ORIGIN}/pair/#c=${CODE}`],
    ['a query', `${SITE_ORIGIN}/pair?x=1#c=${CODE}`],
    ['a short code', `${SITE_ORIGIN}/pair#c=${CODE.slice(1)}`],
    ['a long code', `${SITE_ORIGIN}/pair#c=${CODE}A`],
    ['other characters', `${SITE_ORIGIN}/pair#c=${CODE.slice(1)}=`],
    ['surrounding space', ` ${SITE_ORIGIN}/pair#c=${CODE}\n`],
    ['nothing', ''],
  ])('refuses %s', (_n, text) => expect(parseQr(text)).toBeNull());
});

describe('the token', () => {
  it('is 32 random bytes as unpadded base64url', () => {
    const a = newToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(newToken()).not.toBe(a);
  });
  it('is hashed as the text of the token (known SHA-256 value)', async () => {
    // printf %s AAAA...A (43) | openssl dgst -sha256 -binary | basenc --base64url | tr -d =
    expect(await tokenHash('A'.repeat(43))).toBe('DwBzhbb51LfusnSGBa_hqYSgo7-j8BTQnip4TOnlzRo');
  });
});

it('device names: 1-64 characters after trimming, no control characters', () => {
  expect(validName('  Pixel 7 ')).toBe('Pixel 7');
  expect(validName('x'.repeat(64))).toHaveLength(64);
  for (const bad of ['', '   ', 'x'.repeat(65), 'a\nb', 'a\x7fb']) expect(validName(bad)).toBeNull();
});

describe('pairStatus', () => {
  it('sends the token only as a bearer header and never follows redirects', async () => {
    const http = vi.fn<Http>(async () => ({ status: 200, data: { state: 'active' } }));
    expect(await pairStatus(http, 'tok')).toBe('active');
    const o = http.mock.calls[0]![0];
    expect(o).toMatchObject({ url: `${SITE_ORIGIN}/api/pair/status`, method: 'POST', headers: { Authorization: 'Bearer tok' }, disableRedirects: true });
    expect(o.url).not.toContain('tok');
  });
  it.each([
    [{ status: 401 }, 'gone'], [{ status: 429 }, 'busy'], [{ status: 503 }, 'down'], [{ status: 404 }, 'down'],
    [{ status: 200, data: '<html>' }, 'down'], [{ status: 200, data: { state: 'odd' } }, 'down'], ['lost' as const, 'down'],
  ])('%o means %s', async (a, want) => expect(await pairStatus(server([], [a]).http, 't')).toBe(want));
});

describe('unpairToken', () => {
  it('sends the token only as a bearer header', async () => {
    const http = vi.fn<Http>(async () => ({ status: 200, data: {} }));
    expect(await unpairToken(http, 'tok')).toBe(true);
    const o = http.mock.calls[0]![0];
    expect(o).toMatchObject({ url: `${SITE_ORIGIN}/api/pair/unpair`, method: 'POST', headers: { Authorization: 'Bearer tok' }, disableRedirects: true });
    expect(o.data).toBeUndefined();
  });
  it.each([[401, true], [404, false], [429, false], [500, false]])('%i: removed is %s', async (status, removed) =>
    expect(await unpairToken(async () => ({ status, data: {} }), 't')).toBe(removed));
  it('offline or silent for 5 s counts as not removed', async () => {
    expect(await unpairToken(async () => Promise.reject(new Error('offline')), 't')).toBe(false);
    vi.useFakeTimers();
    let r: unknown;
    void unpairToken(() => new Promise(() => undefined), 't').then((x) => (r = x));
    await vi.advanceTimersByTimeAsync(4999);
    expect(r).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(r).toBe(false);
    vi.useRealTimers();
  });
});

describe('pairing', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // The real digest runs on a thread that fake time does not wait for; tokenHash itself is tested above.
    vi.spyOn(crypto.subtle, 'digest').mockImplementation(async (_a, d) => Uint8Array.from(createHash('sha256').update(d as Uint8Array).digest()).buffer);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('claims with the hash, shows the confirm number, then reports the token once allowed', async () => {
    const s = server([ok()], [st('pending'), st('pending'), st('active')]);
    const r = await run(s);
    expect(await r.until()).toEqual({ token: r.a.token });
    expect(s.seen[0]).toMatchObject({ path: '/api/pair/claim', data: { code: CODE, deviceName: 'Pixel', tokenHash: await tokenHash(r.a.token) } });
    expect(JSON.stringify(s.seen[0])).not.toContain(r.a.token);
    expect(r.waiting).toHaveBeenCalledWith('0427', false);
    expect(s.count('/api/pair/status')).toBe(3);
  });

  it('polls at most once a second', async () => {
    const s = server([ok()], [st('pending')]);
    const ac = new AbortController();
    const r = await run(s, undefined, ac.signal);
    await vi.advanceTimersByTimeAsync(0);
    expect(r.waiting).toHaveBeenCalled();
    const before = s.count('/api/pair/status');
    await vi.advanceTimersByTimeAsync(5000);
    expect(s.count('/api/pair/status') - before).toBeLessThanOrEqual(5);
    ac.abort();
    await vi.advanceTimersByTimeAsync(5000);
    expect(r.result()).toBeNull(); // cancelled: no outcome
    const after = s.count('/api/pair/status');
    await vi.advanceTimersByTimeAsync(5000);
    expect(s.count('/api/pair/status')).toBe(after);
  });

  it('backs off on 429 and says when the network is gone while waiting', async () => {
    const s = server([ok()], [{ status: 429 }, { status: 429 }, 'lost', st('active')]);
    const r = await run(s);
    await vi.advanceTimersByTimeAsync(1000);
    expect(s.count('/api/pair/status')).toBe(1);
    await vi.advanceTimersByTimeAsync(1500); // 2 s after the first 429
    expect(s.count('/api/pair/status')).toBe(1);
    expect(await r.until()).toEqual({ token: r.a.token });
    expect(r.waiting).toHaveBeenCalledWith('0427', true);
  });

  it('asks less and less often while there is no answer', async () => {
    const s = server([ok()], ['lost']);
    const ac = new AbortController();
    await run(s, undefined, ac.signal);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(s.count('/api/pair/status')).toBeLessThanOrEqual(16); // 1, 2, 4, 8, then every 10 s
    ac.abort();
    await vi.advanceTimersByTimeAsync(0);
  });

  it.each([['denied', st('denied'), 'denied'], ['expired', st('expired'), 'expired'], ['cancelled on the PC', { status: 401 }, 'cancelled']])('%s ends it', async (_n, a, fail) =>
    expect(await (await run(server([ok()], [a]))).until()).toEqual({ fail }));

  it('a wrong, used or expired code fails at once', async () => {
    const s = server([{ status: 404 }]);
    expect(await (await run(s)).until()).toEqual({ fail: 'code' });
    expect(s.seen).toHaveLength(1);
  });
  it('a refused name says so', async () => expect(await (await run(server([{ status: 400 }]))).until()).toEqual({ fail: 'name' }));

  it('retries a lost claim identically', async () => {
    const s = server(['lost', ok('0001')], [st('active')]);
    const r = await run(s);
    expect(await r.until()).toEqual({ token: r.a.token });
    expect(s.seen[1]).toEqual(s.seen[0]);
  });

  it.each([['active', { token: true }], ['denied', { fail: 'denied' }], ['expired', { fail: 'expired' }]])('404 on a retry after a lost answer: status %s decides', async (state, want) => {
    const s = server(['lost', { status: 404 }], [st(state)]);
    const r = await run(s);
    expect(await r.until()).toEqual('token' in want ? { token: r.a.token } : want);
    expect(s.count('/api/pair/claim')).toBe(2);
  });
  it('404 on a retry after a lost answer: 401 means the claim never landed', async () =>
    expect(await (await run(server(['lost', { status: 404 }], [{ status: 401 }]))).until()).toEqual({ fail: 'code' }));

  it('409 makes a new token and retries once', async () => {
    const s = server([{ status: 409 }, ok()], [st('active')]);
    const a = newAttempt(CODE, 'Pixel');
    const first = a.token;
    const r = await run(s, a);
    const got = (await r.until()) as { token: string };
    expect(got.token).not.toBe(first);
    expect(s.seen[1]!.data!.tokenHash).toBe(await tokenHash(got.token));
    const twice = server([{ status: 409 }]);
    expect(await (await run(twice)).until()).toEqual({ fail: 'server' });
    expect(twice.count('/api/pair/claim')).toBe(2);
  });

  it('without a network it gives up after a few tries, and the same attempt can continue', async () => {
    const s = server(['lost']);
    const r = await run(s);
    expect(await r.until()).toEqual({ fail: 'network' });
    expect(s.count('/api/pair/claim')).toBe(4);
    const back = server([{ status: 404 }], [st('active')]); // an earlier claim landed and was allowed
    expect(await (await run(back, r.a)).until()).toEqual({ token: r.a.token });
  });
  it('reports a busy server', async () => expect(await (await run(server([{ status: 429 }]))).until()).toEqual({ fail: 'busy' }));
  it('an answer without a 4-digit number is not a claim', async () => expect(await (await run(server([ok('42')]))).until()).toEqual({ fail: 'server' }));
});
