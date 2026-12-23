import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Link, LinkOptions, LinkState } from '@web/companion/link';
import { DETECT_MS } from '@web/companion/protocol';
import type { BrowserMessage, PhoneMessage, RoundSummary, SetupMsg, SnapshotMsg } from '@web/companion/protocol';
import type { Grant } from './native/localNetwork';
import { SITE_ORIGIN } from './pairing';
import { ANSWER_MS, LIVE_STALE_MS, OFFLINE_GRACE_MS, SLEEP_MS, createSession, type Scan, type SessionDeps } from './session';
import { FakeWS } from './test/fakeWebSocket';

const CODE = 'c'.repeat(43);
const QR = `${SITE_ORIGIN}/pair#c=${CODE}`;
const TOKEN = 't'.repeat(43);
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

class FakeLink {
  static all: FakeLink[] = [];
  static last = () => FakeLink.all.at(-1)!;
  state: LinkState = 'connecting';
  incompatible: number | null = null;
  lanVerified = false;
  sent: PhoneMessage[] = [];
  answers = true; // the PC replies to every command and op
  reply: { ok: boolean; reason?: string } = { ok: true };
  private msg = new Set<(m: BrowserMessage) => void>();
  private st = new Set<(s: LinkState) => void>();
  constructor(readonly o: LinkOptions<'phone'>) {
    FakeLink.all.push(this);
  }
  send(m: PhoneMessage) {
    if (this.state !== 'open') return false;
    this.sent.push(m);
    if (this.answers && 'id' in m) queueMicrotask(() => this.push({ type: 'result', id: m.id, ...this.reply }));
    return true;
  }
  onMessage(cb: (m: BrowserMessage) => void) {
    this.msg.add(cb);
    return () => void this.msg.delete(cb);
  }
  onState(cb: (s: LinkState) => void) {
    this.st.add(cb);
    return () => void this.st.delete(cb);
  }
  close() {
    this.set('closed');
  }
  set(s: LinkState) {
    if (s === this.state) return;
    this.state = s;
    this.st.forEach((f) => f(s));
  }
  push(m: BrowserMessage) {
    this.msg.forEach((f) => f(m));
  }
  /** The PC answered: open, then ready and snapshot, as the browser host sends them. */
  open(over: Partial<SnapshotMsg> = {}) {
    this.set('open');
    this.push({ type: 'ready', audio: 'on', visible: true, view: 'train' });
    this.push(snapshot(over));
  }
}
const snapshot = (over: Partial<SnapshotMsg> = {}): SnapshotMsg => ({ type: 'snapshot', state: 'IDLE', round: 0, rounds: 0, roundsDone: 0, label: 'Brake hold', allowed: { start: true }, ...over });

function setup(over: { token?: string | null; grant?: Grant; scan?: Scan; http?: SessionDeps['http'] } = {}) {
  const saved = { token: over.token === undefined ? TOKEN : over.token, name: null as string | null };
  let status = 200;
  let state = 'active';
  const http = vi.fn<SessionDeps['http']>(over.http ?? (async (o) => (o.url.endsWith('/claim') ? { status: 200, data: { confirm: '0427' } } : { status, data: { state } })));
  const lan = { check: vi.fn(async () => ({ state: over.grant ?? ('granted' as Grant) })), request: vi.fn(async () => ({ state: over.grant ?? ('granted' as Grant) })), openSettings: vi.fn(async () => undefined), address: vi.fn(async () => ({ address: '192.168.1.20' })) };
  const store = {
    token: vi.fn(async () => saved.token),
    setToken: vi.fn(async (t: string) => void (saved.token = t)),
    clearToken: vi.fn(async () => void (saved.token = null)),
    name: vi.fn(async () => saved.name),
    setName: vi.fn(async (n: string) => void (saved.name = n)),
  };
  const deps = {
    http, storage: store, scan: vi.fn(async (): Promise<Scan> => (over.scan === undefined ? { text: QR } : over.scan)), localNetwork: lan, keepAwake: vi.fn(), reload: vi.fn(),
    WebSocket: FakeWS, createLink: (o: LinkOptions<'phone'>) => new FakeLink(o) as unknown as Link<'phone'>, appVersion: '1.2.3', defaultName: 'Pixel 7',
  } satisfies SessionDeps;
  const s = createSession(deps);
  return { s, saved, deps, store, lan, http, server: (st: number, v = state) => ((status = st), (state = v)) };
}
async function connected(over: Partial<SnapshotMsg> = {}, opts: Parameters<typeof setup>[0] = {}) {
  const t = setup(opts);
  await t.s.start();
  FakeWS.last().accept();
  FakeLink.last().open(over);
  expect(t.s.state.view).toBe('connected');
  return t;
}

beforeEach(() => {
  FakeWS.all = [];
  FakeLink.all = [];
  vi.useFakeTimers();
  vi.spyOn(crypto.subtle, 'digest').mockResolvedValue(new ArrayBuffer(32));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('pairing', () => {
  it('scan, confirm number, allowed: the token is saved and the phone connects', async () => {
    const t = setup({ token: null });
    await t.s.start();
    expect(t.s.state).toEqual({ view: 'unpaired' });
    t.server(200, 'pending');
    const seen: unknown[] = [];
    t.s.subscribe(() => seen.push(t.s.state));
    t.s.scan();
    await tick();
    expect(seen).toContainEqual({ view: 'pairing', step: 'scan' });
    expect(seen).toContainEqual({ view: 'pairing', step: 'claim' });
    expect(t.s.state).toEqual({ view: 'pairing', step: 'waiting', confirm: '0427', offline: false });
    expect(t.http.mock.calls[0]![0].data).toMatchObject({ code: CODE, deviceName: 'Pixel 7' });
    expect(t.saved.token).toBeNull(); // nothing is stored before Allow
    t.server(200, 'active');
    await tick(1000);
    expect(t.saved.token).toMatch(/^[\w-]{43}$/);
    expect(t.s.state).toEqual({ view: 'connecting', why: 'searching' });
    expect(FakeWS.last().protocols[1]).toBe(`bearer.${t.saved.token}`);
  });

  it.each<[string, Scan, unknown]>([
    ['a cancelled scan', null, { view: 'unpaired' }],
    ['a foreign code', { text: 'https://example.com' }, { view: 'unpaired', problem: 'foreign' }],
    ['no camera permission', { problem: 'camera' }, { view: 'unpaired', problem: 'camera' }],
    ['a scanner error', { problem: 'scanner' }, { view: 'unpaired', problem: 'scanner' }],
  ])('%s sends nothing', async (_n, scan, want) => {
    const t = setup({ token: null, scan });
    await t.s.start();
    t.s.scan();
    await tick();
    expect(t.s.state).toEqual(want);
    expect(t.http).not.toHaveBeenCalled();
  });

  it('shows why pairing ended', async () => {
    const t = setup({ token: null });
    await t.s.start();
    t.server(200, 'denied');
    t.s.scan();
    await tick(1000);
    expect(t.s.state).toEqual({ view: 'unpaired', problem: 'denied' });
    expect(t.store.setToken).not.toHaveBeenCalled();
  });

  it('without a network, Retry continues with the same code and token', async () => {
    const lost: SessionDeps['http'] = async () => Promise.reject(new Error('offline'));
    const t = setup({ token: null, http: lost });
    await t.s.start();
    t.s.scan();
    await tick(10_000);
    expect(t.s.state).toEqual({ view: 'unpaired', problem: 'network' });
    const first = t.http.mock.calls[0]![0].data;
    t.http.mockClear();
    t.s.retry();
    await tick();
    expect(t.http.mock.calls[0]![0].data).toEqual(first);
    expect(t.deps.scan).toHaveBeenCalledTimes(1);
  });

  it('Cancel while waiting goes back at once and ends the pending phone on the server, best effort', async () => {
    const t = setup({ token: null });
    await t.s.start();
    expect(t.s.cancel()).toBe(false); // nothing to cancel
    t.server(200, 'pending');
    t.s.scan();
    await tick(1500);
    const auth = t.http.mock.calls.at(-1)![0].headers!.Authorization;
    expect(t.s.cancel()).toBe(true);
    expect(t.s.state).toEqual({ view: 'unpaired' });
    await tick();
    expect(t.http.mock.calls.at(-1)![0]).toMatchObject({ url: `${SITE_ORIGIN}/api/pair/unpair`, headers: { Authorization: auth } });
    t.server(200, 'active');
    const calls = t.http.mock.calls.length;
    await tick(5000);
    expect(t.http).toHaveBeenCalledTimes(calls);
    expect(t.s.state).toEqual({ view: 'unpaired' });
    expect(t.saved.token).toBeNull();
  });
  it('Cancel during the claim ends the phone after the claim answered, so a late claim is not left behind', async () => {
    let land!: () => void;
    const t = setup({ token: null });
    t.http.mockImplementationOnce(() => new Promise((r) => (land = () => r({ status: 200, data: { confirm: '0427' } }))));
    await t.s.start();
    t.s.scan();
    await tick();
    expect(t.s.state).toEqual({ view: 'pairing', step: 'claim' });
    expect(t.s.cancel()).toBe(true);
    expect(t.s.state).toEqual({ view: 'unpaired' });
    await tick();
    expect(t.http).toHaveBeenCalledTimes(1);
    land();
    await tick();
    expect(t.http.mock.calls.map(([o]) => o.url.replace(SITE_ORIGIN, ''))).toEqual(['/api/pair/claim', '/api/pair/unpair']);
    expect(t.s.state).toEqual({ view: 'unpaired' });
  });
  it('the scanner is left with its own Cancel', async () => {
    const t = setup({ token: null });
    t.deps.scan.mockReturnValue(new Promise(() => undefined));
    await t.s.start();
    t.s.scan();
    expect(t.s.cancel()).toBe(false);
    expect(t.s.state).toEqual({ view: 'pairing', step: 'scan' });
  });

  it.each([['saved', true], ['not saved', false]])('Unpair while the token is still being saved (%s) ends the phone and never connects', async (_n, saves) => {
    const t = setup({ token: null });
    let finish!: () => void;
    t.store.setToken.mockImplementation(() => new Promise<undefined>((ok, no) => (finish = () => (saves ? ok(undefined) : no(new Error('keystore'))))));
    await t.s.start();
    t.s.scan();
    await tick(1000);
    expect(t.s.state).toEqual({ view: 'connecting', why: 'searching' });
    expect(await t.s.unpair()).toBe(true);
    expect(t.http.mock.calls.filter(([o]) => o.url.endsWith('/unpair'))).toHaveLength(1);
    expect(t.store.clearToken).toHaveBeenCalledTimes(1);
    finish();
    await tick(1000);
    expect(t.s.state).toEqual({ view: 'unpaired', problem: 'removed' });
    expect(FakeWS.all).toHaveLength(0);
  });

  it('says so when the token cannot be stored', async () => {
    const t = setup({ token: null });
    t.store.setToken.mockRejectedValue(new Error('keystore'));
    await t.s.start();
    t.s.scan();
    await tick(1000);
    expect(t.s.state).toEqual({ view: 'unpaired', problem: 'storage' });
    expect(t.http.mock.calls.at(-1)![0].url).toBe(`${SITE_ORIGIN}/api/pair/unpair`); // the PC just allowed a token nobody has
    expect(FakeWS.all).toHaveLength(0);
  });

  it('the device name is trimmed, kept, and sent at the next pairing', async () => {
    const t = setup({ token: null });
    await t.s.start();
    expect(t.s.name).toBe('Pixel 7');
    expect(await t.s.rename('\n')).toBe(false);
    const changed = vi.fn();
    t.s.subscribe(changed);
    expect(await t.s.rename('  Rig phone ')).toBe(true);
    expect(changed).toHaveBeenCalled();
    expect(t.saved.name).toBe('Rig phone');
    t.s.scan();
    await tick();
    expect(t.http.mock.calls[0]![0].data).toMatchObject({ deviceName: 'Rig phone' });
  });
});

describe('starting with a store that fails', () => {
  it('an unreadable token is not reported as unpaired; Retry reads it again', async () => {
    const t = setup();
    t.store.token.mockRejectedValueOnce(new Error('keystore'));
    await t.s.start();
    expect(t.s.state).toEqual({ view: 'unpaired', problem: 'unreadable' });
    expect(FakeWS.all).toHaveLength(0);
    t.s.retry();
    await tick();
    expect(t.s.state).toEqual({ view: 'connecting', why: 'searching' });
    expect(FakeWS.last().protocols[1]).toBe(`bearer.${TOKEN}`);
  });
  it('an unreadable name is no reason to stop', async () => {
    const t = setup();
    t.store.name.mockRejectedValue(new Error('keystore'));
    await t.s.start();
    expect(t.s.name).toBe('Pixel 7');
    expect(t.s.state.view).toBe('connecting');
  });
});

describe('local network permission', () => {
  it('is explained first, asked on a tap, and nothing connects before', async () => {
    const t = setup({ grant: 'prompt' });
    await t.s.start();
    expect(t.lan.request).not.toHaveBeenCalled(); // Android's own wording is alarming: say why first
    expect(t.s.state).toEqual({ view: 'permission', denied: false });
    expect(FakeWS.all).toHaveLength(0);
    t.lan.request.mockResolvedValue({ state: 'granted' });
    t.s.retry();
    await tick();
    expect(t.s.state).toEqual({ view: 'connecting', why: 'searching' });
  });
  it('a granted permission is not asked again', async () => {
    const t = setup();
    await t.s.start();
    expect(t.lan.check).toHaveBeenCalled();
    expect(t.lan.request).not.toHaveBeenCalled();
    expect(t.s.state).toEqual({ view: 'connecting', why: 'searching' });
  });
  it('refused: says so, can ask again, opens Android settings, and continues by itself once allowed there', async () => {
    const t = setup({ grant: 'prompt' });
    await t.s.start();
    t.lan.request.mockResolvedValue({ state: 'denied' });
    t.s.retry();
    await tick();
    expect(t.s.state).toEqual({ view: 'permission', denied: true });
    t.s.openSettings();
    expect(t.lan.openSettings).toHaveBeenCalled();
    t.lan.check.mockResolvedValue({ state: 'granted' });
    t.s.setActive(false);
    t.s.setActive(true);
    await tick();
    expect(t.lan.request).toHaveBeenCalledTimes(1);
    expect(t.s.state).toEqual({ view: 'connecting', why: 'searching' });
  });
  it('tries anyway when the permission cannot be read', async () => {
    const t = setup();
    t.lan.check.mockRejectedValue(new Error('not implemented'));
    await t.s.start();
    expect(t.s.state).toEqual({ view: 'connecting', why: 'searching' });
  });
});

describe('connecting', () => {
  it('starts the link once the PC is online, and is connected after ready and snapshot', async () => {
    const t = setup();
    await t.s.start();
    expect(FakeLink.all).toHaveLength(0);
    FakeWS.last().accept();
    const l = FakeLink.last();
    expect(l.o).toMatchObject({ role: 'phone', appVersion: '1.2.3' });
    expect(l.o.signal.up!()).toBe(true);
    l.set('open');
    expect(t.s.state).toEqual({ view: 'connecting', why: 'searching' });
    l.push({ type: 'ready', audio: 'locked', visible: true, view: 'main' });
    l.push(snapshot());
    expect(t.s.state).toEqual({ view: 'connected', ready: { type: 'ready', audio: 'locked', visible: true, view: 'main' }, snapshot: snapshot(), round: null, results: null, setup: null, history: null, past: null });
  });

  it('says the PC is offline only after a moment, and connects when it appears', async () => {
    const t = setup();
    await t.s.start();
    FakeWS.last().accept('offline');
    expect(t.s.state).toEqual({ view: 'connecting', why: 'searching' }); // a page reload is a short gap
    await tick(OFFLINE_GRACE_MS);
    expect(t.s.state).toEqual({ view: 'connecting', why: 'pc-offline' });
    expect(FakeLink.all).toHaveLength(0);
    FakeWS.last().push({ type: 'browser', state: 'online' });
    expect(FakeLink.all).toHaveLength(1);
    expect(t.s.state).toEqual({ view: 'connecting', why: 'searching' });
  });

  it('unreachable: keeps trying, and Retry starts over with a new page', async () => {
    const t = setup();
    await t.s.start();
    FakeWS.last().accept();
    FakeLink.last().set('failed');
    expect(t.s.state).toEqual({ view: 'connecting', why: 'unreachable' });
    expect(FakeLink.last().state).toBe('failed'); // the link itself retries
    expect(t.deps.reload).not.toHaveBeenCalled();
    t.s.retry();
    expect(t.deps.reload).toHaveBeenCalledTimes(1);
  });

  // Seen on the owner's phone and on an Android 17 emulator: the WebView goes on offering the address from before.
  describe('the phone comes back with another address', () => {
    /** Wi-Fi drops and returns: the site connection ends, then a new one finds the PC still there. */
    async function wifiBack(t: Awaited<ReturnType<typeof connected>>, address: string) {
      t.lan.address.mockResolvedValue({ address });
      FakeLink.last().set('failed');
      FakeWS.last().drop();
      await tick(1000);
      FakeWS.last().accept();
      await tick();
    }

    it('starts a new page, which reads the new one', async () => {
      const t = await connected();
      await tick();
      expect(t.deps.reload).not.toHaveBeenCalled();
      await wifiBack(t, '192.168.1.35');
      expect(t.deps.reload).toHaveBeenCalled();
    });

    it('also after a screen lock, and only once the app is back in front', async () => {
      const t = await connected();
      await tick();
      t.s.setActive(false);
      await wifiBack(t, '192.168.1.35');
      expect(t.deps.reload).not.toHaveBeenCalled();
      t.s.setActive(true);
      await tick();
      expect(t.deps.reload).toHaveBeenCalled();
    });

    it('also when it was not on Wi-Fi at first', async () => {
      const t = setup();
      t.lan.address.mockResolvedValue({ address: '' });
      await t.s.start();
      FakeWS.last().accept();
      await tick();
      expect(t.deps.reload).not.toHaveBeenCalled();
      await wifiBack(t, '192.168.1.35');
      expect(t.deps.reload).toHaveBeenCalled();
    });

    it('also when only the link broke and the site connection held, as over mobile data', async () => {
      const t = await connected();
      await tick();
      t.lan.address.mockResolvedValue({ address: '192.168.1.35' });
      FakeLink.last().set('connecting'); // lost; the link tries again by itself
      await tick();
      expect(t.deps.reload).not.toHaveBeenCalled();
      FakeLink.last().set('failed');
      await tick();
      expect(t.deps.reload).toHaveBeenCalled();
    });

    it('also when it changed before the first link, while the PC was away', async () => {
      const t = setup();
      await t.s.start();
      FakeWS.last().accept('offline');
      await tick();
      t.lan.address.mockResolvedValue({ address: '192.168.1.35' });
      FakeWS.last().push({ type: 'browser', state: 'online' });
      await tick();
      expect(t.deps.reload).toHaveBeenCalled();
    });

    it('never in the middle of an unpair: the token must be gone first', async () => {
      const t = await connected();
      await tick();
      let reply!: (a: { address: string }) => void;
      t.lan.address.mockReturnValue(new Promise((r) => (reply = r)));
      FakeLink.last().set('failed');
      void t.s.unpair();
      reply({ address: '192.168.1.35' });
      await tick();
      expect(t.deps.reload).not.toHaveBeenCalled();
    });

    it.each([['the same address', '192.168.1.20'], ['no address', '']])('keeps the page with %s', async (_, address) => {
      const t = await connected();
      await tick();
      await wifiBack(t, address);
      expect(FakeLink.all.length).toBeGreaterThan(1); // it did start over
      expect(t.deps.reload).not.toHaveBeenCalled();
    });

    it('keeps the page when the address cannot be read', async () => {
      const t = await connected();
      await tick();
      t.lan.address.mockRejectedValue(new Error('not implemented'));
      FakeWS.last().drop();
      await tick(1000);
      FakeWS.last().accept();
      await tick();
      expect(t.deps.reload).not.toHaveBeenCalled();
    });
  });

  it('says when the site is out of reach', async () => {
    const t = setup({ http: async () => Promise.reject(new Error('offline')) });
    await t.s.start();
    FakeWS.last().drop();
    await tick();
    expect(t.s.state).toEqual({ view: 'connecting', why: 'offline' });
    const n = FakeWS.all.length;
    t.s.retry();
    expect(FakeWS.all).toHaveLength(n + 1);
  });

  it('gives each link its own epochs, so late signals of a replaced link are ignored', async () => {
    const t = setup();
    vi.spyOn(Math, 'random').mockReturnValueOnce(0.1).mockReturnValueOnce(0.2);
    await t.s.start();
    const ws = FakeWS.last();
    ws.accept();
    const a = FakeLink.last();
    a.o.signal.send({ kind: 'offer', epoch: 1, sdp: 'a' });
    t.s.retry();
    const b = FakeLink.last();
    const got = vi.fn();
    b.o.signal.onMessage(got);
    b.o.signal.send({ kind: 'offer', epoch: 1, sdp: 'b' });
    const [ea, eb] = ws.sent.map((m) => m.epoch as number);
    expect(ea).not.toBe(eb);
    expect(Math.max(ea!, eb!)).toBeLessThan(1e9);
    ws.push({ type: 'signal', epoch: ea, sdp: { type: 'answer', sdp: 'late' } });
    ws.push({ type: 'signal', epoch: eb, sdp: { type: 'answer', sdp: 'x' } });
    expect(got.mock.calls.map(([m]) => m.epoch === 1)).toEqual([false, true]);
  });
});

describe('connected', () => {
  it('an open LAN link survives a relay outage and the PC leaving the relay', async () => {
    const t = await connected();
    FakeWS.last().push({ type: 'browser', state: 'offline' });
    await tick(OFFLINE_GRACE_MS);
    expect(t.s.state.view).toBe('connected');
    FakeWS.last().drop();
    await tick(120_000);
    expect(t.s.state.view).toBe('connected');
    FakeWS.last().accept();
    expect(FakeLink.all).toHaveLength(1);
    expect(t.s.state.view).toBe('connected');
  });

  it('checks an open link when the PC comes back: a reloaded page knows nothing of the old one', async () => {
    const t = await connected();
    FakeLink.last().answers = false;
    FakeWS.last().push({ type: 'browser', state: 'offline' });
    FakeWS.last().push({ type: 'browser', state: 'online' });
    await tick(ANSWER_MS);
    expect(FakeLink.all).toHaveLength(2);
    expect(t.s.state).toEqual({ view: 'connecting', why: 'searching' });
  });

  it('a lost link shows connecting again, without stale state', async () => {
    const t = await connected();
    FakeLink.last().set('connecting');
    expect(t.s.state).toEqual({ view: 'connecting', why: 'searching' });
    FakeLink.last().set('open');
    expect(t.s.state.view).toBe('connecting'); // until the PC says how things are now
  });

  it('commands carry an id and resolve on the result', async () => {
    const t = await connected();
    const a = t.s.command('start');
    const b = t.s.command('pause');
    expect(await a).toBeNull();
    expect(await b).toBeNull();
    const [x, y] = FakeLink.last().sent as { id: string; cmd: string }[];
    expect([x!.cmd, y!.cmd]).toEqual(['start', 'pause']);
    expect(x!.id).not.toBe(y!.id);
  });

  it.each([
    ['hidden', 'Bring the trainer tab to the front on your PC.'],
    ['audio-locked', 'Click Enable sound on your PC.'],
    ['not-allowed', 'Not available right now.'],
    ['unsupported', 'Update the trainer site.'],
    ['sink-error', "That didn't work on your PC."],
    ['something-new', "That didn't work on your PC."],
    [undefined, "That didn't work on your PC."],
    ['duplicate', null], // the same command was just taken
  ])('refused as %s', async (reason, text) => {
    const t = await connected();
    FakeLink.last().reply = { ok: false, reason };
    expect(await t.s.command('start')).toBe(text);
  });

  it('no answer within 3 s, or no link', async () => {
    const t = await connected();
    FakeLink.last().answers = false;
    let r: unknown;
    void t.s.command('start').then((x) => (r = x));
    await tick(ANSWER_MS - 1);
    expect(r).toBeUndefined();
    FakeLink.last().answers = true;
    await tick(1);
    expect(r).toBe('No answer from your PC.');
    await tick(ANSWER_MS);
    expect(FakeLink.all).toHaveLength(1); // it answered the check that follows a silence
    FakeLink.last().answers = false;
    const lost = t.s.command('start');
    FakeLink.last().set('connecting');
    expect(await lost).toBe('No answer from your PC.');
    expect(await t.s.command('start')).toBe('No answer from your PC.');
  });

  it('reconnects when the PC stays silent after a command', async () => {
    const t = await connected();
    FakeLink.last().answers = false;
    void t.s.command('pause');
    await tick(2 * ANSWER_MS);
    expect(FakeLink.all).toHaveLength(2);
  });

  it('keeps the screen awake only during a session with the app in front', async () => {
    const t = await connected();
    const awake = t.deps.keepAwake;
    expect(awake).not.toHaveBeenCalled();
    const say = (state: SnapshotMsg['state']) => FakeLink.last().push(snapshot({ state }));
    say('PREPARE');
    say('ACTIVE');
    say('PAUSED');
    expect(awake.mock.calls).toEqual([[true]]);
    t.s.setActive(false);
    expect(awake).toHaveBeenLastCalledWith(false);
    t.s.setActive(true);
    expect(awake).toHaveBeenLastCalledWith(true);
    say('COMPLETE');
    expect(awake).toHaveBeenLastCalledWith(false);
    say('ACTIVE');
    FakeLink.last().set('connecting');
    expect(awake).toHaveBeenLastCalledWith(false);
  });
});

describe('second screen (R-048)', () => {
  const live = { type: 'live', b: 0.4, s: null, t: 0, target: { b: 0.5 } } as const;
  const summary = (round: number) => ({ round, attempt: 1, outcome: 'completedTimed', selfPaced: false, durationMs: 5000, phases: [], accuracy: [], smoothness: [], timing: [] }) as const;
  const all = (id: string, rounds = 2) => ({ type: 'sessionResults', id, results: { apiVersion: 1, mode: 'guided', rounds: Array.from({ length: rounds }, (_, i) => summary(i + 1)), consistency: [], recommendations: [] } }) as unknown as BrowserMessage;
  const traces = (id: string, index: number) => ({ type: 'roundTraces', id, index, display: { brake: { t: [0], actual: [0.5], valid: [true] } } }) as BrowserMessage;
  const view = (s: ReturnType<typeof setup>['s']) => s.state as Extract<typeof s.state, { view: 'connected' }>;

  it('live values reach their own subscribers, without redrawing the screens', async () => {
    const { s } = await connected({ state: 'ACTIVE' });
    const drawn = vi.fn(), bars = vi.fn();
    s.subscribe(drawn);
    s.live.subscribe(bars);
    FakeLink.last().push(live);
    expect(s.live.get()).toEqual(live);
    expect([bars.mock.calls.length, drawn.mock.calls.length]).toEqual([1, 0]);
  });
  it('old values never stay on screen: they go when the PC stops sending, the stage ends or the link drops', async () => {
    const { s } = await connected({ state: 'ACTIVE' });
    const l = FakeLink.last();
    l.push(live);
    await tick(LIVE_STALE_MS);
    expect(s.live.get()).toBeNull();
    l.push(live);
    l.push(snapshot({ state: 'PAUSED' }));
    expect(s.live.get()).toBeNull();
    l.push(snapshot({ state: 'ACTIVE' }));
    l.push(live);
    l.set('failed');
    expect(s.live.get()).toBeNull();
  });
  it('the last round shows while resting, and goes with the next one', async () => {
    const { s } = await connected({ state: 'REST' });
    FakeLink.last().push({ type: 'roundResult', result: summary(1) } as unknown as BrowserMessage);
    expect(view(s).round?.round).toBe(1);
    FakeLink.last().push(snapshot({ state: 'REST', seconds: 3 }));
    expect(view(s).round?.round).toBe(1);
    FakeLink.last().push(snapshot({ state: 'COUNTDOWN' }));
    expect(view(s).round).toBeNull();
  });
  it('session results come first, then the charts of each round', async () => {
    const { s } = await connected({ state: 'COMPLETE' });
    const l = FakeLink.last();
    l.push(traces('r1', 0)); // of a session this phone never saw
    expect(view(s).results).toBeNull();
    l.push(all('r1'));
    expect(view(s).results).toMatchObject({ id: 'r1', charts: 0 });
    expect(view(s).results!.results.rounds.map((r) => r.display)).toEqual([{}, {}]);
    l.push(traces('other', 0));
    expect(view(s).results!.charts).toBe(0);
    l.push(traces('r1', 0));
    l.push(traces('r1', 1));
    l.push(traces('r1', 7)); // no such round
    expect(view(s).results!.charts).toBe(2);
    expect(view(s).results!.results.rounds[1]!.display.brake!.t).toEqual([0]);
    l.push(snapshot({ state: 'PREPARE' }));
    expect(view(s).results).toBeNull();
    l.push(all('r1')); // was still on its way when the next session started
    l.push({ type: 'roundResult', result: summary(2) } as unknown as BrowserMessage);
    expect([view(s).results, view(s).round]).toEqual([null, null]);
  });
});

describe('back in front', () => {
  it('checks an open link and the relay at once', async () => {
    const t = await connected();
    t.s.setActive(false);
    const { pings } = FakeWS.last();
    t.s.setActive(true);
    expect(FakeWS.last().pings).toBe(pings + 1);
    expect(FakeLink.last().sent.at(-1)).toMatchObject({ type: 'op', kind: 'liveIdle', on: false });
    await tick(ANSWER_MS);
    expect(FakeLink.all).toHaveLength(1);
    expect(t.s.state.view).toBe('connected');
  });
  it('replaces a link that died in the background', async () => {
    const t = await connected();
    FakeLink.last().answers = false;
    t.s.setActive(false);
    t.s.setActive(true);
    await tick(ANSWER_MS);
    expect(FakeLink.all).toHaveLength(2);
    expect(t.s.state).toEqual({ view: 'connecting', why: 'searching' });
  });
  it('drops a dead link even while the relay is down', async () => {
    const t = await connected();
    FakeLink.last().answers = false;
    FakeWS.last().drop();
    await tick();
    t.s.setActive(true);
    await tick(ANSWER_MS);
    expect(t.s.state.view).toBe('connecting');
  });
  it('retries a missing link at once', async () => {
    const t = setup();
    await t.s.start();
    FakeWS.last().accept();
    FakeLink.last().set('failed');
    t.s.setActive(true);
    expect(FakeLink.all).toHaveLength(2);
  });
});

describe('in the background', () => {
  it('keeps the connection for a minute, then closes it, and connects again in front', async () => {
    const t = await connected();
    t.s.setActive(false);
    await tick(SLEEP_MS - 1);
    expect(t.s.state.view).toBe('connected');
    await tick(1);
    expect(FakeWS.last().closed).toBe(1000);
    expect(FakeLink.last().state).toBe('closed');
    await tick(3_600_000);
    expect(FakeWS.all).toHaveLength(1);
    t.s.setActive(true);
    await tick();
    expect(FakeWS.all).toHaveLength(2);
    expect(t.s.state).toEqual({ view: 'connecting', why: 'searching' });
  });
  it('a short look at another app changes nothing', async () => {
    const t = await connected();
    t.s.setActive(false);
    await tick(SLEEP_MS / 2);
    t.s.setActive(true);
    await tick(SLEEP_MS * 2);
    expect(FakeWS.all).toHaveLength(1);
    expect(t.s.state.view).toBe('connected');
  });
  it('allowed on the PC while the phone was away: it is paired, and connects once in front', async () => {
    const t = setup({ token: null });
    t.server(200, 'pending');
    await t.s.start();
    t.s.scan();
    await tick();
    t.s.setActive(false);
    await tick(SLEEP_MS);
    t.server(200, 'active');
    await tick(1000);
    expect(t.saved.token).not.toBeNull();
    expect(FakeWS.all).toHaveLength(0);
    t.s.setActive(true);
    await tick();
    expect(FakeWS.all).toHaveLength(1);
  });
  it('replaced stays replaced', async () => {
    const t = await connected();
    FakeWS.last().drop(4001);
    t.s.setActive(false);
    await tick(SLEEP_MS);
    t.s.setActive(true);
    await tick();
    expect(t.s.state).toEqual({ view: 'replaced' });
    expect(FakeWS.all).toHaveLength(1);
  });
});

describe('endings', () => {
  it('revoked: the token goes and the phone says so', async () => {
    const t = await connected();
    FakeWS.last().drop(4003);
    await tick();
    expect(t.s.state).toEqual({ view: 'unpaired', problem: 'unpaired' });
    expect(t.saved.token).toBeNull();
    expect(FakeLink.last().state).toBe('closed');
  });
  it('a refused connection with 401 means unpaired', async () => {
    const t = setup();
    t.server(401);
    await t.s.start();
    FakeWS.last().drop();
    await tick();
    expect(t.s.state).toEqual({ view: 'unpaired', problem: 'unpaired' });
  });
  it('replaced by another copy: stops until the user takes over', async () => {
    const t = await connected();
    FakeWS.last().drop(4001);
    await tick(600_000);
    expect(t.s.state).toEqual({ view: 'replaced' });
    expect(FakeWS.all).toHaveLength(1);
    expect(t.saved.token).toBe(TOKEN);
    t.s.setActive(true);
    expect(FakeWS.all).toHaveLength(1);
    t.s.retry();
    await tick();
    expect(FakeWS.all).toHaveLength(2);
  });
  it.each([[2, 'app'], [0, 'site']])('protocol major %i on the PC: update the %s', async (theirs, update) => {
    const t = setup();
    await t.s.start();
    FakeWS.last().accept();
    const l = FakeLink.last();
    l.incompatible = theirs;
    l.set('closed');
    expect(t.s.state).toEqual({ view: 'incompatible', update });
    FakeWS.last().push({ type: 'browser', state: 'online' }); // the PC reloaded
    expect(t.s.state).toEqual({ view: 'connecting', why: 'searching' });
  });
  it.each([[200, 'removed'], [401, 'removed'], [404, 'left'], [429, 'left'], [503, 'left'], [0, 'left']])('Unpair tells the server first (%i), then always forgets the token: %s', async (status, problem) => {
    const t = await connected();
    const before: unknown[] = [];
    t.http.mockImplementation(async (o) => {
      before.push([o.url.replace(SITE_ORIGIN, ''), o.headers!.Authorization, t.saved.token]);
      if (!status) throw new Error('offline');
      return { status, data: {} };
    });
    await t.s.unpair();
    expect(before).toEqual([['/api/pair/unpair', `Bearer ${TOKEN}`, TOKEN]]);
    expect(t.s.state).toEqual({ view: 'unpaired', problem });
    expect(t.saved.token).toBeNull();
    expect(FakeLink.last().state).toBe('closed');
    expect(FakeWS.last().closed).toBe(1000);
    await tick(600_000);
    expect(FakeWS.all).toHaveLength(1);
  });
  it('Unpair stops the connection at once and does not wait for a silent server', async () => {
    const t = await connected();
    t.http.mockImplementation(() => new Promise(() => undefined));
    void t.s.unpair();
    expect(t.s.state).toEqual({ view: 'unpairing' });
    FakeWS.last().drop(4003); // the server's own revoke changes nothing any more
    t.s.setActive(true);
    await tick(5000);
    expect(t.s.state).toEqual({ view: 'unpaired', problem: 'left' });
    expect(t.saved.token).toBeNull();
  });
  it.each([200, 401])('a failed local delete is harmless once the server ended the token (%i)', async (status) => {
    const t = await connected();
    t.store.clearToken.mockRejectedValue(new Error('keystore'));
    t.http.mockResolvedValue({ status, data: {} });
    expect(await t.s.unpair()).toBe(true);
    expect(t.s.state).toEqual({ view: 'unpaired', problem: 'removed' });
  });
  it.each([404, 429, 503, 0])('never says unpaired while a working token may remain (server: %i); it can be tried again', async (status) => {
    const t = await connected();
    t.store.clearToken.mockRejectedValueOnce(new Error('keystore'));
    t.http.mockImplementation(async () => (status ? { status, data: {} } : Promise.reject(new Error('offline'))));
    const seen: string[] = [];
    t.s.subscribe(() => seen.push(t.s.state.view));
    expect(await t.s.unpair()).toBe(false);
    await tick();
    expect(seen).not.toContain('unpaired');
    expect(t.s.state).toEqual({ view: 'connecting', why: 'searching' }); // still paired, so it reconnects
    expect(FakeWS.last().protocols[1]).toBe(`bearer.${TOKEN}`);
    FakeWS.last().accept();
    FakeLink.last().open();
    expect(t.s.state.view).toBe('connected');
    expect(await t.s.unpair()).toBe(true);
    expect(t.s.state).toEqual({ view: 'unpaired', problem: 'left' });
    expect(t.saved.token).toBeNull();
  });
});

describe('setup and past sessions (R-047, R-049)', () => {
  const view = (s: ReturnType<typeof setup>['s']) => s.state as Extract<typeof s.state, { view: 'connected' }>;
  const SETUP: SetupMsg = {
    type: 'setup', channels: { brake: 'calibrated', steering: 'none', throttle: 'mapped' }, tuning: { brake: { invert: true, deadzone: 0.04 } },
    sound: { volume: 0.15, toneStyle: 'pulse', speech: { countdown: true } }, drills: { presets: [{ id: 'hold-brake-40', name: '40% brake hold' }], selected: null },
  };
  const row = (id: string) => ({ id, endedAt: 5, mode: 'guided' as const, label: 'Brake hold', rounds: 2, outcome: 'complete' as const });
  const pastRound = (n: number) => ({ round: n, attempt: 1, outcome: 'completedTimed', selfPaced: false, durationMs: 1000, phases: [], accuracy: [], smoothness: [], timing: [] }) as unknown as RoundSummary;
  const item = (id: string): BrowserMessage => ({ type: 'historyItem', id, results: { apiVersion: 1, mode: 'guided', rounds: [pastRound(1), pastRound(2)], consistency: [], recommendations: [] } });
  const chart = (id: string, index: number): BrowserMessage => ({ type: 'roundTraces', id, index, display: { brake: { t: [0, 1], actual: [0, index + 1], valid: [true, true] } } as never });

  it('shows the setup the PC sent, and forgets it with the link', async () => {
    const t = await connected();
    FakeLink.last().push(SETUP);
    expect(view(t.s).setup).toEqual(SETUP);
    FakeLink.last().set('connecting');
    FakeLink.last().open();
    expect(view(t.s).setup).toBeNull();
  });

  it('sends a change and says in plain words why the PC refused it', async () => {
    const t = await connected();
    const l = FakeLink.last();
    expect(await t.s.op({ kind: 'volume', value: 0.1 })).toBeNull();
    expect(l.sent.at(-1)).toMatchObject({ type: 'op', kind: 'volume', value: 0.1 });
    for (const [reason, text] of [
      ['session-running', 'Stop the session first.'], ['no-gamepad', 'Choose Direct Device on your PC.'], ['not-mapped', 'Detect this control first.'],
      ['no-movement', 'No movement seen. Try again.'], ['no-reading', 'No reading from this control.'], ['unsupported', 'Update the trainer site.'], ['???', "That didn't work on your PC."],
    ]) {
      l.reply = { ok: false, reason };
      expect(await t.s.op({ kind: 'setCenter', axis: 'steering' })).toBe(text);
    }
  });

  it("passes the core's own words about a drill on, so they reach the field they are about", async () => {
    const t = await connected();
    FakeLink.last().reply = { ok: false, reason: 'phases[0].durationMs: must be positive' };
    expect(await t.s.op({ kind: 'setDrill', drill: { schemaVersion: 1 } as never })).toBe('phases[0].durationMs: must be positive');
  });

  it('waits longer for a control to be moved than for any other answer', async () => {
    const t = await connected();
    const l = FakeLink.last();
    l.answers = false;
    const done = vi.fn();
    void t.s.op({ kind: 'detect', axis: 'brake' }).then(done);
    await tick(DETECT_MS);
    expect(done).not.toHaveBeenCalled();
    l.push({ type: 'result', id: (l.sent.at(-1) as { id: string }).id, ok: true });
    await tick();
    expect(done).toHaveBeenCalledWith(null);
  });

  it('live values while idle: asked for, kept by a link check, and switched off', async () => {
    const t = await connected();
    const l = FakeLink.last();
    t.s.idle(true);
    expect(l.sent.at(-1)).toMatchObject({ type: 'op', kind: 'liveIdle', on: true });
    t.s.setActive(true); // checks the link with the same op
    await tick();
    expect(l.sent.at(-1)).toMatchObject({ type: 'op', kind: 'liveIdle', on: true });
    t.s.idle(false);
    expect(l.sent.at(-1)).toMatchObject({ type: 'op', kind: 'liveIdle', on: false });
  });

  it('lists past sessions, opens one with its charts, and deletes it', async () => {
    const t = await connected();
    const l = FakeLink.last();
    const list = t.s.op({ kind: 'historyList' });
    l.push({ type: 'historyList', items: [row('a'), row('b')] });
    expect(await list).toBeNull();
    expect(view(t.s).history!.map((h) => h.id)).toEqual(['a', 'b']);

    expect(await t.s.openPast('a')).toBeNull();
    expect(view(t.s).past).toBeNull(); // the answer may overtake the session itself
    l.push(item('a'));
    expect(view(t.s).past).toMatchObject({ id: 'a', charts: 0 });
    l.push(chart('a', 0));
    l.push(chart('a', 1));
    expect(view(t.s).past).toMatchObject({ charts: 2 });
    expect(view(t.s).past!.results.rounds[1]!.display.brake!.actual).toEqual([0, 2]);
    expect(view(t.s).results).toBeNull();
    t.s.closePast();
    expect(view(t.s).past).toBeNull();

    expect(await t.s.op({ kind: 'historyDelete', session: 'a' })).toBeNull();
    expect(view(t.s).history!.map((h) => h.id)).toEqual(['b']);
  });

  it('a session closed or replaced before it arrived does not open', async () => {
    const t = await connected();
    const l = FakeLink.last();
    void t.s.openPast('a');
    t.s.closePast();
    l.push(item('a'));
    expect(view(t.s).past).toBeNull();
    void t.s.openPast('a');
    void t.s.openPast('b');
    l.push(item('a'));
    expect(view(t.s).past).toBeNull();
    l.push(item('b'));
    expect(view(t.s).past!.id).toBe('b');
  });

  it('the session that just ended, opened again from the list, gets its charts in both places', async () => {
    const t = await connected({ state: 'COMPLETE', round: 2, rounds: 2, roundsDone: 2 });
    const l = FakeLink.last();
    l.push({ ...item('a'), type: 'sessionResults' } as BrowserMessage);
    void t.s.openPast('a');
    l.push(item('a'));
    for (const i of [0, 1, 0, 1]) l.push(chart('a', i));
    expect(view(t.s).results).toMatchObject({ charts: 2 });
    expect(view(t.s).past).toMatchObject({ charts: 2 });
  });
});
