// Renders the sharing images (R-039) from card.html / icon.html with Playwright's Chromium:
//   node tools/social-card/render.mjs
// -> apps/web/public/social-card.png (1200x630), favicon-32.png, apple-touch-icon.png (180x180), and
//    favicon.ico (the 32 px PNG in an ICO container, for browsers that request /favicon.ico directly).
import { chromium } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = new URL('./', import.meta.url);
const pub = (f) => fileURLToPath(new URL(`../../apps/web/public/${f}`, import.meta.url));
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
  await page.goto(new URL('card.html', here).href);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: pub('social-card.png') });
  for (const [size, name] of [[32, 'favicon-32.png'], [180, 'apple-touch-icon.png']]) {
    await page.setViewportSize({ width: size, height: size });
    await page.goto(new URL(`icon.html?size=${size}`, here).href);
    await page.locator('#i').evaluate((img) => img.decode());
    await page.screenshot({ path: pub(name) });
  }
} finally {
  await browser.close();
}
const png = readFileSync(pub('favicon-32.png'));
const ico = Buffer.alloc(22);
ico.writeUInt16LE(1, 2); // type: icon
ico.writeUInt16LE(1, 4); // one image
ico.writeUInt8(32, 6); ico.writeUInt8(32, 7); // 32 x 32
ico.writeUInt16LE(1, 10); ico.writeUInt16LE(32, 12); // planes, bits per pixel
ico.writeUInt32LE(png.length, 14); ico.writeUInt32LE(22, 18); // payload size, offset
writeFileSync(pub('favicon.ico'), Buffer.concat([ico, png]));
