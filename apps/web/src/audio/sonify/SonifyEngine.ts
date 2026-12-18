// Web Audio realisation of ScenePlanner output. All musical decisions live in plan.ts.
import { DEFAULT_GAIN, LatencyStats, clampGain } from '../synth/mapping';
import { VisibilityGuard, outputLatencyMs, type VisibilityLike } from '../synth/env';
import type { CtxLike, EngineState } from '../synth/ToneEngine';
import type { Axis } from '../../input/types';
import { ALERT_SPECS, EARCON_SPEC, PULSE_CH, ScenePlanner, VOICE_IDS, pulseScene, pulseSpec, type SonifyConfig, type VoiceId, type VoiceParams } from './plan';
import { DEFAULT_BEEPS, SOUNDS, type BeepId, type BeepSounds } from './beeps';
import { PULSE_TRIM, PulseVoice, cutBeeps, type Beep } from './PulseVoice';
import type { AudioAlert, AudioScene } from './types';
import type { AlertSpec } from './plan';

const TC = 0.02; // param glide (s)
const TC_FREQ = 0.015;
const STOP_S = 0.015; // stop(): ramp to silence
const DUCK_GAIN = 10 ** (-12 / 20); // -12 dB while speech plays
const DUCK_TC = 0.06;
const VOICE_SCALE = 0.5; // headroom: several voices may sum
const ALERT_BUS = 0.6;
const ROUGH_HZ = 40; // 30-70 Hz AM is perceived as roughness
const PARTIAL_MAX = 0.5;
/** How long the Device "Test tone" sounds (ms). */
export const TEST_TONE_MS = 300;
const TEST_TONE: AlertSpec = { wave: 'sine', gain: 0.8, notes: [{ freq: 440, atMs: 0, durMs: TEST_TONE_MS }] };
const EARCON_GAP = 0.03; // s of silence between a sounding alert and the radio blip
const PREVIEW_BEEPS = 4;
const PREVIEW_HZ = 4;
const PREVIEW_CUT = 0.005; // s: a replaced preview fades out this fast

/** The AudioContext surface the session engine uses (injectable for tests). */
export type SonifyCtx = CtxLike & Pick<AudioContext, 'sampleRate' | 'createBiquadFilter' | 'createStereoPanner' | 'createDynamicsCompressor' | 'createBuffer' | 'createBufferSource'>;
/** Tone style: Pulse (beeps, default) or Classic continuous. */
export type ToneStyle = 'pulse' | 'continuous';
export const TONE_STYLES: readonly ToneStyle[] = ['pulse', 'continuous'];
/** bed: the position tone under the beeps (Pulse only). success: the on-target success tone (Pulse only; absent = on). */
export type Tones = { style: ToneStyle; sounds: BeepSounds; bed: boolean; success?: boolean };
export const DEFAULT_TONES: Tones = { style: 'pulse', sounds: DEFAULT_BEEPS, bed: false };

type Voice = { osc: OscillatorNode; osc2: OscillatorNode; g2: GainNode; body: GainNode; rough: OscillatorNode; roughD: GainNode; pulse: GainNode; pul: OscillatorNode; pulD: GainNode; level: GainNode };

export class SonifyEngine {
  readonly latency = new LatencyStats(2000); // scene.nowMs -> parameter update scheduled
  readonly alertLatency = new LatencyStats(200); // alert.atMs -> alert scheduled
  readonly planner: ScenePlanner;
  private ctx: SonifyCtx | null = null;
  private master: GainNode | null = null;
  private duckNode: GainNode | null = null;
  private bus: GainNode | null = null;
  private voices = new Map<VoiceId, Voice>();
  private pulse: PulseVoice | null = null;
  private tone: Tones = { ...DEFAULT_TONES, sounds: { ...DEFAULT_BEEPS } };
  private preview: Beep[] = [];
  private vol = DEFAULT_GAIN;
  private muted_ = false;
  private lastNow = NaN;
  private busFreeAt = 0; // ctx time when the last scheduled one-shot ends
  private oneShots = new Set<OscillatorNode>(); // alert, test-tone and blip oscillators not yet ended
  private disposed = false;
  private firstResume = false;
  private listeners = new Set<(s: EngineState) => void>();

  private vis: VisibilityGuard;
  constructor(private factory: () => SonifyCtx = () => new AudioContext() as SonifyCtx, cfg: Partial<SonifyConfig> = {}, doc?: VisibilityLike) {
    this.planner = new ScenePlanner(cfg);
    this.vis = new VisibilityGuard(doc);
  }
  /** True when the tab is hidden: input polling/audio updates may be throttled (unverified). */
  get backgroundRisk() { return this.vis.backgroundRisk; }
  onBackgroundRisk(fn: (risk: boolean) => void) { return this.vis.subscribe(fn); }
  /** Safari 'interrupted': reported as 'suspended' by `state`; this flag lets the UI say so. */
  get interrupted() { return (this.ctx?.state as string | undefined) === 'interrupted'; }

  get volume() { return this.vol; }
  /** The session AudioContext (null while locked); the Built-in voice plays its clips on it. */
  get context(): SonifyCtx | null { return this.disposed ? null : this.ctx; }
  get state(): EngineState {
    // A fresh context reads 'suspended' until its first resume() settles: report 'locked' (the
    // user just pressed Enable sound) so the UI never flashes a "suspended" alert in between.
    if (!this.ctx || this.firstResume) return 'locked';
    const s = this.ctx.state as string;
    return s === 'running' ? 'running' : s === 'closed' ? 'closed' : 'suspended';
  }
  onState(fn: (s: EngineState) => void) { this.listeners.add(fn); return () => void this.listeners.delete(fn); }
  private emit() { this.listeners.forEach((f) => f(this.state)); }

  /** Must be called from a user gesture. */
  async unlock() {
    if (this.disposed) return;
    if (!this.ctx) {
      const c = this.factory();
      c.onstatechange = () => this.emit();
      const g = () => c.createGain();
      this.master = g(); this.master.gain.value = this.muted_ ? 0 : this.vol;
      this.duckNode = g(); this.duckNode.gain.value = 1; this.duckNode.connect(this.master);
      this.bus = g(); this.bus.gain.value = ALERT_BUS; this.bus.connect(this.master); // alerts bypass duck
      // Peak limiter before the output (not a leveller): beeps have sharper peaks than steady tones.
      const lim = c.createDynamicsCompressor();
      lim.threshold.value = -3; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = 0.002; lim.release.value = 0.12;
      this.master.connect(lim); lim.connect(c.destination);
      this.ctx = c;
      this.firstResume = true;
      this.build();
    }
    try { await this.ctx.resume(); } catch { /* Safari may throw while interrupted; state stays suspended, UI offers retry */ }
    this.firstResume = false;
    this.emit();
  }

  /** Stop output (Device preview audio off); unlock() resumes. No-op while locked or disposed. */
  async suspend() {
    if (!this.ctx || this.disposed) return;
    try { await this.ctx.suspend(); } catch { /* already closed */ }
    this.emit();
  }

  get tones(): Tones { return { ...this.tone, sounds: { ...this.tone.sounds } }; }
  /** Change style or beep sounds: voices are rebuilt on the same AudioContext (no new user gesture). */
  setTones(t: Partial<Tones>) {
    const success = t.success ?? this.tone.success;
    const next: Tones = { style: t.style ?? this.tone.style, sounds: { ...this.tone.sounds, ...t.sounds }, bed: t.bed ?? this.tone.bed, ...(success === false ? { success } : {}) };
    if (JSON.stringify(next) === JSON.stringify(this.tone)) return;
    const restyle = next.style !== this.tone.style, resound = JSON.stringify(next.sounds) !== JSON.stringify(this.tone.sounds);
    this.tone = next;
    if (this.ctx && (restyle || resound)) this.cancelPreview(STOP_S);
    if (this.pulse && !restyle) { this.pulse.sounds = { ...next.sounds }; this.pulse.bed = next.bed; this.pulse.success = next.success !== false; return; }
    if (this.ctx && !this.disposed) { this.teardown(); this.build(); }
  }
  private build() {
    const c = this.ctx!;
    if (this.tone.style === 'pulse') { this.pulse = new PulseVoice(c, this.duckNode!, { ...this.tone.sounds }); this.pulse.bed = this.tone.bed; this.pulse.success = this.tone.success !== false; }
    else for (const id of VOICE_IDS) this.voices.set(id, this.makeVoice(c, this.duckNode!));
  }
  private teardown() {
    for (const v of this.voices.values()) for (const n of [v.osc, v.osc2, v.rough, v.pul]) { try { n.stop(); } catch { /* stopped */ } n.disconnect(); }
    for (const v of this.voices.values()) v.level.disconnect();
    this.voices.clear();
    this.pulse?.dispose();
    this.pulse = null;
  }
  /** Recent beeps of the pulse voice (diagnostics and the e2e hook): only ever the primary channel. */
  pulseLog(): Omit<Beep, 'node' | 'dead'>[] {
    return (this.pulse?.beeps ?? []).map(({ ch, t, end, freq }) => ({ ch, t, end, freq }));
  }
  /** Settings preview: a few beeps of `sound` at the channel's pitch on the session context. False while locked. */
  previewBeeps(ch: Axis, sound: BeepId): boolean {
    if (!this.ctx || !this.duckNode || this.disposed || this.muted_) return false;
    this.cancelPreview(PREVIEW_CUT); // a new preview replaces the old one
    const c = this.ctx, s = SOUNDS[sound], out = c.createGain(), t0 = c.currentTime + PREVIEW_CUT + 0.005;
    out.gain.value = PULSE_TRIM; out.connect(this.duckNode);
    const beeps: Beep[] = [];
    for (let i = 0; i < PREVIEW_BEEPS; i++) {
      const node = c.createGain(), t = t0 + i / PREVIEW_HZ;
      node.connect(out);
      beeps.push({ ch, t, end: s.play(c, node, t, PULSE_CH[ch].f, PULSE_CH[ch].g * s.g, 1 / PREVIEW_HZ), freq: PULSE_CH[ch].f, node });
    }
    this.preview = beeps;
    setTimeout(() => out.disconnect(), Math.ceil((beeps.at(-1)!.end - c.currentTime) * 1000) + 100);
    return true;
  }
  /** The current preview's beeps (tests). */
  previewLog(): Omit<Beep, 'node' | 'dead'>[] { return this.preview.map(({ ch, t, end, freq }) => ({ ch, t, end, freq })); }
  private cancelPreview(f: number) { if (this.ctx) cutBeeps(this.preview, this.ctx.currentTime, f); }

  private makeVoice(c: CtxLike, out: GainNode): Voice {
    const o = () => c.createOscillator(), g = () => c.createGain();
    const v: Voice = { osc: o(), osc2: o(), g2: g(), body: g(), rough: o(), roughD: g(), pulse: g(), pul: o(), pulD: g(), level: g() };
    v.osc.connect(v.body); v.osc2.connect(v.g2); v.g2.connect(v.body);
    v.rough.frequency.value = ROUGH_HZ; v.rough.connect(v.roughD); v.roughD.connect(v.body.gain);
    v.pul.type = 'square'; v.pul.connect(v.pulD); v.pulD.connect(v.pulse.gain);
    v.body.connect(v.pulse); v.pulse.connect(v.level); v.level.connect(out);
    v.level.gain.value = 0; v.g2.gain.value = 0; v.roughD.gain.value = 0; v.pulD.gain.value = 0; v.body.gain.value = 1; v.pulse.gain.value = 1;
    for (const n of [v.osc, v.osc2, v.rough, v.pul]) n.start();
    return v;
  }

  private applyMaster() {
    if (this.ctx && this.master) this.master.gain.setTargetAtTime(this.muted_ ? 0 : this.vol, this.ctx.currentTime, TC);
  }
  setVolume(v: number) { this.vol = clampGain(v); this.applyMaster(); }
  get muted() { return this.muted_; }
  /**
   * Mute (also the session's Disable sound, ADR 0013): master to 0, and nothing new is scheduled
   * (tones, pulses, alerts, test tone, previews) until unmuted. Sounding tones are halted. Emits to
   * onState listeners so the page (announcer, keep-alive, UI) follows. The context keeps running.
   */
  setMuted(m: boolean) {
    if (m === this.muted_) return;
    this.muted_ = m;
    this.applyMaster();
    if (m) { this.silence(); this.cutOneShots(); }
    this.emit();
  }

  /** Lower continuous tones while speech plays. Alerts are unaffected. */
  duck(on: boolean) {
    if (this.ctx && this.duckNode && !this.disposed) this.duckNode.gain.setTargetAtTime(on ? DUCK_GAIN : 1, this.ctx.currentTime, DUCK_TC);
  }

  private apply(v: Voice, p: VoiceParams, t: number) {
    if (p.freq === null || p.gain <= 0) { v.level.gain.setTargetAtTime(0, t, TC); return; }
    v.osc.type = v.osc2.type = p.wave;
    v.osc.frequency.setTargetAtTime(p.freq, t, TC_FREQ);
    v.osc2.frequency.setTargetAtTime(p.freq * p.partialRatio, t, TC_FREQ);
    v.g2.gain.setTargetAtTime(p.partialLevel * PARTIAL_MAX, t, TC);
    v.body.gain.setTargetAtTime(1 - p.roughDepth / 2, t, TC);
    v.roughD.gain.setTargetAtTime(p.roughDepth / 2, t, TC);
    const pd = p.pulseRate > 0 ? p.pulseDepth : 0;
    v.pul.frequency.setTargetAtTime(Math.max(p.pulseRate, 0.1), t, TC);
    v.pulse.gain.setTargetAtTime(1 - pd / 2, t, TC);
    v.pulD.gain.setTargetAtTime(pd / 2, t, TC);
    v.level.gain.setTargetAtTime(p.gain * VOICE_SCALE, t, TC);
  }

  /** Call every audio tick (~60 Hz). */
  update(scene: AudioScene) {
    if (!this.ctx || this.disposed || this.muted_) return;
    const t = this.ctx.currentTime;
    if (this.pulse) {
      const sc = pulseScene(scene);
      this.pulse.tick(t, pulseSpec(sc, this.planner.plan(sc), this.planner.cfg));
    } else {
      const plan = this.planner.plan(scene);
      for (const id of VOICE_IDS) this.apply(this.voices.get(id)!, plan.voices[id], t);
    }
    if (scene.nowMs !== this.lastNow) { this.lastNow = scene.nowMs; this.latency.add(performance.now() - scene.nowMs); }
  }

  /** One-shot alert, scheduled immediately; not affected by duck. */
  alert(a: AudioAlert) {
    if (!this.ctx || !this.bus || this.disposed || this.muted_) return;
    this.play(ALERT_SPECS[a.kind], this.ctx.currentTime);
    this.alertLatency.add(performance.now() - a.atMs);
  }

  /** Device "Test tone": a short 440 Hz beep on the session context. False while locked. */
  testTone(): boolean {
    if (!this.ctx || !this.bus || this.disposed || this.muted_) return false;
    this.play(TEST_TONE, this.ctx.currentTime);
    return true;
  }

  /**
   * Team-radio blip before a spoken summary (the announcer calls this). Scheduled after any alert
   * still sounding, never counted as an alert. Returns ms until it has finished (0 = not played:
   * locked, muted or zero volume, so speech never waits for a silent blip) and a stop() that
   * silences it at once (the summary it introduces was interrupted).
   */
  earcon(): { ms: number; stop: () => void } {
    const none = { ms: 0, stop: () => {} };
    if (!this.ctx || !this.bus || this.disposed || this.state !== 'running' || this.muted_ || this.vol <= 0) return none;
    const c = this.ctx, now = c.currentTime, freeBefore = this.busFreeAt;
    const t0 = freeBefore > now ? freeBefore + EARCON_GAP : now;
    const oscs = this.play(EARCON_SPEC, t0);
    return {
      ms: Math.ceil((this.busFreeAt - now) * 1000),
      stop: () => {
        for (const o of oscs) { try { o.stop(c.currentTime); } catch { /* already stopped */ } }
        this.busFreeAt = Math.max(freeBefore, c.currentTime);
      },
    };
  }

  private play(spec: AlertSpec, t0: number): OscillatorNode[] {
    const c = this.ctx!;
    const oscs: OscillatorNode[] = [];
    for (const n of spec.notes) {
      const osc = c.createOscillator(), env = c.createGain();
      const s = t0 + n.atMs / 1000, e = s + n.durMs / 1000;
      osc.type = spec.wave;
      osc.frequency.value = n.freq;
      env.gain.setValueAtTime(0, s);
      env.gain.linearRampToValueAtTime(spec.gain, s + 0.005);
      env.gain.setValueAtTime(spec.gain, Math.max(s + 0.005, e - 0.02));
      env.gain.linearRampToValueAtTime(0, e);
      osc.connect(env); env.connect(this.bus!);
      this.oneShots.add(osc);
      osc.onended = () => { this.oneShots.delete(osc); osc.disconnect(); env.disconnect(); };
      osc.start(s); osc.stop(e + 0.02);
      this.busFreeAt = Math.max(this.busFreeAt, e);
      oscs.push(osc);
    }
    return oscs;
  }

  /** Stop every scheduled alert/test-tone/blip note now (a mute must not leave a late note to sound after unmuting). */
  private cutOneShots() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    for (const o of this.oneShots) { try { o.stop(t); } catch { /* already stopped */ } }
    this.oneShots.clear();
    this.busFreeAt = t;
  }

  silence() {
    if (!this.ctx) return;
    this.pulse?.halt(this.ctx.currentTime);
    this.cancelPreview(STOP_S);
    for (const v of this.voices.values()) v.level.gain.setTargetAtTime(0, this.ctx.currentTime, TC);
  }

  /** Stop now (training paused because the chart left the view): a 15 ms linear ramp to 0, short enough to be immediate, long enough not to click. */
  stop() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.pulse?.halt(t);
    this.cancelPreview(STOP_S);
    for (const v of this.voices.values()) {
      const g = v.level.gain;
      g.cancelScheduledValues(t);
      g.setValueAtTime(g.value, t);
      g.linearRampToValueAtTime(0, t + STOP_S);
    }
  }

  async dispose() {
    if (this.disposed || !this.ctx) return;
    this.disposed = true;
    this.vis.dispose();
    this.teardown();
    this.master?.disconnect(); this.duckNode?.disconnect(); this.bus?.disconnect();
    await this.ctx.close();
    this.emit();
  }

  audioLatency() {
    const ms = (v?: number) => (typeof v === 'number' ? Math.round(v * 1000) : null);
    return { baseLatencyMs: ms(this.ctx?.baseLatency), outputLatencyMs: ms(this.ctx?.outputLatency), totalMs: outputLatencyMs(this.ctx) };
  }
}
