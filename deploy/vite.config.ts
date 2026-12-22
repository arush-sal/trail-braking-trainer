// Deploy-only Vite project (ADR 0020). `cf build` delegates here: the Cloudflare plugin bundles the
// Worker (apps/api) and copies the already-built, already-tested site (apps/web/dist) unchanged as
// its static assets. The web app's own build is not touched.
import { cloudflare } from '@cloudflare/vite-plugin';
import { defineConfig } from 'vite';

export default defineConfig({
  publicDir: '../apps/web/dist',
  plugins: [cloudflare()],
});
