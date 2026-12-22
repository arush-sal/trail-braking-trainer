import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

// Bundled into the APK (ADR 0022). `@web` is the trainer site's source: the app reuses its
// protocol, link, UI components and tokens instead of keeping copies.
export default defineConfig({
  plugins: [react()],
  resolve: { alias: { '@web': fileURLToPath(new URL('../web/src', import.meta.url)) }, dedupe: ['react', 'react-dom'] },
  build: { sourcemap: false },
  test: { environment: 'jsdom', include: ['src/**/*.test.{ts,tsx}'] },
});
