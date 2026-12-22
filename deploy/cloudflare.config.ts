// trail-braking-trainer Worker (ADR 0008, ADR 0010, ADR 0020): static assets plus apps/api on /api/*.
// Built once by `make build` (cf build -> .cloudflare/output/v1), shipped in the signed release
// tarball and deployed only by scripts/deploy.sh with --prebuilt and --secrets-file.
import { bindings, defineConfig } from 'cf/config';
import * as entrypoint from '../apps/api/src/index.ts' with { type: 'cf-worker' };

export default defineConfig({
  worker: {
    name: 'trail-braking-trainer',
    compatibilityDate: '2026-11-01',
    entrypoint,
    // 'none': a request that matches no file goes to the Worker, which serves index.html for pages and
    // an uncached 404 for /assets/* (single-page-application would answer those with index.html too).
    assets: { notFoundHandling: 'none', runWorkerFirst: ['/api/*'] },
    domains: ['trail-braking-trainer.aru.sh'],
    // No public workers.dev route (it would be a second, unprotected /api/feedback); version
    // preview URLs stay on for release review behind Cloudflare Access (ADR 0010).
    workersDev: false,
    previewUrls: true,
    env: {
      ASSETS: bindings.assets(),
      // Approximate, per Cloudflare location: cf 1.1.0 drops `scope: "global"` (ADR 0020).
      RL_FEEDBACK_IP: bindings.rateLimit({ namespace: '1001', simple: { limit: 5, period: 60 } }),
      RL_FEEDBACK_GLOBAL: bindings.rateLimit({ namespace: '1002', simple: { limit: 30, period: 60 } }),
      APP_VERSION: bindings.text(process.env.TBT_APP_VERSION || 'dev'),
      // Declared secrets: cf refuses to upload a version without them (--secrets-file on every upload).
      MAILGUN_API_KEY: bindings.secret(),
      MAILGUN_DOMAIN: bindings.secret(),
      MAILGUN_API_BASE: bindings.secret(),
      FEEDBACK_TO: bindings.secret(),
    },
  },
});
