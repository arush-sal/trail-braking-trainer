// Link signals <-> relay messages (ADR 0021), shared by the browser host and the phone app. The relay
// (apps/relay) forwards `epoch` unchanged, so an answer or candidate from an old attempt never reaches a
// new connection. Shapes are validated by the relay and again by the link; this only maps them.
import type { SignalMsg } from './link';

type RelaySignal = { type: 'signal'; to?: string; epoch: number } & (
  | { sdp: { type: 'offer' | 'answer'; sdp: string } }
  | { candidate: { candidate: string; sdpMid: string | null; sdpMLineIndex: number | null } });

/** `to`: the phone a browser addresses. A phone omits it: the relay sends to its own browser. */
export const toRelay = (m: SignalMsg, to?: string): RelaySignal => ({
  type: 'signal', ...(to !== undefined && { to }), epoch: m.epoch,
  ...(m.kind === 'candidate'
    ? { candidate: { candidate: m.candidate, sdpMid: m.sdpMid, sdpMLineIndex: m.sdpMLineIndex } }
    : { sdp: { type: m.kind, sdp: m.sdp } }),
});

/** The link signal inside a relay message, or null when it is not one. */
export function fromRelay(m: unknown): unknown {
  const o = m as { type?: unknown; epoch?: unknown; sdp?: { type?: unknown; sdp?: unknown }; candidate?: { candidate?: unknown; sdpMid?: unknown; sdpMLineIndex?: unknown } } | null;
  if (typeof o !== 'object' || o === null || o.type !== 'signal') return null;
  if (typeof o.sdp === 'object' && o.sdp !== null) return { kind: o.sdp.type, epoch: o.epoch, sdp: o.sdp.sdp };
  const c = o.candidate;
  return typeof c === 'object' && c !== null ? { kind: 'candidate', epoch: o.epoch, candidate: c.candidate, sdpMid: c.sdpMid ?? null, sdpMLineIndex: c.sdpMLineIndex ?? null } : null;
}
