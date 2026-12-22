/// <reference types="node" />
// Test-only. The real account stack for e2e: the bundled Worker (apps/api) in workerd with a real D1, serving
// the built site as its assets. Outbound calls go to stand-ins: Mailgun (mail is captured) and
// Google (real RS256 keys). This is also the smoke test that jose and @simplewebauthn/server load
// and run in the Workers runtime.
import { readFileSync, existsSync, statSync } from 'node:fs';
import { createServer as createHttp } from 'node:http';
import { createServer } from 'node:net';
import { extname, join, resolve } from 'node:path';
import { Miniflare, Response as MfResponse, convertV4MiniflareOptions } from 'miniflare';
import { build, type Rollup } from 'vite';
import { migrationStatements } from './d1';
import { GOOGLE_ENV, fakeGoogle } from './google';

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

export async function startStack(dist = join(ROOT, 'apps/web/dist-e2e')) {
  if (!existsSync(join(dist, 'index.html'))) throw new Error(`no ${dist} (run make test-e2e)`);
  const port = await freePort();
  const origin = `http://localhost:${port}`;
  const mails: Mail[] = [];
  const google = await fakeGoogle(`${origin}/api/auth/google/callback`);
  const policy = csp();
  // Google's consent page: agrees at once as `googleUser`, and redirects back with a code.
  const googleUser: { claims: Record<string, unknown> } = { claims: {} };
  const consentPort = await freePort();
  const consentUrl = `http://localhost:${consentPort}/auth`;
  const consent = createHttp((req, res) => {
    const { code, state } = google.authorize(new URL(req.url ?? '/', consentUrl).href, googleUser.claims);
    res.writeHead(302, { Location: `${origin}/api/auth/google/callback?code=${code}&state=${encodeURIComponent(state)}` }).end();
  });
  await new Promise<void>((done) => consent.listen(consentPort, 'localhost', done));

  // Like production: files that exist are served without running the Worker, `/` is index.html, and
  // anything else (deep links included) is the Worker's to answer.
  const files = (req: { url: string }) => {
    const { pathname } = new URL(req.url);
    const path = join(dist, pathname === '/' ? 'index.html' : decodeURIComponent(pathname));
    if (!path.startsWith(dist) || !existsSync(path) || !statSync(path).isFile()) return new MfResponse('no such file', { status: 404 });
    return new MfResponse(readFileSync(path), { headers: { 'Content-Type': TYPES[extname(path)] ?? 'application/octet-stream', 'Content-Security-Policy': policy } });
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

  const mf = new Miniflare(convertV4MiniflareOptions({
    host: 'localhost', port, compatibilityDate: '2026-11-01',
    modules: [
      { type: 'ESModule', path: 'front.mjs', contents: front },
      { type: 'ESModule', path: 'worker.mjs', contents: await bundle() },
    ],
    d1Databases: ['DB'],
    bindings: {
      SITE_ORIGIN: origin, ACCOUNTS_MODE: 'on', ...GOOGLE_ENV, GOOGLE_AUTH_URL: consentUrl,
      MAILGUN_API_KEY: 'k', MAILGUN_DOMAIN: 'mg.tbt.test', MAILGUN_API_BASE: 'https://api.mailgun.net',
    },
    serviceBindings: {
      ASSETS: files,
    },
    outboundService: async (req: { url: string; method: string; headers: Iterable<[string, string]>; text(): Promise<string> }) => {
      const body = req.method === 'GET' ? undefined : await req.text();
      if (req.url.startsWith('https://api.mailgun.net/v3/')) {
        const f = new URLSearchParams(body);
        mails.push({ to: f.get('to') ?? '', subject: f.get('subject') ?? '', link: /https?:\S+/.exec(f.get('text') ?? '')?.[0] ?? '' });
        return new MfResponse('{}');
      }
      const route = google.routes[req.url];
      if (!route) return new MfResponse(`unexpected outbound ${req.url}`, { status: 599 });
      const res = await route(new Request(req.url, { method: req.method, headers: [...req.headers], body }));
      return new MfResponse(await res.text(), { status: res.status, headers: { 'Content-Type': 'application/json' } });
    },
  } as unknown as Parameters<typeof convertV4MiniflareOptions>[0]));
  await mf.ready;
  const db = await mf.getD1Database('DB');
  const sql = readFileSync(join(API, 'migrations/0001_init.sql'), 'utf8');
  await db.batch(migrationStatements(sql).map((s) => db.prepare(s)));

  return {
    origin, mails, googleUser, db,
    close: async () => {
      consent.close();
      await mf.dispose();
    },
  };
}
