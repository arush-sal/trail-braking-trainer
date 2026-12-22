// Companion signaling relay Worker (ADR 0021, R-045): one SQLite-backed Durable Object class and
// no public route. Only the main Worker reaches it, through its RELAY binding. `cf build` here
// writes this Worker's own Build Output; the deploy flow ships it before the main Worker.
import { defineConfig, exports } from 'cf/config';
import * as entrypoint from '../../apps/relay/src/index.ts' with { type: 'cf-worker' };

export default defineConfig({
  worker: {
    name: 'trail-braking-trainer-relay',
    compatibilityDate: '2026-11-01',
    entrypoint,
    // No public URL of any kind: the relay trusts the X-Tbt-* headers and /internal/revoke.
    workersDev: false,
    previewUrls: false,
    exports: { Relay: exports.durableObject({ storage: 'sqlite' }) },
  },
});
