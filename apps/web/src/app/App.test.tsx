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
  it('shell: skip link, brand, one source pill, a Settings gear and no pre-release banner', () => {
    render(<App />);
    expect(screen.getByRole('heading', { name: 'Brake release, trained by ear.', level: 1 })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Skip to content' }).getAttribute('href')).toBe('#content');
    const head = within(screen.getByRole('banner'));
    expect(head.getByRole('link', { name: /Trail Braking Trainer/ }).getAttribute('href')).toBe('/');
    expect(head.getAllByTestId('source-pill')).toHaveLength(1);
    expect(head.getByTestId('source-pill').textContent).toBe('Gamepad / wheelunverified');
    expect(head.queryByText(/Pre-release:/)).toBeNull();
    expect(head.queryByText('Full note')).toBeNull();
    const gear = head.getByRole('button', { name: 'Settings' });
    expect(gear.getAttribute('title')).toBe('Settings');
    expect(gear.getAttribute('aria-haspopup')).toBe('dialog');
    expect(gear.querySelector('svg')!.getAttribute('aria-hidden')).toBe('true');
  });

  it('has no MOCK input: Gamepad / wheel is the default source, GT7 the alternative', () => {
    at('/device');
    render(<App />);
    expect(document.body.textContent).not.toMatch(/\bMOCK\b|mock input/i);
    expect(screen.getByRole('heading', { name: 'Set up your rig', level: 1 })).toBeTruthy();
    expect(screen.getByText('Gamepad / wheel', { selector: '.srcsum strong' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Change input' }));
    const radios = within(screen.getByRole('group', { name: 'Input source' })).getAllByRole('radio');
    expect(radios.map((r) => r.closest('label')!.querySelector('.srccard__name')!.textContent)).toEqual(['Gamepad / wheel', 'GT7 collector']);
    expect(radios.map((r) => document.getElementById(r.getAttribute('aria-labelledby')!)!.textContent)).toEqual(['Gamepad / wheel', 'GT7 collector']);
    expect(document.getElementById(radios[1]!.getAttribute('aria-describedby')!)!.textContent).toMatch(/gt7\.inputs\.v1, unverified live; no steering/);
    expect((radios[0] as HTMLInputElement).checked).toBe(true);
    expect(screen.getByRole('button', { name: 'Detect brake' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /mock/i })).toBeNull();
  });

  it('switching to GT7 shows its panel and updates the source pill', () => {
    at('/device');
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Change input' }));
    fireEvent.click(screen.getByRole('radio', { name: /GT7 collector/ }));
    expect(screen.queryByRole('button', { name: 'Detect brake' })).toBeNull(); // calibration is gamepad-only
    expect(screen.getByText('Not sent by GT7.')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'GT7 collector' })).toBeTruthy();
    expect(screen.getByTestId('source-pill').textContent).toBe('GT7 collectorunverified');
  });

  it('renders session setup (waiting for the core), controls and audio setup', () => {
    at('/train');
    render(<App />);
    expect(screen.getByRole('heading', { name: 'Session' })).toBeTruthy();
    expect(screen.getByText(/Sessions need the training core/)).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Core (WASM)' })).toBeTruthy();
    fireEvent.click(nav().getByRole('link', { name: 'Device' }));
    expect(screen.getByRole('button', { name: 'Open Settings' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Customize keys' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Check sound' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Sonification check' })).toBeTruthy();
    expect((window as unknown as { __tbtTest?: unknown }).__tbtTest).toBeUndefined(); // e2e build mode only
  });

  it('the Menu sheet lists the views; choosing one navigates, closes the sheet and focuses the heading', () => {
    render(<App />);
    const opener = screen.getByRole('button', { name: 'Menu' });
    opener.focus();
    fireEvent.click(opener);
    const sheet = within(screen.getByRole('dialog', { name: 'Menu' }));
    expect(sheet.getAllByRole('link').map((l) => l.textContent)).toEqual(['Main', 'Device', 'Train', 'History', 'Guide']);
    fireEvent.click(sheet.getByRole('link', { name: 'Guide' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(location.pathname).toBe('/guide');
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: 'Guide' }));
  });

  it('Menu sheet closed without navigating returns focus to the Menu button', () => {
    render(<App />);
    const opener = screen.getByRole('button', { name: 'Menu' });
    opener.focus();
    fireEvent.click(opener);
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Menu' })).getByRole('button', { name: 'Close' }));
    expect(document.activeElement).toBe(opener);
  });

  it('has one toast list', () => {
    render(<App />);
    expect(screen.getAllByRole('list', { name: 'Messages' })).toHaveLength(1);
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
    expect(screen.queryByRole('heading', { name: 'Brake release, trained by ear.' })).toBeNull();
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

  it('the Settings gear is in the header on every view and opens Settings with the About this build note', () => {
    for (const p of ['/', '/device', '/train', '/history', '/guide']) {
      at(p);
      render(<App />);
      expect(screen.queryByText(/Pre-release:/), p).toBeNull();
      const gear = within(screen.getByRole('banner')).getByRole('button', { name: 'Settings' });
      gear.focus();
      fireEvent.click(gear);
      const d = within(screen.getByRole('dialog', { name: 'Settings' }));
      for (const b of ['Customize keys', 'Set up voice', 'Change speech', 'Diagnostics']) expect(d.getByRole('button', { name: b }), p).toBeTruthy();
      expect(d.getByText('About this build').closest('details')!.textContent, p).toMatch(/validation-log\.md.*GT7 steering is\s+unavailable.*tab's memory only.*saved in this browser/s);
      fireEvent.click(d.getByRole('button', { name: 'Close' }));
      expect(document.activeElement, p).toBe(gear);
      cleanup();
    }
  });

  it('an unknown path renders Main, not a blank page', () => {
    at('/no-such-page');
    render(<App />);
    expect(screen.getByRole('heading', { level: 1, name: 'Brake release, trained by ear.' })).toBeTruthy();
    expect(document.title).toBe('Trail Braking Trainer');
  });

  it('Main has the quick start linking to Device, Train and History', () => {
    render(<App />);
    const main = view('Brake release, trained by ear.');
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

  it('History shows an empty state until a session produces results', () => {
    at('/history');
    render(<App />);
    expect(screen.getByRole('heading', { level: 1, name: 'Debrief' })).toBeTruthy();
    expect(view('Debrief').getByText(/No results yet/)).toBeTruthy();
    expect(view('Debrief').getByText(/this tab's memory/)).toBeTruthy();
  });
});

describe('SourcePill', () => {
  it('labels real sources unverified and the e2e test driver as a test source', async () => {
    const { SourcePill } = await import('./App');
    const { container, rerender } = render(<SourcePill source="gamepad" />);
    expect(container.textContent).toBe('Gamepad / wheelunverified');
    rerender(<SourcePill source="test" />);
    expect(container.textContent).toBe('Test drivertest');
  });
});
