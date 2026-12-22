// Training history kept in this browser only (ADR 0023, R-049): one IndexedDB database,
// never uploaded. The only browser storage besides setupStore (tbt.setup.v1). On by default;
// the switch lives here (not in tbt.setup.v1, whose strict parser would drop a saved
// calibration on rollback). Without IndexedDB, or after a quota error, history is off and
// every call resolves quietly.
import type { SessionResults } from '../wasm/sessionBridge';

export const HISTORY_DB = 'tbt.history.v1';
/** core/metrics MaxDisplayPoints: the display traces are already bounded by it. */
export const MAX_POINTS = 1000;
const MAX_SESSIONS = 200;
const MAX_BYTES = 50_000_000; // about 50 MB of serialized results

export type HistoryOutcome = 'complete' | 'stopped';
export type HistoryEntry = { id: string; endedAt: number; mode: SessionResults['mode']; label: string; outcome: HistoryOutcome; results: SessionResults };
export type HistorySummary = Omit<HistoryEntry, 'results'> & { rounds: number; bytes: number };
export type HistoryError = 'unavailable' | 'quota';

type Shape = NonNullable<SessionResults['rounds'][number]['shape']>;

/** Drops full-resolution traces and caps self-paced shape series (results(false) leaves them full size). Never mutates. */
export function compactResults(r: SessionResults, maxPoints = MAX_POINTS): SessionResults {
  const cap = (shape: Shape): Shape => Object.fromEntries(Object.entries(shape).map(([axis, s]) => {
    const n = s.u.length;
    if (n <= maxPoints) return [axis, s];
    const idx = Array.from({ length: maxPoints }, (_, i) => Math.round((i * (n - 1)) / (maxPoints - 1)));
    return [axis, { u: idx.map((i) => s.u[i]!), actual: idx.map((i) => s.actual[i] ?? null), desired: idx.map((i) => s.desired[i]!) }];
  }));
  return {
    ...r,
    rounds: r.rounds.map((round) => {
      const c = { ...round, ...(round.shape && { shape: cap(round.shape) }) };
      delete c.traces;
      return c;
    }),
  };
}

const req = <T>(r: IDBRequest<T>) => new Promise<T>((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

/** idb: undefined = the browser's IndexedDB, null = none (history unavailable). */
export function createHistoryStore({ idb = globalThis.indexedDB as IDBFactory | null | undefined, maxSessions = MAX_SESSIONS, maxBytes = MAX_BYTES }: { idb?: IDBFactory | null; maxSessions?: number; maxBytes?: number } = {}) {
  let failed: HistoryError | null = idb ? null : 'unavailable';
  let db: Promise<IDBDatabase> | null = null;
  const subs = new Set<() => void>();
  const notify = () => subs.forEach((f) => f());

  const open = () => (db ??= new Promise<IDBDatabase>((res, rej) => {
    const r = idb!.open(HISTORY_DB, 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore('summaries', { keyPath: 'id' });
      r.result.createObjectStore('sessions', { keyPath: 'id' });
      r.result.createObjectStore('meta');
    };
    r.onsuccess = () => {
      const d = r.result;
      d.onversionchange = () => { d.close(); db = null; }; // never block another tab's upgrade
      d.onclose = () => { db = null; }; // e.g. site data cleared: reopen next time
      res(d);
    };
    r.onerror = () => rej(r.error);
  }).catch((e: unknown) => { db = null; failed = 'unavailable'; notify(); throw e; }));

  /**
   * One transaction: fn issues its requests synchronously (or from request callbacks) and may return a
   * promise for a value. Any failure in fn aborts the transaction, so a save never half-commits; the
   * error comes from onabort, where IndexedDB has set it (QuotaExceededError included).
   */
  async function tx<T>(stores: string[], mode: IDBTransactionMode, fn: (t: IDBTransaction) => T | Promise<T>): Promise<T> {
    const t = (await open()).transaction(stores, mode);
    const committed = new Promise<void>((res, rej) => {
      t.oncomplete = () => res();
      t.onabort = () => rej(t.error ?? new DOMException('aborted', 'AbortError'));
    });
    const abort = (e: unknown) => { try { t.abort(); } catch { /* already finished */ } committed.catch(() => {}); throw e; };
    let out: Promise<T>;
    try { out = Promise.resolve(fn(t)).catch(abort); } catch (e) { return abort(e); }
    const [value] = await Promise.all([out, committed]);
    return value;
  }

  const fail = (e: unknown): false => {
    failed = (e as DOMException | null)?.name === 'QuotaExceededError' ? 'quota' : failed ?? 'unavailable';
    notify();
    return false;
  };

  async function enabled(): Promise<boolean> {
    if (!idb) return false;
    try { return (await tx(['meta'], 'readonly', (t) => req(t.objectStore('meta').get('enabled')))) !== false; } catch { return false; }
  }

  async function list(): Promise<HistorySummary[]> {
    if (!idb) return [];
    try {
      const all = await tx(['summaries'], 'readonly', (t) => req(t.objectStore('summaries').getAll() as IDBRequest<HistorySummary[]>));
      return all.sort((a, b) => b.endedAt - a.endedAt);
    } catch { return []; }
  }

  async function prune() {
    let count = 0, bytes = 0;
    const drop = (await list()).filter((s) => {
      count += 1; bytes += s.bytes;
      return count > 1 && (count > maxSessions || bytes > maxBytes); // the newest always stays
    }).map((s) => s.id);
    if (drop.length === 0) return;
    await tx(['summaries', 'sessions'], 'readwrite', (t) => {
      for (const id of drop) { t.objectStore('summaries').delete(id); t.objectStore('sessions').delete(id); }
    });
  }

  return {
    available: () => failed === null,
    error: () => failed,
    enabled,
    list,
    subscribe(fn: () => void) { subs.add(fn); return () => { subs.delete(fn); }; },

    async setEnabled(on: boolean) {
      if (!idb) return;
      try { await tx(['meta'], 'readwrite', (t) => { t.objectStore('meta').put(on, 'enabled'); }); } catch (e) { fail(e); return; }
      notify();
    },

    /** Saves one finished session. The id is fixed at session start, so a repeat save overwrites. */
    async save(e: HistoryEntry): Promise<boolean> {
      if (failed || !idb) return false;
      const results = compactResults(e.results);
      const bytes = JSON.stringify(results).length;
      const summary: HistorySummary = { id: e.id, endedAt: e.endedAt, mode: e.mode, label: e.label, outcome: e.outcome, rounds: results.rounds.length, bytes };
      let saved: boolean;
      try {
        // The switch is read in the same transaction as the write, so another tab turning history off wins.
        saved = await tx(['meta', 'summaries', 'sessions'], 'readwrite', (t) => new Promise<boolean>((res, rej) => {
          const on = t.objectStore('meta').get('enabled');
          on.onerror = () => rej(on.error);
          on.onsuccess = () => {
            if (on.result === false) return res(false);
            try {
              t.objectStore('summaries').put(summary);
              t.objectStore('sessions').put({ ...e, results });
              res(true);
            } catch (err) { rej(err); }
          };
        }));
        if (saved) await prune();
      } catch (err) { return fail(err); }
      if (saved) notify();
      return saved;
    },

    async get(id: string): Promise<HistoryEntry | null> {
      if (!idb) return null;
      try { return (await tx(['sessions'], 'readonly', (t) => req(t.objectStore('sessions').get(id) as IDBRequest<HistoryEntry | undefined>))) ?? null; } catch { return null; }
    },

    async remove(id: string) {
      if (!idb) return;
      try { await tx(['summaries', 'sessions'], 'readwrite', (t) => { t.objectStore('summaries').delete(id); t.objectStore('sessions').delete(id); }); } catch { return; }
      if (failed === 'quota') failed = null; // space freed: try saving again
      notify();
    },

    /** Deletes every saved session; the on/off switch stays as it is. */
    async clear() {
      if (!idb) return;
      try { await tx(['summaries', 'sessions'], 'readwrite', (t) => { t.objectStore('summaries').clear(); t.objectStore('sessions').clear(); }); } catch { return; }
      if (failed === 'quota') failed = null;
      notify();
    },
  };
}
export type HistoryStore = ReturnType<typeof createHistoryStore>;
