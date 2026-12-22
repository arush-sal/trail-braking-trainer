// Bindings and config of the trail-braking-trainer Worker (ADR 0020). Secrets arrive with each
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
}
