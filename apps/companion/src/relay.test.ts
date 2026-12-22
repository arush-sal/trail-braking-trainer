import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PING_MS, RELAY_BACKOFF_MS } from '@web/companion/host';
import type { PairStatus } from './pairing';
import { CONNECT_MS, PONG_MS, createRelay } from './relay';
import { FakeWS } from './test/fakeWebSocket';

const TOKEN = 't'.repeat(43);
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

function setup(status: PairStatus = 'active') {
  const check = vi.fn(async () => status);
  const on = { signal: vi.fn(), change: vi.fn(), end: vi.fn() };
  const relay = createRelay({ url: 'wss://site.example/api/relay', token: TOKEN, WebSocket: FakeWS, check, onSignal: on.signal, onChange: on.change, onEnd: on.end });
  return { relay, check, on, answer: (s: PairStatus) => check.mockImplementation(async () => s) };
}

beforeEach(() => {
  FakeWS.all = [];
  vi.useFakeTimers();
});
afterEach(() => void vi.useRealTimers());

describe('relay socket', () => {
  it('authenticates with subprotocols, never in the URL', () => {
    setup();
    expect(FakeWS.last().protocols).toEqual(['tbt.companion.v1', `bearer.${TOKEN}`]);
    expect(FakeWS.last().url).toBe('wss://site.example/api/relay');
  });

  it("follows the browser's presence", () => {
    const { relay, on } = setup();
    expect(relay.browser).toBeNull();
    FakeWS.last().accept('offline');
    expect(relay.browser).toBe('offline');
    FakeWS.last().push({ type: 'browser', state: 'online' });
    expect(relay.browser).toBe('online');
    expect(on.change).toHaveBeenLastCalledWith('online');
    for (const junk of ['nonsense', 'null', '[]', '{"type":"browser","state":"odd"}', '{"type":"later"}']) FakeWS.last().onmessage?.({ data: junk });
    expect(relay.browser).toBe('online');
  });

  it('maps signals both ways, without `to`, and drops them while it is down', async () => {
    const { relay, on } = setup();
    relay.send({ kind: 'offer', epoch: 1, sdp: 'early' });
    const ws = FakeWS.last();
    ws.accept();
    relay.send({ kind: 'offer', epoch: 2, sdp: 'v=0' });
    expect(ws.sent).toEqual([{ type: 'signal', epoch: 2, sdp: { type: 'offer', sdp: 'v=0' } }]);
    ws.push({ type: 'signal', epoch: 2, sdp: { type: 'answer', sdp: 'v=0' } });
    expect(on.signal).toHaveBeenCalledWith({ kind: 'answer', epoch: 2, sdp: 'v=0' });
    ws.drop();
    await tick();
    relay.send({ kind: 'offer', epoch: 3, sdp: 'late' });
    expect(ws.sent).toHaveLength(1);
  });

  it('pings every 30 s and replaces a connection that stops answering', async () => {
    const { relay } = setup();
    const ws = FakeWS.last();
    ws.accept();
    await tick(PING_MS * 3);
    expect(ws.pings).toBe(3);
    expect(FakeWS.all).toHaveLength(1);
    ws.mute = true;
    await tick(PING_MS + PONG_MS);
    expect(ws.closed).toBe(1000);
    expect(relay.browser).toBeNull();
    await tick(RELAY_BACKOFF_MS[0]);
    expect(FakeWS.all).toHaveLength(2);
  });

  it('replaces a connection that never opens', async () => {
    setup();
    await tick(CONNECT_MS + RELAY_BACKOFF_MS[0]!);
    expect(FakeWS.all[0]!.closed).toBe(1000);
    expect(FakeWS.all).toHaveLength(2);
  });

  it.each([[4001, 'replaced'], [4003, 'unpaired']])('close code %i ends it: %s, no reconnect', async (code, why) => {
    const { on, check } = setup();
    FakeWS.last().accept();
    FakeWS.last().drop(code);
    await tick(600_000);
    expect(on.end.mock.calls).toEqual([[why]]);
    expect(check).not.toHaveBeenCalled();
    expect(FakeWS.all).toHaveLength(1);
  });

  it('a refused upgrade checks the token: 401 means unpaired', async () => {
    const { on } = setup('gone');
    FakeWS.last().drop();
    await tick(600_000);
    expect(on.end.mock.calls).toEqual([['unpaired']]);
    expect(FakeWS.all).toHaveLength(1);
  });

  it('otherwise reconnects with backoff, reset only after a connection stayed up', async () => {
    const { check } = setup('busy');
    for (const [i, ms] of RELAY_BACKOFF_MS.entries()) {
      FakeWS.last().accept(); // opens, but drops at once each time
      FakeWS.last().drop();
      await tick(ms - 1);
      expect(FakeWS.all).toHaveLength(i + 1);
      await tick(1);
      expect(FakeWS.all).toHaveLength(i + 2);
    }
    expect(check).toHaveBeenCalledTimes(RELAY_BACKOFF_MS.length);
    FakeWS.last().accept();
    await tick(30_000);
    FakeWS.last().drop();
    const n = FakeWS.all.length;
    await tick(RELAY_BACKOFF_MS[0]);
    expect(FakeWS.all).toHaveLength(n + 1);
  });

  it('says when the site is out of reach, until a connection opens', async () => {
    const { relay, answer } = setup('active');
    FakeWS.last().accept();
    FakeWS.last().drop();
    await tick();
    expect(relay.failed).toBe(false); // a blip
    await tick(RELAY_BACKOFF_MS[0]);
    answer('down');
    FakeWS.last().drop();
    await tick();
    expect(relay.failed).toBe(true);
    await tick(RELAY_BACKOFF_MS[1]);
    FakeWS.last().accept('offline');
    expect(relay.failed).toBe(false);
  });

  it('wake: reconnects now instead of waiting for the backoff', async () => {
    const { relay } = setup();
    for (let i = 0; i < 5; i++) {
      FakeWS.last().drop();
      await tick(RELAY_BACKOFF_MS[i]);
    }
    FakeWS.last().drop();
    await tick(10);
    const n = FakeWS.all.length;
    relay.wake();
    expect(FakeWS.all).toHaveLength(n + 1);
    await tick(120_000); // the old timer is gone; this one is still connecting, then replaced as usual
    relay.close();
  });

  it('wake: a socket that died in the background is replaced within seconds', async () => {
    const { relay } = setup();
    const ws = FakeWS.last();
    ws.accept();
    relay.wake();
    await tick(PONG_MS);
    expect(FakeWS.all).toHaveLength(1); // it answered
    ws.mute = true;
    relay.wake();
    await tick(PONG_MS + RELAY_BACKOFF_MS[0]!);
    expect(ws.closed).toBe(1000);
    expect(FakeWS.all).toHaveLength(2);
  });

  it('close stops everything', async () => {
    const { relay, on, check } = setup();
    FakeWS.last().accept();
    relay.close();
    expect(FakeWS.last().closed).toBe(1000);
    relay.wake();
    await tick(600_000);
    expect(FakeWS.all).toHaveLength(1);
    expect(check).not.toHaveBeenCalled();
    expect(on.end).not.toHaveBeenCalled();
  });
});
