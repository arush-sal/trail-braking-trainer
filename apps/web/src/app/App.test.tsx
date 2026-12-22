import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
    expect(head.getByTestId('source-pill').textContent).toBe('Direct Deviceno input');
    expect(head.queryByText(/Pre-release:/)).toBeNull();
    expect(head.queryByText('Full note')).toBeNull();
    const gear = head.getByRole('button', { name: 'Settings' });
    expect(gear.getAttribute('title')).toBe('Settings');
    expect(gear.getAttribute('aria-haspopup')).toBe('dialog');
    expect(gear.querySelector('svg')!.getAttribute('aria-hidden')).toBe('true');
  });

  it('has no MOCK input: Direct Device is the default source, GT7 the alternative', () => {
    at('/device');
    render(<App />);
    expect(document.body.textContent).not.toMatch(/\bMOCK\b|mock input/i);
    expect(screen.getByRole('heading', { name: 'Set up your rig', level: 1 })).toBeTruthy();
    expect(screen.getByText('Direct Device', { selector: '.srcsum strong' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Change input' }));
    const radios = within(screen.getByRole('group', { name: 'Input source' })).getAllByRole('radio');
    expect(radios.map((r) => r.closest('label')!.querySelector('.srccard__name')!.textContent)).toEqual(['Direct Device', 'GT7 collector']);
    expect(radios.map((r) => document.getElementById(r.getAttribute('aria-labelledby')!)!.textContent)).toEqual(['Direct Device', 'GT7 collector']);
    expect(document.getElementById(radios[1]!.getAttribute('aria-describedby')!)!.textContent).toMatch(/Not verified with a live PS5; no steering/);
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
    expect(screen.getByTestId('source-pill').textContent).toBe('GT7 collectornot connected');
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
    expect(sheet.getAllByRole('link').map((l) => l.textContent)).toEqual(['Main', 'Device', 'Train', 'History', 'Guide', 'Sign in']);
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
      expect(d.getByText('About this build').closest('details')!.textContent, p).toMatch(/Tested so far on a few setups only.*GT7 steering is\s+unavailable.*Finished sessions are saved in this browser and never uploaded.*Device setup is saved in this browser/s);
      fireEvent.click(d.getByRole('button', { name: 'Close' }));
      expect(document.activeElement, p).toBe(gear);
      cleanup();
    }
  });

  it('Settings > Keys: "Controller navigation" is on by default with a one-line hint, and turns off', () => {
    render(<App />);
    fireEvent.click(within(screen.getByRole('banner')).getByRole('button', { name: 'Settings' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Settings' })).getByRole('button', { name: 'Customize keys' }));
    const keys = within(screen.getByRole('dialog', { name: 'Keys' }));
    const sw = keys.getByRole('switch', { name: 'Controller navigation' });
    expect(sw.getAttribute('aria-checked')).toBe('true');
    expect(keys.getByText('L1/R1 change page. D-pad or free stick scrolls and moves between controls. A selects, B goes back.')).toBeTruthy();
    fireEvent.click(sw);
    expect(sw.getAttribute('aria-checked')).toBe('false');
    expect(keys.queryByText(/L1\/R1 change page/)).toBeNull();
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

  it('History shows an empty state until a session produces results', async () => {
    at('/history');
    render(<App />);
    expect(screen.getByRole('heading', { level: 1, name: 'Debrief' })).toBeTruthy();
    expect(view('Debrief').getByText(/No results in this tab yet/)).toBeTruthy();
    expect(await view('Debrief').findByRole('heading', { name: 'Past sessions' })).toBeTruthy(); // ADR 0023
    expect(view('Debrief').queryByText(/this tab's memory/)).toBeNull();
  });
});

describe('companion host (ADR 0021)', () => {
  const calls: string[] = [];
  type FakeWs = { onmessage?: (e: { data: string }) => void };
  const sockets: { url: string; close: ReturnType<typeof vi.fn>; ws: FakeWs }[] = [];
  let signedIn = true;
  const me = { email: 'a@b.test', passkeys: [], browsers: [] };
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  beforeEach(() => {
    calls.length = sockets.length = 0;
    signedIn = true;
    vi.stubGlobal('fetch', vi.fn(async (u: string) => {
      calls.push(String(u));
      if (u === '/api/auth/signout') signedIn = false;
      if (u === '/api/me') return signedIn ? json(200, me) : json(401, { error: 'signed_out', mode: 'on' });
      if (u === '/api/devices') return json(200, [{ deviceId: 'd1', status: 'active' }]);
      return u.startsWith('/api/') ? json(200, {}) : new Response('', { status: 404 });
    }));
    vi.stubGlobal('WebSocket', class {
      close = vi.fn();
      constructor(url: string) { sockets.push({ url, close: this.close, ws: this as FakeWs }); }
    });
    // The host exists only where Web Locks do (not in jsdom); this one is always free.
    Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: (_n: string, _o: unknown, cb: () => Promise<void>) => cb(), query: async () => ({ held: [], pending: [] }) } });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    delete (navigator as { locks?: unknown }).locks;
  });
  const relays = () => sockets.filter((w) => w.url.endsWith('/api/relay'));

  it('a visitor who never signed in makes no account or companion request (R-001)', async () => {
    render(<App />);
    await act(async () => {});
    expect(calls.filter((u) => u.includes('/api/'))).toEqual([]);
    expect(relays()).toEqual([]);
  });

  const tab = (state: 'hidden' | 'visible') => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
    fireEvent(document, new Event('visibilitychange'));
  };
  it.each([
    ['by itself', () => vi.advanceTimersByTimeAsync(30_000)],
    ['once the network is back', () => fireEvent(window, new Event('online'))],
    ['not in a hidden tab, but as soon as it is visible', async () => {
      tab('hidden');
      const asked = vi.mocked(fetch).mock.calls.length;
      await vi.advanceTimersByTimeAsync(90_000);
      expect(vi.mocked(fetch).mock.calls).toHaveLength(asked);
      tab('visible');
    }],
  ])('a failed account check is asked again %s, so a signed-in PC still hosts its phone', async (_n, wait) => {
    localStorage.setItem('tbt.account.v1', '1');
    const working = fetch;
    let down = true;
    vi.stubGlobal('fetch', vi.fn(async (u: string) => (down && u === '/api/me' ? json(503, {}) : working(u))));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(<App />);
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/me', expect.anything()));
      await act(async () => {});
      expect(relays()).toEqual([]);
      down = false;
      await act(async () => void (await wait()));
      await vi.waitFor(() => expect(relays()).toHaveLength(1));
      const asked = calls.filter((u) => u === '/api/me').length;
      await act(async () => void (await vi.advanceTimersByTimeAsync(90_000)));
      expect(calls.filter((u) => u === '/api/me')).toHaveLength(asked); // answered: no more asking
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  it('a phone that unpairs itself leaves the Account page without a reload', async () => {
    localStorage.setItem('tbt.account.v1', '1');
    render(<App />);
    await vi.waitFor(() => expect(relays()).toHaveLength(1));
    const before = calls.filter((u) => u === '/api/me').length;
    act(() => sockets.find((w) => w.url.endsWith('/api/relay'))!.ws.onmessage?.({ data: JSON.stringify({ type: 'revoked', deviceId: 'd1' }) }));
    await vi.waitFor(() => expect(calls.filter((u) => u === '/api/me').length).toBe(before + 1));
  });

  it('runs while someone is signed in, and stops on sign-out', async () => {
    localStorage.setItem('tbt.account.v1', '1'); // signed in here before
    at('/account');
    render(<App />);
    await vi.waitFor(() => expect(relays()).toHaveLength(1));
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    await vi.waitFor(() => expect(relays()[0]!.close).toHaveBeenCalled());
  });
});

describe('header icons', () => {
  it('logo and gear share a red-orange-yellow-purple gradient, each with its own id, and no inline styles', () => {
    render(<App />);
    const icons = ['brand-mark', 'gear-icon'].map((t) => screen.getByTestId(t));
    const ids = icons.map((svg) => {
      const g = svg.querySelector('linearGradient')!;
      expect([...g.querySelectorAll('stop')].map((x) => x.getAttribute('class'))).toEqual(['grad-1', 'grad-2', 'grad-3', 'grad-4']);
      expect(svg.querySelector(`[stroke="url(#${g.id})"]`)).toBeTruthy();
      return g.id;
    });
    expect(new Set(ids).size).toBe(2);
    expect(ids.every((i) => /^[\w-]+$/.test(i))).toBe(true);
    expect(document.querySelector('header [style]')).toBeNull();
  });
});

describe('SourceDot (phones)', () => {
  it('has the pill\'s accessible name and the same lamp state', async () => {
    const { SourceDot } = await import('./App');
    const { rerender } = render(<SourceDot source="gamepad" live />);
    expect(screen.getByRole('img', { name: 'Input: Direct Device, connected' }).classList.contains('lamp--ok')).toBe(true);
    rerender(<SourceDot source="gamepad" live={false} />);
    expect(screen.getByRole('img', { name: 'Input: Direct Device, no input' }).classList.contains('lamp--ok')).toBe(false);
    rerender(<SourceDot source="gt7" live={false} />);
    expect(screen.getByRole('img', { name: 'Input: GT7 collector, not connected' })).toBeTruthy();
  });
  it('sits in the header next to the Menu button', () => {
    render(<App />);
    const dot = within(screen.getByRole('banner')).getByTestId('source-dot');
    expect(dot.nextElementSibling).toBe(screen.getByRole('button', { name: 'Menu' }));
  });
});

describe('SourcePill', () => {
  it('shows the source and its live state, never "unverified"', async () => {
    const { SourcePill } = await import('./App');
    const { container, rerender } = render(<SourcePill source="gamepad" live />);
    const pill = () => container.querySelector('[data-testid="source-pill"]')!;
    const says = (text: string, label: string) => { expect(container.textContent).toBe(text); expect(pill().getAttribute('aria-label')).toBe(label); };
    says('Direct Deviceconnected', 'Input: Direct Device, connected');
    expect(pill().querySelector('.lamp')!.classList.contains('lamp--ok')).toBe(true);
    rerender(<SourcePill source="gamepad" live={false} />);
    says('Direct Deviceno input', 'Input: Direct Device, no input');
    expect(pill().querySelector('.lamp')!.classList.contains('lamp--ok')).toBe(false);
    rerender(<SourcePill source="gt7" live />);
    says('GT7 collectorconnected', 'Input: GT7 collector, connected');
    rerender(<SourcePill source="gt7" live={false} />);
    says('GT7 collectornot connected', 'Input: GT7 collector, not connected');
    rerender(<SourcePill source="test" live />);
    says('Test drivertest', 'Input: Test driver, test');
    expect(container.textContent).not.toMatch(/unverified/);
  });

  it('a saved setup with source "gamepad" still loads, now named Direct Device', async () => {
    const { DEFAULT_SETUP, SETUP_KEY } = await import('./setupStore');
    localStorage.setItem(SETUP_KEY, JSON.stringify({ ...DEFAULT_SETUP, source: 'gamepad', volume: 0.1 }));
    at('/device');
    render(<App />);
    expect(screen.getByText('Direct Device', { selector: '.srcsum strong' })).toBeTruthy();
    expect(JSON.parse(localStorage.getItem(SETUP_KEY)!).source).toBe('gamepad'); // stored value unchanged
    localStorage.clear();
  });

  it('no "Gamepad / wheel" text remains anywhere in the app UI', () => {
    for (const p of ['/', '/device', '/train', '/history', '/guide']) {
      cleanup();
      at(p);
      render(<App />);
      expect(document.body.textContent).not.toMatch(/Gamepad \/ wheel/);
    }
  });
});
