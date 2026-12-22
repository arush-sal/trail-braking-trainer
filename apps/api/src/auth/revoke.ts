// Tells the companion relay (android-app's Durable Object, ADR 0021) to drop sockets after a
// revoke. Best-effort and bounded: auth happens at /api/relay (the relay has no database); the
// relay remembers recently revoked ids to refuse in-flight upgrades, and browsers enforce leases
// through GET /api/devices.
import type { AbortSignal as CfAbortSignal } from '@cloudflare/workers-types';
import type { Env } from '../env';

const REVOKE_TIMEOUT_MS = 2000;

export type RevokePayload = { deviceId: string } | { browserId: string } | { webSessionId: string } | { all: true };

export async function revoke(env: Env, userId: string, payload: RevokePayload): Promise<void> {
  if (!env.RELAY) return;
  try {
    const stub = env.RELAY.get(env.RELAY.idFromName(userId));
    const res = await stub.fetch('https://relay/internal/revoke', {
      method: 'POST',
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(REVOKE_TIMEOUT_MS) as unknown as CfAbortSignal,
    });
    if (!res.ok) console.warn('relay revoke failed', res.status);
  } catch (err) {
    console.warn('relay revoke failed', err instanceof Error ? err.message : err);
  }
}
