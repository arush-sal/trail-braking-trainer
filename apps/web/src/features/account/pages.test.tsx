import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { PrivacyContent } from './pages';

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
