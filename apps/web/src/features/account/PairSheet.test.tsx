import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PairSheet } from './PairSheet';

type Reply = { status: number; data: Record<string, unknown> };
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

const okStart = (): Reply => ({ status: 200, data: { codeId: 'c1', code: 'x'.repeat(43), expiresAt: Date.now() + 120_000 } });
const setup = (poll: () => Reply, start = okStart, decision: () => Reply = () => ({ status: 204, data: {} })) => {
  const post = vi.fn(async (path: string) => (path === '/api/pair/start' ? start() : decision()));
  const get = vi.fn(async () => poll());
  const onPaired = vi.fn();
  render(<PairSheet open onClose={() => {}} account={{ post, getJson: get }} onPaired={onPaired} />);
  return { post, get, onPaired };
};
const flush = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
const claimed = () => ({ status: 200, data: { state: 'claimed', deviceName: 'Pixel 9', confirm: '0427' } });

describe('PairSheet', () => {
  it('shows the code as a QR image, then the phone name and number, and Allow approves it', async () => {
    let state: Reply = { status: 200, data: { state: 'open' } };
    const { post, onPaired } = setup(() => state);
    await flush();
    expect(screen.getByRole('img', { name: 'Pairing QR code' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    state = claimed();
    await flush(1000);
    expect(screen.getByText('Pixel 9')).toBeTruthy();
    expect(screen.getByText('0427')).toBeTruthy();
    expect(screen.queryByRole('img')).toBeNull();
    await act(async () => screen.getByRole('button', { name: 'Allow' }).click());
    expect(post).toHaveBeenCalledWith('/api/pair/approve', { codeId: 'c1' });
    expect(onPaired).toHaveBeenCalledOnce();
    await flush(3000); // this poll still says "claimed", like one already on its way
    expect(screen.getByRole('status').textContent).toContain('Pixel 9 is paired');
  });

  it('a lost Allow reply is settled by the next poll, once', async () => {
    let state = claimed();
    const { onPaired, get } = setup(() => state, okStart, () => { state = { status: 200, data: { ...state.data, state: 'approved' } }; return { status: 0, data: {} }; });
    await flush(1000);
    await act(async () => screen.getByRole('button', { name: 'Allow' }).click());
    await flush(1000);
    expect(screen.getByRole('status').textContent).toContain('Pixel 9 is paired');
    expect(onPaired).toHaveBeenCalledOnce();
    const calls = get.mock.calls.length;
    await flush(5000);
    expect(get.mock.calls.length).toBe(calls);
  });

  it.each([429, 503])('a %i on Allow keeps the buttons and says to try again', async (status) => {
    setup(claimed, okStart, () => ({ status, data: {} }));
    await flush(1000);
    await act(async () => screen.getByRole('button', { name: 'Allow' }).click());
    expect(screen.getByRole('alert').textContent).toMatch(/try again/i);
    expect(screen.getByRole('button', { name: 'Allow' })).toBeTruthy();
  });

  it('moves focus to the question once, and later polls leave focus on the button', async () => {
    setup(claimed);
    await flush(1000);
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Allow Pixel 9? Compare the number 0 4 2 7.');
    screen.getByRole('button', { name: 'Allow' }).focus();
    await flush(3000);
    expect(document.activeElement?.textContent).toBe('Allow');
  });

  it('stops polling after Allow and after the sheet closes', async () => {
    const a = setup(claimed);
    await flush(1000);
    await act(async () => screen.getByRole('button', { name: 'Allow' }).click());
    let calls = a.get.mock.calls.length;
    await flush(5000);
    expect(a.get.mock.calls.length).toBe(calls);
    cleanup();
    const b = setup(claimed);
    await flush(1000);
    cleanup();
    calls = b.get.mock.calls.length;
    await flush(5000);
    expect(b.get.mock.calls.length).toBe(calls);
  });

  it("Don't allow denies the phone and never reports it paired", async () => {
    const { post, onPaired } = setup(claimed);
    await flush(1000);
    await act(async () => screen.getByRole('button', { name: "Don't allow" }).click());
    expect(post).toHaveBeenCalledWith('/api/pair/deny', { codeId: 'c1' });
    expect(onPaired).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'New code' })).toBeTruthy();
  });

  it('an expired code stops polling and offers a new one', async () => {
    const { post, get } = setup(() => ({ status: 200, data: { state: 'expired' } }));
    await flush(1000);
    const calls = get.mock.calls.length;
    await flush(5000);
    expect(get.mock.calls.length).toBe(calls);
    await act(async () => screen.getByRole('button', { name: 'New code' }).click());
    await flush();
    expect(post.mock.calls.filter(([p]) => p === '/api/pair/start')).toHaveLength(2);
  });

  it('a lost poll keeps trying; a failed start says so', async () => {
    let n = 0;
    setup(() => (n++ === 0 ? { status: 0, data: {} } : claimed()));
    await flush(2000);
    expect(screen.getByText('Pixel 9')).toBeTruthy();
    cleanup();
    setup(claimed, () => ({ status: 0, data: {} }));
    await flush();
    expect(screen.getByRole('alert').textContent).toMatch(/could not/i);
  });
});
