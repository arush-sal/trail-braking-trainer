import { beforeEach, describe, expect, it, vi } from 'vitest';

/** The plugin as it behaves on Android (SecureStoragePluginPlugin, PasswordStorageHelper 0.15.0). */
const { data, broken, plugin } = vi.hoisted(() => {
  const data = new Map<string, string>();
  // keystore: nothing can be read or written, but get and remove only say "does not exist" and set says it worked.
  const broken = { keystore: false, remove: 0, set: false, keys: false };
  const missing = () => Promise.reject(new Error('Item with given key does not exist'));
  const readable = (key: string) => data.has(key) && !broken.keystore;
  return {
    data,
    broken,
    plugin: {
      get: vi.fn(({ key }: { key: string }) => (readable(key) ? Promise.resolve({ value: data.get(key)! }) : missing())),
      set: vi.fn(async ({ key, value }: { key: string; value: string }) => {
        if (!broken.keystore && !broken.set) data.set(key, value);
        return { value: true };
      }),
      remove: vi.fn(({ key }: { key: string }) => {
        if (!readable(key)) return missing();
        if (broken.remove > 0) return broken.remove--, Promise.reject(new Error('remove failed'));
        data.delete(key);
        return Promise.resolve({ value: true });
      }),
      keys: vi.fn(() => (broken.keys ? Promise.reject(new Error('keys failed')) : Promise.resolve({ value: [...data.keys()] }))),
    },
  };
});
vi.mock('capacitor-secure-storage-plugin', () => ({ SecureStoragePlugin: plugin }));
const { storage } = await import('./storage');

beforeEach(() => {
  data.clear();
  Object.assign(broken, { keystore: false, remove: 0, set: false, keys: false });
});
const TOKEN = 't'.repeat(43);

it('keeps the token and the name in secure storage only', async () => {
  expect(await storage.token()).toBeNull();
  await storage.setToken(TOKEN);
  await storage.setName('Rig phone');
  expect(await storage.token()).toBe(TOKEN);
  expect(await storage.name()).toBe('Rig phone');
  expect(localStorage).toHaveLength(0);
});
it('a damaged token counts as none', async () => {
  data.set('token', 'short');
  expect(await storage.token()).toBeNull();
});
it('saving a token that was not really written fails', async () => {
  broken.keystore = true;
  await expect(storage.setToken(TOKEN)).rejects.toThrow();
});

describe('forgetting the token', () => {
  it('deletes it, and is fine when there is none', async () => {
    await storage.setToken(TOKEN);
    await storage.clearToken();
    expect(data.has('token')).toBe(false);
    await storage.clearToken();
  });
  it('tries again when the delete fails', async () => {
    await storage.setToken(TOKEN);
    broken.remove = 1;
    await storage.clearToken();
    expect(data.has('token')).toBe(false);
  });
  it('else overwrites it with a value that start-up rejects', async () => {
    await storage.setToken(TOKEN);
    broken.remove = Infinity;
    await storage.clearToken();
    expect(data.get('token')).not.toBe(TOKEN);
    expect(await storage.token()).toBeNull();
  });
  it.each([
    ['the overwrite did not happen either', { remove: Infinity, set: true }],
    ['the Keystore is unavailable, though the plugin says "does not exist"', { keystore: true }],
    ['nobody can tell', { keystore: true, keys: true }],
  ])('fails while a working token may remain: %s', async (_n, how) => {
    await storage.setToken(TOKEN);
    Object.assign(broken, how);
    const e: Error = await storage.clearToken().then(() => Promise.reject(new Error('it claimed success')), (x) => x);
    expect(e.message).toBe('token not deleted');
    expect(data.get('token')).toBe(TOKEN);
  });
});
