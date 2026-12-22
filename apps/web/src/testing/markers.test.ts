// Pins scripts/test-only-markers.txt (the production-bundle gate, scripts/check-dist.sh) to the
// test-only source: renaming a marker in code breaks this test instead of silently opening the gate.
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { DRIVER_SOURCE_ID } from './driver';

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const markers = read('../../../../scripts/test-only-markers.txt').split('\n').filter((l) => l && !l.startsWith('#'));
const sources: Record<string, string> = {
  __tbtTest: read('../app/services.ts'), // the e2e hook, inside the MODE === 'e2e' block
  [DRIVER_SOURCE_ID]: read('./driver.ts'),
  'mock-normalized': read('./mockSource.ts'),
  '[voice]': read('../audio/speech/announcer.ts'), // the dev-server delivery log, inside the import.meta.env.DEV guard
  '[tbt-e2e-loopback]': read('../companion/candidates.ts'), // the companion loopback allowance, inside the MODE === 'e2e' block
};

it('the gate markers are exactly the test-only identifiers the source uses', () => {
  expect(markers.sort()).toEqual(Object.keys(sources).sort());
  for (const [m, src] of Object.entries(sources)) expect(src, m).toContain(m);
});

it('the dev voice log is guarded by import.meta.env.DEV (false in every vite build, whatever --mode)', () => {
  expect(sources['[voice]']).toMatch(/if \(import\.meta\.env\.DEV && import\.meta\.env\.MODE !== 'test'\) console\.info\('\[voice\]'/);
});

it('the companion loopback allowance lives only inside the e2e-only block of candidates.ts', () => {
  const s = sources['[tbt-e2e-loopback]']!;
  const block = s.indexOf("if (import.meta.env.MODE === 'e2e') {");
  expect(block).toBeGreaterThan(0);
  expect(s.indexOf('[tbt-e2e-loopback]')).toBeGreaterThan(block);
  expect(s.indexOf('return true;', block)).toBeGreaterThan(block);
});

it('the hook name is defined only inside the e2e-only block of services.ts', () => {
  const s = sources.__tbtTest!;
  const block = s.indexOf("if (import.meta.env.MODE === 'e2e')");
  expect(block).toBeGreaterThan(0);
  expect(s.indexOf('__tbtTest = h')).toBeGreaterThan(block);
});
