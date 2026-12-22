// What this phone keeps (ADR 0021/0022): its device token and name, in the app's encrypted store only.
// Every failure rejects, because a working token may then still be there.
import { TokenStore } from './native/tokenStore';
import { isToken } from './pairing';

const read = async (key: string) => (await TokenStore.get({ key })).value;

export const storage = {
  token: async () => {
    const t = await read('token');
    return isToken(t) ? t : null;
  },
  setToken: (value: string) => TokenStore.set({ key: 'token', value }),
  clearToken: () => TokenStore.remove({ key: 'token' }),
  name: () => read('name'),
  setName: (value: string) => TokenStore.set({ key: 'name', value }),
};
export type Storage = typeof storage;
