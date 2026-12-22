import { describe, expect, it } from 'vitest';
import { API_HEADERS, apiJson, readCapped } from './http';

const streamOf = (bytes: number, chunk = 1000) =>
  new ReadableStream<Uint8Array>({
    start(c) {
      for (let left = bytes; left > 0; left -= chunk) c.enqueue(new Uint8Array(Math.min(chunk, left)).fill(97));
      c.close();
    },
  });
// A body stream with no Content-Length header (chunked upload).
const req = (bytes: number) => new Request('https://x.test/', { method: 'POST', body: streamOf(bytes), duplex: 'half' } as RequestInit);

describe('apiJson', () => {
  it('sets all four API headers and a JSON content type', async () => {
    const r = apiJson({ ok: true }, 202);
    expect(r.status).toBe(202);
    for (const [k, v] of Object.entries(API_HEADERS)) expect(r.headers.get(k)).toBe(v);
    expect(r.headers.get('referrer-policy')).toBe('no-referrer');
    expect(r.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(await r.json()).toEqual({ ok: true });
  });

  it('keeps extra headers', () => {
    expect(apiJson({}, 405, { Allow: 'POST' }).headers.get('allow')).toBe('POST');
  });
});

describe('readCapped', () => {
  it('returns the body text at the cap', async () => {
    expect((await readCapped(req(32), 32))?.length).toBe(32);
  });

  it('returns null past the cap without a Content-Length header', async () => {
    const r = req(32769);
    expect(r.headers.get('content-length')).toBeNull();
    expect(await readCapped(r, 32768)).toBeNull();
  });

  it('decodes UTF-8 split across chunks', async () => {
    const bytes = new TextEncoder().encode('\u{1F600}'.repeat(3));
    const body = new ReadableStream<Uint8Array>({ start(c) { for (const b of bytes) c.enqueue(new Uint8Array([b])); c.close(); } });
    const r = new Request('https://x.test/', { method: 'POST', body, duplex: 'half' } as RequestInit);
    expect(await readCapped(r, 100)).toBe('\u{1F600}'.repeat(3));
  });

  it('returns an empty string for no body', async () => {
    expect(await readCapped(new Request('https://x.test/', { method: 'POST' }), 10)).toBe('');
  });
});
