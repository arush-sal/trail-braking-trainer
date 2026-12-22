import { describe, expect, it } from 'vitest';
import type { SignalMsg } from './link';
import { fromRelay, toRelay } from './relaySignal';

const msgs: SignalMsg[] = [
  { kind: 'offer', epoch: 7, sdp: 'o' },
  { kind: 'answer', epoch: 7, sdp: 'a' },
  { kind: 'candidate', epoch: 8, candidate: 'candidate:1 1 udp 1 192.168.1.2 9 typ host', sdpMid: '0', sdpMLineIndex: 0 },
  { kind: 'candidate', epoch: 8, candidate: '', sdpMid: null, sdpMLineIndex: null },
];

describe('relay signal mapping', () => {
  it.each(msgs)('$kind survives the relay with its epoch', (m) => {
    expect(fromRelay(toRelay(m))).toEqual(m);
    expect(toRelay(m, 'd1')).toMatchObject({ type: 'signal', to: 'd1', epoch: m.epoch }); // browser -> one phone
    expect('to' in toRelay(m)).toBe(false); // phone -> its own browser: the relay rejects a `to`
  });

  it('ignores the sender the relay stamps, and anything that is not a signal', () => {
    expect(fromRelay({ type: 'signal', from: 'd1', epoch: 1, sdp: { type: 'offer', sdp: 'o' } })).toEqual({ kind: 'offer', epoch: 1, sdp: 'o' });
    for (const bad of [null, 'x', {}, { type: 'peer' }, { type: 'signal', epoch: 1 }, { type: 'signal', epoch: 1, sdp: 3, candidate: 4 }]) expect(fromRelay(bad)).toBeNull();
  });
});
