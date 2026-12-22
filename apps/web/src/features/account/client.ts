// Account state and calls to the site's own /api (ADR 0024). Optional: when accounts are off, or a
// static server answers instead of the Worker, the status is `off` and the site shows no account UI.
import { useSyncExternalStore } from 'react';

export type Phone = { id: string; name: string; lastSeenAt: number };
export type BrowserRow = { id: string; label: string; lastSeenAt: number; current: boolean; phones: Phone[] };
export type Passkey = { id: string; createdAt: number; lastUsedAt: number | null };
export type Me = { email: string; passkeys: Passkey[]; browsers: BrowserRow[] };
export type AccountState =
  /** `error`: the server could not be reached or failed; worth another try, unlike `off`. */
  | { status: 'loading' | 'off' | 'error' }
  /** `hidden`: accounts work but are not announced yet, so the header shows no Sign in link. */
  | { status: 'signedOut'; hidden: boolean }
  | { status: 'signedIn'; me: Me };
/** Never throws: status 0 is a network failure or timeout. */
export type Reply = { status: number; data: Record<string, unknown> };
export type AccountApi = { post(path: string, body?: unknown): Promise<Reply>; getJson(path: string): Promise<Reply> };
export type Account = AccountApi & {
  get(): AccountState;
  subscribe(cb: () => void): () => void;
  refresh(): Promise<void>;
  /** The first load, once: only on an account page, or where someone has signed in before. */
  load(onAccountPage: boolean): void;
};

/** The public Sign in link. Turned on right after the deploy wiring lands, for v0.3.0. */
export const ACCOUNTS_PUBLIC: boolean = false;
/** Header link text, or null for no link. */
export function headerLabel(s: AccountState, isPublic = ACCOUNTS_PUBLIC): string | null {
  if (s.status === 'signedIn') return 'Account';
  return isPublic && s.status !== 'off' && !(s.status === 'signedOut' && s.hidden) ? 'Sign in' : null;
}

/** "Someone has signed in here": not personal, it only saves other visitors a request to the Worker. */
export const MARKER = 'tbt.account.v1';
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const browserStore = (): Store | null => { try { return localStorage; } catch { return null; } };

export function createAccount(fetchImpl: typeof fetch = (...a) => fetch(...a), store: Store | null = browserStore()): Account {
  let state: AccountState = { status: 'loading' };
  let latest = 0;
  const subs = new Set<() => void>();
  let loaded = false;
  const known = () => { try { return store?.getItem(MARKER) === '1'; } catch { return false; } };
  const mark = (on: boolean) => { try { if (on) store?.setItem(MARKER, '1'); else store?.removeItem(MARKER); } catch { /* storage blocked: the account pages still work */ } };
  const set = (s: AccountState) => { state = s; for (const cb of [...subs]) cb(); };

  async function request(path: string, init?: RequestInit): Promise<Reply & { json: boolean }> {
    try {
      const res = await fetchImpl(path, { ...init, signal: AbortSignal.timeout(15_000) });
      const json = (res.headers.get('Content-Type') ?? '').includes('application/json');
      return { status: res.status, json, data: json ? ((await res.json()) as Record<string, unknown>) : {} };
    } catch {
      return { status: 0, json: false, data: {} };
    }
  }
  const reply = async (r: Promise<Reply & { json: boolean }>): Promise<Reply> => { const { status, data } = await r; return { status, data }; };

  return {
    load(onAccountPage) {
      if (loaded || !(onAccountPage || known())) return;
      loaded = true;
      void this.refresh();
    },
    get: () => state,
    subscribe: (cb) => { subs.add(cb); return () => subs.delete(cb); },
    async refresh() {
      const mine = ++latest;
      const r = await request('/api/me');
      if (mine !== latest) return;
      if (r.status === 200 && r.json) mark(true);
      else if (r.status === 401 || r.status === 404) mark(false);
      if (r.status === 200 && r.json) set({ status: 'signedIn', me: r.data as unknown as Me });
      else if (r.status === 401) set({ status: 'signedOut', hidden: r.data.mode !== 'on' });
      else if (r.status === 0 || r.status === 429 || r.status >= 500) {
        if (state.status !== 'signedIn' && state.status !== 'signedOut') set({ status: 'error' }); // otherwise keep what we know
      } else set({ status: 'off' });
    },
    post: (path, body = {}) => reply(request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })),
    getJson: (path) => reply(request(path)),
  };
}

export const useAccount = (a: Account): AccountState => useSyncExternalStore(a.subscribe, a.get);

/**
 * Removes a sign-in token (#t=) or pairing code (#c=) from the address at once, so nothing else on
 * the page can read it, and returns the token. main.tsx calls this before the app renders.
 */
export function takeToken(): string | null {
  const m = /^#([tc])=(.*)$/.exec(location.hash);
  if (!m) return null;
  history.replaceState(null, '', location.pathname + location.search);
  return m[1] === 't' ? m[2]! : null;
}

/** The token this page was opened with; main.tsx fills it in, EmailView uses it. */
export const opened: { token: string | null } = { token: null };
