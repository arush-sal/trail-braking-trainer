import { beforeEach, expect, it, vi } from 'vitest';

const { data, broken, store } = vi.hoisted(() => {
  const data = new Map<string, string>();
  const broken = { on: false };
  const op = async <T>(f: () => T) => {
    if (broken.on) throw new Error('keystore');
    return f();
  };
  return {
    data, broken,
    store: {
      get: ({ key }: { key: string }) => op(() => ({ value: data.get(key) ?? null })),
      set: ({ key, value }: { key: string; value: string }) => op(() => void data.set(key, value)),
      remove: ({ key }: { key: string }) => op(() => void data.delete(key)),
    },
  };
});
vi.mock('./native/tokenStore', () => ({ TokenStore: store }));
const { storage } = await import('./storage');

beforeEach(() => {
  data.clear();
  broken.on = false;
});
const TOKEN = 't'.repeat(43);

it('keeps the token and the name in the encrypted store only', async () => {
  expect(await storage.token()).toBeNull();
  await storage.setToken(TOKEN);
  await storage.setName('Rig phone');
  expect(await storage.token()).toBe(TOKEN);
  expect(await storage.name()).toBe('Rig phone');
  expect(localStorage).toHaveLength(0);
  await storage.clearToken();
  expect(await storage.token()).toBeNull();
  await storage.clearToken(); // nothing to delete is fine
});
it('a damaged token counts as none', async () => {
  data.set('token', 'short');
  expect(await storage.token()).toBeNull();
});
it('every failure is passed on: a working token may still be there', async () => {
  await storage.setToken(TOKEN);
  broken.on = true;
  await expect(storage.token()).rejects.toThrow('keystore');
  await expect(storage.setToken(TOKEN)).rejects.toThrow('keystore');
  await expect(storage.clearToken()).rejects.toThrow('keystore');
});
