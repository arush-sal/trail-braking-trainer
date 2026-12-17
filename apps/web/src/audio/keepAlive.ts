// Bluetooth keep-alive (ADR 0018): an inaudible 20 Hz sine at -80 dBFS on the session AudioContext,
// so Chrome and PipeWire/PulseAudio never suspend the output during the silent lead-in and the
// short countdown clips are not swallowed while the sink wakes up.
// Rule: on iff the setting is on AND the context is running AND (a session is alive, i.e. not
// IDLE/COMPLETE/ABORTED, OR touch() - unlock or Test tone - was called within TOUCH_MS).
// One oscillator + one gain, straight to the destination: not ducked, not affected by volume/mute,
// never an alert or speech. Plain nodes only (no worklet: CSP unchanged).
import type { CtxLike } from './synth/ToneEngine';

export const KEEP_ALIVE_HZ = 20;
export const KEEP_ALIVE_GAIN = 10 ** (-80 / 20);
export const TOUCH_MS = 10_000;
const DEAD = ['IDLE', 'COMPLETE', 'ABORTED'];

export function createKeepAlive(o: { ctx: () => CtxLike | null }) {
  let enabled = true;
  let muted = false; // session sound off (ADR 0013): silent without changing the setting
  let session = false;
  let touched = false;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let node: { osc: OscillatorNode; gain: GainNode } | null = null;

  const off = () => {
    if (!node) return;
    try { node.osc.stop(); } catch { /* context closed */ }
    node.osc.disconnect(); node.gain.disconnect();
    node = null;
  };
  const sync = () => {
    const c = o.ctx();
    const want = !disposed && enabled && !muted && (session || touched) && c?.state === 'running';
    if (!want) return off();
    if (node || !c) return;
    const osc = c.createOscillator(), gain = c.createGain();
    osc.frequency.value = KEEP_ALIVE_HZ;
    gain.gain.value = KEEP_ALIVE_GAIN;
    osc.connect(gain); gain.connect(c.destination);
    osc.start();
    node = { osc, gain };
  };

  return {
    get active() { return node !== null; },
    get enabled() { return enabled; },
    setEnabled(on: boolean) { enabled = on; sync(); },
    /** Session sound off/on (Disable sound). */
    setMuted(m: boolean) { muted = m; sync(); },
    /** The core session state (from every bridge step). */
    setSession(state: string) { session = !DEAD.includes(state); sync(); },
    /** Unlock or Test tone: keep the sink awake for TOUCH_MS. */
    touch() {
      touched = true;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { touched = false; timer = null; sync(); }, TOUCH_MS);
      sync();
    },
    /** Re-check after an AudioContext state change. */
    sync,
    dispose() { disposed = true; if (timer) clearTimeout(timer); off(); },
  };
}
export type KeepAlive = ReturnType<typeof createKeepAlive>;
