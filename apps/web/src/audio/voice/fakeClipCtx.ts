// Test double: the Web Audio surface the clip player uses (decode + buffer sources).
import { vi } from 'vitest';
import type { ClipCtx } from './clips';

export type FakeSource = {
  buffer: { duration: number; text: string } | null; started: number[]; stopped: number[];
  onended: (() => void) | null; connect: (n: unknown) => unknown; disconnect: () => void; end: () => void;
};
export function fakeClipCtx() {
  const sources: FakeSource[] = [];
  const gains: { calls: [string, number, number][] }[] = [];
  const ctx = {
    state: 'running', currentTime: 10, destination: {},
    createGain: () => {
      const g = { calls: [] as [string, number, number][], gain: {
        setValueAtTime: (v: number, t: number) => { g.calls.push(['set', v, t]); },
        linearRampToValueAtTime: (v: number, t: number) => { g.calls.push(['ramp', v, t]); },
        cancelScheduledValues: () => {},
      }, connect: (n: unknown) => n, disconnect: () => {} };
      gains.push(g);
      return g;
    },
    createBufferSource: () => {
      const s: FakeSource = {
        buffer: null, started: [], stopped: [], onended: null, connect: (n) => n, disconnect: () => {},
        end: () => s.onended?.(),
      };
      (s as unknown as { start: (t: number) => void }).start = (t) => s.started.push(t);
      (s as unknown as { stop: (t: number) => void }).stop = (t) => s.stopped.push(t);
      sources.push(s);
      return s;
    },
    decodeAudioData: vi.fn(async (b: ArrayBuffer) => ({ duration: 0.5, text: new TextDecoder().decode(b) })),
  };
  const fetch = vi.fn(async (url: string) => ({ ok: true, arrayBuffer: async () => new TextEncoder().encode(url).buffer as ArrayBuffer }));
  return { ctx: ctx as unknown as ClipCtx, raw: ctx, sources, gains, fetch };
}
