import { afterEach, describe, expect, it, vi } from 'vitest';
import { filterCandidate, filterSdp, isLanAddress, parseCandidate, selectedRemoteAddress } from './candidates';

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

describe('parseCandidate (RFC 8839 candidate-attribute, strict)', () => {
  it.each([
    'candidate:842163049 1 udp 1677729535 192.168.1.5 50000 typ host generation 0 ufrag abcd network-id 1 network-cost 999', // Chrome
    'candidate:0 1 UDP 2122252543 3f1c2a7e-1b2c-4d5e-8f90-a1b2c3d4e5f6.local 61123 typ host', // Firefox, mDNS
    'candidate:1 1 tcp 1518280447 10.0.0.2 9 typ host tcptype active generation 0', // Chrome TCP
    'candidate:abc+/ 2 udp 0 fe80::1 1 typ host',
    'candidate:7 1 udp 1686052607 203.0.113.7 50001 typ srflx raddr 0.0.0.0 rport 0 generation 0', // well-formed, fails the LAN policy
    'candidate:8 1 udp 41885439 198.51.100.4 3478 typ relay raddr 203.0.113.7 rport 50001',
  ])('parses %s', (c) => expect(parseCandidate(c)).not.toBeNull());

  it.each([
    ['double space', 'candidate:1 1 udp 1 10.0.0.2  9 typ host'],
    ['leading space', ' candidate:1 1 udp 1 10.0.0.2 9 typ host'],
    ['trailing space', 'candidate:1 1 udp 1 10.0.0.2 9 typ host '],
    ['tab', 'candidate:1 1 udp 1 10.0.0.2\t9 typ host'],
    ['NUL', 'candidate:1 1 udp 1 10.0.0.2 9 typ host\u0000 generation 0'],
    ['CR', 'candidate:1 1 udp 1 10.0.0.2 9 typ host\r'],
    ['fullwidth digits', 'candidate:1 1 udp 1 \uff11\uff10.0.0.2 9 typ host'],
    ['Cyrillic o in host', 'candidate:1 1 udp 1 10.0.0.2 9 typ h\u043est'],
    ['a= prefix', 'a=candidate:1 1 udp 1 10.0.0.2 9 typ host'],
    ['missing prefix', '1 1 udp 1 10.0.0.2 9 typ host'],
    ['dangling extension', 'candidate:1 1 udp 1 10.0.0.2 9 typ host generation'],
    ['unknown extension', 'candidate:1 1 udp 1 10.0.0.2 9 typ host foo bar'],
    ['duplicate extension', 'candidate:1 1 udp 1 10.0.0.2 9 typ host generation 0 generation 1'],
    ['second address smuggled', 'candidate:1 1 udp 1 10.0.0.2 9 typ host 8.8.8.8 9'],
    ['foundation too long', `candidate:${'a'.repeat(33)} 1 udp 1 10.0.0.2 9 typ host`],
    ['foundation bad char', 'candidate:a-b 1 udp 1 10.0.0.2 9 typ host'],
    ['component 3', 'candidate:1 3 udp 1 10.0.0.2 9 typ host'],
    ['component 0', 'candidate:1 0 udp 1 10.0.0.2 9 typ host'],
    ['transport sctp', 'candidate:1 1 sctp 1 10.0.0.2 9 typ host'],
    ['priority over 32 bits', 'candidate:1 1 udp 4294967296 10.0.0.2 9 typ host'],
    ['priority negative', 'candidate:1 1 udp -1 10.0.0.2 9 typ host'],
    ['port 0', 'candidate:1 1 udp 1 10.0.0.2 0 typ host'],
    ['port 65536', 'candidate:1 1 udp 1 10.0.0.2 65536 typ host'],
    ['port with sign', 'candidate:1 1 udp 1 10.0.0.2 +9 typ host'],
    ['no typ', 'candidate:1 1 udp 1 10.0.0.2 9 type host'],
    ['unknown type', 'candidate:1 1 udp 1 10.0.0.2 9 typ lan'],
    ['bad IPv4', 'candidate:1 1 udp 1 10.0.0.256 9 typ host'],
    ['IPv6 zone', 'candidate:1 1 udp 1 fe80::1%eth0 9 typ host'],
    ['mDNS look-alike', 'candidate:1 1 udp 1 evil.local.example.com 9 typ host'],
    ['bare local', 'candidate:1 1 udp 1 local 9 typ host'],
    ['tcptype on udp', 'candidate:1 1 udp 1 10.0.0.2 9 typ host tcptype active'],
    ['bad tcptype', 'candidate:1 1 tcp 1 10.0.0.2 9 typ host tcptype server'],
    ['bad generation', 'candidate:1 1 udp 1 10.0.0.2 9 typ host generation x'],
    ['short ufrag', 'candidate:1 1 udp 1 10.0.0.2 9 typ host ufrag abc'],
    ['bad raddr', 'candidate:1 1 udp 1 10.0.0.2 9 typ srflx raddr x rport 0'],
    ['bad rport', 'candidate:1 1 udp 1 10.0.0.2 9 typ srflx raddr 10.0.0.1 rport 70000'],
  ])('rejects %s', (_why, c) => expect(parseCandidate(c)).toBeNull());
});

describe('filterCandidate', () => {
  it('returns LAN host candidates rebuilt from the validated fields', () => {
    expect(filterCandidate({ candidate: cand('192.168.1.5'), sdpMid: '0', sdpMLineIndex: 0 })).toEqual({ candidate: cand('192.168.1.5'), sdpMid: '0', sdpMLineIndex: 0 });
    expect(filterCandidate({ candidate: 'candidate:1 1 UDP 0212226022 x.local 9 typ host' })).toEqual({ candidate: 'candidate:1 1 udp 212226022 x.local 9 typ host', sdpMid: null, sdpMLineIndex: null });
  });

  it.each([
    ['srflx with a LAN address', cand('192.168.1.5', 'srflx')],
    ['relay with a LAN address', cand('10.0.0.5', 'relay')],
    ['prflx', cand('10.0.0.5', 'prflx')],
    ['CGNAT / Tailscale', cand('100.64.0.1')],
    ['public IPv4', cand('81.2.69.160')],
    ['global IPv6', cand('2a00:1450::1')],
    ['loopback', cand('127.0.0.1')],
    ['mDNS look-alike', cand('evil.local.example.com')],
    ['double space', cand('192.168.1.5').replace(' typ', '  typ')],
    ['tab', cand('192.168.1.5').replace(' typ', '\ttyp')],
    ['NUL', `${cand('192.168.1.5')}\u0000`],
    ['unicode', cand('192.168.1.5').replace('udp', '\u0075dp\u200b')],
    ['extra tokens', `${cand('192.168.1.5')} 8.8.8.8`],
    ['a= prefix', `a=${cand('192.168.1.5')}`],
    ['empty', ''],
  ])('rejects %s', (_why, c) => expect(filterCandidate({ candidate: c, sdpMid: '0', sdpMLineIndex: 0 })).toBeNull());

  it('rejects a missing candidate', () => expect(filterCandidate({})).toBeNull());
});

describe('filterSdp', () => {
  const sdp = [
    'v=0', 'o=- 46117 2 IN IP4 127.0.0.1', 's=-', 't=0 0', 'a=group:BUNDLE 0',
    'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 0.0.0.0',
    `a=${cand('192.168.1.5')}`, `a=${cand('203.0.113.7', 'srflx')}`, `a=${cand('abc.local')}`, `a=${cand('2001:db8::1')}`,
    'a=end-of-candidates', 'a=ice-ufrag:abcd', 'a=fingerprint:sha-256 AA:BB', 'a=sctp-port:5000', '',
  ].join('\r\n');

  it('drops failing a=candidate lines and keeps every other byte', () => {
    expect(filterSdp(sdp)).toBe(sdp.replace(`a=${cand('203.0.113.7', 'srflx')}\r\n`, '').replace(`a=${cand('2001:db8::1')}\r\n`, ''));
  });

  it('rewrites kept candidate lines from the validated fields', () => {
    expect(filterSdp('v=0\r\na=candidate:1 1 UDP 1 10.0.0.2 9 typ host\r\n')).toBe('v=0\r\na=candidate:1 1 udp 1 10.0.0.2 9 typ host\r\n');
  });

  it('fails closed on any other line that mentions candidate', () => {
    const smuggled = [
      'a=CANDIDATE:1 1 udp 1 10.0.0.2 9 typ host', 'a=Candidate:1 1 udp 1 8.8.8.8 9 typ host',
      `a=${cand('10.0.0.2').replace(' typ', '  typ')}`, 'a=x\ra=candidate:1 1 udp 1 8.8.8.8 9 typ host',
      'a=remote-candidates:1 8.8.8.8 9', 'a=candidate:1 1 udp 1 10.0.0.2 9 typ host\t',
    ];
    const lines = ['v=0', ...smuggled, 'a=end-of-candidates', 'a=sctp-port:5000', ''];
    expect(filterSdp(lines.join('\r\n'))).toBe('v=0\r\na=end-of-candidates\r\na=sctp-port:5000\r\n');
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

  it("returns '' when the address is hidden (mDNS / prflx) and null when nothing is selected", () => {
    expect(selectedRemoteAddress(report({ id: 'T', type: 'transport', selectedCandidatePairId: 'CP' }, { id: 'CP', type: 'candidate-pair', remoteCandidateId: 'R' }, { id: 'R', type: 'remote-candidate', address: '' }))).toBe('');
    expect(selectedRemoteAddress(report({ id: 'T', type: 'transport', selectedCandidatePairId: 'CP' }, { id: 'CP', type: 'candidate-pair', remoteCandidateId: 'R' }, { id: 'R', type: 'remote-candidate' }))).toBe('');
    expect(selectedRemoteAddress(report({ id: 'T', type: 'transport' }))).toBeNull();
    expect(selectedRemoteAddress(report())).toBeNull();
  });
});
