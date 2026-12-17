import { describe, expect, it } from 'vitest';
import { CLIP_URLS, createClipPlayer } from './clips';
import { fakeClipCtx } from './fakeClipCtx';
import { FIXED_LINES, PRELOAD_LINES } from '../speech/fixed';

const urls = new Map([['3', '/a/3.mp3'], ['Go', '/a/go.mp3'], ['Paused.', '/a/p.mp3'], ['x', '/a/x.mp3'], ['y', '/a/y.mp3']]);
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('clip player', () => {
  it('maps every fixed line to a same-origin asset URL (never a data: URL)', () => {
    for (const t of FIXED_LINES) expect(CLIP_URLS.get(t), t).toMatch(/^\/.*\.mp3$/);
  });
  it('knows its lines, is ready only while the context runs', () => {
    const f = fakeClipCtx();
    let ctx: typeof f.ctx | null = null;
    const p = createClipPlayer({ urls, ctx: () => ctx, fetch: f.fetch });
    expect(p.has('3')).toBe(true);
    expect(p.has('Round 3 complete.')).toBe(false);
    expect(p.ready()).toBe(false);
    ctx = f.ctx;
    expect(p.ready()).toBe(true);
    f.raw.state = 'suspended';
    expect(p.ready()).toBe(false);
  });
  it('preload fetches and decodes exactly the preload set once; later loads hit the cache', async () => {
    const f = fakeClipCtx();
    const p = createClipPlayer({ urls, ctx: () => f.ctx, fetch: f.fetch, preload: ['3', 'Go'] });
    p.preload(); p.preload();
    await flush();
    expect(f.fetch.mock.calls.map((c) => c[0])).toEqual(['/a/3.mp3', '/a/go.mp3']);
    expect(p.peek('3')).toBeTruthy();
    expect(p.peek('Paused.')).toBeUndefined();
    await p.load('3');
    expect(f.fetch).toHaveBeenCalledTimes(2);
    expect(await p.load('Paused.')).toBeTruthy(); // lazy
    expect(f.fetch).toHaveBeenCalledTimes(3);
  });
  it('the app preload set is Get ready, Set, Go and critical alerts', () => {
    expect(PRELOAD_LINES).toEqual(expect.arrayContaining(['Get ready', 'Set', 'Go', 'Go!', 'Input source lost.']));
  });
  it('the lazy cache is bounded; preloaded clips are never evicted', async () => {
    const f = fakeClipCtx();
    const p = createClipPlayer({ urls, ctx: () => f.ctx, fetch: f.fetch, preload: ['3'], cacheSize: 2 });
    p.preload();
    for (const t of ['Go', 'Paused.', 'x', 'y']) await p.load(t);
    expect(p.peek('3')).toBeTruthy();
    expect(p.peek('Go')).toBeUndefined();
    expect(p.peek('x')).toBeTruthy();
    expect(p.peek('y')).toBeTruthy();
  });
  it('a failed fetch or decode yields null and is retried later', async () => {
    const f = fakeClipCtx();
    f.fetch.mockResolvedValueOnce({ ok: false, arrayBuffer: async () => new ArrayBuffer(0) });
    const p = createClipPlayer({ urls, ctx: () => f.ctx, fetch: f.fetch });
    expect(await p.load('3')).toBeNull();
    expect(await p.load('3')).toBeTruthy();
  });
  it('plays now through its own gain, reports the end once; stop fades out briefly then stops', async () => {
    const f = fakeClipCtx();
    const p = createClipPlayer({ urls, ctx: () => f.ctx, fetch: f.fetch });
    const buf = (await p.load('3'))!;
    let ended = 0;
    const h = p.play(buf, () => ended++);
    const s = f.sources[0]!;
    expect(s.started).toEqual([10]);
    h.stop();
    const g = f.gains.at(-1)!;
    expect(g.calls.at(-1)).toEqual(['ramp', 0, expect.closeTo(10.015, 5)]);
    expect(s.stopped[0]).toBeCloseTo(10.02, 5);
    s.end();
    expect(ended).toBe(0); // a stopped clip never reports a natural end
    const h2 = p.play(buf, () => ended++);
    f.sources[1]!.end();
    expect(ended).toBe(1);
    h2.stop(); // after the end: harmless
  });
});
