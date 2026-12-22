// Sends a feedback report to the site's own Worker (POST /api/feedback, ADR 0020). Same origin, so the
// CSP's connect-src 'self' covers it. Never throws: every outcome is a SubmitResult the form can show.
import type { FeedbackDetails } from './details';

export type Kind = 'bug' | 'hardware' | 'idea';
export type FeedbackPayload = { kind: Kind; message: string; email?: string; details?: FeedbackDetails; website: string };
export type SubmitResult =
  | { ok: true }
  | { ok: false; reason: 'invalid' | 'rate' | 'unavailable' | 'network' | 'server'; message: string };

/** The kind named by a `?kind=` search parameter, if it is one we know. */
export function kindFrom(search: string): Kind | undefined {
  const k = new URLSearchParams(search).get('kind');
  return k === 'bug' || k === 'hardware' || k === 'idea' ? k : undefined;
}

const RETRY = 'Could not send right now. Your text is still here; try again or copy it.';
const MESSAGES = {
  invalid: 'The report could not be accepted. Check the message and email, then try again.',
  rate: 'Too many reports from here. Try again in a minute.',
  unavailable: RETRY,
  network: RETRY,
  server: RETRY,
} as const;
const fail = (reason: keyof typeof MESSAGES): SubmitResult => ({ ok: false, reason, message: MESSAGES[reason] });

export async function submitFeedback(p: FeedbackPayload, fetchImpl: typeof fetch = fetch): Promise<SubmitResult> {
  let res: Response;
  try {
    res = await fetchImpl('/api/feedback', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(p),
      signal: AbortSignal.timeout(20_000), // a stalled network ends as 'network', not an endless "Sending..."
    });
  } catch {
    return fail('network');
  }
  if (res.status === 202) return { ok: true };
  if (res.status === 400 || res.status === 413 || res.status === 415) return fail('invalid');
  if (res.status === 429) return fail('rate');
  if (res.status === 503) return fail('unavailable');
  return fail('server');
}
