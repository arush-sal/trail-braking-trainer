import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import { describe, expect, it } from 'vitest';
import { cborEncode, softAuthenticator } from './authenticator';

const ORIGIN = 'https://tbt.test';
const RP = 'tbt.test';

describe('cborEncode', () => {
  it('encodes ints, bytes, text, arrays and maps per RFC 8949', () => {
    const hex = (v: unknown) => Buffer.from(cborEncode(v)).toString('hex');
    expect(hex(10)).toBe('0a');
    expect(hex(500)).toBe('1901f4');
    expect(hex(-7)).toBe('26');
    expect(hex(new Uint8Array([1, 2]))).toBe('420102');
    expect(hex('none')).toBe('646e6f6e65');
    expect(hex([1, 2])).toBe('820102');
    expect(hex(new Map<unknown, unknown>([[1, 2], [-1, 1]]))).toBe('a201022001');
    expect(hex({ fmt: 'none' })).toBe('a163666d74646e6f6e65');
  });
});

describe('softAuthenticator', () => {
  it('produces responses SimpleWebAuthn verifies, with a rising counter and UV', async () => {
    const auth = await softAuthenticator(ORIGIN, RP);
    const regOpts = await generateRegistrationOptions({ rpName: 'x', rpID: RP, userName: 'me@x.test', userID: new TextEncoder().encode('u1') });
    const reg = await verifyRegistrationResponse({
      response: await auth.register(regOpts),
      expectedChallenge: regOpts.challenge,
      expectedOrigin: ORIGIN,
      expectedRPID: RP,
      requireUserVerification: true,
    });
    expect(reg.verified).toBe(true);
    const credential = reg.registrationInfo!.credential;
    expect(credential.id).toBe(auth.credentialId);

    const loginOpts = await generateAuthenticationOptions({ rpID: RP, userVerification: 'required' });
    const assertion = await auth.login(loginOpts);
    expect(assertion.response.userHandle).toBe(Buffer.from('u1').toString('base64url'));
    const login = await verifyAuthenticationResponse({
      response: assertion,
      expectedChallenge: loginOpts.challenge,
      expectedOrigin: ORIGIN,
      expectedRPID: RP,
      credential,
      requireUserVerification: true,
    });
    expect(login.verified).toBe(true);
    expect(login.authenticationInfo.newCounter).toBeGreaterThan(credential.counter);
  });

  it('can omit UV and sign with a wrong key (both rejected by the verifier)', async () => {
    const auth = await softAuthenticator(ORIGIN, RP);
    const regOpts = await generateRegistrationOptions({ rpName: 'x', rpID: RP, userName: 'me@x.test' });
    await expect(
      verifyRegistrationResponse({
        response: await auth.register(regOpts, { uv: false }),
        expectedChallenge: regOpts.challenge,
        expectedOrigin: ORIGIN,
        expectedRPID: RP,
        requireUserVerification: true,
      }),
    ).rejects.toThrow();
    const ok = await verifyRegistrationResponse({
      response: await auth.register(regOpts),
      expectedChallenge: regOpts.challenge,
      expectedOrigin: ORIGIN,
      expectedRPID: RP,
    });
    const loginOpts = await generateAuthenticationOptions({ rpID: RP });
    const login = verifyAuthenticationResponse({
      response: await auth.login(loginOpts, { wrongKey: true }),
      expectedChallenge: loginOpts.challenge,
      expectedOrigin: ORIGIN,
      expectedRPID: RP,
      credential: ok.registrationInfo!.credential,
    });
    await expect(login.then((r) => r.verified)).resolves.toBe(false);
  });
});
