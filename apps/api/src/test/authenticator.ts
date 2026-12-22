// Test-only software WebAuthn authenticator: P-256 key (Web Crypto), "none" attestation, a
// minimal CBOR encoder and DER signatures, so passkey routes can be tested end to end in Node.
import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/server';

const b64url = (b: Uint8Array): string => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64url = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const concat = (...parts: (Uint8Array | number[])[]): Uint8Array<ArrayBuffer> => new Uint8Array(parts.flatMap((p) => [...p]));
const u16 = (n: number) => [n >> 8, n & 255];
const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const sha256 = async (b: Uint8Array<ArrayBuffer>) => new Uint8Array(await crypto.subtle.digest('SHA-256', b));

function cborHead(major: number, n: number): number[] {
  if (n < 24) return [(major << 5) | n];
  if (n < 0x100) return [(major << 5) | 24, n];
  if (n < 0x10000) return [(major << 5) | 25, ...u16(n)];
  return [(major << 5) | 26, ...u32(n)];
}

/** CBOR (RFC 8949) for ints, byte strings, text, arrays, Maps and plain objects. */
export function cborEncode(value: unknown): Uint8Array<ArrayBuffer> {
  const out: number[] = [];
  const enc = (v: unknown): void => {
    if (typeof v === 'number') out.push(...(v >= 0 ? cborHead(0, v) : cborHead(1, -1 - v)));
    else if (v instanceof Uint8Array) out.push(...cborHead(2, v.length), ...v);
    else if (typeof v === 'string') {
      const b = new TextEncoder().encode(v);
      out.push(...cborHead(3, b.length), ...b);
    } else if (Array.isArray(v)) {
      out.push(...cborHead(4, v.length));
      v.forEach(enc);
    } else if (v instanceof Map) {
      out.push(...cborHead(5, v.size));
      for (const [k, x] of v) {
        enc(k);
        enc(x);
      }
    } else if (typeof v === 'object' && v !== null) {
      const entries = Object.entries(v);
      out.push(...cborHead(5, entries.length));
      for (const [k, x] of entries) {
        enc(k);
        enc(x);
      }
    } else throw new Error(`cbor: unsupported ${typeof v}`);
  };
  enc(value);
  return new Uint8Array(out);
}

/** Web Crypto's raw r||s ECDSA signature as ASN.1 DER, which WebAuthn requires. */
function rawToDer(sig: Uint8Array): Uint8Array<ArrayBuffer> {
  const int = (b: Uint8Array) => {
    let i = 0;
    while (i < b.length - 1 && b[i] === 0) i++;
    const v = b[i] & 0x80 ? [0, ...b.slice(i)] : [...b.slice(i)];
    return [0x02, v.length, ...v];
  };
  const body = [...int(sig.slice(0, 32)), ...int(sig.slice(32))];
  return new Uint8Array([0x30, body.length, ...body]);
}

const FLAG_UP = 0x01;
const FLAG_UV = 0x04;
const FLAG_AT = 0x40;

export async function softAuthenticator(origin: string, rpId: string) {
  const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const wrong = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const credId = crypto.getRandomValues(new Uint8Array(16));
  const jwk = await crypto.subtle.exportKey('jwk', keys.publicKey);
  const cose = cborEncode(new Map<number, unknown>([[1, 2], [3, -7], [-1, 1], [-2, fromB64url(jwk.x!)], [-3, fromB64url(jwk.y!)]]));
  const rpIdHash = await sha256(new TextEncoder().encode(rpId));
  const id = b64url(credId);
  let counter = 0;
  let userHandle: string | undefined;

  const authData = (flags: number, attested: boolean) =>
    concat(rpIdHash, [flags], u32(counter), attested ? concat(new Uint8Array(16), u16(credId.length), credId, cose) : []);
  const clientData = (type: string, challenge: string) => new TextEncoder().encode(JSON.stringify({ type, challenge, origin, crossOrigin: false }));

  return {
    credentialId: id,
    async register(options: PublicKeyCredentialCreationOptionsJSON, { uv = true } = {}): Promise<RegistrationResponseJSON> {
      userHandle = options.user.id;
      const attestationObject = cborEncode({ fmt: 'none', attStmt: {}, authData: authData(FLAG_UP | (uv ? FLAG_UV : 0) | FLAG_AT, true) });
      return {
        id,
        rawId: id,
        type: 'public-key',
        response: { clientDataJSON: b64url(clientData('webauthn.create', options.challenge)), attestationObject: b64url(attestationObject), transports: ['internal'] },
        clientExtensionResults: {},
        authenticatorAttachment: 'platform',
      };
    },
    async login(options: PublicKeyCredentialRequestOptionsJSON, { uv = true, wrongKey = false } = {}): Promise<AuthenticationResponseJSON> {
      counter++;
      const ad = authData(FLAG_UP | (uv ? FLAG_UV : 0), false);
      const cd = clientData('webauthn.get', options.challenge);
      const raw = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, (wrongKey ? wrong : keys).privateKey, concat(ad, await sha256(cd)));
      return {
        id,
        rawId: id,
        type: 'public-key',
        response: { clientDataJSON: b64url(cd), authenticatorData: b64url(ad), signature: b64url(rawToDer(new Uint8Array(raw))), userHandle },
        clientExtensionResults: {},
        authenticatorAttachment: 'platform',
      };
    },
  };
}
