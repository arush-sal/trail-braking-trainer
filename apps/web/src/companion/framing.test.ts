import { describe, expect, it, vi } from 'vitest';
import { FRAME_MAX_BYTES, HIGH_WATER, QUEUE_MAX_BYTES, LOW_WATER, MESSAGE_MAX_BYTES, REASSEMBLY_TIMEOUT_MS, createReassembler, createSender, frames, type ChannelLike, type DropReason } from './framing';
import { parseBrowserMessage, type ResultsSummary, type RoundSummary } from './protocol';
import type { Metric, Trace } from '../wasm/sessionBridge';

const bytes = (s: string) => new TextEncoder().encode(s).length;
const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** RTCDataChannel stand-in: bufferedAmount grows on send and shrinks on drain(); oversize sends throw like desktop Chrome. */
class FakeChannel implements ChannelLike {
  readyState = 'open';
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  onbufferedamountlow: ((ev: Event) => unknown) | null = null;
  sent: string[] = [];
  maxBuffered = 0;
  send(d: string) {
    if (bytes(d) > 262_144) throw new TypeError('message too large');
    this.sent.push(d);
    this.bufferedAmount += bytes(d);
    this.maxBuffered = Math.max(this.maxBuffered, this.bufferedAmount);
  }
  /** The network takes n bytes; fires bufferedamountlow on crossing the threshold, like the browser. */
  drain(n = Infinity) {
    const before = this.bufferedAmount;
    this.bufferedAmount = Math.max(0, before - n);
    if (before > this.bufferedAmountLowThreshold && this.bufferedAmount <= this.bufferedAmountLowThreshold) this.onbufferedamountlow?.(new Event('bufferedamountlow'));
  }
}

const msg = (pad: string) => JSON.stringify({ type: 'result', id: 'x', ok: false, reason: pad });

describe('frames', () => {
  it('sends a message that fits as one frame, unchanged', () => {
    const m = msg('ok');
    expect(frames(m, 1)).toEqual([m]);
    const edge = JSON.stringify({ p: 'a'.repeat(FRAME_MAX_BYTES - 8) });
    expect(bytes(edge)).toBe(FRAME_MAX_BYTES);
    expect(frames(edge, 1)).toEqual([edge]);
  });

  it('chunks larger messages into frames of at most 16 KB that join back exactly', () => {
    const m = JSON.stringify({ p: 'a'.repeat(FRAME_MAX_BYTES - 7) });
    const fs = frames(m, 7);
    expect(fs.length).toBe(2);
    for (const f of fs) expect(bytes(f)).toBeLessThanOrEqual(FRAME_MAX_BYTES);
    expect(fs[0]!.startsWith('c:7:0:2:')).toBe(true);
    expect(fs.map((f) => f.replace(/^c:\d+:\d+:\d+:/, '')).join('')).toBe(m);
  });

  it('counts UTF-8 bytes and never splits a surrogate pair', () => {
    const m = JSON.stringify({ label: '·é漢字🏁'.repeat(9000) });
    const fs = frames(m, 3);
    expect(fs.length).toBeGreaterThan(5);
    for (const f of fs) {
      expect(bytes(f)).toBeLessThanOrEqual(FRAME_MAX_BYTES);
      expect(loneSurrogate.test(f)).toBe(false);
    }
    expect(fs.map((f) => f.replace(/^c:\d+:\d+:\d+:/, '')).join('')).toBe(m);
  });
});

describe('sender', () => {
  it('refuses messages over 8 MB and sends nothing', () => {
    const ch = new FakeChannel();
    const s = createSender(ch, () => {});
    expect(s.send(JSON.stringify({ p: 'a'.repeat(MESSAGE_MAX_BYTES) }))).toBe(false);
    expect(ch.sent).toEqual([]);
    expect(s.send(JSON.stringify({ p: 'a'.repeat(MESSAGE_MAX_BYTES - 8) }))).toBe(true);
  });

  it('small messages overtake a bulk transfer that is still queued; bulk messages keep their own order', () => {
    const ch = new FakeChannel();
    const s = createSender(ch, () => {});
    const bulk = (n: string) => JSON.stringify({ n, p: n.repeat(2 * 1024 * 1024) });
    s.send(bulk('1'), true);
    s.send(bulk('2'), true);
    s.send(msg('first'));
    s.send(msg('second'));
    const waiting = ch.sent.length;
    ch.drain();
    expect(ch.sent.slice(waiting, waiting + 2)).toEqual([msg('first'), msg('second')]);
    while (ch.bufferedAmount > 0) ch.drain();
    const rx: string[] = [];
    const r = createReassembler({ onMessage: (t) => rx.push(t) });
    ch.sent.forEach((f) => r.push(f));
    expect(rx).toEqual([msg('first'), msg('second'), bulk('1'), bulk('2')]);
  });

  it('refuses to send unless the channel is open', () => {
    const ch = new FakeChannel();
    ch.readyState = 'closing';
    expect(createSender(ch, () => {}).send(msg('x'))).toBe(false);
    expect(ch.sent).toEqual([]);
  });

  it('pauses above 1 MB buffered and resumes from bufferedamountlow at 256 KB', () => {
    const ch = new FakeChannel();
    const s = createSender(ch, () => {});
    expect(ch.bufferedAmountLowThreshold).toBe(LOW_WATER);
    expect(s.send(JSON.stringify({ p: 'a'.repeat(3 * 1024 * 1024) }))).toBe(true);
    const first = ch.sent.length;
    expect(ch.bufferedAmount).toBeGreaterThan(HIGH_WATER);
    expect(ch.bufferedAmount).toBeLessThanOrEqual(HIGH_WATER + FRAME_MAX_BYTES);
    ch.drain(ch.bufferedAmount - LOW_WATER - 1); // still above the low mark: nothing more
    expect(ch.sent.length).toBe(first);
    ch.drain(1); // crosses 256 KB: resumes
    expect(ch.sent.length).toBeGreaterThan(first);
    while (ch.bufferedAmount > 0) ch.drain();
    expect(ch.maxBuffered).toBeLessThanOrEqual(HIGH_WATER + FRAME_MAX_BYTES);
    const rx: string[] = [];
    const r = createReassembler({ onMessage: (t) => rx.push(t) });
    ch.sent.forEach((f) => r.push(f));
    expect(rx).toEqual([JSON.stringify({ p: 'a'.repeat(3 * 1024 * 1024) })]);
  });

  it('keeps message order across queued chunks', () => {
    const ch = new FakeChannel();
    const s = createSender(ch, () => {});
    const big = JSON.stringify({ p: 'b'.repeat(2 * 1024 * 1024) });
    s.send(big);
    s.send(msg('after'));
    while (ch.bufferedAmount > 0) ch.drain();
    const rx: string[] = [];
    const r = createReassembler({ onMessage: (t) => rx.push(t) });
    ch.sent.forEach((f) => r.push(f));
    expect(rx).toEqual([big, msg('after')]);
  });

  it('reports a throwing send (closed or oversized channel) and drops the queue', () => {
    const ch = new FakeChannel();
    const fail = vi.fn();
    const s = createSender(ch, fail);
    ch.send = () => {
      throw new DOMException('closed', 'InvalidStateError');
    };
    expect(s.send(msg('x'))).toBe(true);
    expect(fail).toHaveBeenCalledOnce();
    ch.send = FakeChannel.prototype.send;
    ch.drain();
    expect(ch.sent).toEqual([]);
  });
});

describe('reassembler', () => {
  const setup = () => {
    const rx: string[] = [];
    const drops: DropReason[] = [];
    let t = 0;
    const r = createReassembler({ onMessage: (m) => rx.push(m), onDrop: (d) => drops.push(d), now: () => t });
    return { r, rx, drops, at: (ms: number) => (t = ms) };
  };
  const big = JSON.stringify({ p: 'z'.repeat(40_000) });

  it('drops malformed frames and keeps working', () => {
    const { r, rx, drops } = setup();
    const fs = frames(big, 1);
    for (const f of [42, null, '', 'hello', 'c:1:0:1:', 'c:x:0:2:a', `c:1:2:2:a`, 'a'.repeat(FRAME_MAX_BYTES + 1), '{'.padEnd(FRAME_MAX_BYTES + 1, 'a')]) r.push(f);
    expect(drops).toEqual(Array(9).fill('malformed'));
    r.push(msg('fine'));
    fs.forEach((f) => r.push(f));
    expect(rx).toEqual([msg('fine'), big]);
  });

  it('rejects out-of-order chunks and a changed chunk count', () => {
    const { r, rx, drops } = setup();
    const fs = frames(big, 1);
    r.push(fs[0]);
    r.push(fs[2]); // skips 1
    expect(drops).toEqual(['malformed']);
    r.push(fs[0]);
    r.push(fs[1]!.replace(/^c:1:1:\d+:/, 'c:1:1:9:'));
    expect(drops).toEqual(['malformed', 'malformed']);
    expect(rx).toEqual([]);
  });

  it('drops a message whose total exceeds 8 MB', () => {
    const { r, rx, drops } = setup();
    const chunk = 'a'.repeat(FRAME_MAX_BYTES - 32);
    const n = Math.ceil(MESSAGE_MAX_BYTES / chunk.length) + 1;
    for (let i = 0; i < n; i++) r.push(`c:5:${i}:${n}:${chunk}`);
    // chunks 0..floor(cap/len)-1 fit; the next one is too big; the rest have no partial to join
    expect(drops).toEqual(['too-big', ...Array(n - Math.floor(MESSAGE_MAX_BYTES / chunk.length) - 1).fill('malformed')]);
    expect(rx).toEqual([]);
  });

  it('drops a partial message after 10 s without a chunk', () => {
    const { r, rx, drops, at } = setup();
    const fs = frames(big, 1);
    r.push(fs[0]);
    at(REASSEMBLY_TIMEOUT_MS - 1);
    r.push(fs[1]); // progress resets the timer
    at(2 * REASSEMBLY_TIMEOUT_MS);
    r.push(msg('later'));
    expect(drops).toEqual(['timeout']);
    r.push(fs[2]);
    expect(drops).toEqual(['timeout', 'malformed']);
    expect(rx).toEqual([msg('later')]);
  });

  it('bounds concurrent partial messages (oldest dropped)', () => {
    const { r, rx, drops } = setup();
    for (let id = 1; id <= 5; id++) r.push(frames(big, id)[0]);
    expect(drops).toEqual(['overflow']);
    frames(big, 1).slice(1).forEach((f) => r.push(f));
    frames(big, 5).slice(1).forEach((f) => r.push(f));
    expect(rx).toEqual([big]);
  });
});

describe('maximum-size session', () => {
  // 100 rounds (core MaxRounds), each 3 axes x 1000 display points x (t, actual, filtered, desired, valid),
  // sent as metrics + one roundTraces message per round, through backpressure, reassembled exactly.
  const N = 1000;
  const v = (k: number) => (k * 0.6180339887498949) % 1; // ~17 significant digits, the worst case for size
  const trace = (seed: number): Trace => ({
    t: Array.from({ length: N }, (_, i) => 3_599_000 + i + v(seed + i)),
    actual: Array.from({ length: N }, (_, i) => (i % 97 === 0 ? null : v(seed + i + 1))),
    filtered: Array.from({ length: N }, (_, i) => v(seed + i + 2)),
    desired: Array.from({ length: N }, (_, i) => v(seed + i + 3)),
    valid: Array.from({ length: N }, (_, i) => i % 97 !== 0),
  });
  const metric = (id: string): Metric => ({ id, label: 'Mean absolute error', axis: 'brake', value: v(1), unit: 'pp', better: 'lower', applicable: true, coverage: v(2), formulaVersion: 'accuracy/v1' });
  const round = (k: number): RoundSummary => ({ round: k + 1, attempt: 1, outcome: 'completedTimed', selfPaced: false, durationMs: 3_600_000, phases: [{ index: 0, startMs: 0 }], accuracy: [metric('accuracy.mae'), metric('accuracy.bias')], smoothness: [metric('smoothness.jerk')], timing: [metric('timing.onset')] });

  it('delivers every message intact in frames of at most 16 KB', { timeout: 30_000 }, () => {
    const rounds = 100;
    const results: ResultsSummary = { apiVersion: 1, mode: 'guided', rounds: Array.from({ length: rounds }, (_, k) => round(k)), consistency: [metric('consistency.mae')], recommendations: [] };
    const out = [JSON.stringify({ type: 'sessionResults', id: 's1', results })];
    for (let k = 0; k < rounds; k++) out.push(JSON.stringify({ type: 'roundTraces', id: 's1', index: k, display: { brake: trace(k * 7), steering: trace(k * 11), throttle: trace(k * 13) } }));
    expect(bytes(out[1]!)).toBeGreaterThan(10 * FRAME_MAX_BYTES);

    const ch = new FakeChannel();
    const rx: string[] = [];
    const drops: DropReason[] = [];
    const r = createReassembler({ onMessage: (t) => rx.push(t), onDrop: (d) => drops.push(d) });
    const s = createSender(ch, () => {
      throw new Error('send failed');
    });
    for (const m of out) expect(s.send(m)).toBe(true);
    let delivered = 0;
    while (delivered < ch.sent.length) {
      for (; delivered < ch.sent.length; delivered++) {
        expect(bytes(ch.sent[delivered]!)).toBeLessThanOrEqual(FRAME_MAX_BYTES);
        r.push(ch.sent[delivered]);
      }
      ch.drain(); // the network drains; the sender refills from its queue
    }
    expect(ch.maxBuffered).toBeLessThanOrEqual(HIGH_WATER + FRAME_MAX_BYTES);
    expect(drops).toEqual([]);
    expect(rx).toEqual(out);
    for (const m of rx) expect(parseBrowserMessage(JSON.parse(m))).not.toBeNull();
  });
});

describe('limits against a peer that misbehaves', () => {
  it('gives up instead of queueing without end when the other side stops reading', () => {
    const fail = vi.fn();
    const ch: ChannelLike = { readyState: 'open', bufferedAmount: HIGH_WATER + 1, bufferedAmountLowThreshold: 0, onbufferedamountlow: null, send: vi.fn() };
    const s = createSender(ch, fail);
    const big = JSON.stringify({ d: 'x'.repeat(4 * 1024 * 1024) });
    let n = 0;
    while (s.send(big) && n < 50) n++;
    expect(n).toBe(Math.floor(QUEUE_MAX_BYTES / big.length));
    expect(fail).toHaveBeenCalledOnce();
  });

  it('a receiver can take a lower message cap (phone messages are tiny)', () => {
    const rx: string[] = [], drops: DropReason[] = [];
    const r = createReassembler({ onMessage: (t) => rx.push(t), onDrop: (d) => drops.push(d), maxBytes: 100_000 });
    for (const f of frames(JSON.stringify({ d: 'x'.repeat(50_000) }), 1)) r.push(f);
    for (const f of frames(JSON.stringify({ d: 'x'.repeat(150_000) }), 2)) r.push(f);
    expect(rx).toHaveLength(1);
    expect(drops[0]).toBe('too-big');
  });
});
