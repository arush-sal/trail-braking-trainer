// Built-in voice (ADR 0015): pre-rendered Piper en_GB-cori-high clips for every fixed line, played
// through the session AudioContext. Clips are hashed same-origin assets fetched under
// connect-src 'self' (vite.config.ts never inlines them as data: URLs).
import index from './cori/index.json';

const files = import.meta.glob<string>('./cori/*.mp3', { query: '?url', import: 'default', eager: true });
/** Exact spoken text -> clip URL. */
export const CLIP_URLS: ReadonlyMap<string, string> = new Map(Object.entries(index as Record<string, string>).map(([text, file]) => [text, files[`./cori/${file}`]!]));

export type ClipCtx = Pick<BaseAudioContext, 'state' | 'currentTime' | 'destination' | 'createGain' | 'createBufferSource' | 'decodeAudioData'>;
type FetchLike = (url: string) => Promise<{ ok: boolean; arrayBuffer: () => Promise<ArrayBuffer> }>;
export type ClipPlayback = { stop: () => void };

/** Fade applied when a playing clip is replaced (no click, no audible overlap). */
const FADE_S = 0.015;

export function createClipPlayer(o: {
  urls?: ReadonlyMap<string, string>;
  /** The running session context (null while audio is locked). */
  ctx: () => ClipCtx | null;
  /** Where clips are connected (default: the context destination). */
  out?: () => AudioNode | null;
  fetch?: FetchLike;
  /** Decoded as soon as preload() runs and never evicted. */
  preload?: readonly string[];
  /** Other decoded clips kept (least recently used dropped first). */
  cacheSize?: number;
}) {
  const urls = o.urls ?? CLIP_URLS;
  const get: FetchLike = o.fetch ?? ((u) => fetch(u));
  const pinned = new Set(o.preload ?? []);
  const max = o.cacheSize ?? 32;
  const cache = new Map<string, AudioBuffer>();
  const pending = new Map<string, Promise<AudioBuffer | null>>();

  const keep = (text: string, b: AudioBuffer) => {
    cache.delete(text);
    cache.set(text, b);
    const lazy = [...cache.keys()].filter((k) => !pinned.has(k));
    for (const k of lazy.slice(0, Math.max(0, lazy.length - max))) cache.delete(k);
  };
  const peek = (text: string) => {
    const b = cache.get(text);
    if (b && !pinned.has(text)) keep(text, b);
    return b;
  };
  const load = (text: string): Promise<AudioBuffer | null> => {
    const hit = peek(text);
    if (hit) return Promise.resolve(hit);
    const url = urls.get(text), c = o.ctx();
    if (!url || !c) return Promise.resolve(null);
    let p = pending.get(text);
    if (!p) {
      p = (async () => {
        try {
          const r = await get(url);
          if (!r.ok) return null;
          const b = await c.decodeAudioData(await r.arrayBuffer());
          keep(text, b);
          return b;
        } catch {
          return null;
        } finally {
          pending.delete(text);
        }
      })();
      pending.set(text, p);
    }
    return p;
  };

  return {
    has: (text: string) => urls.has(text),
    ready: () => o.ctx()?.state === 'running',
    peek,
    load,
    preload() { for (const t of pinned) void load(t); },
    /** Start now; onEnded fires once when the clip finishes on its own (never after stop()). */
    play(buf: AudioBuffer, onEnded: () => void): ClipPlayback {
      const c = o.ctx()!;
      const src = c.createBufferSource(), g = c.createGain();
      let live = true;
      src.buffer = buf;
      src.connect(g);
      g.connect(o.out?.() ?? c.destination);
      src.onended = () => {
        g.disconnect();
        if (live) { live = false; onEnded(); }
      };
      src.start(c.currentTime);
      return {
        stop() {
          if (!live) return;
          live = false;
          const t = c.currentTime;
          try {
            g.gain.setValueAtTime(1, t);
            g.gain.linearRampToValueAtTime(0, t + FADE_S);
            src.stop(t + FADE_S + 0.005);
          } catch { /* already stopped */ }
        },
      };
    },
  };
}
export type ClipPlayer = ReturnType<typeof createClipPlayer>;
