import { describe, expect, it, vi } from 'vitest';
import { fakeCtx, type FakeNode } from './fakeCtx';
import { ABOVE_HZ, BELOW_HZ, DEFAULT_CONFIG, IN_TOL_HZ, PULSE_CH, ScenePlanner, deviationRate, pulseScene, pulseSpec, valueRate, type PulseSpec } from './plan';
import { BED_OFF_GAIN, PulseVoice, PULSE_LOOKAHEAD, PULSE_MIN_GAP, SUCCESS_DB, SUCCESS_GAIN, SUCCESS_HZ, SUCCESS_IN, SUCCESS_OUT, SUCCESS_REF } from './PulseVoice';
import { BEEP_IDS, DEFAULT_BEEPS, SOUNDS } from './beeps';
import type { AudioScene } from './types';

const scene = (o: Omit<Partial<AudioScene>, 'actual'> & { actual?: Partial<AudioScene['actual']> } = {}): AudioScene => ({
  mode: 'freeform', primary: 'brake', nowMs: 0, ...o, actual: { brake: null, steering: null, throttle: null, ...o.actual },
});
/** Plan a held scene for 0.2 s (hysteresis settles) and map it to a pulse spec. */
const spec = (s: AudioScene) => {
  const p = new ScenePlanner();
  let plan = p.plan(s);
  for (let t = 1; t <= 12; t++) plan = p.plan({ ...s, nowMs: s.nowMs + t * 16 });
  return pulseSpec(s, plan);
};
const guided = (brake: number, desired: number, o: Partial<AudioScene> = {}) =>
  scene({ mode: 'guided-deviation', actual: { brake }, desired: { brake: desired }, tolerance: { brake: 0.05 }, ...o });

describe('pulse mapping (pure)', () => {
  it('B: the shared deviation-to-rate formula; +15 pp is ~4.3 Hz at the high pitch', () => {
    expect(deviationRate(0.15, 0.05)).toBeCloseTo(1.5 + 8.5 * (0.1 / 0.3), 6);
    expect(deviationRate(0.15, 0.05)).toBeCloseTo(4.33, 2);
    const over = spec(guided(0.45, 0.3));
    expect(over.ch).toBe('brake');
    expect(over.rate).toBeCloseTo(4.33, 2);
    expect(over.freq).toBe(ABOVE_HZ);
    expect(over.steady).toBe(0);
    const under = spec(guided(0.15, 0.3));
    expect(under.freq).toBe(BELOW_HZ);
    expect(under.rate).toBeCloseTo(over.rate, 6);
  });
  it('B: inside tolerance the beeps stop and the spec is on target (the success tone, not the steady tone); the bed stays when on', () => {
    const s = spec(guided(0.31, 0.3));
    expect(s.ch).toBe('brake');
    expect(s.rate).toBe(0);
    expect(s.steady).toBe(0);
    expect(s.onTarget).toBe(true);
    expect(spec(guided(0.45, 0.3)).onTarget).toBe(false);
    expect(s.bed).not.toBeNull();
    expect(s.bedGain).toBeGreaterThan(0);
    expect(s.bedGain).toBeLessThan(PULSE_CH.brake.g);
  });
  it('B: silent on target for every channel as primary (guided-dual too); beeps outside', () => {
    for (const [ax, d] of [['brake', 0.3], ['throttle', 0.5], ['steering', -0.4]] as const) {
      const at = (v: number, mode: AudioScene['mode'] = 'guided-deviation') =>
        spec(pulseScene(scene({ mode, primary: ax, actual: { [ax]: v }, desired: { [ax]: d }, tolerance: { [ax]: 0.05 } })));
      for (const mode of ['guided-deviation', 'guided-dual'] as const) {
        expect(at(d + 0.02, mode), `${ax} ${mode}`).toMatchObject({ ch: ax, rate: 0, steady: 0, onTarget: true });
        expect(at(d + 0.2, mode).rate, `${ax} ${mode}`).toBeGreaterThan(0);
        expect(at(d - 0.2, mode).freq).toBe(BELOW_HZ);
      }
    }
  });
  it('B: hysteresis keeps the silence at the edge (inside until 1.25x tolerance), then beeps', () => {
    const p = new ScenePlanner();
    const at = (b: number, i: number) => pulseSpec(guided(b, 0.3), p.plan({ ...guided(b, 0.3), nowMs: i * 16 }));
    expect(at(0.32, 0)).toMatchObject({ rate: 0, onTarget: true }); // entered
    for (let i = 1; i < 40; i++) expect(at(i % 2 ? 0.355 : 0.345, i), `frame ${i}`).toMatchObject({ rate: 0, onTarget: true }); // jitter around 1x..1.2x tol
    expect(at(0.37, 40)).toMatchObject({ onTarget: false }); // past 1.25x: beeps again
    expect(at(0.37, 40).rate).toBeGreaterThan(0);
    expect(at(0.355, 41).rate).toBeGreaterThan(0); // and stays out until back within 1x
    expect(at(0.345, 42).rate).toBe(0);
  });
  it('guided-dual uses mapping B too (timed drills)', () => {
    expect(spec(pulseScene(guided(0.45, 0.3, { mode: 'guided-dual' }))).freq).toBe(ABOVE_HZ);
  });
  it('A (freeform): rate follows the input value at the channel pitch; silent in the rest zone', () => {
    const lo = spec(scene({ actual: { brake: 0.2 } })), hi = spec(scene({ actual: { brake: 0.9 } }));
    expect(lo.freq).toBe(PULSE_CH.brake.f);
    expect(hi.rate).toBeGreaterThan(lo.rate);
    expect(valueRate(1)).toBeCloseTo(12, 6);
    expect(valueRate(DEFAULT_CONFIG.neutral)).toBeCloseTo(1.5, 6);
    expect(spec(scene({ actual: { brake: 0.01 } })).rate).toBe(0);
    const left = spec(scene({ primary: 'steering', actual: { steering: -0.5 } }));
    expect(left.ch).toBe('steering');
    expect(left.freq).toBe(PULSE_CH.steering.f);
    expect(left.pan).toBeLessThan(0);
    expect(left.rate).toBeCloseTo(spec(scene({ primary: 'steering', actual: { steering: 0.5 } })).rate, 6);
  });
  it('self-paced keeps the end-state cue: faster near the final value, steady inside it', () => {
    const sp = (b: number) => spec(scene({ mode: 'guided-selfpaced', actual: { brake: b }, terminal: { brake: 0.25 }, tolerance: { brake: 0.05 } }));
    expect(sp(0.45).rate).toBeGreaterThan(sp(0.6).rate);
    expect(sp(0.45).freq).toBe(ABOVE_HZ);
    expect(sp(0.26).rate).toBe(0);
    expect(sp(0.26).steady).toBeCloseTo(DEFAULT_CONFIG.terminalCueGain, 6);
  });
  it('only timed guided drills are ever on target (self-paced keeps its steady tone; freeform has no target)', () => {
    expect(spec(scene({ mode: 'guided-selfpaced', actual: { brake: 0.25 }, terminal: { brake: 0.25 }, tolerance: { brake: 0.05 } })).onTarget).toBe(false);
    expect(spec(scene({ actual: { brake: 0.4 } })).onTarget).toBe(false);
  });
  it('only the primary channel is ever named; no primary = silence', () => {
    const s = spec(scene({ primary: 'steering', actual: { brake: 0.8, steering: 0.4, throttle: 0.5 } }));
    expect(s.ch).toBe('steering');
    expect(spec(scene({ primary: null, actual: { brake: 0.8 } })).ch).toBeNull();
  });
});

const B: PulseSpec = { ch: 'brake', rate: 4.33, freq: ABOVE_HZ, gain: 1, steady: 0, bed: 300, bedGain: 0.18, pan: 0, onTarget: false };
const ON: PulseSpec = { ...B, rate: 0, onTarget: true };
function rig() {
  const f = fakeCtx();
  const out = f.ctx.createGain();
  out.connect(f.ctx.destination);
  const v = new PulseVoice(f.ctx, out, { ...DEFAULT_BEEPS });
  const run = (from: number, to: number, s: PulseSpec | ((t: number) => PulseSpec)) => {
    for (let t = from; t < to; t += 0.016) { f.raw.currentTime = t; v.tick(t, typeof s === 'function' ? s(t) : s); }
  };
  return { f, v, run, out };
}
const live = (v: PulseVoice, dest: FakeNode) => v.beeps.filter((b) => (b.node as unknown as FakeNode).reaches(dest));

describe('PulseVoice', () => {
  it('owner defaults: brake classic gate, steering wood, throttle engine pop; every palette sound is available', () => {
    expect(DEFAULT_BEEPS).toEqual({ brake: 'gate', steering: 'wood', throttle: 'pop' });
    expect(BEEP_IDS).toEqual(['gate', 'wood', 'pop', 'blip', 'glass', 'click', 'sensor']);
    for (const id of BEEP_IDS) expect(SOUNDS[id].name).toBeTruthy();
  });
  it('schedules beeps on the audio clock at the live rate, within the lookahead only', () => {
    const { v, run } = rig();
    run(1, 3, B);
    const ts = v.beeps.filter((b) => b.ch === 'brake').map((b) => b.t);
    expect(ts.length).toBeGreaterThan(6);
    for (let i = 1; i < ts.length; i++) expect(ts[i]! - ts[i - 1]!).toBeCloseTo(1 / 4.33, 3);
    expect(Math.max(...ts)).toBeLessThan(3 + PULSE_LOOKAHEAD);
  });
  it('primary-only: when steering takes over, no brake beep sounds after the switch and envelopes never overlap', () => {
    const { f, v, run } = rig();
    const S: PulseSpec = { ...B, ch: 'steering', freq: PULSE_CH.steering.f, rate: 6 };
    const tSwitch = 2.003;
    run(1, 3.5, (t) => (t < tSwitch ? B : S));
    const brake = live(v, f.dest).filter((b) => b.ch === 'brake');
    const steer = live(v, f.dest).filter((b) => b.ch === 'steering');
    expect(steer.length).toBeGreaterThan(5);
    for (const b of brake) { expect(b.t).toBeLessThan(tSwitch); expect(b.end).toBeLessThanOrEqual(tSwitch + 0.016 + 0.006); }
    // Scheduled-ahead brake beeps were disconnected (cancelled), not left to play.
    expect(v.beeps.filter((b) => b.ch === 'brake' && b.t > tSwitch)).toHaveLength(0);
    for (const b of brake) for (const s of steer) expect(b.end <= s.t || s.end <= b.t).toBe(true);
  });
  it('fast alternation between channels never overlaps (gate beeps are long)', () => {
    const { f, v, run } = rig();
    const T: PulseSpec = { ...B, ch: 'throttle', freq: PULSE_CH.throttle.f, rate: 10 };
    run(1, 4, (t) => (Math.floor(t * 7) % 2 ? B : T));
    const all = live(v, f.dest);
    for (const a of all) for (const b of all) if (a.ch !== b.ch) expect(a.end <= b.t || b.end <= a.t).toBe(true);
  });
  it('a single bed, a single steady oscillator and one success dyad, whatever the channel', () => {
    const { f, run } = rig();
    const before = f.nodes.filter((n) => n.kind === 'osc' && n.started[0] === 0).length;
    run(1, 2, B);
    run(2, 3, { ...B, ch: 'steering' });
    run(3, 4, { ...B, ch: 'throttle' });
    expect(before).toBe(4);
    expect(f.nodes.filter((n) => n.kind === 'osc' && n.started[0] === 0)).toHaveLength(4);
  });
  it('entering tolerance (timed guided): future beeps cancelled, the sounding one faded within 20 ms, no steady tone', () => {
    const { f, v, run } = rig();
    run(1, 2, B);
    const t = 2.0;
    f.raw.currentTime = t;
    v.tick(t, { ...B, rate: 0, steady: 0 });
    expect(live(v, f.dest).filter((b) => b.t > t)).toHaveLength(0);
    for (const b of live(v, f.dest)) expect(b.end).toBeLessThanOrEqual(t + 0.02);
    expect((v.steadyGain as unknown as FakeNode).gain.value).toBe(0);
    run(2.016, 3, { ...B, rate: 0, steady: 0 });
    expect(live(v, f.dest).filter((b) => b.t > t)).toHaveLength(0); // silent while on target
    run(3, 4, B);
    expect(live(v, f.dest).filter((b) => b.t > 3).length).toBeGreaterThan(3); // off target: beeps resume
  });
  it('self-paced in tolerance still gets the steady tone, up within 20 ms', () => {
    const { f, v, run } = rig();
    run(1, 2, B);
    const t = 2.0;
    f.raw.currentTime = t;
    v.tick(t, { ...B, rate: 0, steady: 0.6 });
    const st = v.steadyGain as unknown as FakeNode;
    const last = st.gain.log.at(-1)!;
    expect(last.v).toBeCloseTo(0.6);
    expect(last.t + 4 * (last.tc ?? 0)).toBeLessThanOrEqual(t + 0.02 + 1e-9);
  });
  it('over/under flip retriggers at once at the new pitch', () => {
    const { f, v, run } = rig();
    run(1, 2, { ...B, rate: 1.5 });
    const t = 2.05;
    f.raw.currentTime = t;
    v.tick(t, { ...B, rate: 1.5, freq: BELOW_HZ });
    const next = live(v, f.dest).filter((b) => b.t > t - 1e-9);
    expect(next).toHaveLength(1);
    expect(next[0]!.freq).toBe(BELOW_HZ);
    expect(next[0]!.t - t).toBeLessThan(0.015);
  });
  it('a rate jump mid-gate shortens the sounding beep: envelopes never overlap, a gap always remains', () => {
    const { v, run } = rig();
    run(1, 1.1, { ...B, rate: 1.5 }); // a 1.5 Hz gate beep: 333 ms long
    run(1.1, 2, { ...B, rate: 10 });
    const bs = v.beeps;
    expect(bs[0]!.end).toBeLessThan(1.2);
    for (let i = 1; i < bs.length; i++) expect(bs[i]!.t - bs[i - 1]!.end).toBeGreaterThanOrEqual(PULSE_MIN_GAP - 1e-9);
  });
  it('every sound keeps a gap between beeps at every rate', () => {
    for (const snd of BEEP_IDS) for (const rate of [1.5, 4, 10, 16]) {
      const { v, run } = rig();
      v.sounds = { brake: snd, steering: snd, throttle: snd };
      run(1, 2, { ...B, rate });
      const bs = v.beeps;
      for (let i = 1; i < bs.length; i++) expect(bs[i]!.t - bs[i - 1]!.end, `${snd} @ ${rate} Hz`).toBeGreaterThanOrEqual(PULSE_MIN_GAP - 1e-9);
    }
  });
  it('bed off (the default): the position tone stays silent while the beeps play', () => {
    const { v, run } = rig();
    expect(v.bed).toBe(false);
    run(1, 1.5, B);
    expect((v.bedGain as unknown as FakeNode).gain.value).toBe(0);
    expect(v.beeps.length).toBeGreaterThan(0);
    v.bed = true;
    run(1.5, 1.6, B);
    expect((v.bedGain as unknown as FakeNode).gain.value).toBeCloseTo(B.bedGain);
  });
  it('bed off: beeps are raised by the measured loudness gap (4.5 LU) so Pulse still matches Classic; bed on: unchanged', () => {
    expect(20 * Math.log10(BED_OFF_GAIN)).toBeCloseTo(4.5, 5);
    const play = vi.spyOn(SOUNDS[DEFAULT_BEEPS.brake], 'play');
    try {
      const off = rig();
      off.run(1, 1.2, B);
      const gOff = play.mock.calls.at(-1)![4];
      play.mockClear();
      const on = rig();
      on.v.bed = true;
      on.run(1, 1.2, B);
      const gOn = play.mock.calls.at(-1)![4];
      expect(gOn).toBeCloseTo(B.gain * SOUNDS[DEFAULT_BEEPS.brake].g);
      expect(gOff / gOn).toBeCloseTo(BED_OFF_GAIN);
    } finally {
      play.mockRestore();
    }
  });
  it('large rate jumps bypass smoothing; the next beep follows the live rate', () => {
    const { v, run } = rig();
    run(1, 2, { ...B, rate: 1.5 });
    run(2, 3, { ...B, rate: 10 });
    const ts = v.beeps.map((b) => b.t).filter((x) => x > 2.4);
    expect(ts[1]! - ts[0]!).toBeCloseTo(0.1, 3);
  });
  it('halt(): future beeps cancelled, sounding beep, bed and steady fade to 0 within 15 ms', () => {
    const { f, v, run } = rig();
    run(1, 2, B);
    const t = 2;
    v.halt(t);
    expect(live(v, f.dest).filter((b) => b.t > t)).toHaveLength(0);
    for (const b of v.beeps) expect(b.end).toBeLessThanOrEqual(t + 0.015 + 1e-9);
    for (const g of [v.steadyGain, v.bedGain] as unknown as FakeNode[]) expect(g.gain.log.at(-1)).toMatchObject({ kind: 'ramp', v: 0, t: t + 0.015 });
  });
  it('per-channel sound selection changes the recipe (gate is a triangle, glass is FM)', () => {
    const { f, v, run } = rig();
    v.sounds = { brake: 'glass', steering: 'wood', throttle: 'pop' };
    const n0 = f.nodes.length;
    run(1, 1.1, B);
    const oscs = f.nodes.slice(n0).filter((n) => n.kind === 'osc');
    expect(oscs.some((o) => o.type === 'triangle')).toBe(false);
    expect(oscs.length % 2).toBe(0); // carrier + modulator per beep
    const g = rig();
    const m0 = g.f.nodes.length;
    g.run(1, 1.1, B);
    expect(g.f.nodes.slice(m0).filter((n) => n.kind === 'osc').every((o) => o.type === 'triangle')).toBe(true);
  });
  it('dispose stops the continuous oscillators', () => {
    const { f, v } = rig();
    v.dispose();
    expect(f.nodes.filter((n) => n.kind === 'osc').every((o) => o.stopped.length > 0)).toBe(true);
  });
  it('steady tone pitch is the in-tolerance pitch', () => {
    const { v } = rig();
    expect((v.steadyGain as unknown as FakeNode).out.length).toBe(1);
    expect(IN_TOL_HZ).toBeCloseTo(523.25);
  });

  const green = (v: PulseVoice) => (v.successGain as unknown as FakeNode).gain;
  it('success tone: a soft major-third dyad, one timbre for every channel, unlike the beeps and the alerts', () => {
    expect(SUCCESS_HZ).toHaveLength(2);
    expect(SUCCESS_HZ[1]! / SUCCESS_HZ[0]!).toBeCloseTo(2 ** (4 / 12), 3); // major third
    for (const hz of SUCCESS_HZ) {
      expect(hz).toBeGreaterThanOrEqual(500);
      expect(hz).toBeLessThanOrEqual(750);
      for (const other of [ABOVE_HZ, BELOW_HZ, IN_TOL_HZ, ...Object.values(PULSE_CH).map((c) => c.f)]) expect(Math.abs(hz - other)).toBeGreaterThan(20);
    }
    const { f, v } = rig();
    const oscs = f.nodes.filter((n) => n.kind === 'osc' && n.reaches(v.successGain as unknown as FakeNode));
    expect(oscs.map((o) => o.frequency.value).sort()).toEqual([...SUCCESS_HZ].sort());
    expect(oscs.every((o) => o.type === 'sine')).toBe(true);
  });
  it('success tone sounds only while on target: after the beep is cut, a slow fade in; level SUCCESS_DB below the beeps', () => {
    expect(SUCCESS_IN).toBeGreaterThanOrEqual(0.08); expect(SUCCESS_IN).toBeLessThanOrEqual(0.12);
    expect(SUCCESS_OUT).toBeGreaterThanOrEqual(0.08); expect(SUCCESS_OUT).toBeLessThanOrEqual(0.12);
    expect(SUCCESS_DB).toBe(-6);
    expect(20 * Math.log10(SUCCESS_GAIN / SUCCESS_REF)).toBeCloseTo(SUCCESS_DB, 6);
    const { f, v, run } = rig();
    run(1, 2, B);
    expect(green(v).value).toBe(0); // off target: beeps only
    const t = 2.0;
    f.raw.currentTime = t;
    v.tick(t, ON);
    const beepEnd = Math.max(...live(v, f.dest).map((b) => b.end));
    const ramp = green(v).log.filter((l) => l.kind === 'ramp').at(-1)!;
    expect(ramp.v).toBeCloseTo(SUCCESS_GAIN);
    expect(ramp.t - SUCCESS_IN).toBeGreaterThanOrEqual(beepEnd - 1e-9); // no overlap with the cut beep
    expect(ramp.t - t).toBeLessThanOrEqual(SUCCESS_IN + 0.01);
    run(2.016, 3, ON);
    expect(green(v).value).toBeCloseTo(SUCCESS_GAIN); // held for as long as the input stays in
    expect(live(v, f.dest).filter((b) => b.t > t)).toHaveLength(0);
  });
  it('success tone stops on leaving: fades out, and the first beep starts only after it is gone (no overlap)', () => {
    const { f, v, run } = rig();
    run(1, 2, ON);
    const t = 2.0;
    f.raw.currentTime = t;
    run(t, 3, B);
    const out = green(v).log.filter((l) => l.kind === 'ramp').at(-1)!;
    expect(out).toMatchObject({ v: 0 });
    expect(out.t).toBeCloseTo(t + SUCCESS_OUT, 6);
    const first = live(v, f.dest).filter((b) => b.t >= t)[0]!;
    expect(first.t).toBeGreaterThanOrEqual(out.t + PULSE_MIN_GAP - 1e-9);
    expect(first.t - t).toBeLessThan(SUCCESS_OUT + 0.03); // the beeps are back promptly
  });
  it('the Success tone switch off: silence on target, as before', () => {
    const { v, run } = rig();
    expect(v.success).toBe(true); // on by default
    v.success = false;
    run(1, 2, ON);
    expect(green(v).value).toBe(0);
    expect(v.beeps).toHaveLength(0);
  });
  it('halt() (stop, silence, mute, out of view) fades the success tone to 0 within 15 ms', () => {
    const { v, run } = rig();
    run(1, 2, ON);
    v.halt(2);
    expect(green(v).log.at(-1)).toMatchObject({ kind: 'ramp', v: 0, t: 2.015 });
    run(2, 2.1, ON); // still on target after the halt (a resume): the tone comes back
    expect(green(v).log.at(-1)).toMatchObject({ kind: 'ramp', v: SUCCESS_GAIN });
  });
  it('the success tone sits under the duck with the beeps; dispose stops its oscillators', () => {
    const { f, v, out } = rig();
    expect((v.successGain as unknown as FakeNode).reaches(out as unknown as FakeNode)).toBe(true);
    v.dispose();
    expect(f.nodes.filter((n) => n.kind === 'osc').every((o) => o.stopped.length > 0)).toBe(true);
  });
});
