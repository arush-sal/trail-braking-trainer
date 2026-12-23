import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Account, Me } from './client';
import { PairHint } from './PairHint';

afterEach(cleanup);
const me = (phones: string[], current = true): Me => ({
  email: 'me@x.test',
  browsers: [{ id: 'b1', label: 'Firefox', lastSeenAt: 0, current, phones: phones.map((name) => ({ id: name, name, lastSeenAt: 0 })) }],
});
const account = () => ({ post: vi.fn(async () => ({ status: 503, data: {} })), getJson: vi.fn(), refresh: vi.fn(async () => {}) }) as unknown as Account;
const hint = () => screen.queryByRole('complementary', { name: 'Pair your phone' });

describe('PairHint', () => {
  it('opens the pairing sheet right there, and stays under it after the phone is paired', async () => {
    const a = account();
    const view = render(<PairHint me={me([])} account={a} onClose={() => {}} />);
    await act(async () => screen.getByRole('button', { name: 'Pair a phone' }).click());
    expect(screen.getByRole('dialog', { name: 'Pair a phone' })).toBeTruthy();
    view.rerender(<PairHint me={me(['Pixel 9'])} account={a} onClose={() => {}} />);
    expect(screen.getByRole('dialog', { name: 'Pair a phone' })).toBeTruthy(); // "Pixel 9 is paired" is still to be read
    await act(async () => screen.getByRole('button', { name: 'Close' }).click());
    expect(hint()).toBeNull();
  });

  it('is not shown when this browser already has a phone; another browser\'s phone does not count', () => {
    const view = render(<PairHint me={me(['Pixel 9'])} account={account()} onClose={() => {}} />);
    expect(hint()).toBeNull();
    view.rerender(<PairHint me={me(['Pixel 9'], false)} account={account()} onClose={() => {}} />);
    expect(hint()).toBeTruthy();
  });

  it('Not now closes it and keeps the keyboard focus on the page', () => {
    const onClose = vi.fn();
    render(<main><section className="view"><h1 tabIndex={-1}>Set up your rig</h1><PairHint me={me([])} account={account()} onClose={onClose} /></section></main>);
    act(() => screen.getByRole('button', { name: 'Not now' }).click());
    expect(onClose).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }));
  });
});
