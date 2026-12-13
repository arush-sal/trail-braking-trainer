import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { App } from './App';

const at = (path: string) => history.replaceState(null, '', path);
const view = (name: string) => within(screen.getByRole('region', { name }));
const nav = () => within(screen.getByRole('navigation', { name: 'Primary' }));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  at('/');
});

describe('App', () => {
  it('shows the mock-only label and header', () => {
    render(<App />);
    expect(screen.getByRole('heading', { name: 'Trail Braking Trainer' })).toBeTruthy();
    expect(screen.getByRole('note').textContent).toMatch(/labelled MOCK/);
  });

  it('toggles start/stop and shows live values', () => {
    at('/device');
    vi.useFakeTimers();
    vi.spyOn(performance, 'now').mockImplementation(() => Date.now());
    render(<App />);
    const btn = screen.getByRole('button', { name: 'Start mock input' });
    fireEvent.click(btn);
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(screen.getByRole('button', { name: 'Stop mock input' })).toBeTruthy();
    expect(screen.getByTestId('rate').textContent).toMatch(/[1-9]\d* Hz/);
    fireEvent.click(screen.getByRole('button', { name: 'Stop mock input' }));
    expect(screen.getByRole('button', { name: 'Start mock input' })).toBeTruthy();
  });

  it('switching to gamepad hides mock control and shows device diagnostics', () => {
    at('/device');
    render(<App />);
    expect(screen.queryByRole('heading', { name: /Input devices/ })).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: /Gamepad/ }));
    expect(screen.queryByRole('button', { name: 'Start mock input' })).toBeNull();
    expect(screen.getByRole('heading', { name: /Input devices/ })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Audio check' })).toBeTruthy();
  });

  it('expires stale input: stopping the source turns the readout to n/a', () => {
    at('/device');
    vi.useFakeTimers();
    vi.spyOn(performance, 'now').mockImplementation(() => Date.now());
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Start mock input' }));
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(view('Device').getByText('Brake').nextElementSibling?.textContent).toMatch(/%$/);
    fireEvent.click(screen.getByRole('button', { name: 'Stop mock input' }));
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(view('Device').getByText('Brake').nextElementSibling?.textContent).toBe('n/a');
    expect(screen.getByTestId('rate').textContent).toBe('0 Hz');
  });

  it('renders session setup (waiting for the core), controls, audio setup, and the MOCK follow options', () => {
    at('/train');
    render(<App />);
    expect(screen.getByRole('heading', { name: 'Session' })).toBeTruthy();
    expect(screen.getByText(/Sessions need the training core/)).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Core (WASM)' })).toBeTruthy();
    fireEvent.click(nav().getByRole('link', { name: 'Device' }));
    expect(screen.getByRole('heading', { name: 'Controls' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Sonification check' })).toBeTruthy();
    expect(screen.getByLabelText(/MOCK: follow the drill target/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'MOCK: inject overlap' })).toBeTruthy();
    expect((window as unknown as { __tbtTest?: unknown }).__tbtTest).toBeUndefined(); // e2e build mode only
  });

  it('shows the version and the short commit SHA in the footer', () => {
    for (const p of ['/', '/device', '/train', '/history', '/guide']) {
      at(p);
      render(<App />);
      expect(screen.getByTestId('app-version').textContent).toMatch(/^Version \S+ \(([0-9a-f]{7}|unknown)\)$/);
      cleanup();
    }
  });
});

describe('App navigation', () => {
  it('has a primary nav in order Main, Device, Train, History, Guide with clean hrefs and aria-current', () => {
    render(<App />);
    expect(screen.getByRole('banner')).toBeTruthy();
    const links = nav().getAllByRole('link');
    expect(links.map((l) => l.textContent)).toEqual(['Main', 'Device', 'Train', 'History', 'Guide']);
    expect(links.map((l) => l.getAttribute('href'))).toEqual(['/', '/device', '/train', '/history', '/guide']);
    expect(links.map((l) => l.getAttribute('aria-current'))).toEqual(['page', null, null, null, null]);
  });

  it('clicking a link switches view client-side: URL, aria-current, title, focus on the heading', () => {
    render(<App />);
    fireEvent.click(nav().getByRole('link', { name: 'Train' }));
    expect(location.pathname).toBe('/train');
    expect(nav().getByRole('link', { name: 'Train' }).getAttribute('aria-current')).toBe('page');
    expect(nav().getByRole('link', { name: 'Main' }).getAttribute('aria-current')).toBeNull();
    const h = screen.getByRole('heading', { level: 1, name: 'Train' });
    expect(document.activeElement).toBe(h);
    expect(document.title).toMatch(/^Train/);
    expect(screen.queryByRole('heading', { name: 'Trail Braking Trainer' })).toBeNull();
  });

  it('modified clicks are left to the browser (new tab)', () => {
    render(<App />);
    fireEvent.click(nav().getByRole('link', { name: 'Guide' }), { ctrlKey: true });
    expect(location.pathname).toBe('/');
  });

  it('follows back/forward (popstate)', () => {
    render(<App />);
    act(() => {
      at('/guide');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(screen.getByRole('heading', { level: 1, name: 'Guide' })).toBeTruthy();
    expect(document.title).toMatch(/^Guide/);
  });

  it('the pre-release honesty banner is shown on every view', () => {
    for (const p of ['/', '/device', '/train', '/history', '/guide']) {
      at(p);
      render(<App />);
      const notes = screen.getAllByRole('note').map((n) => n.textContent ?? '');
      expect(notes.some((n) => /Pre-release build.*labelled MOCK/.test(n)), p).toBe(true);
      cleanup();
    }
  });

  it('an unknown path renders Main, not a blank page', () => {
    at('/no-such-page');
    render(<App />);
    expect(screen.getByRole('heading', { level: 1, name: 'Trail Braking Trainer' })).toBeTruthy();
    expect(document.title).toBe('Trail Braking Trainer');
  });

  it('Main has the quick start linking to Device, Train and History', () => {
    render(<App />);
    const main = view('Trail Braking Trainer');
    expect(main.getByRole('heading', { name: 'What you train' })).toBeTruthy();
    const steps = within(main.getByRole('list', { name: 'Quick start' })).getAllByRole('listitem');
    expect(steps).toHaveLength(3);
    expect(steps.map((s) => within(s).getByRole('link').getAttribute('href'))).toEqual(['/device', '/train', '/history']);
  });

  it('Guide is marked as general guidance, not coaching advice', () => {
    at('/guide');
    render(<App />);
    expect(view('Guide').getByText(/not coaching advice/)).toBeTruthy();
  });

  it('inactive views stay mounted: MOCK started on Device keeps updating the Train readout', () => {
    at('/device');
    vi.useFakeTimers();
    vi.spyOn(performance, 'now').mockImplementation(() => Date.now());
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Start mock input' }));
    fireEvent.click(nav().getByRole('link', { name: 'Train' }));
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    const live = view('Train');
    expect(live.getByText('Brake').nextElementSibling?.textContent).toMatch(/%$/);
    expect(live.queryByText('Frame rate')).toBeNull();
    fireEvent.click(nav().getByRole('link', { name: 'Device' }));
    expect(screen.getByRole('button', { name: 'Stop mock input' })).toBeTruthy();
  });

  it('History shows an empty state until a session produces results', () => {
    at('/history');
    render(<App />);
    expect(view('History').getByText(/No results yet/)).toBeTruthy();
    expect(view('History').getByText(/this tab's memory/)).toBeTruthy();
  });
});
