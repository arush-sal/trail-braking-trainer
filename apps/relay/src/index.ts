// Companion signaling relay (R-045, ADR 0021): one Durable Object per account. No public route;
// the main Worker authenticates GET /api/relay and forwards it here with trusted X-Tbt-* headers,
// and calls POST /internal/revoke. Relays only `signal` messages between a phone and the browser
// it paired with. State lives in socket attachments (hibernation) and a revoked-id list.
import { DurableObject } from 'cloudflare:workers';

const PROTOCOL = 'tbt.companion.v1';
const MAX_BYTES = 16 * 1024;
const RATE_MAX = 50;
const RATE_WINDOW_MS = 10_000;
const REVOKE_TTL_MS = 10 * 60_000;
const POLICY = 1008;
const REPLACED = 4001;
const REVOKED = 4003;
const ID = /^[\w.:-]{1,128}$/;

type Role = 'browser' | 'phone';
interface Identity {
  role: Role;
  browserId: string;
  deviceId?: string;
  webSessionId?: string;
  /** Closed by the relay itself, which already announced it; webSocketClose stays quiet. */
  gone?: true;
}
type Revoke = { deviceId: string } | { browserId: string } | { webSessionId: string } | { all: true };
type Payload = { epoch: number } & ({ sdp: unknown } | { candidate: unknown });
type Live = [WebSocket, Identity];

const status = (code: number) => new Response(null, { status: code });
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const only = (o: Record<string, unknown>, keys: string[]) => Object.keys(o).every((k) => keys.includes(k));
const isId = (v: unknown): v is string => typeof v === 'string' && ID.test(v);
const optional = (v: unknown, type: string) => v === undefined || v === null || typeof v === type;
const isSdp = (v: unknown) =>
  isObj(v) && only(v, ['type', 'sdp']) && (v.type === 'offer' || v.type === 'answer') && typeof v.sdp === 'string';
const isCandidate = (v: unknown) =>
  isObj(v) &&
  only(v, ['candidate', 'sdpMid', 'sdpMLineIndex', 'usernameFragment']) &&
  typeof v.candidate === 'string' &&
  optional(v.sdpMid, 'string') &&
  optional(v.usernameFragment, 'string') &&
  (v.sdpMLineIndex == null || (Number.isInteger(v.sdpMLineIndex) && (v.sdpMLineIndex as number) >= 0));

/** epoch: the phone's connection attempt, forwarded unchanged so both ends drop signals of an old attempt. */
const isEpoch = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 1e9;

/** A valid `signal` for this role, or undefined (=> close 1008). Unknown fields are rejected. */
function parseSignal(raw: string, role: Role): { to?: string; payload: Payload } | undefined {
  let m: unknown;
  try {
    m = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!isObj(m) || m.type !== 'signal' || !only(m, ['type', 'to', 'epoch', 'sdp', 'candidate']) || !isEpoch(m.epoch)) return undefined;
  if (role === 'browser' ? typeof m.to !== 'string' : 'to' in m) return undefined;
  const to = m.to as string | undefined;
  const { epoch } = m;
  if ('sdp' in m === 'candidate' in m) return undefined;
  if ('sdp' in m) return isSdp(m.sdp) ? { to, payload: { epoch, sdp: m.sdp } } : undefined;
  return isCandidate(m.candidate) ? { to, payload: { epoch, candidate: m.candidate } } : undefined;
}

async function parseRevoke(req: Request): Promise<Revoke | undefined> {
  let b: unknown;
  try {
    b = await req.json();
  } catch {
    return undefined;
  }
  if (!isObj(b) || Object.keys(b).length !== 1) return undefined;
  if ('all' in b) return b.all === true ? { all: true } : undefined;
  const [key] = Object.keys(b);
  if (key !== 'deviceId' && key !== 'browserId' && key !== 'webSessionId') return undefined;
  return isId(b[key]) ? ({ [key]: b[key] } as Revoke) : undefined;
}

const ID_FIELDS = ['browserId', 'deviceId', 'webSessionId'] as const;
/** Revoked-list keys a revoke body or an identity names, e.g. `deviceId:<id>`, `all`. */
const revokeKeys = (o: Partial<Record<(typeof ID_FIELDS)[number], string>> | { all: true }) =>
  'all' in o ? ['all'] : ID_FIELDS.filter((f) => o[f]).map((f) => `${f}:${o[f]}`);
/** Every key that revokes this socket: its own ids, plus `all`. */
const listedAs = (id: Identity) => ['all', ...revokeKeys(id)];

/** One socket per browser and per phone. */
const slot = (i: Identity) => (i.role === 'phone' ? `phone:${i.deviceId}` : `browser:${i.browserId}`);

export class Relay extends DurableObject {
  // ponytail: in-memory window, resets on hibernation wake; that only happens after the socket idled.
  private readonly rate = new WeakMap<WebSocket, { start: number; count: number }>();

  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env);
    // Keepalive: the runtime answers without waking the object, so both ends can notice a dead connection.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  /** Overridden in tests to move the clock. */
  protected now(): number {
    return Date.now();
  }

  override async fetch(req: Request): Promise<Response> {
    if (req.method === 'POST' && new URL(req.url).pathname === '/internal/revoke') return this.revoke(req);
    return this.upgrade(req);
  }

  private async upgrade(req: Request): Promise<Response> {
    const h = req.headers;
    const role = h.get('X-Tbt-Role');
    const browserId = h.get('X-Tbt-Browser');
    const own = role === 'phone' ? h.get('X-Tbt-Device') : h.get('X-Tbt-Session');
    const offered = (h.get('Sec-WebSocket-Protocol') ?? '').split(',').map((p) => p.trim());
    if (
      h.get('Upgrade')?.toLowerCase() !== 'websocket' ||
      (role !== 'browser' && role !== 'phone') ||
      !isId(h.get('X-Tbt-User')) ||
      !isId(browserId) ||
      !isId(own) ||
      !offered.includes(PROTOCOL)
    ) {
      return status(400);
    }
    const id: Identity = role === 'phone' ? { role, browserId, deviceId: own } : { role, browserId, webSessionId: own };

    const revoked = (await this.ctx.storage.get<Record<string, number>>('revoked')) ?? {};
    const now = this.now();
    if (listedAs(id).some((k) => (revoked[k] ?? 0) > now)) return status(403);

    for (const [ws, other] of this.live()) if (slot(other) === slot(id)) this.close(ws, other, REPLACED, 'replaced');

    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment(id);
    if (id.role === 'phone') {
      const browser = this.browserOf(id.browserId);
      send(server, { type: 'browser', state: browser ? 'online' : 'offline' });
      if (browser) send(browser, { type: 'peer', deviceId: id.deviceId, state: 'online' });
    } else {
      for (const [ws, phone] of this.phonesOf(id.browserId)) {
        send(server, { type: 'peer', deviceId: phone.deviceId, state: 'online' });
        send(ws, { type: 'browser', state: 'online' });
      }
    }
    return new Response(null, { status: 101, webSocket: client, headers: { 'Sec-WebSocket-Protocol': PROTOCOL } });
  }

  private async revoke(req: Request): Promise<Response> {
    const body = await parseRevoke(req);
    if (!body) return status(400);

    const now = this.now();
    const stored = (await this.ctx.storage.get<Record<string, number>>('revoked')) ?? {};
    const kept = Object.fromEntries(Object.entries(stored).filter(([, until]) => until > now));
    const keys = revokeKeys(body);
    for (const key of keys) kept[key] = now + REVOKE_TTL_MS;
    await this.ctx.storage.put('revoked', kept);
    await this.ctx.storage.setAlarm(now + REVOKE_TTL_MS); // the newest entry expires last

    const hit = this.live().filter(([, i]) => listedAs(i).some((k) => keys.includes(k)));
    for (const [ws, i] of hit) this.close(ws, i, REVOKED, 'revoked');
    // Whether or not that phone has a relay socket: its LAN link to a browser may be open without one.
    // Every browser of the account hears it; the one it is paired with drops the link.
    if ('deviceId' in body) for (const [ws, i] of this.live()) if (i.role === 'browser') send(ws, { type: 'revoked', deviceId: body.deviceId });
    for (const [, i] of hit) this.left(i);
    return status(204);
  }

  /** Leaves nothing behind for an idle or deleted account once every revoked id has expired. */
  override async alarm(): Promise<void> {
    const revoked = (await this.ctx.storage.get<Record<string, number>>('revoked')) ?? {};
    const last = Math.max(0, ...Object.values(revoked));
    if (last > this.now()) await this.ctx.storage.setAlarm(last);
    else await this.ctx.storage.deleteAll();
  }

  override webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): void {
    const id = ws.deserializeAttachment() as Identity;
    if (id.gone) return; // in flight when the relay closed it
    const msg =
      this.allow(ws) && typeof raw === 'string' && new TextEncoder().encode(raw).byteLength <= MAX_BYTES
        ? parseSignal(raw, id.role)
        : undefined;
    if (!msg) {
      this.close(ws, id, POLICY, 'policy');
      this.left(id);
      return;
    }
    if (id.role === 'phone') {
      const browser = this.browserOf(id.browserId);
      if (browser) send(browser, { type: 'signal', from: id.deviceId, ...msg.payload });
      else send(ws, { type: 'browser', state: 'offline' });
    } else {
      const phone = this.phonesOf(id.browserId).find(([, p]) => p.deviceId === msg.to);
      if (phone) send(phone[0], { type: 'signal', ...msg.payload });
    }
  }

  override webSocketClose(ws: WebSocket): void {
    const id = ws.deserializeAttachment() as Identity;
    if (!id.gone) this.left(id);
  }

  override webSocketError(ws: WebSocket): void {
    this.webSocketClose(ws);
  }

  /** Open sockets, identity from their attachments (memory does not survive hibernation). */
  private live(): Live[] {
    return this.ctx.getWebSockets().flatMap((ws): Live[] => {
      const id = ws.deserializeAttachment() as Identity | null;
      return id && !id.gone && ws.readyState === WebSocket.OPEN ? [[ws, id]] : [];
    });
  }

  private browserOf(browserId: string): WebSocket | undefined {
    return this.live().find(([, i]) => i.role === 'browser' && i.browserId === browserId)?.[0];
  }

  private phonesOf(browserId: string): Live[] {
    return this.live().filter(([, i]) => i.role === 'phone' && i.browserId === browserId);
  }

  /** Presence for a socket that is gone, unless a newer one already took its place (closes can arrive late). */
  private left(id: Identity): void {
    if (this.live().some(([, i]) => slot(i) === slot(id))) return;
    if (id.role === 'phone') {
      const browser = this.browserOf(id.browserId);
      if (browser) send(browser, { type: 'peer', deviceId: id.deviceId, state: 'offline' });
    } else {
      for (const [ws] of this.phonesOf(id.browserId)) send(ws, { type: 'browser', state: 'offline' });
    }
  }

  private close(ws: WebSocket, id: Identity, code: number, reason: string): void {
    ws.serializeAttachment({ ...id, gone: true });
    ws.close(code, reason);
  }

  private allow(ws: WebSocket): boolean {
    const now = this.now();
    const r = this.rate.get(ws);
    if (!r || now - r.start >= RATE_WINDOW_MS) {
      this.rate.set(ws, { start: now, count: 1 });
      return true;
    }
    return ++r.count <= RATE_MAX;
  }
}

function send(ws: WebSocket, msg: Record<string, unknown>): void {
  ws.send(JSON.stringify(msg));
}

export default {
  fetch(): Response {
    return status(404);
  },
};
