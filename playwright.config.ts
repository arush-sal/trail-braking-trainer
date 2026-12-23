import { defineConfig } from '@playwright/test';

// E2E_PORT lets parallel worktrees run e2e without sharing (or reusing) one preview server.
const port = Number(process.env.E2E_PORT ?? 4173);
const baseURL = `http://localhost:${port}`;

export default defineConfig({
  testDir: 'tests/e2e',
  reporter: process.env.CI ? [['list'], ['./tests/flaky-reporter.ts']] : 'list',
  // On GitHub a failed test runs once more and is then reported as flaky, not hidden. The failed try always
  // leaves a trace: v0.3.0's first release run stopped on a page that froze, with nothing left to explain it.
  retries: process.env.CI ? 1 : 0,
  use: { baseURL, trace: 'retain-on-failure' },
  projects: [
    { name: 'chromium', testDir: 'tests/e2e', use: { browserName: 'chromium' } },
    { name: 'firefox', testDir: 'tests/e2e', use: { browserName: 'firefox' } },
    { name: 'webkit', testDir: 'tests/e2e', use: { browserName: 'webkit' } },
    // Perf measurements (`make perf`): Chromium only (CDP metrics), never part of the e2e matrix.
    { name: 'perf', testDir: 'tests/perf', retries: 0, use: { browserName: 'chromium', trace: 'off' } },
  ],
  // Serves the e2e-mode bundle (test hooks enabled) that `make test-e2e` builds into dist-e2e;
  // `make test-dist` sets E2E_DIST=dist to gate the production bundle that gets released.
  webServer: { command: `npm run preview -w apps/web -- --port ${port} --strictPort --outDir ${process.env.E2E_DIST ?? 'dist-e2e'}`, url: baseURL, reuseExistingServer: !process.env.CI },
});
