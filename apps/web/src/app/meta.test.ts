// Sharing and discovery basics (R-039): social scrapers read the static index.html only, so every tag
// is static and every URL absolute; images and robots.txt are real files, not the SPA fallback.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const SITE = 'https://trail-braking-trainer.aru.sh';
const html = readFileSync(join(process.cwd(), 'index.html'), 'utf8'); // vitest runs in apps/web
const meta = (attr: 'name' | 'property', key: string) => new RegExp(`<meta ${attr}="${key}" content="([^"]+)"`).exec(html)?.[1];
const png = (f: string) => {
  const b = readFileSync(join(process.cwd(), 'public', f));
  expect(b.subarray(1, 4).toString()).toBe('PNG');
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
};

describe('index.html meta', () => {
  it('meta tags are absolute', () => {
    expect(meta('name', 'description')).toMatch(/trail brak/i);
    expect(html).toContain(`<link rel="canonical" href="${SITE}/" />`);
    expect(meta('property', 'og:title')).toBe('Trail Braking Trainer');
    expect(meta('property', 'og:description')).toBe(meta('name', 'description'));
    expect(meta('property', 'og:url')).toBe(`${SITE}/`);
    expect(meta('property', 'og:image')).toBe(`${SITE}/social-card.png`);
    expect(meta('property', 'og:image:width')).toBe('1200');
    expect(meta('property', 'og:image:height')).toBe('630');
    expect(meta('property', 'og:type')).toBe('website');
    expect(meta('name', 'twitter:card')).toBe('summary_large_image');
    expect(meta('name', 'theme-color')).toMatch(/^#[0-9A-Fa-f]{6}$/);
    expect(html).toContain('<link rel="icon" href="/favicon.svg" type="image/svg+xml" />');
    expect(html).toContain('<link rel="icon" href="/favicon-32.png" sizes="32x32" type="image/png" />');
    expect(html).toContain('<link rel="apple-touch-icon" href="/apple-touch-icon.png" />');
  });

  it('images have the declared sizes', () => {
    expect(png('social-card.png')).toEqual([1200, 630]);
    expect(png('favicon-32.png')).toEqual([32, 32]);
    expect(png('apple-touch-icon.png')).toEqual([180, 180]);
  });

  it('favicon.ico is a real icon (browsers ask for it without reading the HTML)', () => {
    const b = readFileSync(join(process.cwd(), 'public/favicon.ico'));
    expect([...b.subarray(0, 6)]).toEqual([0, 0, 1, 0, 1, 0]); // ICO header, one image
    expect(b.subarray(22, 26).toString('latin1')).toBe('\x89PNG'); // PNG payload
  });

  it('robots.txt allows the site and keeps crawlers off the API', () => {
    expect(readFileSync(join(process.cwd(), 'public/robots.txt'), 'utf8')).toBe('User-agent: *\nAllow: /\nDisallow: /api/\n');
  });
});
