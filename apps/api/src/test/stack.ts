/// <reference types="node" />
// Test-only. The real account stack for e2e: the bundled Worker (apps/api) in workerd with a real D1, serving
// the built site as its assets. The only outbound call goes to a stand-in Mailgun, which captures the mail.
import { readFileSync, existsSync, statSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { createServer } from 'node:net';
import { extname, join, resolve } from 'node:path';
import { Miniflare, Response as MfResponse, convertV4MiniflareOptions } from 'miniflare';
import { build, type Rollup } from 'vite';
import { migrationStatements } from './d1';

const ROOT = resolve(import.meta.dirname, '../../../..');
const API = join(ROOT, 'apps/api');
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.mp3': 'audio/mpeg', '.txt': 'text/plain',
};

async function bundle(): Promise<string> {
  const out = (await build({
    root: API, configFile: false, logLevel: 'error',
    ssr: { target: 'webworker', noExternal: true, resolve: { conditions: ['workerd', 'worker', 'browser', 'module', 'import'] } },
    build: { ssr: 'src/index.ts', write: false, minify: false, rollupOptions: { output: { format: 'es', codeSplitting: false } } },
  })) as Rollup.RollupOutput;
  if (out.output.length !== 1) throw new Error(`expected one Worker chunk, got ${out.output.length}`);
  return out.output[0].code;
}

const freePort = () => new Promise<number>((done, fail) => {
  const s = createServer().once('error', fail).listen(0, '127.0.0.1', () => {
    const { port } = s.address() as { port: number };
    s.close(() => done(port));
  });
});

/** The production CSP, so the account pages are exercised under it. */
function csp(): string {
  const m = /^\s*Content-Security-Policy:\s*(.+)$/m.exec(readFileSync(join(ROOT, 'apps/web/public/_headers'), 'utf8'));
  if (!m) throw new Error('no CSP in _headers');
  return m[1];
}

export type Mail = { to: string; subject: string; link: string };

/**
 * companion: also run the relay Durable Object (apps/relay) behind the production-style RELAY binding, and
 * serve the phone app's e2e build under /__phone/ (its own CSP is in its HTML).
 */
export async function startStack(dist = join(ROOT, 'apps/web/dist-e2e'), companion = false) {
  const phone = join(ROOT, 'apps/companion/dist-e2e');
  if (companion && !existsSync(join(phone, 'index.html'))) throw new Error(`no ${phone} (run make test-e2e)`);
  if (!existsSync(join(dist, 'index.html'))) throw new Error(`no ${dist} (run make test-e2e)`);
  const port = await freePort();
  const origin = `http://localhost:${port}`;
  const mails: Mail[] = [];
  const policy = csp();
  // Like production: files that exist are served without running the Worker, `/` is index.html, and
  // anything else (deep links included) is the Worker's to answer.
  const files = (req: { url: string }) => {
    const url = decodeURIComponent(new URL(req.url).pathname);
    const app = companion && url.startsWith('/__phone/');
    const root = app ? phone : dist;
    const name = app ? url.slice('/__phone'.length) : url;
    const path = join(root, name === '/' ? 'index.html' : name);
    if (!path.startsWith(root) || !existsSync(path) || !statSync(path).isFile()) return new MfResponse('no such file', { status: 404 });
    return new MfResponse(readFileSync(path), { headers: { 'Content-Type': TYPES[extname(path)] ?? 'application/octet-stream', ...(!app && { 'Content-Security-Policy': policy }) } });
  };
  const front = `import worker from './worker.mjs';
export default {
  async fetch(req, env, ctx) {
    if (!new URL(req.url).pathname.startsWith('/api/')) {
      const file = await env.ASSETS.fetch(req.clone());
      if (file.status !== 404) return file;
    }
    return worker.fetch(req, env, ctx);
  },
};`;

  const RELAY = 'trail-braking-trainer-relay';
  const relay = companion && {
    name: RELAY, compatibilityDate: '2026-11-01',
    modules: [{ type: 'ESModule', path: 'relay.js', contents: stripTypeScriptTypes(readFileSync(join(ROOT, 'apps/relay/src/index.ts'), 'utf8')) }],
    durableObjects: { RELAY: { className: 'Relay', useSQLite: true } },
  };
  const site = {
    name: 'trail-braking-trainer', compatibilityDate: '2026-11-01',
    modules: [
      { type: 'ESModule', path: 'front.mjs', contents: front },
      { type: 'ESModule', path: 'worker.mjs', contents: await bundle() },
    ],
    d1Databases: ['DB'],
    ...(relay && { durableObjects: { RELAY: { className: 'Relay', scriptName: RELAY } } }),
    bindings: {
      SITE_ORIGIN: origin, ACCOUNTS_MODE: 'on',
      MAILGUN_API_KEY: 'k', MAILGUN_DOMAIN: 'mg.tbt.test', MAILGUN_API_BASE: 'https://api.mailgun.net',
    },
    serviceBindings: {
      ASSETS: files,
    },
    outboundService: async (req: { url: string; method: string; text(): Promise<string> }) => {
      const body = req.method === 'GET' ? undefined : await req.text();
      if (req.url.startsWith('https://api.mailgun.net/v3/')) {
        const f = new URLSearchParams(body);
        mails.push({ to: f.get('to') ?? '', subject: f.get('subject') ?? '', link: /https?:\S+/.exec(f.get('text') ?? '')?.[0] ?? '' });
        return new MfResponse('{}');
      }
      return new MfResponse(`unexpected outbound ${req.url}`, { status: 599 });
    },
  };
  const mf = new Miniflare(convertV4MiniflareOptions({ host: 'localhost', port, workers: relay ? [site, relay] : [site] } as unknown as Parameters<typeof convertV4MiniflareOptions>[0]));
  await mf.ready;
  const db = await mf.getD1Database('DB');
  const sql = readFileSync(join(API, 'migrations/0001_init.sql'), 'utf8');
  await db.batch(migrationStatements(sql).map((s) => db.prepare(s)));

  return {
    origin, mails, db,
    close: () => mf.dispose(),
  };
}
