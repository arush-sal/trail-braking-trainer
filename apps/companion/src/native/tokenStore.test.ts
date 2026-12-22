import { readFileSync } from 'node:fs';
import { beforeEach, expect, it } from 'vitest';
import { TokenStore } from './tokenStore';

beforeEach(() => localStorage.clear());

it('in the dev server and the e2e build it survives a reload', async () => {
  expect(await TokenStore.get({ key: 'token' })).toEqual({ value: null });
  await TokenStore.set({ key: 'token', value: 'a' });
  expect(await TokenStore.get({ key: 'token' })).toEqual({ value: 'a' });
  expect(localStorage).toHaveLength(1); // which is what a reload keeps
  await TokenStore.remove({ key: 'token' });
  expect(await TokenStore.get({ key: 'token' })).toEqual({ value: null });
});

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');
it.each([
  ['tbt-dev-token-store', './tokenStore.ts'],
  ['__tbtScan', '../main.tsx'],
])('%s, which `make android` keeps out of the app, is what the source uses', (marker, file) => {
  expect(read('../../../../Makefile')).toContain(`-e ${marker}`);
  expect(read(file)).toContain(marker);
});
