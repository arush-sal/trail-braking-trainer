import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EmailView } from './EmailView';
import { opened, type Account, type Reply } from './client';

afterEach(() => { cleanup(); opened.token = null; history.replaceState(null, '', '/'); });
const account = (peek: Reply, finish: () => Promise<Reply> = async () => ({ status: 200, data: {} })) =>
  ({ post: vi.fn((p: string) => (p.endsWith('/peek') ? Promise.resolve(peek) : finish())), refresh: vi.fn(async () => {}) }) as unknown as Account;
const ready = (purpose = 'signin'): Reply => ({ status: 200, data: { email: 'me@x.test', purpose } });
const show = async (a: Account, visible = true) => {
  opened.token = 'a'.repeat(43);
  history.replaceState(null, '', '/account/email');
  let view!: ReturnType<typeof render>;
  await act(async () => { view = render(<EmailView account={a} visible={visible} />); });
  return view;
};
const press = () => act(async () => screen.getByRole('button', { name: 'Sign in' }).click());

describe('EmailView', () => {
  it('names the account, then signs in and goes to Account', async () => {
    await show(account(ready()));
    expect(screen.getByText('me@x.test')).toBeTruthy();
    await press();
    expect(location.pathname).toBe('/account');
  });

  it('never pulls the visitor off another page when signing in finishes late', async () => {
    let done!: (r: Reply) => void;
    const a = account(ready(), () => new Promise((r) => { done = r; }));
    const view = await show(a);
    await press();
    history.replaceState(null, '', '/train');
    view.rerender(<EmailView account={a} visible={false} />);
    await act(async () => done({ status: 200, data: {} }));
    expect(location.pathname).toBe('/train');
    expect(a.refresh).toHaveBeenCalled();
  });

  it.each([[404, /expired or was already used/], [429, /try again/i], [503, /try again/i], [0, /try again/i]])('a %i while checking says %s', async (status, text) => {
    await show(account({ status, data: {} }));
    expect(screen.getByRole('alert').textContent).toMatch(text);
  });

  it('a refused Google link names every reason it can fail', async () => {
    await show(account(ready('google-confirm'), async () => ({ status: 404, data: {} })));
    await press();
    expect(screen.getByRole('alert').textContent).toBe('This link works once, for 15 minutes, and only in the browser where you chose Google.');
  });
});
