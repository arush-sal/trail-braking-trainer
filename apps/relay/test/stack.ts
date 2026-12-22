// Test-only: the main Worker (apps/api, real D1 with every migration) and the relay Durable Object in
// workerd (Miniflare), joined by the cross-Worker RELAY binding production uses. Shared by
// integration.test.ts and the end-to-end server (tests/companion/server.ts).
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
import type { D1Database, DurableObjectNamespace } from '@cloudflare/workers-types';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { build, type Rolldown } from 'vite';
import { migrate } from '../../api/src/test/d1.ts';

const API_ENTRY = fileURLToPath(new URL('../../api/src/index.ts', import.meta.url));
const RELAY_SRC = new URL('../src/index.ts', import.meta.url);

export type Stack = { mf: Miniflare; base: URL; db: D1Database; relayNs: DurableObjectNamespace };

/** The main Worker as one module, with its npm dependencies, resolved the way workerd does. */
async function bundleApi(): Promise<string> {
  const out = (await build({
    configFile: false,
    logLevel: 'error',
    build: { ssr: API_ENTRY, write: false, minify: false, rolldownOptions: { external: [/^cloudflare:/, /^node:/] } },
    ssr: { noExternal: true, target: 'webworker', resolve: { conditions: ['workerd', 'worker', 'import', 'default'] } },
  })) as Rolldown.RolldownOutput;
  if (out.output.length !== 1) throw new Error(`expected one api chunk, got ${out.output.length}`);
  return out.output[0].code;
}

/** relayEntry: an optional module that wraps `./index.ts`, e.g. to record what reaches the relay. */
export async function startStack(origin: string, relayEntry?: string): Promise<Stack> {
  const relay = { type: 'ESModule' as const, path: 'index.ts', contents: stripTypeScriptTypes(readFileSync(RELAY_SRC, 'utf8')) };
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      upstream: origin, // request.url carries SITE_ORIGIN, as behind the real route
      workers: [
        {
          name: 'trail-braking-trainer',
          compatibilityDate: '2026-11-01',
          modules: [{ type: 'ESModule', path: 'api.js', contents: await bundleApi() }],
          bindings: { SITE_ORIGIN: origin, ACCOUNTS_MODE: 'on' },
          d1Databases: ['DB'],
          durableObjects: { RELAY: { className: 'Relay', scriptName: 'trail-braking-trainer-relay' } },
        },
        {
          name: 'trail-braking-trainer-relay',
          compatibilityDate: '2026-11-01',
          modules: relayEntry ? [{ type: 'ESModule', path: 'entry.js', contents: relayEntry }, relay] : [relay],
          durableObjects: { RELAY: { className: 'Relay', useSQLite: true } },
        },
      ],
    }),
  );
  const base = await mf.ready;
  const db = (await mf.getD1Database('DB')) as unknown as D1Database;
  await migrate(db);
  // The main Worker's own RELAY binding, proxied into Node (for the revoke helper).
  const relayNs = (await mf.getDurableObjectNamespace('RELAY')) as unknown as DurableObjectNamespace;
  return { mf, base, db, relayNs };
}
