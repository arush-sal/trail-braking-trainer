import { IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SessionResults } from '../wasm/sessionBridge';
import { compactResults, createHistoryStore, HISTORY_DB, type HistoryEntry } from './store';

const results = (rounds = 1, extra: Partial<SessionResults> = {}): SessionResults => ({
  apiVersion: 1, mode: 'guided', drill: { name: 'Hold 40' } as SessionResults['drill'],
  rounds: Array.from({ length: rounds }, (_, i) => ({
    round: i + 1, attempt: 1, outcome: 'completedTimed', selfPaced: false, durationMs: 5000, phases: [],
    display: { brake: { t: [0, 1], actual: [0, 0.4], valid: [true, true] } }, accuracy: [], smoothness: [], timing: [],
  })) as SessionResults['rounds'],
  consistency: [], recommendations: [], ...extra,
});
const entry = (id: string, endedAt: number, r = results()): HistoryEntry => ({ id, endedAt, mode: 'guided', label: 'Hold 40', outcome: 'complete', results: r });

afterEach(() => vi.restoreAllMocks());

describe('history store', () => {
  it('saves a session and lists summaries newest first', async () => {
    const h = createHistoryStore({ idb: new IDBFactory() });
    expect(await h.save(entry('a', 1000, results(2)))).toBe(true);
    expect(await h.save(entry('b', 2000))).toBe(true);
    const list = await h.list();
    expect(list.map((s) => s.id)).toEqual(['b', 'a']);
    expect(list[1]).toMatchObject({ id: 'a', endedAt: 1000, label: 'Hold 40', outcome: 'complete', rounds: 2 });
    expect(list[1]!.bytes).toBeGreaterThan(0);
    expect((await h.get('a'))?.results.rounds).toHaveLength(2);
    expect(await h.get('missing')).toBeNull();
  });

  it('saves a session exactly once (same id overwrites)', async () => {
    const h = createHistoryStore({ idb: new IDBFactory() });
    await h.save(entry('a', 1000));
    await h.save(entry('a', 1000));
    expect(await h.list()).toHaveLength(1);
  });

  it('is on by default; off stores nothing and persists across reloads', async () => {
    const idb = new IDBFactory();
    const h = createHistoryStore({ idb });
    expect(await h.enabled()).toBe(true);
    await h.setEnabled(false);
    expect(await h.save(entry('a', 1))).toBe(false);
    expect(await h.list()).toEqual([]);
    expect(await createHistoryStore({ idb }).enabled()).toBe(false); // a reload keeps the choice
  });

  it('prunes the oldest sessions past the count and size caps', async () => {
    const byCount = createHistoryStore({ idb: new IDBFactory(), maxSessions: 3 });
    for (let i = 1; i <= 5; i++) await byCount.save(entry(`s${i}`, i));
    expect((await byCount.list()).map((s) => s.id)).toEqual(['s5', 's4', 's3']);
    expect(await byCount.get('s1')).toBeNull();

    const one = JSON.stringify(compactResults(results())).length;
    const bySize = createHistoryStore({ idb: new IDBFactory(), maxBytes: one * 2 + 1 });
    for (let i = 1; i <= 4; i++) await bySize.save(entry(`s${i}`, i));
    expect((await bySize.list()).map((s) => s.id)).toEqual(['s4', 's3']);
  });

  it('deletes one session, or all of them without touching the switch', async () => {
    const h = createHistoryStore({ idb: new IDBFactory() });
    await h.save(entry('a', 1));
    await h.save(entry('b', 2));
    await h.remove('a');
    expect((await h.list()).map((s) => s.id)).toEqual(['b']);
    await h.clear();
    expect(await h.list()).toEqual([]);
    expect(await h.get('b')).toBeNull();
    expect(await h.enabled()).toBe(true);
  });

  it('tells subscribers when history changes', async () => {
    const h = createHistoryStore({ idb: new IDBFactory() });
    const fn = vi.fn();
    const off = h.subscribe(fn);
    await h.save(entry('a', 1));
    await h.remove('a');
    await h.clear();
    await h.setEnabled(false);
    expect(fn).toHaveBeenCalledTimes(4);
    off();
    await h.setEnabled(true);
    expect(fn).toHaveBeenCalledTimes(4);
  });

  it('without IndexedDB, history is unavailable and never throws', async () => {
    const h = createHistoryStore({ idb: null });
    expect(h.available()).toBe(false);
    expect(await h.save(entry('a', 1))).toBe(false);
    expect(await h.list()).toEqual([]);
    expect(await h.enabled()).toBe(false);
  });

  it('on a quota error it turns itself off instead of throwing', async () => {
    const h = createHistoryStore({ idb: new IDBFactory() });
    expect(h.available()).toBe(true);
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
    expect(await h.save(entry('a', 1))).toBe(false);
    expect(h.available()).toBe(false);
    expect(h.error()).toBe('quota');
    vi.restoreAllMocks();
    await h.clear(); // freeing space lets saving resume
    expect(h.available()).toBe(true);
    expect(await h.save(entry('b', 2))).toBe(true);
  });

  it('never half-saves: a failing second write aborts the whole save', async () => {
    const h = createHistoryStore({ idb: new IDBFactory() });
    const put = IDBObjectStore.prototype.put;
    let n = 0;
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...a: Parameters<IDBObjectStore['put']>) {
      if (++n === 2) throw new DOMException('broken', 'DataError');
      return put.apply(this, a);
    });
    expect(await h.save(entry('a', 1))).toBe(false);
    vi.restoreAllMocks();
    expect(await h.list()).toEqual([]); // no summary without its session
  });

  it('a refused open makes history unavailable instead of claiming it is off', async () => {
    const idb = new IDBFactory();
    vi.spyOn(idb, 'open').mockImplementation(() => { throw new DOMException('denied', 'SecurityError'); });
    const h = createHistoryStore({ idb });
    expect(await h.list()).toEqual([]);
    expect(h.available()).toBe(false);
    expect(h.error()).toBe('unavailable');
  });

  it('closes its connection when another tab upgrades the database', async () => {
    const idb = new IDBFactory();
    const h = createHistoryStore({ idb });
    await h.save(entry('a', 1));
    const up = idb.open(HISTORY_DB, 2); // a future version in another tab
    await new Promise<void>((res, rej) => { up.onsuccess = () => { up.result.close(); res(); }; up.onerror = () => rej(up.error); up.onblocked = () => rej(new Error('blocked')); });
  });

  it('uses one database with a versioned name', () => {
    expect(HISTORY_DB).toBe('tbt.history.v1');
  });
});

describe('compactResults', () => {
  it('drops full-resolution traces and keeps display traces', () => {
    const r = results();
    r.rounds[0]!.traces = { brake: { t: [0], actual: [0], valid: [true] } };
    const c = compactResults(r);
    expect(c.rounds[0]!.traces).toBeUndefined();
    expect(c.rounds[0]!.display).toEqual(r.rounds[0]!.display);
    expect(r.rounds[0]!.traces).toBeDefined(); // input untouched
  });

  it('downsamples self-paced shape series to the display point cap, keeping both ends', () => {
    const n = 5000;
    const u = Array.from({ length: n }, (_, i) => i / (n - 1));
    const r = results();
    r.rounds[0]!.shape = { brake: { u, actual: u.map((x) => (x > 0.5 ? null : x)), desired: u } };
    const s = compactResults(r, 1000).rounds[0]!.shape!.brake!;
    expect(s.u.length).toBeLessThanOrEqual(1000);
    expect(s.actual.length).toBe(s.u.length);
    expect(s.desired.length).toBe(s.u.length);
    expect(s.u[0]).toBe(0);
    expect(s.u.at(-1)).toBe(1);
    expect(s.actual.at(-1)).toBeNull(); // gaps stay gaps
  });

  it('leaves short shape series as they are', () => {
    const r = results();
    r.rounds[0]!.shape = { brake: { u: [0, 1], actual: [0, 1], desired: [0, 1] } };
    expect(compactResults(r).rounds[0]!.shape).toEqual(r.rounds[0]!.shape);
  });
});
