import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PhoneHint, PHONE_HINT } from './PhoneHint';

afterEach(cleanup);

describe('PhoneHint', () => {
  it('shows one line on touch-first devices and hides it when dismissed', () => {
    render(<PhoneHint touchFirst />);
    expect(PHONE_HINT).toBe('Training works best on a desktop with a wheel and pedals.');
    expect(screen.getByRole('note').textContent).toContain(PHONE_HINT);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('shows nothing elsewhere', () => {
    render(<PhoneHint touchFirst={false} />);
    expect(screen.queryByRole('note')).toBeNull();
  });
});
