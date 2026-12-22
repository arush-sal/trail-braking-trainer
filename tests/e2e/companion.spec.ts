import { isDeepStrictEqual } from 'node:util';
import { expect, test, type Page } from '@playwright/test';

// The companion link (ADR 0021, R-045) over real WebRTC: two separate browser contexts, real ICE, DTLS
// and SCTP on this machine (the e2e build alone accepts loopback candidates). The signaling relay is
// replaced by a direct hand-over; apps/relay/test covers the relay. Not a phone and not a real network:
// see docs/validation-log.md for those.
type Link = { state: string; send(m: unknown): boolean; onMessage(cb: (m: { type: string }) => void): void };
type Win = { __tbtTest: { createLink(o: unknown): Link }; signalOut(m: unknown): void; signalIn(m: unknown): void; link: Link; got: { type: string }[]; pc: RTCPeerConnection };

async function side(page: Page, role: 'browser' | 'phone', other: () => Page) {
  await page.goto('/');
  await page.exposeFunction('signalOut', (m: unknown) => other().evaluate((x) => (window as unknown as Win).signalIn(x), m));
  await page.evaluate((r) => {
    const w = window as unknown as Win;
    w.got = [];
    w.link = w.__tbtTest.createLink({
      role: r, appVersion: 'e2e', lan: { allowLoopback: true },
      rtc: () => (w.pc = new RTCPeerConnection({ iceServers: [] })),
      signal: { send: (m: unknown) => w.signalOut(m), onMessage: (cb: (m: unknown) => void) => ((w.signalIn = cb), () => undefined) },
    });
    w.link.onMessage((m) => w.got.push(m));
  }, role);
}
const state = (p: Page) => () => p.evaluate(() => (window as unknown as Win).link.state);

test('the companion link connects over real WebRTC, carries a large result, and reconnects', async ({ browser, browserName }) => {
  test.skip(browserName !== 'chromium', 'both ends ship in Chromium (desktop Chrome, Android WebView)');
  const [pc, phone] = await Promise.all([browser.newContext(), browser.newContext()].map(async (c) => (await c).newPage()));
  await side(pc!, 'browser', () => phone!); // the browser listens before the phone offers
  await side(phone!, 'phone', () => pc!);
  await expect.poll(state(phone!)).toBe('open');
  await expect.poll(state(pc!)).toBe('open');

  expect(await phone!.evaluate(() => (window as unknown as Win).link.send({ type: 'command', id: 'c1', cmd: 'start' }))).toBe(true);
  await expect.poll(() => pc!.evaluate(() => (window as unknown as Win).got)).toEqual([{ type: 'command', id: 'c1', cmd: 'start' }]);

  // A full-size round: far over one 16 KB frame, and over Chrome's 256 KB single-message limit.
  const sent = await pc!.evaluate(() => {
    const n = 1000, x = Array.from({ length: n }, (_, i) => i / 997);
    const trace = { t: x.map((v) => v * 10_000), actual: x.map((v) => v % 1), filtered: x.map((v) => v % 1), desired: x.map((v) => v % 1), valid: x.map(() => true) };
    const shape = { u: x.map((_, i) => i / (n - 1)), actual: x.map((v) => v % 1), desired: x.map((v) => v % 1) };
    const m = { type: 'roundTraces', id: 's1', index: 0, display: { brake: trace, steering: trace, throttle: trace }, shape: { brake: shape, steering: shape, throttle: shape } };
    const text = JSON.stringify(m);
    return { ok: (window as unknown as Win).link.send(m), length: text.length, text };
  });
  expect(sent.ok).toBe(true);
  expect(sent.length).toBeGreaterThan(262_144);
  await expect.poll(() => phone!.evaluate(() => (window as unknown as Win).got.length)).toBe(1);
  // Same content, compared as a yes/no: a diff of a message this size would flood the report.
  expect(isDeepStrictEqual(await phone!.evaluate(() => (window as unknown as Win).got[0]), JSON.parse(sent.text))).toBe(true);

  // The connection dies under both ends: the phone offers again by itself.
  await pc!.evaluate(() => (window as unknown as Win).pc.close());
  await phone!.evaluate(() => (window as unknown as Win).pc.close());
  await expect.poll(async () => {
    if (!(await phone!.evaluate(() => (window as unknown as Win).link.send({ type: 'command', id: 'c3', cmd: 'resume' })))) return 'not yet';
    return pc!.evaluate(() => (window as unknown as Win).got.some((m) => (m as { id?: string }).id === 'c3'));
  }, { timeout: 45_000 }).toBe(true);
});
