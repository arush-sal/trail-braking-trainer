import type { D1Database, DurableObjectNamespace } from '@cloudflare/workers-types';

// Bindings and config of the trail-braking-trainer Worker (ADR 0020, ADR 0024). Secrets arrive with each
// version upload (`cf ... --secrets-file`); a missing one makes its route answer 503, never succeed.

/** Workers Rate Limiting binding (approximate, per Cloudflare location). */
export interface RateLimit {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface Env {
  /** Static assets of the site (Workers Static Assets binding). */
  ASSETS: { fetch(request: Request): Promise<Response> };
  RL_FEEDBACK_IP: RateLimit;
  RL_FEEDBACK_GLOBAL: RateLimit;
  MAILGUN_API_KEY?: string;
  MAILGUN_DOMAIN?: string;
  MAILGUN_API_BASE?: string;
  FEEDBACK_TO?: string;
  /** Release version the Worker was built from (build-time var). */
  APP_VERSION?: string;

  // Optional accounts (ADR 0024). Account routes 404 unless ACCOUNTS_MODE is hidden/on
  // and the request origin is exactly SITE_ORIGIN.
  /** Accounts database. Absent until deploy wiring adds it; account routes 404 without it. */
  DB?: D1Database;
  /** Companion relay Durable Object namespace (android-app's Worker, ADR 0021). */
  RELAY?: DurableObjectNamespace;
  /** Production origin, e.g. https://trail-braking-trainer.aru.sh. */
  SITE_ORIGIN?: string;
  ACCOUNTS_MODE?: 'off' | 'hidden' | 'on';
  /** Per-IP limit on sign-in mail requests. */
  RL_EMAIL?: RateLimit;
  /** Per-IP limit on starting a Google or passkey sign-in. */
  RL_AUTH?: RateLimit;
  /** Per-IP limit on phone pairing claim and status calls. */
  RL_PAIR?: RateLimit;
  /** Total sign-in mails per 24 h (default 200). */
  EMAIL_DAILY_CAP?: string;
  /** Google OAuth web client (secrets, passed on upload). */
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  /** Test-only endpoint overrides for a stand-in IdP; never set in production. */
  GOOGLE_AUTH_URL?: string;
  GOOGLE_TOKEN_URL?: string;
  GOOGLE_JWKS_URL?: string;
}
