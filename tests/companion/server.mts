// End-to-end stack for the Android companion (R-044..R-046): one origin that serves the e2e builds of
// the trainer (/) and of the phone app (/__phone/), and sends /api/* to the real API, database and
// relay in workerd. `/__signin` signs this browser context in; everything after that is the real
// product. Run by playwright.companion.config.ts.
import { createServer, request, type IncomingMessage } from 'node:http';
import { connect } from 'node:net';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { SESSION_COOKIE, setCookie } from '../../apps/api/src/auth/cookies.ts';
import { sha256 } from '../../apps/api/src/auth/crypto.ts';
import { startStack } from '../../apps/relay/test/stack.ts';

const PORT = Number(process.env.COMPANION_PORT ?? 4320);
const ORIGIN = `http://localhost:${PORT}`;
const ROOT = new URL('../../', import.meta.url).pathname;
const WEB = join(ROOT, 'apps/web/dist-e2e');
const PHONE = join(ROOT, 'apps/companion/dist-e2e');
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.mp3': 'audio/mpeg',
};

const { base, db } = await startStack(ORIGIN);

/** A new account with one signed-in browser; returns its session token. */
async function signIn(): Promise<string> {
  const now = Date.now(), u = `u-${crypto.randomUUID()}`, token = crypto.randomUUID();
  await db.batch([
    db.prepare('INSERT INTO users (id, email, created_at, last_active_at) VALUES (?, ?, ?, ?)').bind(u, `${u}@x.test`, now, now),
    db.prepare('INSERT INTO browsers (id, user_id, label, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)').bind(`${u}-b`, u, 'Chrome on Linux', now, now),
    db.prepare('INSERT INTO web_sessions (id, user_id, browser_id, token_hash, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(`${u}-s`, u, `${u}-b`, await sha256(token), now, now, now + 86_400_000),
  ]);
  return token;
}

const headerLines = (m: IncomingMessage) => {
  const out: string[] = [];
  for (let i = 0; i < m.rawHeaders.length; i += 2) out.push(`${m.rawHeaders[i]}: ${m.rawHeaders[i + 1]}`);
  return out;
};

const server = createServer((req, res) => {
  void (async () => {
    const path = new URL(req.url ?? '/', ORIGIN).pathname;
    if (path === '/__signin') {
      res.writeHead(302, { Location: '/account', 'Set-Cookie': setCookie(SESSION_COOKIE, await signIn(), 86_400) });
      return res.end();
    }
    if (path === '/api' || path.startsWith('/api/')) {
      const up = request(new URL(req.url!, base), { method: req.method, headers: req.headers }, (r) => {
        res.writeHead(r.statusCode ?? 502, r.headers);
        r.pipe(res);
      });
      up.on('error', () => res.writeHead(502).end());
      return void req.pipe(up);
    }
    const [dir, rel] = path.startsWith('/__phone/') ? [PHONE, path.slice('/__phone/'.length)] : [WEB, path.slice(1)];
    const file = normalize(rel) || 'index.html';
    const send = async (f: string) => {
      const body = await readFile(join(dir, f));
      res.writeHead(200, { 'Content-Type': TYPES[extname(f)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' }).end(body);
    };
    if (file.startsWith('..')) return res.writeHead(404).end();
    await send(file).catch(() => (extname(file) ? res.writeHead(404).end() : send('index.html'))); // SPA fallback, as in production
  })().catch(() => res.writeHead(500).end());
});
// WebSocket upgrades (GET /api/relay) go through byte for byte.
server.on('upgrade', (req, socket, head) => {
  const up = connect(Number(base.port), base.hostname, () => {
    up.write([`${req.method} ${req.url} HTTP/1.1`, ...headerLines(req), '', ''].join('\r\n'));
    up.write(head);
    up.pipe(socket).pipe(up);
  });
  up.on('error', () => socket.destroy());
  socket.on('error', () => up.destroy());
});
server.listen(PORT, 'localhost', () => console.log(`companion stack on ${ORIGIN}`));
