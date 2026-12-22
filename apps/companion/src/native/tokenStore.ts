// The app's own encrypted store (ADR 0022): a small plugin in android/, with a key in the Android Keystore.
// It never falls back to plain storage and never reports a success it isn't sure of.
import { registerPlugin } from '@capacitor/core';

export interface TokenStorePlugin {
  /** null: nothing stored, or the entry's key is gone, in which case the entry is deleted. Rejects on any other failure. */
  get(o: { key: string }): Promise<{ value: string | null }>;
  /** Resolves once the value is on disk. */
  set(o: { key: string; value: string }): Promise<void>;
  /** Resolves once the entry is gone from disk; fine when there is none. */
  remove(o: { key: string }): Promise<void>;
}

/** Not encrypted: only for a browser, in the dev server and the e2e build. `make android` fails if the app contains it. */
const inBrowser = (prefix = 'tbt-dev-token-store:'): TokenStorePlugin => ({
  get: async ({ key }) => ({ value: localStorage.getItem(prefix + key) }),
  set: async ({ key, value }) => localStorage.setItem(prefix + key, value),
  remove: async ({ key }) => localStorage.removeItem(prefix + key),
});

export const TokenStore = registerPlugin<TokenStorePlugin>('TokenStore', import.meta.env.DEV || import.meta.env.MODE === 'e2e' ? { web: inBrowser() } : {});
