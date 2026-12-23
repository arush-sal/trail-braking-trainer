import { describe, expect, it } from 'vitest';
import { apkUrl } from './apk';

describe('the app download (R-050)', () => {
  const V = 'https://github.com/arush-sal/trail-braking-trainer/releases';
  it.each([
    ['0.3.0', `${V}/download/v0.3.0/trail-braking-trainer_0.3.0_android.apk`],
    ['v0.3.0', `${V}/download/v0.3.0/trail-braking-trainer_0.3.0_android.apk`],
    ['v0.3.0-4-gabc1234', V],
    ['dev', V],
  ])('version %s', (version, url) => expect(apkUrl(version)).toBe(url));
});
