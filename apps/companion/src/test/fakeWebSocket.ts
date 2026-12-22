/** WebSocket stand-in: records what the phone sends; the test plays the relay. */
export class FakeWS {
  static all: FakeWS[] = [];
  static last = () => FakeWS.all.at(-1)!;
  sent: Record<string, unknown>[] = [];
  pings = 0;
  closed: number | null = null;
  mute = false; // a dead connection: no pong, no close event
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  constructor(readonly url: string, readonly protocols: string[]) {
    FakeWS.all.push(this);
  }
  send(d: string) {
    if (d !== 'ping') return void this.sent.push(JSON.parse(d));
    this.pings++;
    if (!this.mute) this.onmessage?.({ data: 'pong' });
  }
  close(code = 1000) {
    this.closed = code;
  }
  /** The relay accepts the phone and says whether its browser is there. */
  accept(browser: 'online' | 'offline' = 'online') {
    this.onopen?.();
    this.push({ type: 'browser', state: browser });
  }
  push(m: unknown) {
    this.onmessage?.({ data: JSON.stringify(m) });
  }
  drop(code = 1006) {
    this.onclose?.({ code });
  }
}
