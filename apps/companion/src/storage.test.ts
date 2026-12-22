import { beforeEach, expect, it, vi } from 'vitest';

const { data, plugin } = vi.hoisted(() => {
  const data = new Map<string, string>();
  const missing = () => Promise.reject(new Error('Item with given key does not exist'));
  return {
    data,
    plugin: {
      get: vi.fn(({ key }: { key: string }) => (data.has(key) ? Promise.resolve({ value: data.get(key)! }) : missing())),
      set: vi.fn(async ({ key, value }: { key: string; value: string }) => (data.set(key, value), { value: true })),
      remove: vi.fn(({ key }: { key: string }) => (data.delete(key) ? Promise.resolve({ value: true }) : missing())),
    },
  };
});
vi.mock('capacitor-secure-storage-plugin', () => ({ SecureStoragePlugin: plugin }));
const { storage } = await import('./storage');

beforeEach(() => data.clear());
const TOKEN = 't'.repeat(43);

it('keeps the token and the name in secure storage only', async () => {
  expect(await storage.token()).toBeNull();
  await storage.setToken(TOKEN);
  await storage.setName('Rig phone');
  expect(await storage.token()).toBe(TOKEN);
  expect(await storage.name()).toBe('Rig phone');
  expect(localStorage).toHaveLength(0);
});
it('an unreadable or damaged token counts as none', async () => {
  data.set('token', 'short');
  expect(await storage.token()).toBeNull();
});
it('clearing removes the token, is fine when there is none, and never hides a failure', async () => {
  await storage.setToken(TOKEN);
  await storage.clearToken();
  expect(data.has('token')).toBe(false);
  await storage.clearToken();
  await storage.setToken(TOKEN);
  plugin.remove.mockRejectedValueOnce(new Error('keystore'));
  await expect(storage.clearToken()).rejects.toThrow('keystore');
});
