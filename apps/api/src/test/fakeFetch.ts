// Test-only: replaces global fetch with a router over URL prefixes, so tests can stand in for
// Mailgun and Google without a network or a local server.
import { vi } from 'vitest';

export type FakeRoute = (req: Request) => Response | Promise<Response>;
export type Mailed = { from: string; to: string; subject: string; text: string };

export function installFakeFetch(routes: Record<string, FakeRoute>): { restore(): void } {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const prefix = Object.keys(routes).find((p) => req.url.startsWith(p));
    if (!prefix) throw new Error(`unexpected fetch ${req.url}`);
    return routes[prefix](req);
  });
  return { restore: () => vi.unstubAllGlobals() };
}

/** A Mailgun messages endpoint that records each mail and answers `status`. */
export function fakeMailgun(mails: Mailed[], status = () => 200): FakeRoute {
  return async (req) => {
    const form = new URLSearchParams(await req.text());
    mails.push({ from: form.get('from') ?? '', to: form.get('to') ?? '', subject: form.get('subject') ?? '', text: form.get('text') ?? '' });
    return new Response('{}', { status: status() });
  };
}

export const MAIL_ENV = { MAILGUN_API_KEY: 'key-test', MAILGUN_DOMAIN: 'mg.tbt.test', MAILGUN_API_BASE: 'https://api.mailgun.net' } as const;
