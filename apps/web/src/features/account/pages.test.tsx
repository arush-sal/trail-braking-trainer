import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { apkUrl, PairNotice, PrivacyContent } from './pages';

afterEach(cleanup);
const phone = () => screen.queryByRole('heading', { name: 'If you pair a phone' })?.closest('section') ?? null;

describe('privacy: a paired phone (R-043, R-045)', () => {
  it('says what is stored, what passes through and what stays at home', () => {
    render(<PrivacyContent accounts />);
    const s = within(phone()!);
    s.getByText(/its name, the browser it belongs to/);
    s.getByText(/hash of its key/);
    s.getByText(/straight between the phone and your PC, over your own network/);
    s.getByText(/local network addresses/);
    s.getByText(/ten minutes/);
    s.getByText(/camera only to read the code/);
  });

  it('says nothing about phones while accounts are off', () => {
    render(<PrivacyContent accounts={false} />);
    expect(phone()).toBeNull();
  });
});

describe('the app download (R-050)', () => {
  const V = 'https://github.com/arush-sal/trail-braking-trainer/releases';
  it.each([
    ['0.3.0', `${V}/download/v0.3.0/trail-braking-trainer_0.3.0_android.apk`],
    ['v0.3.0', `${V}/download/v0.3.0/trail-braking-trainer_0.3.0_android.apk`],
    ['v0.3.0-4-gabc1234', V],
    ['dev', V],
  ])('site version %s', (version, url) => expect(apkUrl(version)).toBe(url));

  it('/pair says what the app is and how far it has been tested', () => {
    render(<PairNotice />);
    screen.getByRole('link', { name: 'Get the Android app' });
    screen.getByText(/Beta: not tried on a real phone yet/);
    screen.getByText(/Android 8 or newer/);
  });
});
