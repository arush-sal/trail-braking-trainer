import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EmailView } from './EmailView';
import { opened, type Account, type Reply } from './client';

afterEach(() => { cleanup(); opened.token = null; history.replaceState(null, '', '/'); });
const account = (peek: Reply, finish: () => Promise<Reply> = async () => ({ status: 200, data: {} })) =>
  ({ post: vi.fn((p: string) => (p.endsWith('/peek') ? Promise.resolve(peek) : finish())), refresh: vi.fn(async () => {}) }) as unknown as Account;
const ready = (): Reply => ({ status: 200, data: { email: 'me@x.test' } });
const onSignedIn = vi.fn();
const show = async (a: Account, visible = true) => {
  onSignedIn.mockClear();
  opened.token = 'a'.repeat(43);
  history.replaceState(null, '', '/account/email');
  let view!: ReturnType<typeof render>;
  await act(async () => { view = render(<EmailView account={a} visible={visible} onSignedIn={onSignedIn} />); });
  return view;
};
const press = () => act(async () => screen.getByRole('button', { name: 'Continue signing in' }).click());

describe('EmailView', () => {
  it('names the account, then signs in and goes to Device', async () => {
    await show(account(ready()));
    expect(screen.getByText('me@x.test')).toBeTruthy();
    expect(onSignedIn).not.toHaveBeenCalled();
    await press();
    expect(location.pathname).toBe('/device');
    expect(onSignedIn).toHaveBeenCalledOnce();
  });

  it('never pulls the visitor off another page when signing in finishes late', async () => {
    let done!: (r: Reply) => void;
    const a = account(ready(), () => new Promise((r) => { done = r; }));
    const view = await show(a);
    await press();
    history.replaceState(null, '', '/train');
    view.rerender(<EmailView account={a} visible={false} onSignedIn={onSignedIn} />);
    await act(async () => done({ status: 200, data: {} }));
    expect(location.pathname).toBe('/train');
    expect(a.refresh).toHaveBeenCalled();
  });

  it.each([[404, /expired or was already used/], [429, /try again/i], [503, /try again/i], [0, /try again/i]])('a %i while checking says %s', async (status, text) => {
    await show(account({ status, data: {} }));
    expect(screen.getByRole('alert').textContent).toMatch(text);
  });

  it('a link used up while the page was open says so', async () => {
    await show(account(ready(), async () => ({ status: 404, data: {} })));
    await press();
    expect(screen.getByRole('alert').textContent).toMatch(/expired or was already used/);
    expect(onSignedIn).not.toHaveBeenCalled();
  });
});
