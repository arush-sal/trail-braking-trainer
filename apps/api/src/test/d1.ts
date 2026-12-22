/// <reference types="node" />
// Test-only: a real D1 (workerd via Miniflare) with every migration applied. Tests call
// modules and `handle()` in Node against this binding; nothing here ships in the Worker.
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { D1Database } from '@cloudflare/workers-types';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

const MIGRATIONS_DIR = fileURLToPath(new URL('../../migrations/', import.meta.url));

export interface TestD1 {
  db: D1Database;
  close(): Promise<void>;
}

/** Splits a migration file into statements: drops `--` comment lines, splits on `;`. */
export function migrationStatements(sql: string): string[] {
  return sql
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('--'))
    .join('\n')
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export async function startD1(): Promise<TestD1> {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: 'export default { fetch() { return new Response(null, { status: 404 }); } };',
      d1Databases: ['DB'],
    }),
  );
  const db = (await mf.getD1Database('DB')) as unknown as D1Database;
  await migrate(db);
  return { db, close: () => mf.dispose() };
}

/** Applies every migration, in order. */
export async function migrate(db: D1Database): Promise<void> {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith('.sql'))
    .sort();
  for (const file of files) {
    const statements = migrationStatements(readFileSync(MIGRATIONS_DIR + file, 'utf8'));
    await db.batch(statements.map((s) => db.prepare(s)));
  }
}
