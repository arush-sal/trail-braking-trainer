// Test-only stand-in for Google's OIDC endpoints: real RS256 keys (jose), a JWKS endpoint and a
// token endpoint that checks the client, redirect URI and PKCE verifier before minting an ID token.
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import { sha256 } from '../auth/crypto';
import type { FakeRoute } from './fakeFetch';

export const GOOGLE_ENV = {
  GOOGLE_CLIENT_ID: 'client-123.apps.googleusercontent.com',
  GOOGLE_CLIENT_SECRET: 'secret-456',
  GOOGLE_AUTH_URL: 'https://google.test/auth',
  GOOGLE_TOKEN_URL: 'https://google.test/token',
  GOOGLE_JWKS_URL: 'https://google.test/jwks',
} as const;

type Grant = { challenge: string; claims: Record<string, unknown> };

export async function fakeGoogle(redirectUri: string) {
  const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true });
  const other = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  const grants = new Map<string, Grant>();
  let tokenStatus = 200;
  let tokenFault: 'none' | 'network' | 'html' = 'none';
  let n = 0;

  const sign = (claims: Record<string, unknown>, opts: { foreignKey?: boolean; expired?: boolean } = {}) =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuedAt(opts.expired ? Math.floor(Date.now() / 1000) - 7200 : undefined)
      .setExpirationTime(opts.expired ? Math.floor(Date.now() / 1000) - 3600 : '5m')
      .sign(opts.foreignKey ? other.privateKey : privateKey);

  const routes: Record<string, FakeRoute> = {
    [GOOGLE_ENV.GOOGLE_JWKS_URL]: () => Response.json({ keys: [jwk] }),
    [GOOGLE_ENV.GOOGLE_TOKEN_URL]: async (req) => {
      if (tokenFault === 'network') throw new TypeError('fetch failed');
      if (tokenFault === 'html') return new Response('<html>oops</html>', { status: 200 });
      const form = new URLSearchParams(await req.text());
      const grant = grants.get(form.get('code') ?? '');
      grants.delete(form.get('code') ?? '');
      const verifier = form.get('code_verifier') ?? '';
      const ok =
        grant &&
        tokenStatus === 200 &&
        form.get('grant_type') === 'authorization_code' &&
        form.get('client_id') === GOOGLE_ENV.GOOGLE_CLIENT_ID &&
        form.get('client_secret') === GOOGLE_ENV.GOOGLE_CLIENT_SECRET &&
        form.get('redirect_uri') === redirectUri &&
        (await sha256(verifier)) === grant.challenge;
      if (!ok) return Response.json({ error: 'invalid_grant' }, { status: tokenStatus === 200 ? 400 : tokenStatus });
      const { _sign, ...claims } = grant.claims as Record<string, unknown> & { _sign?: { foreignKey?: boolean; expired?: boolean } };
      return Response.json({ id_token: await sign(claims, _sign), access_token: 'unused', token_type: 'Bearer' });
    },
  };

  return {
    routes,
    setTokenStatus(s: number) {
      tokenStatus = s;
    },
    setTokenFault(f: 'none' | 'network' | 'html') {
      tokenFault = f;
    },
    /**
     * Plays the user consenting at Google: reads the authorize URL our start route produced and
     * returns a code. `claims` override the defaults; `_sign` picks a foreign key or expiry.
     */
    authorize(location: string, claims: Record<string, unknown> = {}): { code: string; state: string } {
      const url = new URL(location);
      const code = `code-${++n}`;
      grants.set(code, {
        challenge: url.searchParams.get('code_challenge') ?? '',
        claims: {
          iss: 'https://accounts.google.com',
          aud: GOOGLE_ENV.GOOGLE_CLIENT_ID,
          sub: 'g-sub-1',
          email: 'racer@gmail.com',
          email_verified: true,
          nonce: url.searchParams.get('nonce'),
          ...claims,
        },
      });
      return { code, state: url.searchParams.get('state') ?? '' };
    },
  };
}
