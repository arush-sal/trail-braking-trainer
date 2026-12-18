// Pulse style voice: beeps for the PRIMARY channel only (R-011: the newest engaged input), one quiet
// position bed, one steady in-tolerance tone (self-paced end state only) and one success tone (a timed
// drill on target, ADR 0017). Beeps are placed on the WebAudio clock with a short lookahead; the caller's update loop only
// decides WHEN we schedule, never when a beep sounds.
import type { Axis } from '../../input/types';
import { IN_TOL_HZ, PULSE_RATE_MAX, PULSE_RATE_MIN, type PulseSpec } from './plan';
import { SOUNDS, type BeepSounds } from './beeps';
import type { SonifyCtx } from './SonifyEngine';

export const PULSE_LOOKAHEAD = 0.06; // s scheduled ahead: the staleness floor of every beep
const LEAD = 0.008; // s: the earliest a new beep starts (after a 5 ms cut of the previous one)
const CUT = 0.005; // s: fade of a sounding beep when another channel takes over or the pitch flips
/** Minimum silence between two beeps, at every rate (a sounding beep is shortened to keep it). */
export const PULSE_MIN_GAP = 0.01;
const HALT = 0.015; // s: stop()/silence() fade
const RATE_TAU = 0.08; // s: rate smoothing, bypassed on big jumps
const JUMP = 1.5; // rate ratio that bypasses smoothing
const TC_ON = 0.005; // steady/bed gain glide: ~98% within 20 ms
const KEEP = 2; // s of beep history kept (diagnostics, e2e hook)
const MAX_BEEPS = 256;
/**
 * Loudness trim: mapping B on the brake-release scene (+15 pp) matches Classic continuous deviation at the
 * same volume (integrated LUFS of offline renders of this engine). The prototype's 1.365 came out 2.8 dB
 * quieter than the app's own continuous deviation, so it is raised by that measured gap.
 */
export const PULSE_TRIM = 1.365 * 10 ** (2.8 / 20);
/**
 * The trim above was matched with the position bed on. Bed off (the default) measured 4.5 LU quieter on the
 * same scene (-30.5 vs -26.0 LUFS; Classic -25.9), so with the bed off the beeps are raised by that gap.
 */
export const BED_OFF_GAIN = 10 ** (4.5 / 20);

/**
 * Success tone (owner request): a soft D5 + F#5 major-third dyad of sines while a timed drill is on target,
 * one timbre for every channel. Away from the beep pitches, the Classic steady tone (C5) and the alert notes.
 */
export const SUCCESS_HZ: readonly number[] = [587.33, 739.99];
const SUCCESS_MIX = [0.6, 0.4]; // root louder than the third: warm, not bright
/** Fade in (after the 5 ms beep cut) and fade out (the beeps wait for it): slow enough to never click or startle. */
export const SUCCESS_IN = 0.1;
export const SUCCESS_OUT = 0.08;
/** Level relative to the beeps (owner: about 6 dB under them, so a long hold is not fatiguing). */
export const SUCCESS_DB = -6;
/**
 * Success gain at EQUAL loudness with the beeps: offline renders of this engine (bed off, the default), brake
 * gate beeps on the brake-release scene at +15 pp vs the in-tolerance hold, integrated LUFS (ADR 0017).
 */
export const SUCCESS_REF = 0.214;
export const SUCCESS_GAIN = SUCCESS_REF * 10 ** (SUCCESS_DB / 20);

export type Beep = { ch: Axis; t: number; end: number; freq: number; node: GainNode; dead?: boolean };

export class PulseVoice {
  readonly beeps: Beep[] = [];
  /** Position bed under the beeps (Settings > Sound, off by default: owner choice, beeps only). */
  bed = false;
  /** Success tone on target (Settings > Sound, on by default; off = silence on target). */
  success = true;
  readonly steadyGain: GainNode;
  readonly bedGain: GainNode;
  readonly successGain: GainNode;
  private out: GainNode;
  private pan: StereoPannerNode;
  private steadyO: OscillatorNode;
  private bedO: OscillatorNode;
  private successO: OscillatorNode[];
  private green = false;
  private quietUntil = 0; // the success tone fading out: no beep starts before this
  private ch: Axis | null = null;
  private last: number | null = null;
  private rate = 0;
  private freq: number | null = null;
  private lastNow: number | null = null;

  constructor(private c: SonifyCtx, dest: AudioNode, public sounds: BeepSounds, trim = PULSE_TRIM) {
    const g = (v: number) => { const n = c.createGain(); n.gain.value = v; return n; };
    this.out = g(trim); this.out.connect(dest);
    this.pan = c.createStereoPanner(); this.pan.connect(this.out);
    this.steadyO = c.createOscillator(); this.steadyO.frequency.value = IN_TOL_HZ;
    this.steadyGain = g(0); this.steadyO.connect(this.steadyGain); this.steadyGain.connect(this.out);
    this.bedO = c.createOscillator();
    this.bedGain = g(0); this.bedO.connect(this.bedGain); this.bedGain.connect(this.pan);
    this.successGain = g(0); this.successGain.connect(this.out);
    this.successO = SUCCESS_HZ.map((hz, i) => {
      const o = c.createOscillator(), m = g(SUCCESS_MIX[i]!);
      o.frequency.value = hz; o.connect(m); m.connect(this.successGain);
      return o;
    });
    this.steadyO.start(); this.bedO.start(); this.successO.forEach((o) => o.start());
  }

  tick(now: number, s: PulseSpec) {
    const dt = this.lastNow === null ? 0 : Math.max(0, now - this.lastNow);
    this.lastNow = now;
    this.glide(this.steadyGain.gain, s.steady, now);
    if (s.bed !== null) this.bedO.frequency.setTargetAtTime(s.bed, now, 0.015);
    this.glide(this.bedGain.gain, s.bed === null || !this.bed ? 0 : s.bedGain, now);
    this.pan.pan.setTargetAtTime(s.pan, now, 0.02);

    this.successTo(s.onTarget && this.success && s.ch !== null, now);
    if (s.ch !== this.ch) { this.cut(now, CUT); this.reset(); this.ch = s.ch; }
    if (s.ch === null || s.rate <= 0) {
      if (this.last !== null) { this.cut(now, CUT); this.reset(); this.ch = s.ch; }
      return this.prune(now);
    }
    if (this.freq !== null && s.freq !== this.freq) { this.cut(now, CUT); this.last = null; } // over<->under flip: retrigger now
    this.freq = s.freq;
    const r = s.rate;
    this.rate = !this.rate || r > this.rate * JUMP || r < this.rate / JUMP ? r : this.rate + (r - this.rate) * (1 - Math.exp(-dt / RATE_TAU));
    this.rate = Math.min(PULSE_RATE_MAX, Math.max(PULSE_RATE_MIN, this.rate));
    let t = this.last === null ? Math.max(now + LEAD, this.quietUntil + PULSE_MIN_GAP) : Math.max(this.last + 1 / this.rate, now + LEAD);
    const sound = SOUNDS[this.sounds[s.ch]];
    while (t < now + PULSE_LOOKAHEAD) {
      t = this.makeRoom(t, now);
      const node = this.c.createGain();
      node.connect(this.pan);
      const end = sound.play(this.c, node, t, s.freq, s.gain * sound.g * (this.bed ? 1 : BED_OFF_GAIN), 1 / this.rate);
      this.beeps.push({ ch: s.ch, t, end, freq: s.freq, node });
      this.last = t;
      t += 1 / this.rate;
    }
    this.prune(now);
  }

  /** stop()/silence(): cancel every future beep and fade what sounds, bed and steady to 0 within 15 ms. */
  halt(now: number) {
    this.cut(now, HALT);
    for (const g of [this.steadyGain.gain, this.bedGain.gain, this.successGain.gain]) {
      g.cancelScheduledValues(now); g.setValueAtTime(g.value, now); g.linearRampToValueAtTime(0, now + HALT);
      this.targets.set(g, 0);
    }
    this.green = false;
    this.reset();
    this.ch = null;
  }

  dispose() {
    for (const o of [this.steadyO, this.bedO, ...this.successO]) { try { o.stop(); } catch { /* already stopped */ } o.disconnect(); }
    for (const b of this.beeps) b.node.disconnect();
    this.out.disconnect();
  }

  /**
   * On target: fade the success tone in once the beep cut (CUT) is done. Leaving: fade it out over SUCCESS_OUT;
   * the next beep waits for that (no overlap). With the bed on the beeps are BED_OFF_GAIN quieter, and so is it.
   */
  private successTo(on: boolean, now: number) {
    if (on === this.green) return;
    this.green = on;
    const g = this.successGain.gain;
    g.cancelScheduledValues(now);
    if (on) { g.setValueAtTime(g.value, now + CUT); g.linearRampToValueAtTime(SUCCESS_GAIN / (this.bed ? BED_OFF_GAIN : 1), now + CUT + SUCCESS_IN); }
    else { g.setValueAtTime(g.value, now); g.linearRampToValueAtTime(0, now + SUCCESS_OUT); this.quietUntil = now + SUCCESS_OUT; }
  }
  private targets = new Map<AudioParam, number>();
  /** Glide only on a change (a live AudioParam's value lags its target). */
  private glide(p: AudioParam, v: number, now: number) {
    if (this.targets.get(p) !== v) { this.targets.set(p, v); p.setTargetAtTime(v, now, TC_ON); }
  }
  /** The previous beep (rate sped up, or a long gate) must end PULSE_MIN_GAP before `t`: fade it out over CUT. Returns the onset to use. */
  private makeRoom(t: number, now: number) {
    const prev = this.beeps.at(-1);
    if (!prev || prev.end <= t - PULSE_MIN_GAP) return t;
    const endAt = Math.max(t - PULSE_MIN_GAP, now + CUT, prev.t + CUT);
    fade(prev, Math.max(now, prev.t, endAt - CUT), endAt);
    return Math.max(t, endAt + PULSE_MIN_GAP);
  }
  private reset() { this.last = null; this.rate = 0; this.freq = null; }
  /** Future beeps are disconnected (never heard); a sounding one fades out by now+fade. */
  private cut(now: number, f: number) { cutBeeps(this.beeps, now, f); }
  private prune(now: number) {
    while (this.beeps.length && (this.beeps[0]!.end < now - KEEP || this.beeps.length > MAX_BEEPS)) this.beeps.shift()!.node.disconnect();
  }
}

/** Fade a beep's own gain from `from` to 0 at `to` (its envelope then ends at `to`). */
function fade(b: Beep, from: number, to: number) {
  const g = b.node.gain;
  g.cancelScheduledValues(from); g.setValueAtTime(1, from); g.linearRampToValueAtTime(0, to);
  b.end = Math.min(b.end, to);
}
/** Cancel beeps: future ones are disconnected (never heard) and dropped; a sounding one fades out by now+f. */
export function cutBeeps(beeps: Beep[], now: number, f: number) {
  for (const b of beeps) {
    if (b.end <= now) continue;
    if (b.t >= now) { b.node.disconnect(); b.dead = true; } else fade(b, now, now + f);
  }
  for (let i = beeps.length - 1; i >= 0; i--) if (beeps[i]!.dead) beeps.splice(i, 1);
}
