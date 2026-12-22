// What this phone keeps (ADR 0021/0022): its device token and name, in the Android Keystore-backed plugin only.
// The plugin hides Keystore errors: `set` then reports success without writing, and `get` and `remove` say
// "does not exist" while the value is still there. So a write is read back, and only `keys` shows what is left.
import { SecureStoragePlugin } from 'capacitor-secure-storage-plugin';
import { isToken } from './pairing';

const NONE = 'unpaired'; // not a token: start-up ignores it
const read = (key: string) => SecureStoragePlugin.get({ key }).then(({ value }) => value, () => null);
const write = async (key: string, value: string) => {
  await SecureStoragePlugin.set({ key, value });
  if ((await read(key)) !== value) throw new Error(`${key} not saved`);
};
/** Unknown counts as there. */
const tokenStored = () => SecureStoragePlugin.keys().then(({ value }) => value.includes('token'), () => true);

export const storage = {
  token: async () => {
    const t = await read('token');
    return isToken(t) ? t : null;
  },
  setToken: (value: string) => write('token', value),
  /** Deletes the token (two tries), else overwrites it. Rejects when a usable one may remain. */
  clearToken: async () => {
    for (let i = 0; i < 2; i++) {
      await SecureStoragePlugin.remove({ key: 'token' }).catch(() => undefined);
      if (!(await tokenStored())) return;
    }
    await write('token', NONE).catch(() => {
      throw new Error('token not deleted');
    });
  },
  name: () => read('name'),
  setName: (value: string) => write('name', value),
};
export type Storage = typeof storage;
