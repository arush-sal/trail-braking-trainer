import { afterEach, describe, expect, it, vi } from 'vitest';
import { filterCandidate, filterSdp, isLanAddress, selectedRemoteAddress } from './candidates';

describe('isLanAddress', () => {
  it.each([
    '3f1c2a7e-1b2c-4d5e-8f90-a1b2c3d4e5f6.local', 'MyPhone.local',
    '10.0.0.1', '10.255.255.255', '172.16.0.1', '172.31.255.254', '192.168.1.20', '169.254.10.1',
    'fc00::1', 'fd12:3456:789a::1', 'fe80::1', 'febf::abcd', 'FE80::1%wlan0',
  ])('admits %s', (a) => expect(isLanAddress(a)).toBe(true));

  it.each([
    '8.8.8.8', '1.1.1.1', '172.15.255.255', '172.32.0.1', '192.169.0.1', '11.0.0.1', '0.0.0.0', '255.255.255.255',
    '100.64.0.1', '100.127.255.255', // CGNAT / Tailscale
    '127.0.0.1', '127.1.2.3', '::1', // loopback by default
    '2001:db8::1', '2a00:1450:4009::200e', 'fec0::1', 'fe00::1', '::ffff:192.168.1.1', '::',
    'local', '.local', 'evil.local.example.com', 'a b.local', '', '10.0.0', '10.0.0.1.2', '10.0.0.256', '010.0.0.1', '1e1.0.0.1',
    'fe80::1::2', 'fe80:::1', 'fc00:12345::1', '1:2:3:4:5:6:7:8:9',
  ])('rejects %s', (a) => expect(isLanAddress(a)).toBe(false));
});

describe('loopback allowance (e2e builds only)', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('is ignored outside the e2e build', () => {
    expect(isLanAddress('127.0.0.1', { allowLoopback: true })).toBe(false);
    expect(isLanAddress('::1', { allowLoopback: true })).toBe(false);
  });

  it('admits 127/8 and ::1 in the e2e build when asked', () => {
    vi.stubEnv('MODE', 'e2e');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(isLanAddress('127.0.0.1', { allowLoopback: true })).toBe(true);
    expect(isLanAddress('::1', { allowLoopback: true })).toBe(true);
    expect(isLanAddress('127.0.0.1')).toBe(false);
    expect(isLanAddress('8.8.8.8', { allowLoopback: true })).toBe(false);
  });
});

const cand = (addr: string, typ = 'host') => `candidate:842163049 1 udp 1677729535 ${addr} 50000 typ ${typ} generation 0 ufrag abcd network-cost 999`;

describe('filterCandidate', () => {
  it('keeps LAN candidates and drops the rest', () => {
    expect(filterCandidate({ candidate: cand('192.168.1.5'), sdpMid: '0', sdpMLineIndex: 0 })).toBe(true);
    expect(filterCandidate({ candidate: `a=${cand('x.local')}` })).toBe(true);
    expect(filterCandidate({ candidate: cand('81.2.69.160', 'srflx') })).toBe(false);
    expect(filterCandidate({ candidate: cand('100.100.1.1') })).toBe(false);
    expect(filterCandidate({ candidate: cand('2a00:1450::1') })).toBe(false);
  });

  it('drops empty, end-of-candidates and malformed input', () => {
    expect(filterCandidate({ candidate: '' })).toBe(false);
    expect(filterCandidate({})).toBe(false);
    expect(filterCandidate({ candidate: 'candidate:1 1 udp' })).toBe(false);
    expect(filterCandidate({ candidate: 'garbage 192.168.1.1' })).toBe(false);
  });
});

describe('filterSdp', () => {
  const sdp = [
    'v=0', 'o=- 46117 2 IN IP4 127.0.0.1', 's=-', 't=0 0', 'a=group:BUNDLE 0',
    'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 0.0.0.0',
    `a=${cand('192.168.1.5')}`, `a=${cand('203.0.113.7', 'srflx')}`, `a=${cand('abc.local')}`, `a=${cand('2001:db8::1')}`,
    'a=end-of-candidates', 'a=ice-ufrag:abcd', 'a=fingerprint:sha-256 AA:BB', 'a=sctp-port:5000', '',
  ].join('\r\n');

  it('drops only failing a=candidate lines and keeps every other byte', () => {
    const out = filterSdp(sdp);
    expect(out).toBe(sdp.replace(`a=${cand('203.0.113.7', 'srflx')}\r\n`, '').replace(`a=${cand('2001:db8::1')}\r\n`, ''));
  });

  it('is the identity when nothing fails, including bare-LF SDP', () => {
    const lf = 'v=0\na=candidate:1 1 udp 1 10.0.0.2 9 typ host\nm=application 9 x\n';
    expect(filterSdp(lf)).toBe(lf);
    expect(filterSdp('')).toBe('');
  });
});

/** Minimal RTCStatsReport stand-in (a Map of id -> stats). */
const report = (...stats: Record<string, unknown>[]) => new Map(stats.map((s) => [s.id as string, s])) as unknown as RTCStatsReport;

describe('selectedRemoteAddress', () => {
  it('follows transport.selectedCandidatePairId to the remote candidate (Chrome)', () => {
    const r = report(
      { id: 'T1', type: 'transport', selectedCandidatePairId: 'CP2' },
      { id: 'CP1', type: 'candidate-pair', remoteCandidateId: 'RC1' },
      { id: 'CP2', type: 'candidate-pair', remoteCandidateId: 'RC2' },
      { id: 'RC1', type: 'remote-candidate', address: '10.0.0.9' },
      { id: 'RC2', type: 'remote-candidate', address: '192.168.240.112' },
    );
    expect(selectedRemoteAddress(r)).toBe('192.168.240.112');
  });

  it('falls back to a selected/nominated succeeded pair and reads ip when address is absent', () => {
    const r = report(
      { id: 'CP1', type: 'candidate-pair', remoteCandidateId: 'RC1', nominated: true, state: 'succeeded' },
      { id: 'RC1', type: 'remote-candidate', ip: '81.2.69.160' },
    );
    expect(selectedRemoteAddress(r)).toBe('81.2.69.160');
    expect(selectedRemoteAddress(report({ id: 'CP', type: 'candidate-pair', selected: true, remoteCandidateId: 'R' }, { id: 'R', type: 'remote-candidate', address: 'fe80::1' }))).toBe('fe80::1');
  });

  it('returns null when the address is hidden (mDNS / prflx) or nothing is selected', () => {
    expect(selectedRemoteAddress(report({ id: 'T', type: 'transport', selectedCandidatePairId: 'CP' }, { id: 'CP', type: 'candidate-pair', remoteCandidateId: 'R' }, { id: 'R', type: 'remote-candidate', address: '' }))).toBeNull();
    expect(selectedRemoteAddress(report({ id: 'T', type: 'transport' }))).toBeNull();
    expect(selectedRemoteAddress(report())).toBeNull();
  });
});
