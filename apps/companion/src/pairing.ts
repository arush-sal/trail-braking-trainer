// Phone side of pairing (R-044, ADR 0021 "Pairing"; server contract: apps/api/src/auth/pair.ts). The phone
// makes its own token and claims the scanned code with the token's hash; the PC shows the same confirm
// number and allows it. The token itself is sent only as the bearer header of /api/pair/status.
import type { HttpOptions } from '@capacitor/core';

/** Set at build time in vite.config.ts, which also puts its relay into the page's CSP. */
export const SITE_ORIGIN: string = import.meta.env.VITE_SITE_ORIGIN;
/** CapacitorHttp.request: native HTTP, so no CORS. Rejects without a network. */
export type Http = (o: HttpOptions) => Promise<{ status: number; data: unknown }>;

/** The server allows one status call a second. */
const POLL_MS = 1000;
const MAX_POLL_MS = 10_000;
const CLAIM_RETRY_MS = [1000, 2000, 4000];
const HTTP_TIMEOUT_MS = 10_000;
const UNPAIR_TIMEOUT_MS = 5000;

const SECRET = /^[A-Za-z0-9_-]{43}$/;
const PREFIX = `${SITE_ORIGIN}/pair#c=`;
/** The code in a scanned text, or null when it is anything but this site's pairing QR. */
export const parseQr = (text: string): string | null => (text.startsWith(PREFIX) && SECRET.test(text.slice(PREFIX.length)) ? text.slice(PREFIX.length) : null);
export const isToken = (t: string | null): t is string => t !== null && SECRET.test(t);

const base64url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
export const newToken = () => base64url(crypto.getRandomValues(new Uint8Array(32)));
export const tokenHash = async (token: string) => base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))));

/** The device name as the server accepts it (trimmed), or null. */
export function validName(name: string): string | null {
  const n = name.trim();
  // eslint-disable-next-line no-control-regex -- excluding control characters is the point
  return /^[^\x00-\x1f\x7f]{1,64}$/.test(n) ? n : null;
}

/** null: no answer (no network, or it timed out). */
const post = (http: Http, path: string, headers: Record<string, string>, data?: unknown) =>
  http({ url: SITE_ORIGIN + path, method: 'POST', headers, data, connectTimeout: HTTP_TIMEOUT_MS, readTimeout: HTTP_TIMEOUT_MS, disableRedirects: true }).then(
    ({ status, data }) => ({ status, body: (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown> }),
    () => null,
  );

const STATES = ['pending', 'active', 'denied', 'expired'] as const;
/** gone: 401, the server no longer knows this token. busy: 429. down: no usable answer. */
export type PairStatus = (typeof STATES)[number] | 'gone' | 'busy' | 'down';
export async function pairStatus(http: Http, token: string): Promise<PairStatus> {
  const r = await post(http, '/api/pair/status', { Authorization: `Bearer ${token}` });
  if (r?.status === 401) return 'gone';
  if (r?.status === 429) return 'busy';
  return (r?.status === 200 && STATES.find((s) => s === r.body.state)) || 'down';
}

/** Ends the token on the server. True once it is gone there (removed now, or already unknown). */
export const unpairToken = (http: Http, token: string): Promise<boolean> =>
  Promise.race([
    post(http, '/api/pair/unpair', { Authorization: `Bearer ${token}` }).then((r) => r?.status === 200 || r?.status === 401),
    new Promise<boolean>((done) => setTimeout(done, UNPAIR_TIMEOUT_MS, false)),
  ]);

/** One scanned code. Keep it to continue after `network`, `busy` or `server`: a repeat must carry the same token. */
export type Attempt = { readonly code: string; readonly name: string; token: string; confirm?: string; /** A claim got no clear answer, so it may have landed. */ unsure?: boolean };
export const newAttempt = (code: string, name: string): Attempt => ({ code, name, token: newToken() });

export type PairFail = 'code' | 'cancelled' | 'denied' | 'expired' | 'name' | 'network' | 'busy' | 'server';
type Outcome = { token: string } | { fail: PairFail };
type Deps = { http: Http; signal: AbortSignal; /** The number to compare; offline: the last status call got no answer. */ onWaiting: (confirm: string, offline: boolean) => void };

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((done) => {
    const t = setTimeout(done, ms);
    signal.addEventListener('abort', () => (clearTimeout(t), done()), { once: true });
  });

/** claim -> waiting (poll) -> token, or why not. null once aborted. */
export async function runPairing(a: Attempt, d: Deps): Promise<Outcome | null> {
  const early = a.confirm ? null : await claim(a, d);
  if (d.signal.aborted) return null;
  if (early) return early;
  d.onWaiting(a.confirm!, false);
  for (let pause = POLL_MS; ; ) {
    await wait(pause, d.signal);
    if (d.signal.aborted) return null;
    const s = await pairStatus(d.http, a.token);
    if (d.signal.aborted) return null;
    if (s === 'gone') return { fail: 'cancelled' };
    if (s !== 'pending' && s !== 'busy' && s !== 'down') return settle(a, s);
    pause = s === 'pending' ? POLL_MS : Math.min(pause * 2, MAX_POLL_MS);
    d.onWaiting(a.confirm!, s === 'down');
  }
}
const settle = (a: Attempt, s: 'active' | 'denied' | 'expired'): Outcome => (s === 'active' ? { token: a.token } : { fail: s });

/** null: claimed, a.confirm is set. */
async function claim(a: Attempt, d: Deps): Promise<Outcome | null> {
  let replaced = false;
  for (let tries = 0; ; tries++) {
    const r = await post(d.http, '/api/pair/claim', { 'Content-Type': 'application/json' }, { code: a.code, deviceName: a.name, tokenHash: await tokenHash(a.token) });
    if (d.signal.aborted) return null;
    let fail: PairFail = r ? 'server' : 'network';
    if (r?.status === 200 && typeof r.body.confirm === 'string' && /^\d{4}$/.test(r.body.confirm)) {
      a.confirm = r.body.confirm;
      return null;
    }
    if (r?.status === 400) return { fail: 'name' };
    if (r?.status === 409) {
      if (replaced) return { fail };
      replaced = true; // this token is taken: nothing was claimed with it
      a.token = newToken();
      a.unsure = false;
      continue;
    }
    if (r?.status === 404) {
      const s = a.unsure ? await pairStatus(d.http, a.token) : 'gone';
      if (s === 'gone') return { fail: 'code' };
      if (s === 'active' || s === 'denied' || s === 'expired') return settle(a, s);
    } else if (r?.status === 429) fail = 'busy';
    else a.unsure = true;
    if (tries >= CLAIM_RETRY_MS.length) return { fail };
    await wait(CLAIM_RETRY_MS[tries]!, d.signal);
    if (d.signal.aborted) return null;
  }
}
