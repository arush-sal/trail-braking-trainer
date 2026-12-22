import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { GuideContent, HistoryEmpty, Link, MainContent } from './views';
import type { Snapshot } from '../wasm/sessionBridge';
import { PRIVACY, SUPPORT_LINE, TESTED } from '../content/testedWith';

afterEach(cleanup);
const IDLE: Snapshot = { apiVersion: 1, state: 'IDLE', round: 0, rounds: 0, roundsDone: 0 };
const NONE = { brake: null, steering: null, throttle: null };

describe('Main', () => {
  it('headline, one sentence and Open Train', () => {
    render(<MainContent values={NONE} snap={IDLE} />);
    expect(screen.getByRole('link', { name: 'Open Train' }).getAttribute('href')).toBe('/train');
    expect(screen.getByText(/Follow a target tone/)).toBeTruthy();
  });
  it('without live input the hero is a labelled illustration with no numbers that look like readings', () => {
    render(<MainContent values={NONE} snap={IDLE} />);
    const fig = screen.getByRole('figure', { name: /illustration/i });
    expect(fig.textContent).not.toMatch(/\d/);
    expect(within(fig).getByText('Illustration')).toBeTruthy();
    expect(screen.queryByText(/live input/i)).toBeNull();
    expect(screen.queryByRole('button', { name: /pause/i })).toBeNull(); // nothing animates
  });
  it('with live input the hero shows the real readout (n/a, never 0, for a missing channel) and can be paused', () => {
    const { rerender } = render(<MainContent values={{ brake: 0.42, steering: null, throttle: null }} snap={IDLE} />);
    const fig = screen.getByRole('figure', { name: /live input/i });
    expect(within(fig).getByText('42%')).toBeTruthy();
    expect(within(fig).getByText('n/a')).toBeTruthy();
    expect(screen.queryByText('Illustration')).toBeNull();
    const pause = within(fig).getByRole('button', { name: /pause/i });
    fireEvent.click(pause);
    expect(pause.getAttribute('aria-pressed')).toBe('true');
    rerender(<MainContent values={{ brake: 0.7, steering: null, throttle: null }} snap={IDLE} />);
    expect(within(fig).getByText('42%')).toBeTruthy(); // frozen while paused
    fireEvent.click(pause);
    expect(within(fig).getByText('70%')).toBeTruthy();
  });
  it('shows deviation only from a real target while a timed round runs', () => {
    const snap: Snapshot = { ...IDLE, state: 'ACTIVE', round: 1, rounds: 3, primary: 'brake', target: { values: { brake: 0.4 } } as Snapshot['target'] };
    const { rerender } = render(<MainContent values={{ brake: 0.42, steering: null, throttle: null }} snap={IDLE} />);
    expect(screen.queryByText(/pp/)).toBeNull();
    rerender(<MainContent values={{ brake: 0.42, steering: null, throttle: null }} snap={snap} />);
    expect(screen.getByText('+2 pp')).toBeTruthy();
  });
  it('pause freezes the whole frame: input, target, deviation, LEDs and notch stay consistent', () => {
    const at = (brake: number, tgt: number): [Snapshot, { brake: number; steering: null; throttle: null }] => [
      { ...IDLE, state: 'ACTIVE', round: 1, rounds: 3, primary: 'brake', target: { values: { brake: tgt } } as Snapshot['target'] },
      { brake, steering: null, throttle: null },
    ];
    const [s1, v1] = at(0.5, 0.5);
    const { container, rerender } = render(<MainContent values={v1} snap={s1} />);
    const leds = () => [...container.querySelectorAll('.leds .led')].map((l) => l.getAttribute('data-l') ?? '').join(',');
    const notch = () => (container.querySelector('.pedal') as HTMLElement).style.getPropertyValue('--target');
    expect(screen.getByText('0 pp')).toBeTruthy();
    const before = leds();
    fireEvent.click(screen.getByRole('button', { name: /pause/i }));
    const [s2, v2] = at(0.5, 0.2); // the target moves while paused
    rerender(<MainContent values={v2} snap={s2} />);
    expect(screen.getByText('0 pp')).toBeTruthy();
    expect(screen.queryByText('+30 pp')).toBeNull();
    expect(leds()).toBe(before);
    expect(notch()).toBe('0.500');
    fireEvent.click(screen.getByRole('button', { name: /resume/i }));
    expect(screen.getByText('+30 pp')).toBeTruthy();
    expect(notch()).toBe('0.200');
  });
  it('marks the live steering readout as provisional', () => {
    render(<MainContent values={{ brake: 0.4, steering: 0.2, throttle: null }} snap={IDLE} />);
    const row = screen.getByText('+20%').closest('.mini-g')!;
    expect(within(row as HTMLElement).getByText('provisional')).toBeTruthy();
  });
  it('three quick start steps linking Device, Train, History and three What you train cards', () => {
    render(<MainContent values={NONE} snap={IDLE} />);
    const steps = within(screen.getByRole('list', { name: 'Quick start' })).getAllByRole('listitem');
    expect(steps.map((s) => within(s).getByRole('link').getAttribute('href'))).toEqual(['/device', '/train', '/history']);
    expect(within(screen.getByRole('list', { name: 'What you train' })).getAllByRole('listitem')).toHaveLength(3);
  });
});

describe('Guide', () => {
  it('five sections, each with a short visible line; the rest is behind closed disclosures', () => {
    const { container } = render(<GuideContent />);
    expect(screen.getByText('General guidance only, not coaching advice.')).toBeTruthy();
    const h2 = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(h2).toEqual(['1What trail braking is', '2A simple progression', '3What it should feel like', '4Common mistakes', '5Practising with this trainer', 'Tested with', 'Privacy']);
    const details = [...container.querySelectorAll('details')];
    expect(details.length).toBeGreaterThanOrEqual(4);
    expect(details.every((d) => !d.open)).toBe(true);
    // the long content is kept, behind the disclosures
    expect(details.some((d) => /tyres are not asked for more than they can give/.test(d.textContent!))).toBe(true);
    expect(details.some((d) => /Brake and throttle overlapping/.test(d.textContent!))).toBe(true);
    expect(details.some((d) => /finished sessions are saved in this browser only/i.test(d.textContent!))).toBe(true);
  });
});

describe('History empty state', () => {
  it('points to Train (past sessions and where they are kept are listed below it)', () => {
    render(<HistoryEmpty />);
    expect(screen.getByText(/No results in this tab yet\. Run a session on/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Train' }).getAttribute('href')).toBe('/train');
    expect(screen.queryByText(/memory only/)).toBeNull();
  });
});

describe('public copy (R-039)', () => {
  it('Main says what you need, what is tested and how to report your setup', () => {
    render(<MainContent values={NONE} snap={IDLE} />);
    expect(screen.getByRole('heading', { name: 'What you need' })).toBeTruthy();
    expect(screen.getByText(SUPPORT_LINE)).toBeTruthy();
    for (const t of TESTED) expect(screen.getByText(t.setup)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Report your setup' }).getAttribute('href')).toBe('/feedback?kind=hardware');
    expect(screen.getByText(PRIVACY)).toBeTruthy();
  });

  it('Guide has Tested with and Privacy sections with anchors', () => {
    const { container } = render(<GuideContent />);
    expect(container.querySelector('#tested')).toBeTruthy();
    expect(container.querySelector('#privacy')?.textContent).toContain(PRIVACY);
    for (const t of TESTED) expect(container.querySelector('#tested')!.textContent).toContain(t.setup);
    expect(container.querySelector('#tested')!.textContent).toContain(SUPPORT_LINE);
  });
});

describe('Link with a hash', () => {
  it('keeps the hash in href and navigates client-side, then scrolls to the target', () => {
    history.replaceState(null, '', '/');
    const target = document.createElement('section'); target.id = 'privacy'; document.body.append(target);
    let scrolled = false; target.scrollIntoView = () => { scrolled = true; };
    const raf = window.requestAnimationFrame; window.requestAnimationFrame = (cb) => { cb(0); return 0; };
    render(<Link to="/guide" hash="privacy">Privacy</Link>);
    const a = screen.getByRole('link', { name: 'Privacy' });
    expect(a.getAttribute('href')).toBe('/guide#privacy');
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    a.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true); // no full reload: in-memory results survive
    expect(location.pathname + location.hash).toBe('/guide#privacy');
    expect(scrolled).toBe(true);
    window.requestAnimationFrame = raf; target.remove(); history.replaceState(null, '', '/');
  });
});
