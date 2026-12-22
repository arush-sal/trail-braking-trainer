// LAN-only enforcement for the companion link (ADR 0021 "LAN enforcement"): candidate and SDP filters
// plus the selected-pair check. Admitted: *.local (mDNS), RFC 1918, 169.254/16, fc00::/7, fe80::/10.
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

/** Address field of an ICE candidate attribute ("[a=]candidate:<foundation> <component> <transport> <priority> <address> <port> typ <type> ..."). */
function candidateAddress(c: string): string | null {
  const t = c.replace(/^a=/, '').split(/\s+/);
  return t[0]?.startsWith('candidate:') && t.length >= 8 && t[6] === 'typ' ? t[4]! : null;
}

const keep = (c: string, o?: LanOptions) => {
  const a = candidateAddress(c);
  return a !== null && isLanAddress(a, o);
};

/** Whether a trickled candidate (local or remote) may be used. Empty/end-of-candidates and malformed ones are dropped. */
export const filterCandidate = (init: RTCIceCandidateInit, o?: LanOptions): boolean => typeof init.candidate === 'string' && keep(init.candidate, o);

/** The SDP without the a=candidate lines whose address fails; every other byte is kept as is. */
export const filterSdp = (sdp: string, o?: LanOptions): string =>
  sdp.replace(/^(a=candidate:[^\r\n]*)(\r?\n)?/gm, (line: string, cand: string) => (keep(cand, o) ? line : ''));

type Stat = { id: string; type: string } & Record<string, unknown>;

/**
 * Remote address of the selected candidate pair, or null when nothing is selected or the address is
 * hidden (remote mDNS and peer-reflexive candidates report ''). The link closes when this is non-null
 * and not a LAN address.
 */
export function selectedRemoteAddress(report: RTCStatsReport): string | null {
  let pairId: unknown;
  const pairs: Stat[] = [];
  report.forEach((s: Stat) => {
    if (s.type === 'transport' && s.selectedCandidatePairId) pairId = s.selectedCandidatePairId;
    if (s.type === 'candidate-pair') pairs.push(s);
  });
  const pair: Stat | undefined = typeof pairId === 'string' ? report.get(pairId) : pairs.find((p) => p.selected === true || (p.nominated === true && p.state === 'succeeded'));
  const remote: Stat | undefined = typeof pair?.remoteCandidateId === 'string' ? report.get(pair.remoteCandidateId) : undefined;
  const addr = remote?.address ?? remote?.ip; // `ip` is the pre-2021 name
  return typeof addr === 'string' && addr !== '' ? addr : null;
}
