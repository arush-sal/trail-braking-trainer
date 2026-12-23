import { act, cleanup, render, screen } from '@testing-library/react';
import { useState } from 'react';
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

  it.each([['this', true], ['another', false]])('is not shown once a phone is paired with %s browser', (_, current) => {
    render(<PairHint me={me(['Pixel 9'], current)} account={account()} onClose={() => {}} />);
    expect(hint()).toBeNull();
  });

  it("on an Android phone's own browser: offers the app instead, paired or not", () => {
    const onClose = vi.fn();
    const view = render(<PairHint me={me([])} account={account()} onClose={onClose} device="android" />);
    expect(hint()).toBeNull();
    expect(screen.queryByRole('button', { name: 'Pair a phone' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Get the Android app' }).getAttribute('href')).toMatch(/^https:\/\/github\.com\/arush-sal\/trail-braking-trainer\/releases/);
    view.rerender(<PairHint me={me(['Pixel 9'], false)} account={account()} onClose={onClose} device="android" />);
    expect(screen.getByRole('link', { name: 'Get the Android app' })).toBeTruthy();
    act(() => screen.getByRole('button', { name: 'Not now' }).click());
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('on another touch device: nothing, there is no app for it', () => {
    const { container } = render(<PairHint me={me([])} account={account()} onClose={() => {}} device="touch" />);
    expect(container.innerHTML).toBe('');
  });

  it('goes away under a focused button when the paired phone arrives late: focus moves to the page heading', async () => {
    const page = (phones: string[]) => <main><section className="view"><h1 tabIndex={-1}>Set up your rig</h1><PairHint me={me(phones)} account={account()} onClose={() => {}} /></section></main>;
    const view = render(page([]));
    const pair = screen.getByRole('button', { name: 'Pair a phone' });
    pair.focus();
    await act(async () => pair.click());
    await act(async () => screen.getByRole('button', { name: 'Close' }).click()); // before the account has refreshed
    expect(document.activeElement).toBe(pair);
    view.rerender(page(['Pixel 9']));
    expect(hint()).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }));
  });

  it('Not now closes it and keeps the keyboard focus on the page', () => {
    const onClose = vi.fn();
    const App = () => {
      const [on, setOn] = useState(true);
      return <main><section className="view"><h1 tabIndex={-1}>Set up your rig</h1>{on && <PairHint me={me([])} account={account()} onClose={() => { onClose(); setOn(false); }} />}</section></main>;
    };
    render(<App />);
    const notNow = screen.getByRole('button', { name: 'Not now' });
    notNow.focus();
    act(() => notNow.click());
    expect(onClose).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }));
  });
});
