// Assets-only deploy of a pre-Worker release bundle (v0.1.x), for rollback only (ADR 0020).
// scripts/deploy.sh uses it for bundles that have index.html at their root and no Build Output.
import { defineConfig } from 'cf/config';

export default defineConfig({
  worker: {
    name: 'trail-braking-trainer',
    compatibilityDate: '2026-11-01',
    assets: { notFoundHandling: 'single-page-application' },
    domains: ['trail-braking-trainer.aru.sh'],
    workersDev: false,
    previewUrls: true,
  },
});
