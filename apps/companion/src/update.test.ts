import { describe, expect, it, vi } from 'vitest';
import { SITE_ORIGIN, type Http } from './pairing';
import { newerVersion } from './update';

const site = (data: unknown, status = 200) => vi.fn<Http>(async () => ({ status, data }));

describe('newerVersion', () => {
  it.each([
    ['0.3.1', '0.3.2'],
    ['0.3.9', '0.3.10'], // numbers, not text
    ['0.9.9', '0.10.0'],
    ['0.9.9', '1.0.0'],
  ])('app %s, site %s: there is an update', async (app, version) => {
    const http = site({ version });
    expect(await newerVersion(http, app)).toBe(version);
    expect(http).toHaveBeenCalledWith(expect.objectContaining({ url: `${SITE_ORIGIN}/version.json`, method: 'GET' }));
  });
  it.each([['0.3.2', '0.3.2'], ['0.3.10', '0.3.9'], ['1.0.0', '0.9.9'], ['dev', '0.3.2']])('app %s, site %s: none', async (app, version) =>
    expect(await newerVersion(site({ version }), app)).toBeNull());
  it.each([
    ['no version', {}], ['a development build', { version: 'v0.3.2-4-gabc1234' }], ['not a version', { version: '9.9.9/../../evil' }],
    ['a number', { version: 9 }], ['a page instead of the file', '<!doctype html>'], ['nothing', null],
  ])('%s in the answer: none', async (_, data) => expect(await newerVersion(site(data), '0.3.1')).toBeNull());
  it('an error or no network: none', async () => {
    expect(await newerVersion(site({ version: '0.3.2' }, 503), '0.3.1')).toBeNull();
    expect(await newerVersion(vi.fn<Http>(async () => Promise.reject(new Error('offline'))), '0.3.1')).toBeNull();
  });
});
