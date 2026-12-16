import { defineConfig } from '@playwright/test';

// E2E_PORT lets parallel worktrees run e2e without sharing (or reusing) one preview server.
const port = Number(process.env.E2E_PORT ?? 4173);
const baseURL = `http://localhost:${port}`;

export default defineConfig({
  testDir: 'tests/e2e',
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: { baseURL },
  projects: [
    { name: 'chromium', testDir: 'tests/e2e', use: { browserName: 'chromium' } },
    { name: 'firefox', testDir: 'tests/e2e', use: { browserName: 'firefox' } },
    { name: 'webkit', testDir: 'tests/e2e', use: { browserName: 'webkit' } },
    // Perf measurements (`make perf`): Chromium only (CDP metrics), never part of the e2e matrix.
    { name: 'perf', testDir: 'tests/perf', use: { browserName: 'chromium' } },
  ],
  // Serves the e2e-mode bundle (test hooks enabled) that `make test-e2e` builds into dist-e2e;
  // `make test-dist` sets E2E_DIST=dist to gate the production bundle that gets released.
  webServer: { command: `npm run preview -w apps/web -- --port ${port} --strictPort --outDir ${process.env.E2E_DIST ?? 'dist-e2e'}`, url: baseURL, reuseExistingServer: !process.env.CI },
});
