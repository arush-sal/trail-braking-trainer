// Android's local-network permission (ADR 0022): without it the phone can't reach the PC on the LAN.
// The native side is a small plugin in android/; on the web, and on Android versions without the
// permission, access is simply granted.
import { registerPlugin } from '@capacitor/core';

export type Grant = 'granted' | 'prompt' | 'denied';
export interface LocalNetworkPlugin {
  check(): Promise<{ state: Grant }>;
  /** Shows the system prompt when Android still allows asking. */
  request(): Promise<{ state: Grant }>;
  /** This phone's IPv4 address on its current network; empty without one. */
  address(): Promise<{ address: string }>;
  /** This app's page in Android's settings. */
  openSettings(): Promise<void>;
}

const granted = async () => ({ state: 'granted' as const });
export const LocalNetwork = registerPlugin<LocalNetworkPlugin>('LocalNetwork', { web: { check: granted, request: granted, address: async () => ({ address: '' }), openSettings: async () => undefined } });
