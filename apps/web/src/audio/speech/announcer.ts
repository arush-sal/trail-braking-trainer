export type Priority = 'critical' | 'normal';
export type Category = 'instructions' | 'brief' | 'countdown' | 'roundSummary' | 'sessionSummary' | 'alerts';
/** Categories the user may switch off. 'alerts' (source loss, rejections, mic state) is always on. */
export type Toggleable = Exclude<Category, 'alerts'>;
export const TOGGLEABLE: Toggleable[] = ['instructions', 'brief', 'countdown', 'roundSummary', 'sessionSummary'];
export const TOGGLE_LABEL: Record<Toggleable, string> = {
  instructions: 'Exercise instructions', brief: 'Session brief', countdown: 'Countdown', roundSummary: 'Round summaries', sessionSummary: 'Session summary',
};

import { rankVoices, type VoiceInfo } from './voices';
import type { VoiceStyle } from './bank';
import { speechTest } from './phrases';
import type { ClipPlayer, ClipPlayback } from '../voice/clips';
export type { VoiceInfo, VoiceStyle };

/** Per-utterance colour on top of the category: the "Go" call and praise after a good round. */
export type Tone = 'go' | 'praise';
type Prosody = { rate: number; pitch: number; volume: number };
/**
 * PROPOSED, unvalidated prosody for the Engineer voice style. rate multiplies the user's chosen
 * rate; pitch and volume are absolute. Plain style is neutral (user rate, pitch 1, volume 1).
 */
export const PROSODY: Record<Category | Tone, Prosody> = {
  instructions: { rate: 1, pitch: 1, volume: 1 },
  brief: { rate: 1, pitch: 1, volume: 1 },
  countdown: { rate: 1.1, pitch: 1.05, volume: 1 }, // crisp
  go: { rate: 1.15, pitch: 1.15, volume: 1 }, // punchier
  roundSummary: { rate: 1, pitch: 1, volume: 1 },
  sessionSummary: { rate: 1, pitch: 1, volume: 1 },
  praise: { rate: 0.92, pitch: 0.97, volume: 1 }, // a touch warmer and slower
  alerts: { rate: 1, pitch: 0.95, volume: 1 }, // firm, neutral
};
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
export function prosody(cat: Category, tone: Tone | undefined, userRate: number, style: VoiceStyle): Prosody {
  const p = style === 'plain' ? PROSODY.instructions : PROSODY[tone ?? cat];
  return { rate: clamp(userRate * p.rate, 0.5, 2), pitch: clamp(p.pitch, 0.8, 1.25), volume: clamp(p.volume, 0, 1) };
}
/** The radio blip only ever precedes these (never the countdown or alerts). */
const BLIP: Category[] = ['roundSummary', 'sessionSummary'];
/** Upper bound on how long speech waits for the blip (it may queue behind a round-end alert). */
const MAX_BLIP_MS = 800;
/** A scheduled blip: ms until it has finished (0 = not played), and a way to silence it now. */
export type EarconHandle = { ms: number; stop: () => void };

export type UtteranceLike = {
  text: string; rate: number; voice: unknown; pitch?: number; volume?: number; lang?: string;
  onstart: (() => void) | null; onend: (() => void) | null; onerror: (() => void) | null;
};
export type SynthLike = {
  speaking: boolean;
  speak: (u: UtteranceLike) => void;
  cancel: () => void;
  getVoices: () => readonly VoiceInfo[];
  /** Chrome loads voices asynchronously and fires 'voiceschanged'. */
  addEventListener?: (type: 'voiceschanged', cb: () => void) => void;
  removeEventListener?: (type: 'voiceschanged', cb: () => void) => void;
};
export type SayOptions = {
  priority?: Priority; interrupt?: boolean; category?: Category; tone?: Tone;
  /** Play the team-radio blip first (summaries only; ignored for other categories). */
  earcon?: boolean;
};
/** Built-in: pre-rendered clips for fixed lines, speechSynthesis for the rest. System: speechSynthesis only. Screen reader: aria-live text, no audio. */
export type VoiceMode = 'builtin' | 'system' | 'screenreader';
export const VOICE_MODES: VoiceMode[] = ['builtin', 'system', 'screenreader'];
/** How a line was delivered (test tap). 'dropped': it never sounded (late, cancelled, interrupted) or its clip failed. */
export type SpeechPath = 'clip' | 'synth' | 'live' | 'dropped';
/** Longest wait for a clip that is still loading before speechSynthesis takes the line. */
const CLIP_WAIT_MS = { critical: 500, normal: 1500, noFallback: 15000 };
/**
 * A countdown line ("Get ready", a number, Go) starts within this long of being said, or never: a
 * late clip waits up to it (never handed to speechSynthesis), and a later number or Go is wrong.
 */
export const COUNTDOWN_LATE_MS = 250;

export type AnnouncerOptions = {
  /** Built-in voice clips (absent: speechSynthesis only). */
  clips?: ClipPlayer;
  /** Screen reader mode: sends each line to an aria-live region (critical = assertive). */
  live?: (text: string, critical: boolean) => void;
  /**
   * Screen reader mode: true when the page already announces this line in its own live region
   * (the Train view's stage status and input-lost alert), so it is not announced twice.
   */
  shownElsewhere?: (text: string, cat: Category) => boolean;
  /** Every line as it starts, with how it was delivered, or 'dropped'. */
  onUtter?: (text: string, path: SpeechPath) => void;
  /** undefined = use window.speechSynthesis if present; null = unsupported. */
  synth?: SynthLike | null;
  createUtterance?: (text: string) => UtteranceLike;
  /** Language used to rank voices; default en-GB. */
  lang?: string;
  /** Plays the radio blip (0 ms = not played, e.g. audio locked or muted). */
  earcon?: () => EarconHandle;
  /** Any user setting changed (saved setup). */
  onChange?: () => void;
  /** Monotonic clock (ms) for the countdown deadline. */
  now?: () => number;
};

export function createAnnouncer(o: AnnouncerOptions = {}) {
  const synth: SynthLike | null =
    o.synth !== undefined ? o.synth : ((globalThis as unknown as { speechSynthesis?: SynthLike }).speechSynthesis ?? null);
  const make = o.createUtterance ?? ((t: string) => new SpeechSynthesisUtterance(t) as unknown as UtteranceLike);
  const enabled: Record<Toggleable, boolean> = { instructions: true, brief: true, countdown: true, roundSummary: true, sessionSummary: true };
  const changed = () => o.onChange?.();
  const now = o.now ?? (() => performance.now());
  const startCbs = new Set<() => void>();
  const endCbs = new Set<() => void>();
  type Item = { text: string; critical: boolean; cat: Category; tone?: Tone; earcon: boolean; deadline?: number; sounded?: boolean };
  /** Delivery tap; the Vite dev server also logs it. DEV is false in every `vite build` (any --mode), so no bundle keeps the log. */
  const utter = (text: string, path: SpeechPath) => {
    if (import.meta.env.DEV && import.meta.env.MODE !== 'test') console.info('[voice]', text, path);
    o.onUtter?.(text, path);
  };
  const sounded = (item: Item, path: SpeechPath) => { item.sounded = true; utter(item.text, path); };
  /** A line that will never sound (a line already heard and then cut is not reported). */
  const drop = (item: Item | null) => { if (item && !item.sounded) utter(item.text, 'dropped'); };
  const queue: Item[] = [];
  let current: Item | null = null;
  let wd: ReturnType<typeof setTimeout> | null = null;
  const clearWd = () => { if (wd) clearTimeout(wd); wd = null; };
  let speaking = false;
  let mode: VoiceMode = 'builtin';
  let muted = false; // session sound off (ADR 0013)
  let playing: ClipPlayback | null = null; // the current item's clip
  const stopClip = () => { playing?.stop(); playing = null; };
  /** Stop whatever the current item is sounding (a clip fades out; speech is cancelled). */
  const stopCurrent = () => { stopClip(); try { synth?.cancel(); } catch { /* ignore */ } };
  const hasClip = (text: string) => mode === 'builtin' && !!o.clips?.has(text);
  /** Network-voice consent applies to every speechSynthesis line that has a fallback. */
  const synthUsable = () => synth !== null && !networkOnly();
  const toLive = (item: { text: string; critical: boolean }) => { o.live?.(item.text, item.critical); utter(item.text, 'live'); };
  let rate = 1;
  let style: VoiceStyle = 'engineer';
  let radioBlip = true;
  let blipChosen = false; // an explicit toggle beats the per-style default
  let blip: EarconHandle | null = null; // pending blip, stopped if its summary is interrupted
  const stopBlip = () => { try { blip?.stop(); } catch { /* ignore */ } blip = null; };
  let voiceName: string | null = null;
  const lang = o.lang ?? 'en-GB'; // UK female by default, whatever the browser locale (explicit choices still win)
  const subs = new Set<() => void>();
  // Picked at utterance time, so a late 'voiceschanged' is picked up automatically unless the user chose a voice.
  // Cached until 'voiceschanged': Firefox on Linux (speech-dispatcher) can expose >10k voices, and
  // re-querying/ranking them on every render or utterance stalled the main thread (~100 ms per render).
  // An empty list is never cached, so browsers that fill it without firing the event still work.
  let cache: { all: readonly VoiceInfo[]; ranked: VoiceInfo[] } | null = null;
  const voiceCache = () => {
    if (cache) return cache;
    let v: readonly VoiceInfo[] = [];
    try { v = synth?.getVoices() ?? []; } catch { /* treated as no voices */ }
    const c = { all: v, ranked: rankVoices(v, lang) };
    if (v.length) cache = c;
    return c;
  };
  const all = () => voiceCache().all;
  // Spoken summaries contain the user's results, so network TTS is opt-in (consent is in memory only).
  let allowNetwork = false;
  const isLocal = (v: VoiceInfo) => v.localService === true;
  const usable = () => all().filter((v) => allowNetwork || isLocal(v));
  // First usable entry of the cached ranking == pickBest(usable()) (the ranking is a stable sort).
  const active = (): VoiceInfo | null =>
    (voiceName && usable().find((v) => v.name === voiceName)) || voiceCache().ranked.find((v) => allowNetwork || isLocal(v)) || null;
  const networkOnly = () => !allowNetwork && all().length > 0 && !all().some(isLocal);
  const notify = () => { for (const cb of [...subs]) cb(); };
  const onChanged = () => { cache = null; notify(); };
  synth?.addEventListener?.('voiceschanged', onChanged);

  const setSpeaking = (v: boolean) => {
    if (v === speaking) return;
    speaking = v;
    for (const cb of [...(v ? startCbs : endCbs)]) cb();
  };

  function next() {
    while (!current && queue.length) {
      const item = queue.shift()!;
      const clip = hasClip(item.text);
      if (!clip && !synth) { drop(item); continue; }
      if (item.deadline !== undefined && now() > item.deadline) { drop(item); continue; } // its moment has passed
      // Handlers of a cancelled/replaced utterance or clip are ignored (browsers report 'interrupted' late).
      const done = () => {
        if (current !== item) return;
        clearWd();
        playing = null;
        current = null;
        next();
      };
      // Radio blip: played only when this summary is really about to be spoken; speech waits for it.
      let lead = 0;
      if (item.earcon && radioBlip && BLIP.includes(item.cat)) {
        try {
          const h = o.earcon?.();
          lead = clamp(h?.ms ?? 0, 0, MAX_BLIP_MS);
          if (h && lead > 0) blip = h;
        } catch { /* no blip */ }
      }
      current = item;
      setSpeaking(true);
      if (clip && o.clips!.ready()) playClip(item, lead, done);
      else if (clip) fallback(item, lead, done);
      else if (!speakSynth(item, lead, done)) current = null;
    }
    if (!current && !queue.length) setSpeaking(false);
  }

  /** speechSynthesis path. False when speak() threw (the item is dropped). */
  function speakSynth(item: Item, lead: number, done: () => void): boolean {
    if (!synth) { done(); return true; }
    const u = make(item.text);
    const voice = active();
    const p = prosody(item.cat, item.tone, rate, style);
    u.rate = p.rate;
    u.pitch = p.pitch;
    u.volume = p.volume;
    u.voice = voice;
    u.lang = voice?.lang ?? lang;
    // Watchdog: some browsers never fire onend; estimate duration from length so ducking/suppression cannot stick.
    clearWd();
    wd = setTimeout(() => {
      if (current !== item) return;
      try { synth.cancel(); } catch { /* ignore */ }
      done();
    }, lead + Math.min(30000, (400 + 90 * item.text.length) / p.rate));
    u.onend = done;
    u.onerror = done;
    const speakNow = () => {
      try {
        synth.speak(u);
        sounded(item, 'synth');
        return true;
      } catch {
        clearWd();
        current = null;
        drop(item);
        return false;
      }
    };
    if (lead > 0) {
      // Interrupted or cancelled during the blip: current moved on, so this never speaks.
      setTimeout(() => {
        if (current !== item) return;
        blip = null;
        if (!speakNow()) next();
      }, lead);
      return true;
    }
    return speakNow();
  }

  /**
   * A clip line that cannot play as a clip: speechSynthesis when it is usable without sending text
   * to a network voice the user has not allowed; otherwise the live region, so it is never dropped.
   */
  function fallback(item: Item, lead: number, done: () => void) {
    if (synthUsable()) {
      if (!speakSynth(item, lead, done)) { current = null; next(); }
      return;
    }
    toLive(item);
    done();
  }

  /**
   * Built-in clip path (prosody does not apply). A clip that is not decoded yet is awaited briefly
   * when speechSynthesis can take the line, else until it loads or fails (never dropped). A countdown
   * clip waits only until its deadline and is then dropped.
   */
  function playClip(item: Item, lead: number, done: () => void) {
    const clips = o.clips!;
    let settled = false;
    const start = (buf: AudioBuffer | null) => {
      if (settled || current !== item) return;
      settled = true;
      clearWd();
      if (item.deadline !== undefined && now() > item.deadline) { drop(item); return done(); } // late: dropped, never robotic
      if (!buf) utter(item.text, 'dropped'); // the clip failed (load error or timeout); the fallback still reports its own path
      if (!buf || !clips.ready()) return fallback(item, 0, done);
      wd = setTimeout(() => { if (current === item) { stopClip(); done(); } }, buf.duration * 1000 + 1000);
      playing = clips.play(buf, done);
      sounded(item, 'clip');
    };
    const go = () => {
      if (current !== item) return;
      blip = null;
      const hit = clips.peek(item.text);
      if (hit) return start(hit);
      // Without a usable fallback voice, wait for the load to finish (a fetch error or the safety cap fails it).
      const wait = item.deadline !== undefined ? item.deadline - now() + 1
        : synthUsable() ? CLIP_WAIT_MS[item.critical ? 'critical' : 'normal'] : CLIP_WAIT_MS.noFallback;
      wd = setTimeout(() => start(null), wait);
      void clips.load(item.text).then(start);
    };
    if (lead > 0) setTimeout(go, lead);
    else go();
  }

  return {
    get supported() { return synth !== null; },
    get speaking() { return speaking; },
    get rate() { return rate; },
    say(text: string, opt: SayOptions = {}): boolean {
      const critical = opt.priority === 'critical';
      const cat = opt.category ?? (critical ? 'alerts' : 'instructions');
      if (!text || (cat !== 'alerts' && !enabled[cat])) return false;
      // Sound off: nothing is heard. Alerts (source lost, rejections, mic state) and critical lines still
      // reach screen readers through the live region, unless the page already announces them (R-005).
      if (muted && cat !== 'alerts' && !critical) return false;
      if (mode === 'screenreader' || muted) {
        // One source per message: the page's own region already announces it.
        if (!o.shownElsewhere?.(text, cat)) toLive({ text, critical });
        return true;
      }
      const clip = hasClip(text);
      if (!synth && !clip) return false;
      // No local voice: the browser default may be a network voice, so never send results to it.
      if (!clip && networkOnly() && (cat === 'roundSummary' || cat === 'sessionSummary')) return false;
      const item: Item = { text, critical, cat, tone: opt.tone, earcon: opt.earcon === true, ...(cat === 'countdown' ? { deadline: now() + COUNTDOWN_LATE_MS } : {}) };
      const interrupt = opt.interrupt ?? critical;
      // Critical items and interrupting items go ahead of queued normal items (after earlier criticals).
      const firstNormal = queue.findIndex((q) => !q.critical);
      queue.splice(critical || interrupt ? (firstNormal < 0 ? queue.length : firstNormal) : queue.length, 0, item);
      if (interrupt && current) { drop(current); current = null; clearWd(); stopBlip(); stopCurrent(); }
      next();
      return true;
    },
    cancel() {
      queue.forEach(drop);
      drop(current);
      queue.length = 0;
      current = null;
      stopBlip();
      clearWd();
      stopCurrent();
      setSpeaking(false);
    },
    /** Drop queued and current non-critical speech; critical alerts keep playing (training paused out of view). */
    stopNormal() {
      for (let i = queue.length - 1; i >= 0; i--) if (!queue[i]!.critical) drop(queue.splice(i, 1)[0]!);
      if (current && !current.critical) { drop(current); current = null; clearWd(); stopBlip(); stopCurrent(); next(); }
    },
    /** The countdown became obsolete (pause, stop, loss): drop its queued and current lines, and the session brief (part of the lead-in). */
    stopCountdown() {
      const lead = (c: Category) => c === 'countdown' || c === 'brief';
      for (let i = queue.length - 1; i >= 0; i--) if (lead(queue[i]!.cat)) drop(queue.splice(i, 1)[0]!);
      if (current && lead(current.cat)) { drop(current); current = null; clearWd(); stopCurrent(); }
      next();
    },
    test() { this.say(speechTest(), { category: 'alerts' }); },
    /** Session sound off (Disable sound): stops the current clip or speech and drops the queue. Not saved. */
    get muted() { return muted; },
    setMuted(m: boolean) { if (m && !muted) this.cancel(); muted = m; },
    setEnabled(c: Toggleable, on: boolean) { enabled[c] = on; changed(); notify(); },
    isEnabled(c: Category) { return c === 'alerts' || enabled[c]; },
    setRate(r: number) { rate = clamp(r, 0.5, 2); changed(); },
    /** Engineer (race-radio wording, prosody) or Plain (terse wording, neutral prosody). In memory only. */
    get style() { return style; },
    /** Plain defaults the blip off (brevity), Engineer on, unless the user has chosen. */
    setStyle(s: VoiceStyle) { style = s; if (!blipChosen) radioBlip = s === 'engineer'; changed(); },
    /** Team-radio blip before round and session summaries; default on (off by default in Plain). In memory only. */
    get radioBlip() { return radioBlip; },
    /** null: follow the voice style again (Engineer on, Plain off). */
    setRadioBlip(on: boolean | null) { blipChosen = on !== null; radioBlip = on ?? style === 'engineer'; changed(); },
    get radioBlipChosen() { return blipChosen; },
    /** Built-in (default), System voice or Screen reader. The voice style applies in every mode. */
    get voiceMode() { return mode; },
    setVoiceMode(m: VoiceMode) { if (m !== mode) this.cancel(); mode = m; this.preloadClips(); changed(); },
    /** Decode the countdown, Go and critical-alert clips (call once audio is unlocked). */
    preloadClips() { if (mode === 'builtin') o.clips?.preload(); },
    setVoice(name: string | null) { voiceName = name; changed(); },
    voices(): VoiceInfo[] { return [...all()]; },
    /** Voices ordered best-first for the page language. */
    rankedVoices(): VoiceInfo[] { return voiceCache().ranked; },
    /** The user's chosen voice, else the automatic pick (null before any voices load). */
    activeVoice: active,
    get lang() { return lang; },
    get selectedVoice() { return voiceName; },
    get allowNetwork() { return allowNetwork; },
    setAllowNetwork(on: boolean) { allowNetwork = on; onChanged(); changed(); },
    /** True when voices exist but none is local and network voices are not allowed. */
    get networkOnly() { return networkOnly(); },
    /** The voice list or a speech switch changed (the paired phone can change the switches). */
    subscribe(cb: () => void) { subs.add(cb); return () => subs.delete(cb); },
    onStart(cb: () => void) { startCbs.add(cb); return () => startCbs.delete(cb); },
    onEnd(cb: () => void) { endCbs.add(cb); return () => endCbs.delete(cb); },
  };
}
export type Announcer = ReturnType<typeof createAnnouncer>;
