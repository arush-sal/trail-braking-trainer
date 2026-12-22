// Secrets for sessions, email links, pairing codes and device tokens (ADR 0024): 32 random
// bytes, base64url without padding. Only their SHA-256 is ever stored.

export function base64url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64url(s: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
}

/** 32 random bytes as 43 base64url characters. */
export function randomSecret(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(32)));
}

/** Four uniform random digits: 14 random bits, redrawn past 9999 so no value is favoured. */
export function randomPin(): string {
  for (;;) {
    const n = crypto.getRandomValues(new Uint16Array(1))[0] & 0x3fff;
    if (n < 10000) return String(n).padStart(4, '0');
  }
}

/** SHA-256 of the UTF-8 string, base64url. */
export async function sha256(s: string): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))));
}

/** Constant-time string comparison (length is not secret). */
export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
