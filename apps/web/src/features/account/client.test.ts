import { describe, expect, it, vi } from 'vitest';
import { createAccount, takeToken } from './client';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const me = { email: 'me@x.test', passkeys: [], browsers: [] };

describe('createAccount', () => {
  it.each([
    ['off on 404', () => json(404, { error: 'not_found' }), { status: 'off' }],
    ['off when a static server answers with the page', () => new Response('<!doctype html>', { status: 200, headers: { 'Content-Type': 'text/html' } }), { status: 'off' }],
    ['signed out, hidden', () => json(401, { error: 'signed_out', mode: 'hidden' }), { status: 'signedOut', hidden: true }],
    ['signed out, public', () => json(401, { error: 'signed_out', mode: 'on' }), { status: 'signedOut', hidden: false }],
    ['signed in', () => json(200, me), { status: 'signedIn', me }],
  ])('%s', async (_n, reply, state) => {
    const a = createAccount(async () => reply());
    expect(a.get()).toEqual({ status: 'loading' });
    await a.refresh();
    expect(a.get()).toEqual(state);
  });

  it('a network failure is off at first, but never signs a loaded account out', async () => {
    const f = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('down')).mockResolvedValueOnce(json(200, me)).mockRejectedValueOnce(new TypeError('down'));
    const a = createAccount(f);
    await a.refresh();
    expect(a.get()).toEqual({ status: 'off' });
    await a.refresh();
    await a.refresh();
    expect(a.get()).toEqual({ status: 'signedIn', me });
  });

  it('an older refresh never overwrites a newer one', async () => {
    let slow!: (r: Response) => void;
    const f = vi.fn<typeof fetch>().mockReturnValueOnce(new Promise((r) => { slow = r; })).mockResolvedValueOnce(json(401, { mode: 'on' }));
    const a = createAccount(f);
    const first = a.refresh();
    await a.refresh();
    slow(json(200, me));
    await first;
    expect(a.get()).toEqual({ status: 'signedOut', hidden: false });
  });

  it('posts JSON and reports status, body and network failure', async () => {
    const f = vi.fn<typeof fetch>().mockResolvedValueOnce(json(409, { error: 'conflict' })).mockResolvedValueOnce(new Response(null, { status: 204 })).mockRejectedValueOnce(new TypeError('down'));
    const a = createAccount(f);
    expect(await a.post('/api/x', { id: 1 })).toEqual({ status: 409, data: { error: 'conflict' } });
    expect(f.mock.calls[0]).toMatchObject(['/api/x', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"id":1}' }]);
    expect(await a.post('/api/x')).toEqual({ status: 204, data: {} });
    expect(await a.post('/api/x')).toEqual({ status: 0, data: {} });
  });
});

describe('takeToken', () => {
  it('returns the sign-in token once and removes it from the address', () => {
    const token = 'a'.repeat(43);
    history.replaceState(null, '', `/account/email#t=${token}`);
    expect(takeToken()).toBe(token);
    expect(location.pathname + location.hash).toBe('/account/email');
    expect(takeToken()).toBeNull();
  });

  it('strips a pairing code without returning it, and leaves other fragments alone', () => {
    history.replaceState(null, '', '/pair#c=secret');
    expect(takeToken()).toBeNull();
    expect(location.hash).toBe('');
    history.replaceState(null, '', '/guide#privacy');
    expect(takeToken()).toBeNull();
    expect(location.hash).toBe('#privacy');
  });
});
