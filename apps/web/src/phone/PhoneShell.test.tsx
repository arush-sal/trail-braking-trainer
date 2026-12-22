import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { PhoneShell } from './PhoneShell';
import { PRIVACY, SUPPORT_LINE, TESTED } from '../content/testedWith';

afterEach(() => { cleanup(); history.replaceState(null, '', '/'); });
const DESKTOP = 'Training needs a desktop browser with a wheel, pedals or controller.';

describe('PhoneShell', () => {
  it.each(['/', '/train', '/history', '/device', '/guide', '/nope'])('renders Main for %s, with no app nav', (path) => {
    history.replaceState(null, '', path);
    render(<PhoneShell />);
    expect(screen.getByText(DESKTOP)).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Primary' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Settings' })).toBeNull();
    expect(screen.queryByRole('link', { name: /Open Train|Go to Train/ })).toBeNull();
  });

  it('carries the tested list, support line and privacy (phones never see the Guide)', () => {
    render(<PhoneShell />);
    expect(screen.getByText(SUPPORT_LINE)).toBeTruthy();
    for (const t of TESTED) expect(screen.getByText(t.setup)).toBeTruthy();
    expect(screen.getByText(PRIVACY)).toBeTruthy();
  });

  it('renders the feedback form on /feedback, without device details', () => {
    history.replaceState(null, '', '/feedback');
    render(<PhoneShell />);
    expect(screen.getByRole('heading', { name: 'Feedback', level: 1 })).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Message' })).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: 'Include these details' })).toBeNull();
  });

  it('links to Feedback and to the full site, keeping the current path', () => {
    history.replaceState(null, '', '/guide');
    render(<PhoneShell />);
    expect(screen.getByRole('link', { name: 'Feedback' }).getAttribute('href')).toBe('/feedback');
    expect(screen.getByRole('link', { name: 'Show the full site' }).getAttribute('href')).toBe('/guide?full=1');
  });
});

describe('PhoneShell links', () => {
  it('honours ?kind on the feedback page', () => {
    history.replaceState(null, '', '/feedback?kind=hardware');
    render(<PhoneShell />);
    expect((screen.getByRole('radio', { name: 'Hardware report' }) as HTMLInputElement).checked).toBe(true);
  });

  it('Show the full site keeps the query', () => {
    history.replaceState(null, '', '/feedback?kind=hardware');
    render(<PhoneShell />);
    expect(screen.getByRole('link', { name: 'Show the full site' }).getAttribute('href')).toBe('/feedback?kind=hardware&full=1');
  });
});
