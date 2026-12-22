import { IDBFactory } from 'fake-indexeddb';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createHistoryStore, type HistoryEntry } from '../../history/store';
import { fixture } from '../results/fixtures';
import { PastSessions } from './PastSessions';

afterEach(cleanup);

const entry = (id: string, endedAt: number, over: Partial<HistoryEntry> = {}): HistoryEntry =>
  ({ id, endedAt, mode: 'guided', label: `Drill ${id}`, outcome: 'complete', results: fixture(), ...over });

describe('PastSessions (R-049)', () => {
  it('lists saved sessions newest first, with rounds and a stopped mark', async () => {
    const store = createHistoryStore({ idb: new IDBFactory() });
    await store.save(entry('a', Date.UTC(2026, 11, 20, 10, 0)));
    await store.save(entry('b', Date.UTC(2026, 11, 21, 10, 0), { outcome: 'stopped' }));
    render(<PastSessions store={store} />);
    const list = await screen.findByRole('list', { name: 'Past sessions' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows.map((r) => r.querySelector('summary')!.textContent)).toEqual([
      expect.stringMatching(/Drill b.*Stopped/), expect.stringMatching(/Drill a/),
    ]);
    expect(rows[1]!.textContent).not.toMatch(/Stopped/);
    expect(rows[0]!.textContent).toMatch(new RegExp(`${fixture().rounds.length} rounds?`));
  });

  it('opens a session to show its results, and deletes it', async () => {
    const store = createHistoryStore({ idb: new IDBFactory() });
    await store.save(entry('a', 1000));
    render(<PastSessions store={store} />);
    const row = (await screen.findAllByRole('listitem'))[0]!;
    const details = row.querySelector('details')!;
    details.open = true;
    fireEvent(details, new Event('toggle'));
    await waitFor(() => expect(within(row).getByRole('region', { name: /^Results, / })).toBeTruthy()); // distinct from the current session's
    fireEvent.click(within(row).getByRole('button', { name: 'Delete session' }));
    await waitFor(() => expect(screen.queryAllByRole('listitem')).toHaveLength(0));
    expect(await store.list()).toEqual([]);
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Past sessions' })); // focus is not lost
  });

  it('deletes all sessions after a confirm', async () => {
    const store = createHistoryStore({ idb: new IDBFactory() });
    await store.save(entry('a', 1));
    await store.save(entry('b', 2));
    render(<PastSessions store={store} />);
    await screen.findAllByRole('listitem');
    fireEvent.click(screen.getByRole('button', { name: 'Delete all' }));
    const cancel = within(screen.getByRole('group', { name: 'Delete all history' })).getByRole('button', { name: 'Cancel' });
    expect(document.activeElement).toBe(cancel); // the confirm opens on its safe choice
    fireEvent.click(cancel);
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Delete all' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete all' }));
    fireEvent.click(within(screen.getByRole('group', { name: 'Delete all history' })).getByRole('button', { name: 'Delete all' }));
    await waitFor(() => expect(screen.queryAllByRole('listitem')).toHaveLength(0));
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Past sessions' }));
  });

  it('does not render a session saved by a newer version', async () => {
    const store = createHistoryStore({ idb: new IDBFactory() });
    await store.save(entry('a', 1, { results: { ...fixture(), apiVersion: 2 as 1 } }));
    render(<PastSessions store={store} />);
    const row = (await screen.findAllByRole('listitem'))[0]!;
    const details = row.querySelector('details')!;
    details.open = true;
    fireEvent(details, new Event('toggle'));
    expect(await within(row).findByText(/saved by a newer version/i)).toBeTruthy();
    expect(within(row).queryByRole('region')).toBeNull();
  });

  it('says where history is kept, when it is off, and when this browser cannot keep it', async () => {
    const idb = new IDBFactory();
    const store = createHistoryStore({ idb });
    render(<PastSessions store={store} />);
    expect(await screen.findByText(/Finished sessions are saved in this browser/)).toBeTruthy();
    await store.setEnabled(false);
    expect(await screen.findByText(/History is off/)).toBeTruthy();
    cleanup();
    render(<PastSessions store={createHistoryStore({ idb: null })} />);
    expect(await screen.findByText(/can't keep history/)).toBeTruthy();
  });
});
