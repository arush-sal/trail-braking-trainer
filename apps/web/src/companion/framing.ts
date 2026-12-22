// Data-channel framing for the companion link (ADR 0021 "Framing"). Chrome's SCTP maxMessageSize is
// 262144 bytes; desktop Chrome throws on a bigger send, but Android WebView 111 closes the channel
// instead (Phase 1 spike). So no frame ever exceeds FRAME_MAX_BYTES, whatever the platform does.
//
// Frames are text. A message that fits is sent as is (protocol messages are JSON objects, so the frame
// starts with "{"). A bigger one is split into chunk frames "c:<id>:<i>:<n>:<data>", where data is the
// next slice of the message text (never splitting a UTF-16 surrogate pair) and i runs 0..n-1 in order.
// The channel is ordered and reliable, so the receiver only accepts chunks in sequence.

export const FRAME_MAX_BYTES = 16 * 1024;
export const MESSAGE_MAX_BYTES = 8 * 1024 * 1024;
/** A partial message with no new chunk for this long is dropped. */
export const REASSEMBLY_TIMEOUT_MS = 10_000;
export const MAX_PARTIALS = 4;
/** Pause sending above HIGH_WATER buffered bytes; resume at bufferedamountlow (LOW_WATER). */
export const HIGH_WATER = 1024 * 1024;
export const LOW_WATER = 256 * 1024;
/** Unsent text beyond this means the other side stopped reading: the sender fails. */
export const QUEUE_MAX_BYTES = 32 * 1024 * 1024;
const MAX_CHUNKS = 1024; // an 8 MB message needs ~515
const HEADER = /^c:(\d{1,9}):(\d{1,4}):(\d{1,4}):/;
const HEADER_MAX = 'c:999999999:9999:9999:'.length;

/** UTF-8 length of s[start..end), and the index where a budget of `max` bytes runs out (never mid-pair). */
function walk(s: string, start: number, max: number): { end: number; bytes: number } {
  let i = start, b = 0;
  while (i < s.length) {
    const c = s.charCodeAt(i);
    const pair = c >= 0xd800 && c <= 0xdbff && i + 1 < s.length && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00;
    const n = c < 0x80 ? 1 : c < 0x800 ? 2 : pair ? 4 : 3;
    if (b + n > max) break;
    b += n;
    i += pair ? 2 : 1;
  }
  return { end: i, bytes: b };
}
const fits = (s: string, max: number) => walk(s, 0, max).end === s.length;

/** The frames for one serialized message: itself if it fits, else chunk frames in order. */
export function frames(text: string, id: number): string[] {
  if (fits(text, FRAME_MAX_BYTES)) return [text];
  const parts: string[] = [];
  for (let i = 0; i < text.length;) {
    const { end } = walk(text, i, FRAME_MAX_BYTES - HEADER_MAX);
    parts.push(text.slice(i, end));
    i = end;
  }
  return parts.map((d, i) => `c:${id}:${i}:${parts.length}:${d}`);
}

/** The RTCDataChannel surface the sender needs (a real channel satisfies it). */
export type ChannelLike = {
  readonly readyState: string;
  readonly bufferedAmount: number;
  bufferedAmountLowThreshold: number;
  onbufferedamountlow: ((ev: Event) => unknown) | null;
  send(data: string): void;
};

/**
 * Queues frames and sends them while the channel buffers at most HIGH_WATER bytes. Bulk messages wait
 * behind all others, so a results transfer never holds up a snapshot or an answer. send() is false
 * (nothing queued) for a message over MESSAGE_MAX_BYTES or a channel that is not open. A throwing
 * channel send (closed, or an oversize message on desktop Chrome) or a queue over QUEUE_MAX_BYTES
 * clears the queue and calls onFail.
 */
export function createSender(ch: ChannelLike, onFail: (err: unknown) => void) {
  const first: string[] = [];
  const bulk: string[] = [];
  let next = 0;
  let queued = 0; // UTF-16 units: close enough to bytes for a memory cap
  const empty = () => {
    first.length = bulk.length = queued = 0;
  };
  const fail = (e: unknown) => {
    empty();
    onFail(e);
  };
  const pump = () => {
    while (queued > 0 && ch.readyState === 'open' && ch.bufferedAmount <= HIGH_WATER) {
      const q = first.length ? first : bulk;
      try {
        ch.send(q[0]!);
      } catch (e) {
        return fail(e);
      }
      queued -= q.shift()!.length;
    }
  };
  ch.bufferedAmountLowThreshold = LOW_WATER;
  ch.onbufferedamountlow = pump;
  return {
    send(text: string, isBulk = false): boolean {
      if (ch.readyState !== 'open' || !fits(text, MESSAGE_MAX_BYTES)) return false;
      if (queued + text.length > QUEUE_MAX_BYTES) {
        fail(new Error('send queue full'));
        return false;
      }
      for (const f of frames(text, next)) {
        (isBulk ? bulk : first).push(f);
        queued += f.length;
      }
      next = (next + 1) % 1e9;
      pump();
      return true;
    },
    /** Drop anything queued and detach from the channel. */
    clear() {
      empty();
      ch.onbufferedamountlow = null;
    },
  };
}
export type Sender = ReturnType<typeof createSender>;

export type DropReason = 'malformed' | 'too-big' | 'timeout' | 'overflow';
type Partial = { n: number; parts: string[]; bytes: number; at: number };

/**
 * Turns frames back into message texts. Drops (and reports) non-string or oversize frames, unknown
 * envelopes, out-of-sequence chunks, messages over maxBytes, partials idle for
 * REASSEMBLY_TIMEOUT_MS (checked as frames arrive) and, beyond MAX_PARTIALS, the oldest partial.
 */
export function createReassembler(o: { onMessage: (text: string) => void; onDrop?: (r: DropReason) => void; now?: () => number; maxBytes?: number }) {
  const maxBytes = o.maxBytes ?? MESSAGE_MAX_BYTES;
  const now = o.now ?? (() => performance.now());
  const partials = new Map<string, Partial>();
  const drop = (r: DropReason, id?: string) => {
    if (id !== undefined) partials.delete(id);
    o.onDrop?.(r);
  };
  return {
    push(frame: unknown) {
      const t = now();
      for (const [id, p] of partials) if (t - p.at > REASSEMBLY_TIMEOUT_MS) drop('timeout', id);
      if (typeof frame !== 'string') return drop('malformed');
      const w = walk(frame, 0, FRAME_MAX_BYTES);
      if (w.end !== frame.length) return drop('malformed');
      if (frame.startsWith('{')) return o.onMessage(frame);
      const h = HEADER.exec(frame);
      if (!h) return drop('malformed');
      const id = h[1]!, idx = Number(h[2]), count = Number(h[3]);
      let p = partials.get(id);
      if (count < 2 || count > MAX_CHUNKS || idx !== (p?.parts.length ?? 0) || (p && p.n !== count)) return drop('malformed', p ? id : undefined);
      if (!p) {
        if (partials.size >= MAX_PARTIALS) drop('overflow', partials.keys().next().value);
        partials.set(id, (p = { n: count, parts: [], bytes: 0, at: t }));
      }
      p.bytes += w.bytes - h[0].length;
      if (p.bytes > maxBytes) return drop('too-big', id);
      p.parts.push(frame.slice(h[0].length));
      p.at = t;
      if (p.parts.length === p.n) {
        partials.delete(id);
        o.onMessage(p.parts.join(''));
      }
    },
    clear: () => partials.clear(),
  };
}
export type Reassembler = ReturnType<typeof createReassembler>;
