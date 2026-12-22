// Response helpers shared by every /api route. `_headers` does not apply to Worker responses, so
// the API sets its own security headers here.

export const API_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer',
});

export function apiJson(body: unknown, status: number, extra?: HeadersInit): Response {
  const headers = new Headers(extra);
  for (const [k, v] of Object.entries(API_HEADERS)) headers.set(k, v);
  headers.set('Content-Type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify(body), { status, headers });
}

/** A bodiless API response (e.g. 204) with the API headers. */
export function apiEmpty(status: number, extra?: HeadersInit): Response {
  const headers = new Headers(extra);
  for (const [k, v] of Object.entries(API_HEADERS)) headers.set(k, v);
  return new Response(null, { status, headers });
}

/**
 * The request body as UTF-8 text, or null once more than `maxBytes` arrive. Counts while
 * streaming (Content-Length may be absent or wrong) and stops reading at the cap.
 */
export async function readCapped(req: Request, maxBytes: number): Promise<string | null> {
  if (!req.body) return '';
  const reader = req.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
}
