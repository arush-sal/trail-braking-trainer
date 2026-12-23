import type { FullConfig, Reporter, Suite } from '@playwright/test/reporter';

/** One GitHub warning per test that failed and then passed on the second try, so nobody misses it (ADR 0025). */
export default class FlakyReporter implements Reporter {
  private root?: Suite;
  onBegin(_config: FullConfig, root: Suite) { this.root = root; }
  onEnd() {
    for (const t of this.root?.allTests() ?? []) {
      if (t.outcome() === 'flaky') console.log(`::warning title=Flaky browser test::${t.titlePath().filter(Boolean).join(' > ')} failed once, then passed. Open its trace in the run's artifacts.`);
    }
  }
}
