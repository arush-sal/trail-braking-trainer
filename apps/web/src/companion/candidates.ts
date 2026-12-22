// LAN-only enforcement for the companion link (ADR 0021 "LAN enforcement"): candidate and SDP filters
// plus the selected-pair check. Only host candidates on LAN addresses pass. Admitted: *.local (mDNS), RFC 1918, 169.254/16, fc00::/7, fe80::/10.
// Everything else is dropped: public IPv4, global IPv6, 100.64/10 (CGNAT, Tailscale), loopback.
// Known limit: a VPN that routes RFC 1918 space passes.

export type LanOptions = {
  /** e2e builds only (Playwright links two contexts on one host); ignored in every other build. */
  allowLoopback?: boolean;
};

const MDNS = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.local$/i;
const V4 = /^(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/;

/** The four octets, or null if not a canonical dotted-quad. */
function ipv4(a: string): number[] | null {
  const m = V4.exec(a);
  const o = m ? m.slice(1).map(Number) : null;
  return o && o.every((x) => x <= 255) ? o : null;
}

/** The eight hextets, or null if not plain IPv6 (embedded IPv4 forms are rejected). */
function ipv6(a: string): number[] | null {
  if (!/^[0-9a-f:]+$/i.test(a)) return null;
  const halves = a.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const n = left.length + right.length;
  if (halves.length === 2 ? n > 7 : n !== 8) return null;
  if (![...left, ...right].every((g) => /^[0-9a-f]{1,4}$/i.test(g))) return null;
  return [...left, ...Array<string>(8 - n).fill('0'), ...right].map((g) => parseInt(g, 16));
}

let loopbackWarned = false;
function loopbackAllowed(o?: LanOptions): boolean {
  // MODE is replaced at build time, so a production bundle drops this block (marker checked by scripts/check-dist.sh).
  if (import.meta.env.MODE === 'e2e') {
    if (o?.allowLoopback) {
      if (!loopbackWarned) console.warn('[tbt-e2e-loopback] admitting loopback ICE candidates (e2e build only)');
      loopbackWarned = true;
      return true;
    }
  }
  return false;
}

/** True when addr is a LAN address the companion link may use. Never throws. */
export function isLanAddress(addr: string, o?: LanOptions): boolean {
  if (MDNS.test(addr)) return true;
  const v4 = ipv4(addr);
  if (v4) {
    const [a, b] = v4 as [number, number];
    if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)) return true;
    return a === 127 && loopbackAllowed(o);
  }
  const v6 = ipv6(addr.replace(/%[^%]+$/, '')); // drop a zone id (fe80::1%wlan0)
  if (!v6) return false;
  const h = v6[0]!;
  if ((h & 0xfe00) === 0xfc00 || (h & 0xffc0) === 0xfe80) return true;
  return v6.every((x, i) => x === (i === 7 ? 1 : 0)) && loopbackAllowed(o);
}

// Strict RFC 8839 candidate-attribute parsing, failing closed: a candidate we parse differently from the
// browser's WebRTC parser could smuggle an address past the filter, so anything outside this grammar is
// dropped, and what we pass on is rebuilt from the validated fields, never the original string.
//   candidate:<foundation> <component> <transport> <priority> <address> <port> typ <type> *(<ext-name> <ext-value>)
export type Candidate = {
  foundation: string;
  component: 1 | 2;
  transport: 'udp' | 'tcp';
  priority: number;
  address: string;
  port: number;
  type: 'host' | 'srflx' | 'prflx' | 'relay';
  ext: [string, string][];
};

const TOKENS = /^[\x21-\x7e]+( [\x21-\x7e]+)*$/; // printable ASCII, single spaces, no leading/trailing space
const FOUNDATION = /^candidate:([A-Za-z0-9+/]{1,32})$/;
const u32 = (s: string) => (/^\d{1,10}$/.test(s) && Number(s) <= 0xffffffff ? Number(s) : null);
const portOf = (s: string, min: number) => (/^\d{1,5}$/.test(s) && Number(s) >= min && Number(s) <= 65535 ? Number(s) : null);
const isAddress = (a: string) => ipv4(a) !== null || ipv6(a) !== null || MDNS.test(a);
const TYPES: readonly string[] = ['host', 'srflx', 'prflx', 'relay'];
const asString = (n: number | null) => (n === null ? null : String(n));
/** Known extension pairs and their value checks (normalized value, or null). */
const EXT: Record<string, (v: string, transport: string) => string | null> = {
  raddr: (v) => (isAddress(v) ? v : null),
  rport: (v) => asString(portOf(v, 0)),
  generation: (v) => asString(u32(v)),
  ufrag: (v) => (/^[A-Za-z0-9+/]{4,256}$/.test(v) ? v : null),
  'network-id': (v) => asString(u32(v)),
  'network-cost': (v) => asString(u32(v)),
  tcptype: (v, transport) => (transport === 'tcp' && (v === 'active' || v === 'passive' || v === 'so') ? v : null),
};

/** The candidate attribute (without "a=") parsed under the strict grammar, or null. Never throws. */
export function parseCandidate(s: string): Candidate | null {
  if (!TOKENS.test(s)) return null;
  const t = s.split(' ');
  if (t.length < 8 || (t.length - 8) % 2 !== 0) return null;
  const f = FOUNDATION.exec(t[0]!), transport = t[2]!.toLowerCase(), priority = u32(t[3]!), port = portOf(t[5]!, 1);
  if (!f || (t[1] !== '1' && t[1] !== '2') || (transport !== 'udp' && transport !== 'tcp') || priority === null) return null;
  if (!isAddress(t[4]!) || port === null || t[6] !== 'typ' || !TYPES.includes(t[7]!)) return null;
  const ext: [string, string][] = [];
  for (let i = 8; i < t.length; i += 2) {
    const k = t[i]!, check = Object.hasOwn(EXT, k) && !ext.some(([seen]) => seen === k) ? EXT[k] : undefined;
    const v = check ? check(t[i + 1]!, transport) : null;
    if (v === null) return null;
    ext.push([k, v]);
  }
  return { foundation: f[1]!, component: Number(t[1]) as 1 | 2, transport, priority, address: t[4]!, port, type: t[7] as Candidate['type'], ext };
}

const build = (c: Candidate) => [`candidate:${c.foundation}`, c.component, c.transport, c.priority, c.address, c.port, 'typ', c.type, ...c.ext.flat()].join(' ');

/** The rebuilt candidate when it is a host candidate on a LAN address (srflx, prflx and relay never pass), else null. */
function lanCandidate(s: string, o?: LanOptions): string | null {
  const c = parseCandidate(s);
  return c && c.type === 'host' && isLanAddress(c.address, o) ? build(c) : null;
}

/** A trickled candidate (local or remote) rebuilt from its validated fields, or null to drop it. */
export function filterCandidate(init: RTCIceCandidateInit, o?: LanOptions): RTCIceCandidateInit | null {
  const c = typeof init.candidate === 'string' ? lanCandidate(init.candidate, o) : null;
  return c === null ? null : { candidate: c, sdpMid: init.sdpMid ?? null, sdpMLineIndex: init.sdpMLineIndex ?? null };
}

/**
 * The SDP with every a=candidate line rebuilt or dropped. Fails closed: any other line that mentions
 * "candidate" (case-insensitive: a=CANDIDATE:, a=remote-candidates, a stray CR hiding a second line)
 * is dropped too, except a=end-of-candidates. All other lines are kept byte for byte.
 */
export const filterSdp = (sdp: string, o?: LanOptions): string =>
  sdp.replace(/[^\n]*(\n|$)/g, (line: string) => {
    if (!/candidate/i.test(line)) return line;
    const eol = /\r?\n$/.exec(line)?.[0] ?? '';
    const body = line.slice(0, line.length - eol.length);
    if (body === 'a=end-of-candidates') return line;
    const c = body.startsWith('a=candidate:') ? lanCandidate(body.slice(2), o) : null;
    return c === null ? '' : `a=${c}${eol}`;
  });

type Stat = { id: string; type: string } & Record<string, unknown>;

/**
 * Remote address of the selected candidate pair: '' when it is hidden (remote mDNS and peer-reflexive
 * candidates report no address), null when no pair is selected yet. The link closes on a visible
 * address that is not LAN.
 */
export function selectedRemoteAddress(report: RTCStatsReport): string | null {
  let pairId: unknown;
  const pairs: Stat[] = [];
  report.forEach((s: Stat) => {
    if (s.type === 'transport' && s.selectedCandidatePairId) pairId = s.selectedCandidatePairId;
    if (s.type === 'candidate-pair') pairs.push(s);
  });
  const pair: Stat | undefined = typeof pairId === 'string' ? report.get(pairId) : pairs.find((p) => p.selected === true || (p.nominated === true && p.state === 'succeeded'));
  if (!pair) return null;
  const remote: Stat | undefined = typeof pair.remoteCandidateId === 'string' ? report.get(pair.remoteCandidateId) : undefined;
  const addr = remote?.address ?? remote?.ip; // `ip` is the pre-2021 name
  return typeof addr === 'string' ? addr : '';
}
