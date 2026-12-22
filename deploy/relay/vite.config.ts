// Deploy-only Vite project for the relay Worker (ADR 0021). `cf build` delegates here; the
// Cloudflare plugin bundles apps/relay/src/index.ts. There are no static assets.
import { cloudflare } from '@cloudflare/vite-plugin';
import { defineConfig } from 'vite';

export default defineConfig({ plugins: [cloudflare()] });
