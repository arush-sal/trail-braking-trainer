import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PhoneRow } from './SettingsSheet';
import type { CompanionHost, HostStatus } from '../../companion/host';

function fakeHost(initial: HostStatus) {
  let status = initial;
  const subs = new Set<() => void>();
  const set = (s: HostStatus) => {
    status = s;
    subs.forEach((f) => f());
  };
  const disconnect = vi.fn(() => set({ state: 'disconnected', peers: [] }));
  const host = { get status() { return status; }, subscribe: (cb: () => void) => (subs.add(cb), () => void subs.delete(cb)), disconnect } as unknown as CompanionHost;
  return { host, set: (s: HostStatus) => act(() => set(s)), disconnect };
}
const connected: HostStatus = { state: 'connected', peers: [{ deviceId: 'd1', lanVerified: true }] };

afterEach(cleanup);

describe('Settings Phone row (ADR 0021)', () => {
  it('shows nothing while idle: signed out, accounts off or nothing paired', () => {
    const { container } = render(<PhoneRow host={fakeHost({ state: 'idle', peers: [] }).host} />);
    expect(container.textContent).toBe('');
  });

  it.each([
    ['other-tab', 'In use by another tab'],
    ['disconnected', 'Disconnected. Reload to reconnect.'],
    ['waiting', 'Waiting for your phone'],
    ['replaced', 'Replaced by another tab'],
  ] as const)('%s: says "%s", no action', (state, text) => {
    render(<PhoneRow host={fakeHost({ state, peers: [] }).host} />);
    expect(screen.getByText('Phone')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe(text);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('connected: Disconnect closes the link and keeps focus in the row', () => {
    const f = fakeHost(connected);
    render(<PhoneRow host={f.host} />);
    expect(screen.getByRole('status').textContent).toBe('Connected');
    const b = screen.getByRole('button', { name: 'Disconnect' });
    b.focus();
    fireEvent.click(b);
    expect(f.disconnect).toHaveBeenCalledWith('d1');
    expect(screen.queryByRole('button', { name: 'Disconnect' })).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('Disconnected. Reload to reconnect.');
    expect(document.activeElement).toBe(screen.getByRole('status'));
  });

  it('follows the host as the phone comes and goes', () => {
    const f = fakeHost({ state: 'waiting', peers: [] });
    render(<PhoneRow host={f.host} />);
    f.set(connected);
    expect(screen.getByRole('status').textContent).toBe('Connected');
    expect(screen.getByRole('button', { name: 'Disconnect' })).toBeTruthy();
    f.set({ state: 'idle', peers: [] });
    expect(screen.queryByText('Phone')).toBeNull();
  });
});
