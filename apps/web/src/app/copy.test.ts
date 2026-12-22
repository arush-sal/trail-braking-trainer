import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';

// Public copy (R-039): visitors never see repo paths or reviewer shorthand.
it('guard: no UI source shows a docs/*.md path or "PROPOSED"', () => {
  const root = resolve(existsSync('src/app') ? 'src' : 'apps/web/src');
  const hits: string[] = [];
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.tsx$/.test(f) && !/\.test\.tsx$/.test(f)) {
        // Comments may cite docs; strip // and /* */ comments before checking.
        const code = readFileSync(p, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
        if (/docs\/[\w./-]+\.md|PROPOSED/.test(code)) hits.push(p.slice(root.length + 1));
      }
    }
  };
  walk(root);
  expect(hits).toEqual([]);
});
