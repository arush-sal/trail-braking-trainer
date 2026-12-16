import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { versionPlugin } from './vite/versionInfo.ts';
import { wasmAssetsPlugin } from './vite/wasmAssets.ts';

export default defineConfig({
  plugins: [react(), versionPlugin(), wasmAssetsPlugin()],
  // Voice clips are never inlined as data: URLs (fetch() of data: is blocked by connect-src 'self');
  // they stay hashed same-origin assets under /assets/ (ADR 0015, checked by scripts/check-dist.sh).
  build: { sourcemap: false, assetsInlineLimit: (file) => (file.endsWith('.mp3') ? false : undefined) },
  test: { environment: 'jsdom', include: ['src/**/*.test.{ts,tsx}'], setupFiles: ['src/test/setup.ts'] },
});
