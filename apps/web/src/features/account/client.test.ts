import { describe, expect, it, vi } from 'vitest';
import { MARKER, createAccount, headerLabel, takeToken } from './client';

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

  it('a failed first load is an error to retry, not "off"; a later failure never signs anyone out', async () => {
    const f = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('down')).mockResolvedValueOnce(json(500, {})).mockResolvedValueOnce(json(200, me)).mockRejectedValueOnce(new TypeError('down')).mockResolvedValueOnce(json(503, {}));
    const a = createAccount(f);
    for (const status of ['error', 'error', 'signedIn', 'signedIn', 'signedIn']) {
      await a.refresh();
      expect(a.get().status).toBe(status);
    }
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

describe('load', () => {
  it('asks the server only on an account page or where someone signed in before, and once', async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json(200, me));
    const a = createAccount(f);
    a.load(false);
    expect(f).not.toHaveBeenCalled();
    a.load(true);
    a.load(true);
    expect(f).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(localStorage.getItem(MARKER)).toBe('1'));
    const next = createAccount(f);
    next.load(false);
    expect(f).toHaveBeenCalledTimes(2);
  });

  it.each([401, 404])('a %i forgets the marker; a network failure keeps it; blocked storage never throws', async (status) => {
    localStorage.setItem(MARKER, '1');
    await createAccount(async () => { throw new TypeError('down'); }).refresh();
    expect(localStorage.getItem(MARKER)).toBe('1');
    await createAccount(async () => json(status, {})).refresh();
    expect(localStorage.getItem(MARKER)).toBeNull();
    const boom = () => { throw new DOMException('denied', 'SecurityError'); };
    const a = createAccount(async () => json(200, me), { getItem: boom, setItem: boom, removeItem: boom });
    a.load(false);
    await a.refresh();
    expect(a.get().status).toBe('signedIn');
  });
});

it('headerLabel: Sign in only once accounts are public, Account whenever signed in', () => {
  expect(headerLabel({ status: 'loading' }, false)).toBeNull();
  expect(headerLabel({ status: 'signedOut', hidden: true }, false)).toBeNull();
  expect(headerLabel({ status: 'loading' }, true)).toBe('Sign in');
  expect(headerLabel({ status: 'off' }, true)).toBeNull();
  expect(headerLabel({ status: 'signedOut', hidden: true }, true)).toBeNull();
  expect(headerLabel({ status: 'signedIn', me }, false)).toBe('Account');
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
