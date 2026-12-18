import { describe, expect, it } from 'vitest';
import { MAX_GAIN } from '../synth/mapping';
import { outputLatencyMs } from '../synth/env';
import { fakeCtx } from './fakeCtx';
import { ABOVE_HZ, ALERT_SPECS, BELOW_HZ, EARCON_SPEC, IN_TOL_HZ } from './plan';
import { DEFAULT_BEEPS } from './beeps';
import { SUCCESS_GAIN } from './PulseVoice';
import type { FakeNode } from './fakeCtx';
import { SonifyEngine } from './SonifyEngine';
import type { AlertKind, AudioScene } from './types';

const scene = (brake: number | null, nowMs = performance.now(), o: Partial<AudioScene> = {}): AudioScene => ({
  mode: 'freeform', primary: 'brake', actual: { brake, steering: null, throttle: null }, nowMs, ...o,
});
/** Classic continuous style (the pulse style has its own suite below). */
async function setup() {
  const f = fakeCtx();
  const e = new SonifyEngine(() => f.ctx);
  e.setTones({ style: 'continuous' });
  await e.unlock();
  return { f, e, master: f.nodes[1], duck: f.nodes[2], bus: f.nodes[3] };
}
const levels = (f: ReturnType<typeof fakeCtx>) => f.nodes.filter((n) => n.kind === 'gain' && n.out.some((o) => o === f.nodes[2]));

describe('SonifyEngine', () => {
  it('is lazy; update/alert before unlock are no-ops', async () => {
    const f = fakeCtx();
    let made = 0;
    const e = new SonifyEngine(() => (made++, f.ctx));
    e.update(scene(0.5));
    e.alert({ kind: 'overlap', atMs: 0 });
    expect(made).toBe(0);
    expect(e.state).toBe('locked');
    await e.unlock();
    expect(e.state).toBe('running');
  });
  it('suspend() really suspends the context (preview audio off); unlock resumes it; no-op while locked or disposed', async () => {
    const locked = new SonifyEngine(() => fakeCtx().ctx);
    await locked.suspend();
    expect(locked.state).toBe('locked');
    const { f, e } = await setup();
    const seen: string[] = [];
    e.onState((s) => seen.push(s));
    await e.suspend();
    expect(f.raw.state).toBe('suspended');
    expect(e.state).toBe('suspended');
    expect(seen.at(-1)).toBe('suspended');
    await e.unlock();
    expect(e.state).toBe('running');
    await e.dispose();
    await e.suspend();
    expect(e.state).toBe('closed');
  });
  it('caps and mutes master; defaults conservative', async () => {
    const { e, master } = await setup();
    expect(master.gain.value).toBeLessThanOrEqual(0.15);
    e.setVolume(9);
    expect(e.volume).toBe(MAX_GAIN);
    expect(master.gain.value).toBe(MAX_GAIN);
    e.setMuted(true);
    expect(master.gain.value).toBe(0);
  });
  it('null actual silences the channel; value sounds it', async () => {
    const { f, e } = await setup();
    e.update(scene(0.5));
    const brakeLevel = levels(f)[0];
    expect(brakeLevel.gain.value).toBeGreaterThan(0);
    e.update(scene(null));
    expect(brakeLevel.gain.value).toBe(0);
  });
  it('stop(): every tone ramps to 0 within 10-20 ms (no click), from the current level', async () => {
    const { f, e } = await setup();
    e.update(scene(0.5));
    const lv = levels(f)[0]!;
    const t0 = f.raw.currentTime;
    e.stop();
    expect(lv.gain.calls.at(-1)).toEqual(['ramp', 0]);
    const dt = lv.gain.rampEnds.at(-1)! - t0;
    expect(dt).toBeGreaterThanOrEqual(0.01);
    expect(dt).toBeLessThanOrEqual(0.02);
  });
  it('records control-update latency once per distinct timestamp', async () => {
    const { e } = await setup();
    const t = performance.now() - 7;
    e.update(scene(0.5, t));
    e.update(scene(0.5, t));
    expect(e.latency.summary().count).toBe(1);
    expect(e.latency.summary().max).toBeGreaterThanOrEqual(7);
  });
  it('duck lowers tones ~12 dB and restores; alerts bypass the duck', async () => {
    const { f, e, duck } = await setup();
    e.duck(true);
    expect(duck.gain.value).toBeCloseTo(10 ** (-12 / 20), 3);
    e.update(scene(0.5));
    const tone = f.nodes.find((n) => n.kind === 'osc' && n.started.length)!;
    expect(tone.reaches(duck)).toBe(true);
    const before = f.nodes.length;
    e.alert({ kind: 'overlap', atMs: performance.now() });
    const alertOscs = f.nodes.slice(before).filter((n) => n.kind === 'osc');
    expect(alertOscs.length).toBeGreaterThan(0);
    for (const o of alertOscs) { expect(o.reaches(duck)).toBe(false); expect(o.reaches(f.dest)).toBe(true); }
    e.duck(false);
    expect(duck.gain.value).toBe(1);
  });
  it('each alert kind schedules distinct params; overlap starts immediately', async () => {
    const { f, e } = await setup();
    const seen = new Set<string>();
    for (const kind of Object.keys(ALERT_SPECS) as AlertKind[]) {
      const before = f.nodes.length;
      e.alert({ kind, atMs: performance.now() });
      const oscs = f.nodes.slice(before).filter((n) => n.kind === 'osc');
      expect(oscs).toHaveLength(ALERT_SPECS[kind].notes.length);
      expect(oscs[0].started[0]).toBe(f.raw.currentTime);
      seen.add(oscs.map((o) => `${o.type}:${o.frequency.value}:${o.started[0]}`).join('|'));
    }
    expect(seen.size).toBe(7);
    expect(e.alertLatency.summary().count).toBe(7);
  });
  it('radio blip: short (<150 ms) tones on the alert bus (not ducked), queued after a sounding alert, not counted as an alert', async () => {
    const { f, e, duck, bus } = await setup();
    const last = (s: typeof EARCON_SPEC) => Math.max(...s.notes.map((n) => n.atMs + n.durMs));
    expect(last(EARCON_SPEC)).toBeLessThan(150);
    let before = f.nodes.length;
    const ms = e.earcon().ms;
    let oscs = f.nodes.slice(before).filter((n) => n.kind === 'osc');
    expect(oscs).toHaveLength(EARCON_SPEC.notes.length);
    for (const o of oscs) { expect(o.reaches(bus)).toBe(true); expect(o.reaches(duck)).toBe(false); }
    expect(oscs[0]!.started[0]).toBe(f.raw.currentTime);
    expect(ms).toBeGreaterThanOrEqual(last(EARCON_SPEC));
    expect(ms).toBeLessThan(300);
    expect(e.alertLatency.summary().count).toBe(0);
    // After a round-end alert, the blip waits for the alert to finish instead of overlapping it.
    e.alert({ kind: 'round-end', atMs: performance.now() });
    before = f.nodes.length;
    const ms2 = e.earcon().ms;
    oscs = f.nodes.slice(before).filter((n) => n.kind === 'osc');
    expect(oscs[0]!.started[0]).toBeGreaterThanOrEqual(f.raw.currentTime + last(ALERT_SPECS['round-end']) / 1000);
    expect(ms2).toBeGreaterThan(last(ALERT_SPECS['round-end']) + last(EARCON_SPEC));
  });
  it('test tone: a short 440 Hz beep on the alert bus of the session context; a no-op while locked', async () => {
    expect(new SonifyEngine(() => fakeCtx().ctx).testTone()).toBe(false);
    const { f, e, bus } = await setup();
    const before = f.nodes.length;
    expect(e.testTone()).toBe(true);
    const oscs = f.nodes.slice(before).filter((n) => n.kind === 'osc');
    expect(oscs).toHaveLength(1);
    expect(oscs[0]!.frequency.value).toBe(440);
    expect(oscs[0]!.reaches(bus)).toBe(true);
    expect(e.alertLatency.summary().count).toBe(0);
  });
  it('radio blip is a no-op (0 ms) before unlock or after dispose', async () => {
    expect(new SonifyEngine(() => fakeCtx().ctx).earcon().ms).toBe(0);
    const { e } = await setup();
    await e.dispose();
    expect(e.earcon().ms).toBe(0);
  });
  it('radio blip is silent and not waited for while muted or at zero volume', async () => {
    const { f, e } = await setup();
    e.setMuted(true);
    const before = f.nodes.length;
    expect(e.earcon().ms).toBe(0);
    expect(f.nodes.length).toBe(before);
    e.setMuted(false);
    e.setVolume(0);
    expect(e.earcon().ms).toBe(0);
  });
  it('radio blip handle stops its oscillators now, and frees the bus for later blips', async () => {
    const { f, e } = await setup();
    const before = f.nodes.length;
    const h = e.earcon();
    const oscs = f.nodes.slice(before).filter((n) => n.kind === 'osc');
    h.stop();
    for (const o of oscs) expect(o.stopped.at(-1)).toBe(f.raw.currentTime);
    expect(() => h.stop()).not.toThrow();
    const n2 = f.nodes.length;
    e.earcon();
    expect(f.nodes.slice(n2).filter((n) => n.kind === 'osc')[0]!.started[0]).toBe(f.raw.currentTime);
  });
  it('dispose stops, closes once, later calls are safe', async () => {
    const { f, e } = await setup();
    await e.dispose();
    await e.dispose();
    expect(f.raw.state).toBe('closed');
    expect(f.nodes.filter((n) => n.kind === 'osc').every((n) => n.stopped.length >= 1)).toBe(true);
    expect(() => { e.update(scene(0.5)); e.alert({ kind: 'overlap', atMs: 0 }); e.duck(true); }).not.toThrow();
  });
});

describe('latency, interrupted, visibility', () => {
  it('reports base+output latency or unknown', async () => {
    const { f, e } = await setup();
    expect(e.audioLatency().totalMs).toBe(10);
    (f.raw as unknown as { outputLatency: number }).outputLatency = 0.03;
    expect(e.audioLatency()).toMatchObject({ baseLatencyMs: 10, outputLatencyMs: 30, totalMs: 40 });
    delete (f.raw as { baseLatency?: number }).baseLatency;
    (f.raw as unknown as { outputLatency?: number }).outputLatency = undefined;
    expect(e.audioLatency().totalMs).toBeNull();
    expect(outputLatencyMs(null)).toBeNull();
  });
  it('treats interrupted like suspended and surfaces it', async () => {
    const { f, e } = await setup();
    const seen: string[] = [];
    e.onState((s) => seen.push(s));
    f.raw.state = 'interrupted';
    f.raw.onstatechange?.();
    expect(e.state).toBe('suspended');
    expect(e.interrupted).toBe(true);
    expect(seen).toContain('suspended');
    f.raw.state = 'running';
    expect(e.interrupted).toBe(false);
  });
  it('first unlock: stays "locked" (never a transient "suspended") until resume() settles', async () => {
    const f = fakeCtx();
    let done!: () => void;
    f.raw.resume = () => new Promise<void>((r) => { done = () => { f.raw.state = 'running'; f.raw.onstatechange?.(); r(); }; });
    const e = new SonifyEngine(() => f.ctx);
    const seen: string[] = [];
    e.onState((s) => seen.push(s));
    const p = e.unlock();
    expect(e.state).toBe('locked'); // a fresh context reports 'suspended' until resume resolves
    expect(e.context).not.toBeNull(); // clips may already use it
    done();
    await p;
    expect(e.state).toBe('running');
    expect(seen).not.toContain('suspended');
    // A later resume (preview audio back on) reports the real state while it runs.
    await e.suspend();
    let again!: () => void;
    f.raw.resume = () => new Promise<void>((r) => { again = r; });
    const p2 = e.unlock();
    expect(e.state).toBe('suspended');
    again(); await p2;
  });
  it('unlock survives a throwing resume', async () => {
    const f = fakeCtx();
    f.raw.resume = async () => { throw new Error('InvalidStateError'); };
    const e = new SonifyEngine(() => f.ctx);
    await expect(e.unlock()).resolves.toBeUndefined();
    expect(e.state).toBe('suspended');
  });
  it('reports backgroundRisk when hidden and notifies', async () => {
    const f = fakeCtx();
    const fns: Array<() => void> = [];
    const doc = { hidden: false, addEventListener: (_: string, fn: () => void) => void fns.push(fn), removeEventListener: () => {} };
    const e = new SonifyEngine(() => f.ctx, {}, doc);
    const seen: boolean[] = [];
    e.onBackgroundRisk((r) => seen.push(r));
    expect(e.backgroundRisk).toBe(false);
    doc.hidden = true;
    fns.forEach((fn) => fn());
    expect(e.backgroundRisk).toBe(true);
    expect(seen).toEqual([true]);
  });
});

describe('session mute (Disable sound, ADR 0013)', () => {
  it('schedules no alert, tone, pulse or test tone while muted; reports and emits the change; unmuting resumes', async () => {
    const f = fakeCtx();
    const e = new SonifyEngine(() => f.ctx);
    await e.unlock();
    const seen: boolean[] = [];
    e.onState(() => seen.push(e.muted));
    expect(e.muted).toBe(false);
    e.setMuted(true);
    expect([e.muted, seen]).toEqual([true, [true]]);
    expect(e.state).toBe('running'); // a mute, not a suspend: no "audio paused" path
    const nodes = f.nodes.length;
    e.alert({ kind: 'round-start', atMs: performance.now() });
    for (let t = 1; t < 2; t += 0.016) {
      f.raw.currentTime = t;
      e.update({ mode: 'guided-deviation', primary: 'brake', actual: { brake: 0.45, steering: null, throttle: null }, desired: { brake: 0.3 }, tolerance: { brake: 0.05 }, nowMs: t * 1000 });
    }
    expect(e.testTone()).toBe(false);
    expect(e.previewBeeps('brake', 'gate')).toBe(false);
    expect([e.alertLatency.summary().count, e.latency.summary().count, e.pulseLog().filter((b) => b.t >= 1)]).toEqual([0, 0, []]);
    expect(f.nodes.length).toBe(nodes); // nothing created: nothing scheduled
    e.setMuted(false);
    expect(seen).toEqual([true, false]);
    e.alert({ kind: 'round-start', atMs: performance.now() });
    for (let t = 2; t < 3; t += 0.016) {
      f.raw.currentTime = t;
      e.update({ mode: 'guided-deviation', primary: 'brake', actual: { brake: 0.45, steering: null, throttle: null }, desired: { brake: 0.3 }, tolerance: { brake: 0.05 }, nowMs: t * 1000 });
    }
    expect(e.alertLatency.summary().count).toBe(1);
    expect(e.pulseLog().filter((b) => b.t >= 2).length).toBeGreaterThan(0);
    expect(e.testTone()).toBe(true);
  });
  it('muting stops alert and test-tone oscillators already scheduled (no late note after unmute)', async () => {
    const f = fakeCtx();
    const e = new SonifyEngine(() => f.ctx);
    await e.unlock();
    const before = f.nodes.length;
    e.alert({ kind: 'session-complete', atMs: performance.now() });
    e.testTone();
    const oscs = f.nodes.slice(before).filter((n) => n.kind === 'osc');
    expect(oscs.length).toBeGreaterThan(1);
    const late = oscs.map((o) => o.stopped.at(-1)!);
    f.raw.currentTime = 0.05;
    e.setMuted(true);
    oscs.forEach((o, i) => expect(o.stopped.at(-1), String(i)).toBeLessThan(late[i]!));
    for (const o of oscs) expect(o.stopped.at(-1)).toBeLessThanOrEqual(0.05 + 1e-9);
  });
  it('muting halts tones already sounding', async () => {
    const { f, e } = await setup();
    e.update(scene(0.5));
    const lvl = levels(f)[0]!;
    expect(lvl.gain.value).toBeGreaterThan(0);
    e.setMuted(true);
    expect(lvl.gain.value).toBe(0);
  });
});

describe('Pulse style (default)', () => {
  const dev = (brake: number, desired: number, nowMs = performance.now(), mode: AudioScene['mode'] = 'guided-deviation'): AudioScene => ({
    mode, primary: 'brake', actual: { brake, steering: null, throttle: null }, desired: { brake: desired }, tolerance: { brake: 0.05 }, nowMs,
  });
  async function pulse() {
    const f = fakeCtx();
    let made = 0, resumed = 0;
    const res = f.raw.resume;
    f.raw.resume = async () => { resumed++; await res(); };
    const e = new SonifyEngine(() => (made++, f.ctx));
    await e.unlock();
    const run = (from: number, to: number, sc: (t: number) => AudioScene) => {
      for (let t = from; t < to; t += 0.016) { f.raw.currentTime = t; e.update(sc(t)); }
    };
    return { f, e, run, master: f.nodes[1]!, duck: f.nodes[2]!, bus: f.nodes[3]!, made: () => made, resumed: () => resumed };
  }
  it('is the default, with the owner beep sounds', () => {
    expect(new SonifyEngine(() => fakeCtx().ctx).tones).toEqual({ style: 'pulse', sounds: DEFAULT_BEEPS, bed: false });
  });
  it('a limiter sits between the master and the output', async () => {
    const { f, master } = await pulse();
    const lim = f.nodes.find((n) => n.kind === 'comp')!;
    expect(master.out).toEqual([lim]);
    expect(lim.out).toEqual([f.dest]);
    expect(lim.ratio.value).toBeGreaterThanOrEqual(12);
  });
  it('guided drill at +15 pp: high-pitched beeps at ~4.3 Hz, through the duck', async () => {
    const { e, f, run, duck } = await pulse();
    run(1, 3, (t) => dev(0.45, 0.3, t * 1000));
    const log = e.pulseLog().filter((b) => b.t > 1.5);
    expect(log.length).toBeGreaterThan(4);
    expect(log.every((b) => b.ch === 'brake' && b.freq === ABOVE_HZ)).toBe(true);
    expect(log[2]!.t - log[1]!.t).toBeCloseTo(1 / 4.333, 2);
    const beepOsc = f.nodes.filter((n) => n.kind === 'osc' && n.type === 'triangle' && n.started[0]! > 1.5);
    expect(beepOsc.length).toBeGreaterThan(0);
    expect(beepOsc.every((o) => o.reaches(duck))).toBe(true);
    // guided-dual is mapping B too
    const g = await pulse();
    g.run(1, 2, (t) => dev(0.45, 0.3, t * 1000, 'guided-dual'));
    expect(g.e.pulseLog().every((b) => b.freq === ABOVE_HZ)).toBe(true);
  });
  it('on target the success tone plays (Pulse); stop, silence, mute and the Success tone switch turn it off', async () => {
    for (const how of ['stop', 'silence', 'mute', 'switch'] as const) {
      const { e, run } = await pulse();
      const green = () => (e as unknown as { pulse: { successGain: FakeNode } }).pulse.successGain.gain;
      run(1, 2, (t) => dev(0.31, 0.3, t * 1000));
      expect(green().value, how).toBeCloseTo(SUCCESS_GAIN);
      if (how === 'stop') e.stop();
      else if (how === 'silence') e.silence();
      else if (how === 'mute') e.setMuted(true);
      else e.setTones({ success: false });
      if (how === 'switch') run(2, 2.5, (t) => dev(0.31, 0.3, t * 1000));
      expect(green().log.at(-1), how).toMatchObject({ kind: 'ramp', v: 0 });
      expect(green().value, how).toBe(0);
    }
    const { e } = await pulse();
    expect(e.tones.success ?? true).toBe(true); // on by default
  });
  it('on target (timed guided) no beeps and no tone (Success tone off: silent); off target beeps resume; alerts still play', async () => {
    const { e, f, run, bus } = await pulse();
    e.setTones({ success: false });
    run(1, 2, (t) => dev(0.45, 0.3, t * 1000));
    run(2, 4, (t) => dev(0.31, 0.3, t * 1000));
    expect(e.pulseLog().filter((b) => b.t > 2.02)).toHaveLength(0);
    for (const b of e.pulseLog()) expect(b.end).toBeLessThanOrEqual(2.02);
    const green = (e as unknown as { pulse: { successGain: FakeNode } }).pulse.successGain;
    expect(green.gain.value).toBe(0);
    // Silence never hides an alert: source loss has its own sound (on the alert bus, outside the duck).
    const before = f.nodes.length;
    e.alert({ kind: 'source-lost', atMs: performance.now() });
    const oscs = f.nodes.slice(before).filter((n) => n.kind === 'osc');
    expect(oscs).toHaveLength(3);
    for (const o of oscs) expect(o.reaches(bus)).toBe(true);
    run(4, 5, (t) => dev(0.15, 0.3, t * 1000));
    const back = e.pulseLog().filter((b) => b.t > 4);
    expect(back.length).toBeGreaterThan(2);
    expect(back.every((b) => b.freq === BELOW_HZ)).toBe(true);
  });
  it('self-paced on target plays the same success chord in Pulse (the switch governs it); never the old steady tone', async () => {
    const sp = (b: number, t: number): AudioScene => ({ mode: 'guided-selfpaced', primary: 'brake', actual: { brake: b, steering: null, throttle: null }, terminal: { brake: 0.25 }, tolerance: { brake: 0.05 }, nowMs: t });
    const { e, f, run } = await pulse();
    const green = () => (e as unknown as { pulse: { successGain: FakeNode } }).pulse.successGain.gain;
    run(1, 2, (t) => sp(0.26, t * 1000));
    expect(green().value).toBeCloseTo(SUCCESS_GAIN);
    expect(f.nodes.filter((n) => n.kind === 'osc' && n.frequency.value === IN_TOL_HZ)).toHaveLength(0);
    e.setTones({ success: false });
    run(2, 2.5, (t) => sp(0.26, t * 1000));
    expect(green().value).toBe(0);
  });
  it('Classic continuous is unchanged: a steady in-tolerance tone', async () => {
    const { e, f, run, duck } = await pulse();
    e.setTones({ style: 'continuous' });
    run(1, 2, (t) => dev(0.31, 0.3, t * 1000));
    const cue = f.nodes.filter((n) => n.kind === 'osc' && n.frequency?.value === IN_TOL_HZ);
    expect(cue.length).toBeGreaterThan(0);
    expect(f.nodes.filter((n) => n.kind === 'gain' && n.out.includes(duck) && n.gain.value > 0).length).toBeGreaterThan(0);
  });
  it('duck lowers pulses; alerts still play over them, outside the duck', async () => {
    const { e, f, run, duck, bus } = await pulse();
    run(1, 1.5, (t) => dev(0.45, 0.3, t * 1000));
    e.duck(true);
    expect(duck.gain.value).toBeCloseTo(10 ** (-12 / 20), 3);
    const before = f.nodes.length;
    e.alert({ kind: 'overlap', atMs: performance.now() });
    const oscs = f.nodes.slice(before).filter((n) => n.kind === 'osc');
    expect(oscs).toHaveLength(3);
    for (const o of oscs) { expect(o.reaches(bus)).toBe(true); expect(o.reaches(duck)).toBe(false); }
  });
  it('stop() and silence() cancel future beeps and fade within 15 ms', async () => {
    for (const how of ['stop', 'silence'] as const) {
      const { e, f, run } = await pulse();
      run(1, 2, (t) => dev(0.45, 0.3, t * 1000));
      const t = f.raw.currentTime;
      e[how]();
      expect(e.pulseLog().filter((b) => b.t > t)).toHaveLength(0);
      for (const b of e.pulseLog()) expect(b.end).toBeLessThanOrEqual(t + 0.015 + 1e-9);
    }
  });
  it('style and sound switches rebuild the voices on the same context, with no new gesture', async () => {
    const { e, f, run, made, resumed, duck } = await pulse();
    run(1, 1.5, (t) => dev(0.45, 0.3, t * 1000));
    const pulseOscs = f.nodes.filter((n) => n.kind === 'osc' && n.started[0] === 0);
    e.setTones({ style: 'continuous' });
    expect(pulseOscs.every((o) => o.stopped.length > 0)).toBe(true);
    expect(e.tones.style).toBe('continuous');
    run(1.5, 2, (t) => dev(0.45, 0.3, t * 1000));
    expect(e.pulseLog()).toHaveLength(0);
    const levels = f.nodes.filter((n) => n.kind === 'gain' && n.out.includes(duck) && n.gain.value > 0);
    expect(levels.length).toBeGreaterThan(0); // continuous voices sound
    e.setTones({ style: 'pulse', sounds: { ...DEFAULT_BEEPS, brake: 'glass' } });
    const n0 = f.nodes.length;
    run(2, 2.5, (t) => dev(0.45, 0.3, t * 1000));
    const oscs = f.nodes.slice(n0).filter((n) => n.kind === 'osc' && n.started[0]! > 0);
    expect(oscs.length).toBeGreaterThan(0);
    expect(oscs.some((o: FakeNode) => o.type === 'triangle')).toBe(false);
    expect(made()).toBe(1);
    expect(resumed()).toBe(1);
    expect(e.state).toBe('running');
  });
  it('previewBeeps plays a few beeps of the chosen sound on the session context; false while locked', async () => {
    expect(new SonifyEngine(() => fakeCtx().ctx).previewBeeps('steering', 'wood')).toBe(false);
    const { e, f, master } = await pulse();
    const n0 = f.nodes.length;
    expect(e.previewBeeps('brake', 'gate')).toBe(true);
    const oscs = f.nodes.slice(n0).filter((n) => n.kind === 'osc');
    expect(oscs.length).toBeGreaterThanOrEqual(3);
    expect(oscs.every((o) => o.type === 'triangle' && o.reaches(master))).toBe(true);
  });
  it('a preview is cancelled by stop(), silence(), a tones change and a new preview (which replaces it, no overlap)', async () => {
    for (const how of ['stop', 'silence', 'tones'] as const) {
      const { e, f } = await pulse();
      e.previewBeeps('brake', 'gate');
      f.raw.currentTime += 0.3; // second beep sounding, two still to come
      const t = f.raw.currentTime;
      if (how === 'tones') e.setTones({ sounds: { ...DEFAULT_BEEPS, brake: 'wood' } }); else e[how]();
      expect(e.previewLog().filter((b) => b.t > t)).toHaveLength(0);
      for (const b of e.previewLog()) expect(b.end).toBeLessThanOrEqual(t + 0.015 + 1e-9);
    }
    const { e, f } = await pulse();
    e.previewBeeps('brake', 'gate');
    f.raw.currentTime += 0.3;
    e.previewBeeps('steering', 'wood');
    const log = e.previewLog();
    expect(log.filter((b) => b.ch === 'brake' && b.t > f.raw.currentTime)).toHaveLength(0);
    for (let i = 1; i < log.length; i++) expect(log[i]!.t).toBeGreaterThanOrEqual(log[i - 1]!.end);
    expect(log.filter((b) => b.ch === 'steering')).toHaveLength(4);
  });
  it('bed switch: tones.bed (default off) reaches the pulse voice without a rebuild', async () => {
    const { e, f, run } = await pulse();
    expect(e.tones.bed).toBe(false);
    run(1, 1.2, (t) => dev(0.45, 0.3, t * 1000));
    const bed = (e as unknown as { pulse: { bedGain: FakeNode } }).pulse.bedGain;
    expect(bed.gain.value).toBe(0); // beeps only by default
    const n = f.nodes.length;
    e.setTones({ bed: true });
    run(1.2, 1.5, (t) => dev(0.45, 0.3, t * 1000));
    expect(bed.gain.value).toBeGreaterThan(0);
    expect(f.nodes.slice(n).filter((x) => x.kind === 'osc' && x.started[0] === 0)).toHaveLength(0); // no rebuild
    expect(e.tones.bed).toBe(true);
  });
  it('dispose stops the pulse voice', async () => {
    const { e, f } = await pulse();
    await e.dispose();
    expect(f.nodes.filter((n) => n.kind === 'osc' && n.started[0] === 0).every((n) => n.stopped.length >= 1)).toBe(true);
  });
});
