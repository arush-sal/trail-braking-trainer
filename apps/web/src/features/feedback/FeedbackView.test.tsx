import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { FeedbackView } from './FeedbackView';
import type { FeedbackDetails } from './details';
import type { FeedbackPayload, SubmitResult } from './client';

afterEach(cleanup);
const details: FeedbackDetails = { app: '0.2.0', commit: 'abc1234', userAgent: 'UA', source: 'gamepad', devices: [], channels: {} };
const PRIVACY = "Sent to the developer's inbox by email (Mailgun). Nothing is stored on this site. Your email is used only to reply.";
const message = () => screen.getByRole('textbox', { name: /message/i }) as HTMLTextAreaElement;
const email = () => screen.getByRole('textbox', { name: /reply email/i }) as HTMLInputElement;
const send = () => screen.getByRole('button', { name: 'Send' });
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
const submitWith = (result: SubmitResult) => vi.fn<(p: FeedbackPayload) => Promise<SubmitResult>>(async () => result);

describe('FeedbackView', () => {
  it('shows kinds, the privacy note and the device details, ticked by default', () => {
    render(<FeedbackView details={details} submit={submitWith({ ok: true })} />);
    expect(screen.getAllByRole('radio').map((r) => r.parentElement!.textContent!.trim())).toEqual(['Bug', 'Hardware report', 'Idea']);
    expect((screen.getByRole('radio', { name: 'Bug' }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText(PRIVACY)).toBeTruthy();
    expect((screen.getByRole('checkbox', { name: 'Include these details' }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText(/App: 0\.2\.0 \(abc1234\)/)).toBeTruthy();
  });

  it('preselects the initial kind', () => {
    render(<FeedbackView details={details} initialKind="hardware" submit={submitWith({ ok: true })} />);
    expect((screen.getByRole('radio', { name: 'Hardware report' }) as HTMLInputElement).checked).toBe(true);
  });

  it('counts code points, so 4000 emoji fit and 4001 do not', () => {
    render(<FeedbackView details={details} submit={submitWith({ ok: true })} />);
    type(message(), '\u{1F600}'.repeat(4000));
    expect(screen.getByText('4000 / 4000')).toBeTruthy();
    expect(send().getAttribute('aria-disabled')).toBe('false');
    type(message(), '\u{1F600}'.repeat(4001));
    expect(send().getAttribute('aria-disabled')).toBe('true');
  });

  it('cannot send an empty message', () => {
    render(<FeedbackView details={details} submit={submitWith({ ok: true })} />);
    expect(send().getAttribute('aria-disabled')).toBe('true');
    type(message(), '   ');
    expect(send().getAttribute('aria-disabled')).toBe('true');
  });

  it('sends the payload with details, and without them when unticked', async () => {
    const submit = submitWith({ ok: true });
    render(<FeedbackView details={details} submit={submit} />);
    type(message(), 'Brake stuck');
    type(email(), 'v@example.com');
    await act(async () => { fireEvent.click(send()); });
    expect(submit).toHaveBeenLastCalledWith({ kind: 'bug', message: 'Brake stuck', email: 'v@example.com', details, website: '' });
    type(message(), 'Again');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Include these details' }));
    await act(async () => { fireEvent.click(send()); });
    expect(submit.mock.lastCall![0]).toEqual({ kind: 'bug', message: 'Again', website: '' });
  });

  it('clears the form and confirms on success', async () => {
    render(<FeedbackView details={details} submit={submitWith({ ok: true })} />);
    type(message(), 'Works great');
    await act(async () => { fireEvent.click(send()); });
    expect(screen.getByRole('status').textContent).toBe('Thanks. Your report was sent.');
    expect(message().value).toBe('');
  });

  it('keeps text and offers copy on failure', async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const msg = 'Could not send right now. Your text is still here; try again or copy it.';
    render(<FeedbackView details={details} submit={submitWith({ ok: false, reason: 'server', message: msg })} />);
    type(message(), 'Pedal jitter at rest');
    type(email(), 'v@example.com');
    await act(async () => { fireEvent.click(send()); });
    expect(screen.getByRole('alert').textContent).toBe(msg);
    expect(message().value).toBe('Pedal jitter at rest');
    expect(email().value).toBe('v@example.com');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy report' })); });
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('Pedal jitter at rest'));
    expect(writeText.mock.lastCall![0]).toContain('App: 0.2.0 (abc1234)');
  });

  it('works without details (phone)', async () => {
    const submit = submitWith({ ok: true });
    render(<FeedbackView details={null} submit={submit} />);
    expect(screen.queryByRole('checkbox', { name: 'Include these details' })).toBeNull();
    type(message(), 'From my phone');
    await act(async () => { fireEvent.click(send()); });
    expect(submit.mock.lastCall![0]).toEqual({ kind: 'bug', message: 'From my phone', website: '' });
  });

  it('hides the honeypot from people and assistive tech', () => {
    const { container } = render(<FeedbackView details={details} submit={submitWith({ ok: true })} />);
    const hp = container.querySelector('input[name="website"]') as HTMLInputElement;
    expect(hp).toBeTruthy();
    expect(hp.tabIndex).toBe(-1);
    expect(hp.autocomplete).toBe('off');
    expect(hp.closest('[aria-hidden="true"]')).toBeTruthy();
  });
});

describe('FeedbackView review fixes', () => {
  it('success clears only what was sent, not text typed while sending', async () => {
    let resolve!: (r: SubmitResult) => void;
    const submit = vi.fn<(p: FeedbackPayload) => Promise<SubmitResult>>(() => new Promise((r) => { resolve = r; }));
    render(<FeedbackView details={null} submit={submit} />);
    type(message(), 'First');
    await act(async () => { fireEvent.click(send()); });
    type(message(), 'First, and a second thought');
    await act(async () => { resolve({ ok: true }); });
    expect(message().value).toBe('First, and a second thought');
  });

  it('keeps Send focusable while sending (aria-disabled, not disabled)', async () => {
    let resolve!: (r: SubmitResult) => void;
    render(<FeedbackView details={null} submit={() => new Promise((r) => { resolve = r; })} />);
    type(message(), 'x');
    await act(async () => { fireEvent.click(send()); });
    const b = screen.getByRole('button', { name: 'Sending...' }) as HTMLButtonElement;
    expect(b.disabled).toBe(false);
    expect(b.getAttribute('aria-disabled')).toBe('true');
    await act(async () => { resolve({ ok: true }); });
  });

  it('keeps the status region mounted and clears the confirmation when a new draft starts', async () => {
    render(<FeedbackView details={null} submit={submitWith({ ok: true })} />);
    expect(screen.getByRole('status').textContent).toBe('');
    type(message(), 'One');
    await act(async () => { fireEvent.click(send()); });
    expect(screen.getByRole('status').textContent).toBe('Thanks. Your report was sent.');
    type(message(), 'Two');
    expect(screen.getByRole('status').textContent).toBe('');
  });

  it('makes the honeypot inert, so keyboard, controller and AT never reach it', () => {
    const { container } = render(<FeedbackView details={null} submit={submitWith({ ok: true })} />);
    expect(container.querySelector('input[name="website"]')!.closest('[inert]')).toBeTruthy();
  });

  it('keeps the chosen kind when the initial kind goes away', () => {
    const { rerender } = render(<FeedbackView details={null} initialKind="hardware" submit={submitWith({ ok: true })} />);
    rerender(<FeedbackView details={null} initialKind={undefined} submit={submitWith({ ok: true })} />);
    expect((screen.getByRole('radio', { name: 'Hardware report' }) as HTMLInputElement).checked).toBe(true);
    rerender(<FeedbackView details={null} initialKind="idea" submit={submitWith({ ok: true })} />);
    expect((screen.getByRole('radio', { name: 'Idea' }) as HTMLInputElement).checked).toBe(true);
  });

  it('says whether Copy report worked', async () => {
    const fail: SubmitResult = { ok: false, reason: 'server', message: 'x' };
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn(async () => { throw new Error('denied'); }) }, configurable: true });
    render(<FeedbackView details={null} submit={submitWith(fail)} />);
    type(message(), 'Keep me');
    await act(async () => { fireEvent.click(send()); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy report' })); });
    expect(screen.getByText('Could not copy. Select your text above and copy it.')).toBeTruthy();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn(async () => {}) }, configurable: true });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy report' })); });
    expect(screen.getByText('Copied.')).toBeTruthy();
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy report' })); });
    expect(screen.getByText('Could not copy. Select your text above and copy it.')).toBeTruthy();
  });
});
