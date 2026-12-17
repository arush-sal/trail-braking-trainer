// Pulse-style beep palette: one-shot synth recipes scheduled at an exact audio time. Pure oscillators,
// filters and a generated noise buffer (no samples, no fetches, no worklets). Each play() returns the
// time its envelope ends. `g` is the measured loudness trim (equal LUFS across sounds, tones prototype).
import type { Axis } from '../../input/types';
import type { SonifyCtx } from './SonifyEngine';

export const BEEP_IDS = ['gate', 'wood', 'pop', 'blip', 'glass', 'click', 'sensor'] as const;
export type BeepId = (typeof BEEP_IDS)[number];
export type BeepSounds = Record<Axis, BeepId>;
/** Owner decision: brake Classic gate, steering Wood tick, throttle Engine pop. */
export const DEFAULT_BEEPS: BeepSounds = { brake: 'gate', steering: 'wood', throttle: 'pop' };

type Play = (c: SonifyCtx, out: AudioNode, t: number, f: number, g: number, period: number) => number;
type Note = { type?: OscillatorType; freq: number; s: number; dur: number; gain: number; atk?: number; rel?: number; decay?: boolean; glideTo?: number };

const G = (c: SonifyCtx, v: number) => { const g = c.createGain(); g.gain.value = v; return g; };
const F = (c: SonifyCtx, type: BiquadFilterType, f: number, Q = 0.7) => { const b = c.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = Q; return b; };

const noise = new WeakMap<object, AudioBuffer>();
function noiseBuf(c: SonifyCtx) {
  let b = noise.get(c);
  if (!b) {
    b = c.createBuffer(1, c.sampleRate, c.sampleRate);
    const d = b.getChannelData(0);
    let s = 12345;
    for (let i = 0; i < d.length; i++) { s = (s * 16807) % 2147483647; d[i] = s / 1073741823.5 - 1; }
    noise.set(c, b);
  }
  return b;
}
function burst(c: SonifyCtx, out: AudioNode, { s, dur, f, Q = 1, gain, atk = 0.002 }: { s: number; dur: number; f: number; Q?: number; gain: number; atk?: number }) {
  const n = c.createBufferSource(), e = G(c, 0);
  n.buffer = noiseBuf(c); n.loop = true;
  e.gain.setValueAtTime(0, s); e.gain.linearRampToValueAtTime(gain, s + atk); e.gain.exponentialRampToValueAtTime(0.001, s + dur);
  n.connect(F(c, 'bandpass', f, Q)).connect(e).connect(out);
  n.start(s); n.stop(s + dur + 0.02);
  return s + dur;
}
function note(c: SonifyCtx, out: AudioNode, { type = 'sine', freq, s, dur, gain, atk = 0.005, rel = 0.02, decay = false, glideTo }: Note) {
  const e = G(c, 0), o = c.createOscillator(), end = s + dur;
  e.gain.setValueAtTime(0, s);
  e.gain.linearRampToValueAtTime(gain, s + atk);
  if (decay) e.gain.exponentialRampToValueAtTime(0.0005, end);
  else { e.gain.setValueAtTime(gain, Math.max(s + atk, end - rel)); e.gain.linearRampToValueAtTime(0, end); }
  o.type = type;
  o.frequency.setValueAtTime(freq, s);
  if (glideTo) o.frequency.exponentialRampToValueAtTime(glideTo, end);
  o.connect(e).connect(out);
  o.start(s); o.stop(end + 0.02);
  return end;
}
/** FM bell: sine carrier, modulator at `ratio`, decaying index. */
function bell(c: SonifyCtx, out: AudioNode, { freq, s, dur, gain, ratio = 3.5, index = 1.5, indexEnd = 0.2 }: { freq: number; s: number; dur: number; gain: number; ratio?: number; index?: number; indexEnd?: number }) {
  const car = c.createOscillator(), mod = c.createOscillator(), mg = G(c, 0), e = G(c, 0), end = s + dur;
  car.frequency.value = freq; mod.frequency.value = freq * ratio;
  mg.gain.setValueAtTime(index * freq * ratio, s); mg.gain.exponentialRampToValueAtTime(indexEnd * freq * ratio, end);
  e.gain.setValueAtTime(0, s); e.gain.linearRampToValueAtTime(gain, s + 0.002); e.gain.exponentialRampToValueAtTime(0.0005, end);
  mod.connect(mg).connect(car.frequency); car.connect(e).connect(out);
  for (const o of [car, mod]) { o.start(s); o.stop(end + 0.02); }
  return end;
}
const lowpass = (c: SonifyCtx, out: AudioNode, f: number) => { const lp = F(c, 'lowpass', f); lp.connect(out); return lp; };

export const SOUNDS: Record<BeepId, { name: string; short: string; g: number; play: Play }> = {
  // Classic's own pulse shape as a beep: triangle, 50% duty of the current period (capped at 350 ms).
  gate: { name: 'Classic gate', short: 'classic', g: 0.257, play: (c, o, t, f, g, period) => note(c, o, { type: 'triangle', freq: f, s: t, dur: Math.min(0.5 * period, 0.35), gain: g, atk: 0.005, rel: 0.01 }) },
  wood: {
    name: 'Wood tick', short: 'wood', g: 1.023, play: (c, o, t, f, g) => {
      note(c, o, { freq: f * 4, s: t, dur: 0.012, gain: g * 0.35, atk: 0.001, decay: true });
      burst(c, o, { s: t, dur: 0.006, f: f * 3, Q: 3, gain: g * 0.4, atk: 0.0005 });
      return note(c, o, { freq: f, s: t, dur: 0.05, gain: g, atk: 0.001, decay: true });
    },
  },
  pop: {
    name: 'Engine pop', short: 'engine', g: 1.622, play: (c, o, t, f, g) => {
      const lp = lowpass(c, o, 1500);
      burst(c, lp, { s: t, dur: 0.015, f: 900, gain: g * 0.5, atk: 0.001 });
      return note(c, lp, { type: 'sawtooth', freq: f * 0.5, glideTo: f * 0.25, s: t, dur: 0.035, gain: g, atk: 0.002, decay: true });
    },
  },
  blip: { name: 'Soft blip', short: 'blip', g: 1, play: (c, o, t, f, g) => note(c, o, { freq: f, s: t, dur: 0.045, gain: g, atk: 0.004, decay: true }) },
  glass: { name: 'Glass ping', short: 'glass', g: 0.794, play: (c, o, t, f, g) => bell(c, o, { freq: f, s: t, dur: 0.06, gain: g }) },
  click: {
    name: 'Click', short: 'click', g: 3.2, play: (c, o, t, f, g) => {
      burst(c, o, { s: t, dur: 0.008, f: f * 3, Q: 2, gain: g * 1.5, atk: 0.0005 });
      return note(c, o, { freq: f, s: t, dur: 0.015, gain: g * 0.5, atk: 0.001, decay: true });
    },
  },
  sensor: { name: 'Square sensor', short: 'sensor', g: 0.653, play: (c, o, t, f, g) => note(c, lowpass(c, o, 3500), { type: 'square', freq: f, s: t, dur: 0.04, gain: g * 0.5 }) },
};
export const isBeepId = (x: unknown): x is BeepId => BEEP_IDS.includes(x as BeepId);
