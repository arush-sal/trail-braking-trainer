// Tells the companion relay (android-app's Durable Object, ADR 0021) to drop sockets after a
// revoke. Best-effort: the relay re-checks auth on connect and browsers enforce leases.
import type { Env } from '../env';

export type RevokePayload = { deviceId: string } | { browserId: string } | { webSessionId: string } | { all: true };

export async function revoke(env: Env, userId: string, payload: RevokePayload): Promise<void> {
  if (!env.RELAY) return;
  try {
    const stub = env.RELAY.get(env.RELAY.idFromName(userId));
    await stub.fetch('https://relay/internal/revoke', { method: 'POST', body: JSON.stringify(payload) });
  } catch (err) {
    console.warn('relay revoke failed', err instanceof Error ? err.message : err);
  }
}
