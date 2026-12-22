// Test-only Worker, never shipped: stands in for the main Worker's /api/relay forwarder
// (`/u/<userId>/<path>` -> that account's relay DO) and lets tests move the relay's clock.
import relay, { Relay as Base } from '../src/index.ts';

let skew = 0;

export class Relay extends Base {
  readonly instance = crypto.randomUUID();

  protected override now(): number {
    return Date.now() + skew;
  }

  override async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === '/__skew') skew += Number(url.searchParams.get('ms'));
    else if (url.pathname === '/__instance') return new Response(this.instance);
    else if (url.pathname === '/__late-close') {
      // The runtime reporting an old, already closing socket after its replacement connected.
      const id = await req.json();
      this.webSocketClose({ deserializeAttachment: () => id } as unknown as WebSocket);
    } else if (url.pathname === '/__alarm') await this.alarm();
    else if (url.pathname === '/__stored') return Response.json({ keys: (await this.ctx.storage.list()).size, alarm: (await this.ctx.storage.getAlarm()) !== null });
    else return super.fetch(req);
    return new Response(null, { status: 204 });
  }
}

export default {
  fetch(req: Request, env: { RELAY: DurableObjectNamespace }): Response | Promise<Response> {
    const url = new URL(req.url);
    const m = /^\/u\/([^/]+)(\/.*)$/.exec(url.pathname);
    if (!m) return relay.fetch();
    return env.RELAY.get(env.RELAY.idFromName(m[1])).fetch(new Request(new URL(m[2] + url.search, url), req));
  },
};
