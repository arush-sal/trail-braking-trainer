import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeCtx, type FakeNode } from './sonify/fakeCtx';
import { KEEP_ALIVE_HZ, TOUCH_MS, createKeepAlive } from './keepAlive';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

async function setup() {
  const f = fakeCtx();
  await f.raw.resume();
  const k = createKeepAlive({ ctx: () => f.ctx });
  const oscs = () => f.nodes.filter((n) => n.kind === 'osc');
  const live = () => oscs().filter((n) => n.started.length > 0 && n.stopped.length === 0);
  return { f, k, oscs, live };
}
const dbfs = (g: number) => 20 * Math.log10(g);

describe('keep-alive (Bluetooth sink wake-up, ADR 0018)', () => {
  it('starts when a session starts and stops at IDLE/COMPLETE/ABORTED', async () => {
    const { k, live } = await setup();
    expect(k.active).toBe(false);
    for (const s of ['PREPARE', 'COUNTDOWN', 'ACTIVE', 'REST', 'PAUSED', 'SOURCE_LOST']) {
      k.setSession(s);
      expect(k.active, s).toBe(true);
      expect(live()).toHaveLength(1);
    }
    for (const s of ['COMPLETE', 'ABORTED', 'IDLE']) {
      k.setSession('PREPARE');
      k.setSession(s);
      expect(k.active, s).toBe(false);
      expect(live()).toHaveLength(0);
    }
  });

  it('session mute stops it without touching the setting; unmute restarts it', async () => {
    const { k, live } = await setup();
    k.setSession('ACTIVE');
    k.setMuted(true);
    expect([k.active, k.enabled, live().length]).toEqual([false, true, 0]);
    k.setSession('REST');
    expect(k.active).toBe(false);
    k.setMuted(false);
    expect([k.active, live().length]).toEqual([true, 1]);
  });

  it('keeps running across the out-of-view pause (the session is still alive)', async () => {
    const { k, oscs } = await setup();
    k.setSession('ACTIVE');
    k.setSession('PAUSED');
    k.setSession('ACTIVE');
    expect(oscs()).toHaveLength(1); // never restarted
    expect(oscs()[0]!.stopped).toHaveLength(0);
  });

  it('is inaudible (peak <= -70 dBFS), never digital zero, and goes straight to the destination', async () => {
    const { f, k, oscs } = await setup();
    k.setSession('PREPARE');
    const osc = oscs()[0]!;
    const gain = osc.out[0] as FakeNode;
    expect(osc.frequency.value).toBe(KEEP_ALIVE_HZ);
    expect(gain.gain.value).toBeGreaterThan(0);
    expect(dbfs(gain.gain.value)).toBeLessThanOrEqual(-70); // a sine peaks at its gain
    expect(gain.out).toEqual([f.dest]); // bypasses master, duck and alert bus
  });

  it('one source node at a time: repeated sessions do not leak', async () => {
    const { f, k, live } = await setup();
    for (let i = 0; i < 5; i++) { k.setSession('PREPARE'); k.setSession('ACTIVE'); k.setSession('COMPLETE'); }
    expect(live()).toHaveLength(0);
    expect(f.nodes.filter((n) => n.kind !== 'dest' && n.out.length > 0)).toHaveLength(0); // all disconnected
    k.setSession('PREPARE');
    expect(live()).toHaveLength(1);
  });

  it('setting off: no keep-alive; on again resumes it while the session lives', async () => {
    const { k, oscs } = await setup();
    k.setEnabled(false);
    k.setSession('ACTIVE');
    k.touch();
    expect(k.active).toBe(false);
    expect(oscs()).toHaveLength(0);
    k.setEnabled(true);
    expect(k.active).toBe(true);
    k.setEnabled(false);
    expect(k.active).toBe(false);
  });

  it('only while the AudioContext runs (locked or suspended: nothing)', async () => {
    const f = fakeCtx();
    let ctx: typeof f.ctx | null = null;
    const k = createKeepAlive({ ctx: () => ctx });
    k.setSession('ACTIVE');
    expect(k.active).toBe(false); // locked
    ctx = f.ctx;
    k.sync();
    expect(k.active).toBe(false); // suspended
    await f.raw.resume();
    k.sync();
    expect(k.active).toBe(true);
    await f.raw.suspend();
    k.sync();
    expect(k.active).toBe(false);
  });

  it('test tone / unlock window: on at once, off TOUCH_MS after the last touch unless a session runs', async () => {
    const { k } = await setup();
    k.touch();
    expect(k.active).toBe(true);
    vi.advanceTimersByTime(TOUCH_MS - 100);
    k.touch(); // Play again: the window restarts
    vi.advanceTimersByTime(TOUCH_MS - 100);
    expect(k.active).toBe(true);
    vi.advanceTimersByTime(200);
    expect(k.active).toBe(false);
    k.touch();
    k.setSession('PREPARE');
    vi.advanceTimersByTime(TOUCH_MS * 2);
    expect(k.active).toBe(true); // the session keeps it
  });

  it('dispose() stops it for good', async () => {
    const { k, live } = await setup();
    k.setSession('ACTIVE');
    k.dispose();
    expect(live()).toHaveLength(0);
    k.touch();
    k.setSession('ACTIVE');
    expect(k.active).toBe(false);
  });
});
