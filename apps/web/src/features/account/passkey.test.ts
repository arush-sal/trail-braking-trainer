import { afterEach, expect, it, vi } from 'vitest';
import { addPasskey, signInWithPasskey } from './passkey';

afterEach(() => vi.unstubAllGlobals());

it('runs one passkey prompt at a time: both share one server challenge', async () => {
  vi.stubGlobal('PublicKeyCredential', { parseCreationOptionsFromJSON: (o: unknown) => o, parseRequestOptionsFromJSON: (o: unknown) => o });
  let answer!: (c: unknown) => void;
  const prompt = vi.fn(() => new Promise((r) => { answer = r; }));
  vi.stubGlobal('navigator', { credentials: { get: prompt, create: prompt } });
  const post = vi.fn(async () => ({ status: 200, data: {} }));
  const api = { post, getJson: post };
  const first = signInWithPasskey(api);
  await vi.waitFor(() => expect(prompt).toHaveBeenCalledOnce());
  expect(await addPasskey(api)).toBe('cancelled');
  expect(post).toHaveBeenCalledOnce();
  answer({ toJSON: () => ({}) });
  expect(await first).toEqual({ status: 200, data: {} });
  const again = signInWithPasskey(api); // free again
  await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(2));
  answer(null);
  expect(await again).toBe('cancelled');
});
