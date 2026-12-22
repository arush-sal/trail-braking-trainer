// What this phone keeps (ADR 0021/0022): its device token and name, in the Android Keystore-backed plugin only.
import { SecureStoragePlugin } from 'capacitor-secure-storage-plugin';
import { isToken } from './pairing';

const read = (key: string) => SecureStoragePlugin.get({ key }).then(({ value }) => value, () => null); // rejects when there is none

export const storage = {
  token: async () => {
    const t = await read('token');
    return isToken(t) ? t : null;
  },
  setToken: async (value: string) => void (await SecureStoragePlugin.set({ key: 'token', value })),
  /** Rejects when a token is still there afterwards. */
  clearToken: () =>
    SecureStoragePlugin.remove({ key: 'token' }).then(
      () => undefined,
      async (e: unknown) => {
        if ((await read('token')) !== null) throw e;
      },
    ),
  name: () => read('name'),
  setName: async (value: string) => void (await SecureStoragePlugin.set({ key: 'name', value })),
};
export type Storage = typeof storage;
