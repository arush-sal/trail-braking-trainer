import { defineConfig, type Plugin } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

// The one site this app pairs with (ADR 0021): the QR code, the pairing API and the relay all use it.
const site = process.env.VITE_SITE_ORIGIN || 'https://trail-braking-trainer.aru.sh';
if (new URL(site).origin !== site || !site.startsWith('https://')) throw new Error(`VITE_SITE_ORIGIN must be an https origin without a path: ${site}`);

/** The CSP's only connection is the site's relay. The dev server needs inline scripts and its own socket, so it runs without the policy. */
const csp = (relay: string): Plugin => ({
  name: 'companion-csp',
  transformIndexHtml: (html, { server }) =>
    server ? html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '') : html.replace('%RELAY_ORIGIN%', relay),
});

// Bundled into the APK (ADR 0022). `@web` is the trainer site's source: the app reuses its
// protocol, link, UI components and tokens instead of keeping copies.
export default defineConfig(({ mode }) => {
  // The e2e build (tests/e2e/companion-app.spec.ts) is served by the test stack itself, so it pairs with its own origin.
  const e2e = mode === 'e2e';
  return {
    base: './',
    plugins: [react(), csp(e2e ? "'self' ws:" : site.replace('https:', 'wss:'))],
    define: { 'import.meta.env.VITE_SITE_ORIGIN': e2e ? 'location.origin' : JSON.stringify(site) },
    resolve: { alias: { '@web': fileURLToPath(new URL('../web/src', import.meta.url)) }, dedupe: ['react', 'react-dom'] },
    build: { sourcemap: false },
    // The site's test setup: modal <dialog> stand-ins for jsdom.
    test: { environment: 'jsdom', include: ['src/**/*.test.{ts,tsx}'], setupFiles: ['../web/src/test/setup.ts'] },
  };
});
