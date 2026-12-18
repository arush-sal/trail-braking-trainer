import { afterEach, describe, expect, it, vi } from 'vitest';
import { PROSODY, TOGGLEABLE, createAnnouncer, prosody, type UtteranceLike } from './announcer';
import { createClipPlayer } from '../voice/clips';
import { fakeClipCtx } from '../voice/fakeClipCtx';

afterEach(() => vi.useRealTimers());

let voiceList: { name: string; lang: string; localService?: boolean }[] = [];
let listeners: (() => void)[] = [];

function setup() {
  voiceList = [{ name: 'A', lang: 'en-US', localService: true }, { name: 'B', lang: 'de-DE', localService: true }];
  listeners = [];
  const spoken: UtteranceLike[] = [];
  const synth = {
    speaking: false,
    speak: vi.fn((u: UtteranceLike) => { spoken.push(u); synth.speaking = true; }),
    cancel: vi.fn(() => { synth.speaking = false; }),
    getVoices: () => voiceList,
    addEventListener: (_t: string, cb: () => void) => { listeners.push(cb); },
    removeEventListener: () => {},
  };
  const a = createAnnouncer({ synth, lang: 'en-US', createUtterance: (text) => ({ text, rate: 1, pitch: 0, volume: 0, lang: '', voice: null, onstart: null, onend: null, onerror: null }) });
  const finish = () => { const u = spoken[spoken.length - 1]!; synth.speaking = false; u.onend?.(); };
  return { a, synth, spoken, finish };
}
const texts = (s: UtteranceLike[]) => s.map((u) => u.text);

describe('announcer', () => {
  it('speaks one at a time, in order', () => {
    const { a, spoken, finish } = setup();
    a.say('one'); a.say('two');
    expect(texts(spoken)).toEqual(['one']);
    finish();
    expect(texts(spoken)).toEqual(['one', 'two']);
  });
  it('critical jumps the queue and interrupts current speech by default', () => {
    const { a, spoken, synth, finish } = setup();
    a.say('one'); a.say('two');
    a.say('lost', { priority: 'critical' });
    expect(synth.cancel).toHaveBeenCalled();
    expect(texts(spoken)).toEqual(['one', 'lost']);
    finish();
    expect(texts(spoken)).toEqual(['one', 'lost', 'two']);
  });
  it('late end event of a cancelled utterance does not advance the queue', () => {
    const { a, spoken } = setup();
    a.say('one'); a.say('lost', { priority: 'critical' });
    spoken[0]!.onerror?.(); // browser reports 'interrupted' for the cancelled one
    expect(texts(spoken)).toEqual(['one', 'lost']);
  });
  it('critical can opt out of interrupting', () => {
    const { a, synth, spoken, finish } = setup();
    a.say('one'); a.say('c', { priority: 'critical', interrupt: false });
    expect(synth.cancel).not.toHaveBeenCalled();
    finish();
    expect(texts(spoken)).toEqual(['one', 'c']);
  });
  it('normal interrupt:true cancels current', () => {
    const { a, spoken } = setup();
    a.say('long'); a.say('3', { interrupt: true, category: 'countdown' });
    expect(texts(spoken)).toEqual(['long', '3']);
  });
  it('speaking state and start/end callbacks fire on transitions only', () => {
    const { a, finish } = setup();
    const s = vi.fn(); const e = vi.fn();
    a.onStart(s); a.onEnd(e);
    a.say('one'); a.say('two');
    expect(a.speaking).toBe(true);
    expect(s).toHaveBeenCalledTimes(1);
    finish();
    expect(e).not.toHaveBeenCalled();
    finish();
    expect(e).toHaveBeenCalledTimes(1);
    expect(a.speaking).toBe(false);
  });
  it('cancel clears queue and ends speaking', () => {
    const { a, synth } = setup();
    const e = vi.fn(); a.onEnd(e);
    a.say('one'); a.say('two');
    a.cancel();
    expect(synth.cancel).toHaveBeenCalled();
    expect(a.speaking).toBe(false);
    expect(e).toHaveBeenCalledTimes(1);
  });
  it('category toggles drop disabled speech; alerts cannot be disabled', () => {
    const { a, spoken } = setup();
    a.setEnabled('roundSummary', false);
    expect(a.say('sum', { category: 'roundSummary' })).toBe(false);
    expect(a.say('ok', { category: 'sessionSummary' })).toBe(true);
    a.setEnabled('sessionSummary', false);
    a.say('crit', { priority: 'critical' });
    expect(texts(spoken)).toEqual(['ok', 'crit']);
    expect(a.isEnabled('roundSummary')).toBe(false);
  });
  it('the session brief is its own category: on by default, can be switched off, and dropped with the countdown', () => {
    const { a, spoken, finish } = setup();
    expect(TOGGLEABLE).toContain('brief');
    expect(a.isEnabled('brief')).toBe(true);
    a.setEnabled('brief', false);
    expect(a.say('Hold the brake at 40 percent.', { category: 'brief' })).toBe(false);
    a.setEnabled('brief', true);
    a.say('Hold the brake at 40 percent.', { category: 'brief' });
    a.say('Steer in.', { category: 'brief' });
    a.say('Paused.');
    expect(texts(spoken)).toEqual(['Hold the brake at 40 percent.']);
    a.stopCountdown(); // pause, stop or loss: the brief is part of the lead-in
    expect(texts(spoken)).toEqual(['Hold the brake at 40 percent.', 'Paused.']);
    finish();
    expect(a.speaking).toBe(false);
  });
  it('rate and voice selection apply to utterances', () => {
    const { a, spoken } = setup();
    a.setRate(1.4); a.setVoice('B');
    a.say('x');
    expect(spoken[0]!.rate).toBe(1.4);
    expect((spoken[0]!.voice as { name: string }).name).toBe('B');
    a.setRate(99);
    expect(a.rate).toBe(2);
    expect(a.voices().map((v) => v.name)).toEqual(['A', 'B']);
  });
  it('is a reported no-op when speechSynthesis is missing', () => {
    const a = createAnnouncer({ synth: null });
    expect(a.supported).toBe(false);
    expect(a.say('x')).toBe(false);
    expect(a.voices()).toEqual([]);
    expect(() => { a.cancel(); a.test(); }).not.toThrow();
    expect(a.speaking).toBe(false);
  });
  it('speak() throwing leaves the queue usable', () => {
    const { a, synth, spoken, finish } = setup();
    synth.speak.mockImplementationOnce(() => { throw new Error('boom'); });
    a.say('bad');
    expect(a.speaking).toBe(false);
    a.say('good');
    finish();
    expect(texts(spoken)).toEqual(['good']);
  });
  it('watchdog frees the queue when onend never fires (length-based, scaled by rate)', () => {
    vi.useFakeTimers();
    const { a, spoken, synth } = setup();
    const e = vi.fn(); a.onEnd(e);
    a.say('abcdefghij'); a.say('next');
    vi.advanceTimersByTime(400 + 900 - 1);
    expect(texts(spoken)).toEqual(['abcdefghij']);
    vi.advanceTimersByTime(2);
    expect(synth.cancel).toHaveBeenCalled();
    expect(texts(spoken)).toEqual(['abcdefghij', 'next']);
    vi.advanceTimersByTime(60000);
    expect(a.speaking).toBe(false);
    expect(e).toHaveBeenCalledTimes(1);
  });
  it('watchdog is cleared by a normal end and capped', () => {
    vi.useFakeTimers();
    const { a, spoken, synth, finish } = setup();
    a.say('hi'); finish();
    vi.advanceTimersByTime(60000);
    expect(synth.cancel).not.toHaveBeenCalled();
    a.say('x'.repeat(5000)); a.say('after');
    vi.advanceTimersByTime(30001);
    expect(texts(spoken)).toEqual(['hi', 'x'.repeat(5000), 'after']);
  });
  it('a stale watchdog never cancels newer speech (interrupt, cancel)', () => {
    vi.useFakeTimers();
    const { a, synth } = setup();
    a.say('one'); // watchdog ~490 ms
    vi.advanceTimersByTime(300);
    a.say('crit', { priority: 'critical' }); // replaces 'one'
    synth.cancel.mockClear();
    vi.advanceTimersByTime(250); // old timer would fire here
    expect(synth.cancel).not.toHaveBeenCalled();
    a.cancel();
    synth.cancel.mockClear();
    vi.advanceTimersByTime(60000);
    expect(synth.cancel).not.toHaveBeenCalled();
  });
  it('auto-picks the most natural voice when none is chosen, with natural prosody defaults', () => {
    const { a, spoken } = setup();
    voiceList = [{ name: 'eSpeak', lang: 'en-US', localService: true }, { name: 'Google US English', lang: 'en-US', localService: false }, { name: 'Zed Natural', lang: 'de-DE', localService: true }];
    a.setAllowNetwork(true);
    a.say('x');
    expect((spoken[0]!.voice as { name: string }).name).toBe('Google US English');
    expect(spoken[0]).toMatchObject({ rate: 1, pitch: 1, volume: 1, lang: 'en-US' });
    expect(a.activeVoice()?.name).toBe('Google US English');
  });
  it('queries and ranks the voice list once until voiceschanged (Firefox/Linux can expose >10k voices)', () => {
    const { a, synth, finish } = setup();
    const get = vi.spyOn(synth, 'getVoices');
    for (let i = 0; i < 5; i++) { a.rankedVoices(); a.activeVoice(); void a.networkOnly; a.voices(); }
    a.say('one'); finish();
    expect(get).toHaveBeenCalledTimes(1);
    expect(a.rankedVoices()).toBe(a.rankedVoices()); // stable identity for renders
    voiceList = [{ name: 'C', lang: 'en-US', localService: true }];
    listeners.forEach((l) => l());
    expect(a.rankedVoices().map((v) => v.name)).toEqual(['C']);
    expect(get).toHaveBeenCalledTimes(2);
  });
  it('keeps re-querying while the voice list is empty (some browsers never fire voiceschanged)', () => {
    const { a } = setup();
    voiceList = [];
    expect(a.rankedVoices()).toEqual([]);
    voiceList = [{ name: 'Late', lang: 'en-US', localService: true }];
    expect(a.rankedVoices().map((v) => v.name)).toEqual(['Late']);
  });
  it('re-picks when the voices list arrives later (voiceschanged) unless the user chose', () => {
    const { a, spoken, finish } = setup();
    voiceList = [];
    const cb = vi.fn(); a.onVoicesChanged(cb);
    a.say('one'); finish();
    expect(spoken[0]!.voice).toBeNull();
    voiceList = [{ name: 'Plain', lang: 'en-US', localService: true }, { name: 'Aria Online (Natural)', lang: 'en-US', localService: false }];
    a.setAllowNetwork(true);
    listeners.forEach((l) => l());
    expect(cb).toHaveBeenCalled();
    expect(a.rankedVoices()[0]!.name).toBe('Aria Online (Natural)');
    a.say('two');
    expect((spoken[1]!.voice as { name: string }).name).toBe('Aria Online (Natural)');
    a.setVoice('Plain'); finish();
    a.say('three');
    expect((spoken[2]!.voice as { name: string }).name).toBe('Plain');
    a.setVoice(null); finish();
    a.say('four');
    expect((spoken[3]!.voice as { name: string }).name).toBe('Aria Online (Natural)');
  });
  it('automatic selection ignores network voices until consent is given', () => {
    const { a, spoken, finish } = setup();
    voiceList = [{ name: 'Plain', lang: 'en-US', localService: true }, { name: 'Aria Online (Natural)', lang: 'en-US', localService: false }];
    expect(a.allowNetwork).toBe(false);
    a.say('one'); finish();
    expect((spoken[0]!.voice as { name: string }).name).toBe('Plain');
    a.setAllowNetwork(true);
    a.say('two');
    expect((spoken[1]!.voice as { name: string }).name).toBe('Aria Online (Natural)');
  });
  it('a chosen network voice is ignored without consent', () => {
    const { a, spoken, finish } = setup();
    voiceList = [{ name: 'Plain', lang: 'en-US', localService: true }, { name: 'Net', lang: 'en-US', localService: false }];
    a.setVoice('Net');
    a.say('one'); finish();
    expect((spoken[0]!.voice as { name: string }).name).toBe('Plain');
    a.setAllowNetwork(true);
    a.say('two');
    expect((spoken[1]!.voice as { name: string }).name).toBe('Net');
  });
  it('voices without a localService flag are not treated as local', () => {
    const { a, spoken } = setup();
    voiceList = [{ name: 'Mystery', lang: 'en-US' }];
    a.say('hi', { category: 'countdown' });
    expect(spoken[0]!.voice).toBeNull();
  });
  it('only network voices: summaries stay silent, countdown/alerts use the browser default, notice flag set', () => {
    const { a, spoken } = setup();
    voiceList = [{ name: 'Net', lang: 'en-US', localService: false }];
    expect(a.networkOnly).toBe(true);
    expect(a.say('sum', { category: 'roundSummary' })).toBe(false);
    expect(a.say('sess', { category: 'sessionSummary' })).toBe(false);
    expect(a.say('3', { category: 'countdown' })).toBe(true);
    expect(spoken.map((u) => u.text)).toEqual(['3']);
    expect(spoken[0]!.voice).toBeNull();
    a.setAllowNetwork(true);
    expect(a.networkOnly).toBe(false);
    expect(a.say('sum', { category: 'roundSummary' })).toBe(true);
  });
  it('local voices present: networkOnly is false and summaries speak', () => {
    const { a } = setup();
    expect(a.networkOnly).toBe(false);
    expect(a.say('sum', { category: 'roundSummary' })).toBe(true);
  });
});

describe('announcer voice style, prosody and radio blip', () => {
  function mk(earconMs = 120) {
    const spoken: UtteranceLike[] = [];
    const synth = { speaking: false, speak: vi.fn((u: UtteranceLike) => void spoken.push(u)), cancel: vi.fn(), getVoices: () => [{ name: 'A', lang: 'en-US', localService: true }] };
    const stop = vi.fn();
    const earcon = vi.fn(() => ({ ms: earconMs, stop }));
    const a = createAnnouncer({ synth, lang: 'en-US', earcon, createUtterance: (text) => ({ text, rate: 1, pitch: 0, volume: 0, voice: null, onstart: null, onend: null, onerror: null }) });
    const finish = () => spoken.at(-1)!.onend?.();
    return { a, spoken, earcon, finish, stop };
  }
  const pro = (u: UtteranceLike) => ({ rate: u.rate, pitch: u.pitch, volume: u.volume });

  it('defaults: Engineer style, radio blip on', () => {
    const { a } = mk();
    expect(a.style).toBe('engineer');
    expect(a.radioBlip).toBe(true);
  });

  it('Engineer prosody per category: crisp countdown, punchier Go, warmer slower praise, firm alerts', () => {
    const { a, spoken, finish } = mk(0);
    const say = (cat: Parameters<typeof a.say>[1]) => { a.say('x', cat); const u = spoken.at(-1)!; finish(); return pro(u); };
    expect(say({ category: 'instructions' })).toEqual(PROSODY.instructions);
    expect(say({ category: 'countdown' })).toEqual(PROSODY.countdown);
    expect(say({ category: 'countdown', tone: 'go' })).toEqual(PROSODY.go);
    expect(say({ category: 'roundSummary', tone: 'praise' })).toEqual(PROSODY.praise);
    expect(say({ category: 'alerts' })).toEqual(PROSODY.alerts);
    expect(PROSODY.countdown.rate).toBeGreaterThan(1);
    expect(PROSODY.go.rate).toBeGreaterThan(PROSODY.countdown.rate);
    expect(PROSODY.go.pitch).toBeGreaterThan(PROSODY.countdown.pitch);
    expect(PROSODY.praise.rate).toBeLessThan(1);
    expect(PROSODY.alerts.rate).toBe(1);
  });

  it('layers on the user rate and clamps to safe ranges', () => {
    const { a, spoken, finish } = mk(0);
    a.setRate(2);
    a.say('x', { category: 'countdown', tone: 'go' });
    expect(spoken[0]!.rate).toBe(2);
    finish();
    a.setRate(0.5);
    a.say('y', { category: 'roundSummary', tone: 'praise' });
    expect(spoken[1]!.rate).toBe(0.5);
    expect(prosody('countdown', 'go', 1, 'engineer').pitch).toBeLessThanOrEqual(1.3);
    expect(prosody('alerts', undefined, 1, 'engineer').volume).toBeLessThanOrEqual(1);
  });

  it('Plain style is neutral: user rate only, pitch and volume 1', () => {
    const { a, spoken } = mk(0);
    a.setStyle('plain');
    a.setRate(1.2);
    a.say('Go', { category: 'countdown', tone: 'go', interrupt: true });
    expect(pro(spoken[0]!)).toEqual({ rate: 1.2, pitch: 1, volume: 1 });
  });

  it('radio blip plays only before round/session summaries, and speech waits for it', () => {
    vi.useFakeTimers();
    const { a, spoken, earcon, finish } = mk(120);
    for (const category of ['countdown', 'alerts', 'instructions'] as const) {
      a.say('x', { category, earcon: true });
      finish();
    }
    a.say('crit', { priority: 'critical', earcon: true });
    finish();
    expect(earcon).not.toHaveBeenCalled();
    expect(texts(spoken)).toEqual(['x', 'x', 'x', 'crit']);
    a.say('Round 1.', { category: 'roundSummary', earcon: true });
    expect(earcon).toHaveBeenCalledTimes(1);
    expect(a.speaking).toBe(true);
    expect(texts(spoken)).toHaveLength(4); // waits for the blip
    vi.advanceTimersByTime(120);
    expect(texts(spoken).at(-1)).toBe('Round 1.');
    finish();
    a.say('Round 2.', { category: 'roundSummary' }); // no earcon flag
    expect(earcon).toHaveBeenCalledTimes(1);
    expect(texts(spoken).at(-1)).toBe('Round 2.');
  });

  it('a countdown interrupting during the blip wins: the summary is dropped, the countdown is immediate', () => {
    vi.useFakeTimers();
    const { a, spoken } = mk(120);
    a.say('Round 1.', { category: 'roundSummary', earcon: true });
    a.say('3', { category: 'countdown', interrupt: true });
    expect(texts(spoken)).toEqual(['3']);
    vi.advanceTimersByTime(1000);
    expect(texts(spoken)).toEqual(['3']);
  });

  it('blip toggle off, or no audio (earcon returns 0): summaries speak at once', () => {
    const { a, spoken, earcon } = mk(120);
    a.setRadioBlip(false);
    a.say('Round 1.', { category: 'roundSummary', earcon: true });
    expect(earcon).not.toHaveBeenCalled();
    expect(texts(spoken)).toEqual(['Round 1.']);
    const b = mk(0);
    b.a.say('Session.', { category: 'sessionSummary', earcon: true });
    expect(b.earcon).toHaveBeenCalledTimes(1);
    expect(texts(b.spoken)).toEqual(['Session.']);
  });

  it('an interrupting countdown, a critical alert or cancel() stops a pending blip', () => {
    vi.useFakeTimers();
    for (const interrupt of [
      (a: ReturnType<typeof mk>['a']) => a.say('3', { category: 'countdown', interrupt: true }),
      (a: ReturnType<typeof mk>['a']) => a.say('Input source lost.', { priority: 'critical' }),
      (a: ReturnType<typeof mk>['a']) => a.cancel(),
    ]) {
      const { a, stop, spoken } = mk(300);
      a.say('Round 1.', { category: 'roundSummary', earcon: true });
      expect(stop).not.toHaveBeenCalled();
      interrupt(a);
      expect(stop).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(1000);
      expect(texts(spoken)).not.toContain('Round 1.');
    }
  });

  it('a blip that finished is not stopped later; a non-interrupting critical waits for the summary', () => {
    vi.useFakeTimers();
    const { a, stop, spoken, finish } = mk(120);
    a.say('Round 1.', { category: 'roundSummary', earcon: true });
    vi.advanceTimersByTime(120);
    a.say('3', { category: 'countdown', interrupt: true });
    expect(stop).not.toHaveBeenCalled();
    finish();
    const b = mk(120);
    b.a.say('Round 1.', { category: 'roundSummary', earcon: true });
    b.a.say('c', { priority: 'critical', interrupt: false });
    expect(b.stop).not.toHaveBeenCalled();
    vi.advanceTimersByTime(120);
    expect(texts(b.spoken)).toEqual(['Round 1.']);
    expect(texts(spoken)).toEqual(['Round 1.', '3']);
  });

  it('speech waits for a long blip lead (up to 800 ms)', () => {
    vi.useFakeTimers();
    const { a, spoken } = mk(750);
    a.say('Round 1.', { category: 'roundSummary', earcon: true });
    vi.advanceTimersByTime(749);
    expect(spoken).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(texts(spoken)).toEqual(['Round 1.']);
    const b = mk(5000);
    b.a.say('Round 1.', { category: 'roundSummary', earcon: true });
    vi.advanceTimersByTime(800);
    expect(texts(b.spoken)).toEqual(['Round 1.']);
  });

  it('onChange fires for every setting; setRadioBlip(null) follows the style again; radioBlipChosen tells which', () => {
    const onChange = vi.fn();
    const a = createAnnouncer({ synth: null, onChange });
    a.setEnabled('countdown', false); a.setRate(1.2); a.setStyle('plain'); a.setRadioBlip(true); a.setVoice('A'); a.setAllowNetwork(true);
    expect(onChange).toHaveBeenCalledTimes(6);
    expect(a.radioBlipChosen).toBe(true);
    a.setRadioBlip(null);
    expect(a.radioBlipChosen).toBe(false);
    expect(a.radioBlip).toBe(false); // plain
  });
  it('Plain defaults the blip off; an explicit choice sticks across style changes', () => {
    const { a } = mk();
    a.setStyle('plain');
    expect(a.radioBlip).toBe(false);
    a.setStyle('engineer');
    expect(a.radioBlip).toBe(true);
    a.setRadioBlip(false);
    a.setStyle('plain');
    a.setStyle('engineer');
    expect(a.radioBlip).toBe(false);
    const b = mk();
    b.a.setStyle('plain');
    b.a.setRadioBlip(true);
    b.a.setStyle('engineer');
    b.a.setStyle('plain');
    expect(b.a.radioBlip).toBe(true);
  });

  describe('UK female default', () => {
    const gbVoices = [
      { name: 'Google UK English Female', lang: 'en-GB', localService: false },
      { name: 'Daniel', lang: 'en-GB', localService: true },
      { name: 'Samantha', lang: 'en-US', localService: true },
    ];
    const mk = (opts: { lang?: string } = {}) => {
      const spoken: UtteranceLike[] = [];
      const synth = { speaking: false, speak: vi.fn((u: UtteranceLike) => void spoken.push(u)), cancel: vi.fn(), getVoices: () => gbVoices };
      const a = createAnnouncer({ synth, ...opts, createUtterance: (text) => ({ text, rate: 1, pitch: 0, volume: 0, lang: '', voice: null, onstart: null, onend: null, onerror: null }) });
      return { a, spoken };
    };
    it('defaults to en-GB whatever the browser locale is', () => {
      vi.stubGlobal('navigator', { language: 'de-DE' });
      try { expect(mk().a.lang).toBe('en-GB'); } finally { vi.unstubAllGlobals(); }
    });
    it('skips a network-only UK female without consent, takes it with consent', () => {
      const { a, spoken } = mk();
      expect(a.activeVoice()?.name).toBe('Daniel'); // best LOCAL voice by the same order (en-GB before en-US)
      a.say('x');
      expect(spoken[0]).toMatchObject({ lang: 'en-GB' });
      a.setAllowNetwork(true);
      expect(a.activeVoice()?.name).toBe('Google UK English Female');
    });
    it('an explicit choice overrides the default', () => {
      const { a, spoken } = mk();
      a.setVoice('Samantha');
      a.say('x');
      expect((spoken[0]!.voice as { name: string }).name).toBe('Samantha');
      expect(spoken[0]!.lang).toBe('en-US');
    });
    it('with no voice at all, utterances still carry en-GB', () => {
      const spoken: UtteranceLike[] = [];
      const synth = { speaking: false, speak: (u: UtteranceLike) => void spoken.push(u), cancel() {}, getVoices: () => [] };
      createAnnouncer({ synth, createUtterance: (text) => ({ text, rate: 1, pitch: 0, volume: 0, lang: '', voice: null, onstart: null, onend: null, onerror: null }) }).say('x');
      expect(spoken[0]!.lang).toBe('en-GB');
    });
  });
});

describe('announcer voice modes: Built-in clips, System voice, Screen reader', () => {
  const urls = new Map([['3', '/c/3.mp3'], ['2', '/c/2.mp3'], ['1', '/c/1.mp3'], ['Go', '/c/go.mp3'], ['Input source lost.', '/c/lost.mp3'], ['Paused.', '/c/p.mp3']]);
  const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };
  function clipSetup(o: { preload?: string[]; noSynth?: boolean; networkOnly?: boolean; shownElsewhere?: (t: string, c: string) => boolean } = {}) {
    const f = fakeClipCtx();
    const clips = createClipPlayer({ urls, ctx: () => f.ctx, fetch: f.fetch, preload: o.preload });
    const spoken: UtteranceLike[] = [];
    const synth = o.noSynth ? null : {
      speaking: false, speak: vi.fn((u: UtteranceLike) => { spoken.push(u); }), cancel: vi.fn(),
      getVoices: () => [{ name: 'A', lang: 'en-GB', localService: !o.networkOnly }],
    };
    const live: [string, boolean][] = [];
    const paths: [string, string][] = [];
    const a = createAnnouncer({
      synth, clips, live: (t, c) => live.push([t, c]), onUtter: (t, p) => paths.push([t, p]), shownElsewhere: o.shownElsewhere, now: () => Date.now(),
      createUtterance: (text) => ({ text, rate: 1, pitch: 0, volume: 0, lang: '', voice: null, onstart: null, onend: null, onerror: null }),
    });
    return { a, f, clips, synth: synth!, spoken, live, paths };
  }
  const bufText = (s: { buffer: unknown }) => (s.buffer as { text: string }).text;

  it('session mute: stops the clip and cancels speechSynthesis; nothing sounds; alerts and critical lines still reach the live region', async () => {
    let elsewhere = false;
    const { a, f, synth, spoken, live, paths } = clipSetup({ preload: ['Go'], shownElsewhere: (t) => elsewhere && t === 'Input source lost.' });
    a.say('Go', { category: 'countdown' });
    await flush();
    a.say('Round 3 complete.', { category: 'roundSummary' });
    expect(f.sources).toHaveLength(1);
    a.setMuted(true);
    expect(a.muted).toBe(true);
    expect(f.sources[0]!.stopped.length).toBe(1); // the clip is stopped
    expect(synth.cancel).toHaveBeenCalled();
    expect(a.speaking).toBe(false);
    expect(a.say('Go', { category: 'countdown' })).toBe(false);
    expect(a.say('Round 4 complete.', { category: 'roundSummary' })).toBe(false);
    expect(a.say('Input source lost.', { priority: 'critical' })).toBe(true);
    expect(a.say('Cannot pause now.', { category: 'alerts' })).toBe(true);
    elsewhere = true; // the Train view's own alert region already announces it
    expect(a.say('Input source lost.', { priority: 'critical' })).toBe(true);
    await flush();
    expect(f.sources).toHaveLength(1);
    expect(texts(spoken)).toEqual([]);
    expect(live).toEqual([['Input source lost.', true], ['Cannot pause now.', false]]);
    expect(paths.filter(([, p]) => p === 'clip' || p === 'synth')).toEqual([['Go', 'clip']]);
    a.setMuted(false);
    a.say('Round 5 complete.', { category: 'roundSummary' });
    expect(texts(spoken)).toEqual(['Round 5 complete.']);
  });
  it('defaults to Built-in; an exact manifest match plays the clip, anything else falls back to speechSynthesis', async () => {
    const { a, f, synth, spoken, paths } = clipSetup();
    expect(a.voiceMode).toBe('builtin');
    expect(a.say('3', { category: 'countdown' })).toBe(true);
    await flush();
    expect(f.sources.map(bufText)).toEqual(['/c/3.mp3']);
    expect(synth.speak).not.toHaveBeenCalled();
    f.sources[0]!.end();
    a.say('Round 3 complete.', { category: 'roundSummary' });
    a.say('paused.'); // case differs: no exact match
    await flush();
    expect(texts(spoken)).toEqual(['Round 3 complete.']);
    expect(paths).toEqual([['3', 'clip'], ['Round 3 complete.', 'synth']]);
  });
  it('preloaded clips start synchronously on the countdown event (no fetch wait)', async () => {
    const { a, f, clips } = clipSetup({ preload: ['3', '2', '1', 'Go'] });
    clips.preload();
    await flush();
    a.say('3', { category: 'countdown', interrupt: true });
    expect(f.sources.map(bufText)).toEqual(['/c/3.mp3']);
    expect(f.sources[0]!.started).toEqual([10]);
  });
  it('countdown: the next number replaces a still-playing clip with a short fade; none is dropped', async () => {
    const { a, f, clips, paths } = clipSetup({ preload: ['3', '2', '1', 'Go'] });
    clips.preload();
    await flush();
    for (const t of ['3', '2', '1']) a.say(t, { category: 'countdown', interrupt: true });
    a.say('Go', { category: 'countdown', interrupt: true, tone: 'go' });
    expect(f.sources.map(bufText)).toEqual(['/c/3.mp3', '/c/2.mp3', '/c/1.mp3', '/c/go.mp3']);
    expect(f.sources.slice(0, 3).every((s) => s.stopped.length === 1)).toBe(true); // faded out, then stopped
    expect(f.sources[3]!.stopped).toEqual([]);
    expect(paths.map((p) => p[1])).toEqual(['clip', 'clip', 'clip', 'clip']);
  });
  it('ducking hooks fire for clips: start on play, end when the queue drains', async () => {
    const { a, f } = clipSetup();
    const s = vi.fn(), e = vi.fn();
    a.onStart(s); a.onEnd(e);
    a.say('Paused.');
    a.say('3', { category: 'countdown' });
    expect(s).toHaveBeenCalledTimes(1);
    await flush();
    f.sources[0]!.end();
    await flush();
    expect(e).not.toHaveBeenCalled();
    f.sources[1]!.end();
    expect(e).toHaveBeenCalledTimes(1);
    expect(a.speaking).toBe(false);
  });
  it('a critical clip interrupts a speechSynthesis line and jumps the queue; priority order is kept', async () => {
    const { a, f, synth, spoken } = clipSetup();
    a.say('long line one'); a.say('two');
    a.say('Input source lost.', { priority: 'critical' });
    expect(synth.cancel).toHaveBeenCalled();
    await flush();
    expect(f.sources.map(bufText)).toEqual(['/c/lost.mp3']);
    f.sources[0]!.end();
    expect(texts(spoken)).toEqual(['long line one', 'two']);
  });
  it('a clip that cannot load falls back to speechSynthesis; audio locked or suspended uses speechSynthesis directly', async () => {
    const { a, f, spoken, paths } = clipSetup();
    f.fetch.mockResolvedValueOnce({ ok: false, arrayBuffer: async () => new ArrayBuffer(0) });
    a.say('Paused.');
    await flush();
    expect(texts(spoken)).toEqual(['Paused.']);
    spoken[0]!.onend?.();
    f.raw.state = 'suspended';
    a.say('3', { category: 'countdown' });
    expect(texts(spoken)).toEqual(['Paused.', '3']);
    expect(paths).toEqual([['Paused.', 'dropped'], ['Paused.', 'synth'], ['3', 'synth']]); // the failed clip is reported, then its fallback
  });
  const slow = (f: ReturnType<typeof fakeClipCtx>) => {
    let resolve!: () => void;
    f.fetch.mockImplementationOnce((url: string) => new Promise((r) => { resolve = () => r({ ok: true, arrayBuffer: async () => new TextEncoder().encode(url).buffer as ArrayBuffer }); }));
    return () => resolve();
  };
  it('a countdown clip decoding within 250 ms of its event plays late as a clip, never speechSynthesis', async () => {
    vi.useFakeTimers();
    const { a, f, spoken, paths } = clipSetup();
    const resolve = slow(f);
    a.say('3', { category: 'countdown' });
    vi.advanceTimersByTime(200);
    resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(spoken).toEqual([]);
    expect(paths).toEqual([['3', 'clip']]);
  });
  it('a late Go (clip ready only after 250 ms) is dropped: no clip, no speechSynthesis', async () => {
    vi.useFakeTimers();
    const { a, f, spoken, paths } = clipSetup();
    const resolve = slow(f);
    a.say('Go', { category: 'countdown', interrupt: true, tone: 'go' });
    vi.advanceTimersByTime(350); // Codex repro: round at 502 ms, Go at 853 ms
    resolve();
    await vi.advanceTimersByTimeAsync(5000);
    expect(spoken).toEqual([]);
    expect(paths).toEqual([['Go', 'dropped']]); // diagnostics: a line that never sounded is reported
    expect(a.speaking).toBe(false);
  });
  it('a countdown line held in the queue past 250 ms (behind a critical) is dropped', async () => {
    vi.useFakeTimers();
    const { a, f, paths } = clipSetup({ preload: ['Input source lost.', 'Paused.', '3'] });
    f.fetch.mockClear();
    a.say('Input source lost.', { priority: 'critical', interrupt: false });
    a.say('Paused.', { priority: 'critical', interrupt: false }); // queued: a countdown line goes after earlier criticals
    await vi.advanceTimersByTimeAsync(0);
    a.say('3', { category: 'countdown', interrupt: true }); // stops the lost line; Paused. plays first
    await vi.advanceTimersByTimeAsync(400);
    f.sources.at(-1)!.end(); // Paused. ends after the 3 is stale
    await vi.advanceTimersByTimeAsync(1000);
    expect(paths).toEqual([['Input source lost.', 'clip'], ['Paused.', 'clip'], ['3', 'dropped']]);
    expect(a.speaking).toBe(false);
  });
  it('speechSynthesis countdown lines (no clip) queued past 250 ms are dropped too', async () => {
    vi.useFakeTimers();
    const { a, spoken } = clipSetup();
    a.say('long line', { priority: 'critical' });
    a.say('4', { category: 'countdown' }); // no clip: speechSynthesis, queued behind the critical
    vi.advanceTimersByTime(400);
    spoken[0]!.onend?.();
    expect(texts(spoken)).toEqual(['long line']);
  });
  it('a stale number never plays after Go', async () => {
    vi.useFakeTimers();
    const { a, f, spoken, paths } = clipSetup();
    const resolve = slow(f);
    a.say('1', { category: 'countdown', interrupt: true });
    vi.advanceTimersByTime(100);
    a.say('Go', { category: 'countdown', interrupt: true, tone: 'go' });
    await vi.advanceTimersByTimeAsync(0);
    resolve();
    await vi.advanceTimersByTimeAsync(1000);
    expect(spoken).toEqual([]);
    expect(paths).toEqual([['1', 'dropped'], ['Go', 'clip']]); // interrupted before it sounded
  });
  it('stopCountdown() drops a pending or playing countdown line, keeps other speech', async () => {
    vi.useFakeTimers();
    const { a, f, paths } = clipSetup();
    const resolve = slow(f);
    a.say('2', { category: 'countdown', interrupt: true });
    a.stopCountdown();
    resolve();
    await vi.advanceTimersByTimeAsync(1000);
    expect(paths).toEqual([['2', 'dropped']]);
    expect(a.speaking).toBe(false);
    a.say('Paused.');
    await vi.advanceTimersByTimeAsync(0);
    a.stopCountdown();
    expect(paths).toEqual([['2', 'dropped'], ['Paused.', 'clip']]);
    expect(f.sources.at(-1)!.stopped).toEqual([]);
  });
  it('the dev server logs every line played or dropped; tests and any non-DEV build (even --mode development) stay silent', async () => {
    vi.useFakeTimers();
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      const { a, f } = clipSetup({ preload: ['3'] });
      const resolve = slow(f);
      a.say('Go', { category: 'countdown' });
      vi.advanceTimersByTime(300);
      resolve();
      await vi.advanceTimersByTimeAsync(100);
      expect(info).not.toHaveBeenCalled(); // MODE test
      vi.stubEnv('MODE', 'development');
      vi.stubEnv('DEV', false); // vite build --mode development: a production build
      a.say('Paused.');
      await vi.advanceTimersByTimeAsync(100);
      f.sources.at(-1)!.end();
      expect(info).not.toHaveBeenCalled();
      vi.stubEnv('DEV', true); // the dev server
      a.say('2', { category: 'countdown' });
      a.stopCountdown();
      a.say('Paused.');
      await vi.advanceTimersByTimeAsync(100);
      expect(info.mock.calls).toEqual([['[voice]', '2', 'dropped'], ['[voice]', 'Paused.', 'clip']]);
    } finally {
      vi.unstubAllEnvs();
      info.mockRestore();
    }
  });
  it('cancel() stops a playing clip', async () => {
    const { a, f } = clipSetup();
    a.say('3');
    await flush();
    a.cancel();
    expect(f.sources[0]!.stopped).toHaveLength(1);
    expect(a.speaking).toBe(false);
  });
  it('Built-in works without speechSynthesis for clip lines only', async () => {
    const f = fakeClipCtx();
    const a = createAnnouncer({ synth: null, clips: createClipPlayer({ urls, ctx: () => f.ctx, fetch: f.fetch }) });
    expect(a.say('3', { category: 'countdown' })).toBe(true);
    expect(a.say('Round 1 complete.', { category: 'roundSummary' })).toBe(false);
  });
  it('System voice: today\'s speechSynthesis behaviour, clips never play', async () => {
    const { a, f, spoken, paths } = clipSetup();
    a.setVoiceMode('system');
    a.say('3', { category: 'countdown' });
    await flush();
    expect(f.sources).toEqual([]);
    expect(texts(spoken)).toEqual(['3']);
    expect(spoken[0]!.lang).toBe('en-GB');
    expect(paths).toEqual([['3', 'synth']]);
  });
  it('Screen reader: no speech audio; polite live region, critical lines assertive; style and toggles still apply', async () => {
    const { a, f, synth, live, paths } = clipSetup();
    const s = vi.fn(); a.onStart(s);
    a.setVoiceMode('screenreader');
    expect(a.say('Paused.')).toBe(true);
    expect(a.say('Input source lost.', { priority: 'critical' })).toBe(true);
    a.setEnabled('countdown', false);
    expect(a.say('3', { category: 'countdown' })).toBe(false);
    await flush();
    expect(live).toEqual([['Paused.', false], ['Input source lost.', true]]);
    expect(synth.speak).not.toHaveBeenCalled();
    expect(f.sources).toEqual([]);
    expect(s).not.toHaveBeenCalled(); // nothing to duck under
    expect(paths.map((p) => p[1])).toEqual(['live', 'live']);
  });
  it('switching mode stops what is playing; onChange fires', () => {
    const changed = vi.fn();
    const a = createAnnouncer({ synth: null, onChange: changed });
    a.setVoiceMode('system');
    expect(a.voiceMode).toBe('system');
    expect(changed).toHaveBeenCalled();
  });
  describe('critical lines are never dropped; fallbacks keep network-voice consent', () => {
    const slow = (f: ReturnType<typeof fakeClipCtx>) => {
      let resolve!: (ok: boolean) => void;
      f.fetch.mockImplementationOnce((url: string) => new Promise((r) => { resolve = (ok) => r({ ok, arrayBuffer: async () => new TextEncoder().encode(url).buffer as ArrayBuffer }); }));
      return (ok: boolean) => resolve(ok);
    };
    it('no speechSynthesis: a slow critical clip is waited for and played when it arrives; the queue waits for it', async () => {
      vi.useFakeTimers();
      const { a, f, live, paths } = clipSetup({ noSynth: true });
      const arrive = slow(f);
      expect(a.say('Input source lost.', { priority: 'critical' })).toBe(true);
      expect(a.say('Paused.')).toBe(true);
      await vi.advanceTimersByTimeAsync(3000); // far past the 500 ms critical budget
      expect(f.sources).toEqual([]);
      expect(a.speaking).toBe(true);
      arrive(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(f.sources.map(bufText)).toEqual(['/c/lost.mp3']);
      f.sources[0]!.end();
      await vi.advanceTimersByTimeAsync(0);
      expect(f.sources.map(bufText)).toEqual(['/c/lost.mp3', '/c/p.mp3']);
      expect(live).toEqual([]);
      expect(paths.map((p) => p[1])).toEqual(['clip', 'clip']);
    });
    it('no speechSynthesis: a clip that fails goes to the live region (assertive for critical lines)', async () => {
      const { a, f, live, paths } = clipSetup({ noSynth: true });
      f.fetch.mockResolvedValueOnce({ ok: false, arrayBuffer: async () => new ArrayBuffer(0) });
      a.say('Input source lost.', { priority: 'critical' });
      await flush();
      expect(live).toEqual([['Input source lost.', true]]);
      expect(paths).toEqual([['Input source lost.', 'dropped'], ['Input source lost.', 'live']]); // the failed clip, then the line itself
      expect(a.speaking).toBe(false);
    });
    it('no speechSynthesis and audio locked: a clip line is announced in the live region, not dropped', () => {
      const { a, f, live } = clipSetup({ noSynth: true });
      f.raw.state = 'suspended';
      expect(a.say('Session stopped.', { priority: 'critical' })).toBe(false); // no clip either: not in this test's clip set
      expect(a.say('Input source lost.', { priority: 'critical' })).toBe(true);
      expect(live).toEqual([['Input source lost.', true]]);
    });
    it('only network voices and no consent: a clip line that falls back goes to the live region, never to the network voice', async () => {
      const { a, f, spoken, live } = clipSetup({ networkOnly: true });
      f.raw.state = 'suspended'; // clips cannot play
      a.say('Input source lost.', { priority: 'critical' });
      a.say('Paused.');
      await flush();
      expect(spoken).toEqual([]);
      expect(live).toEqual([['Input source lost.', true], ['Paused.', false]]);
      f.raw.state = 'running';
      f.fetch.mockResolvedValueOnce({ ok: false, arrayBuffer: async () => new ArrayBuffer(0) }); // fetch failure: same rule
      a.say('3', { category: 'countdown' });
      await flush();
      expect(spoken).toEqual([]);
      expect(live.at(-1)).toEqual(['3', false]);
    });
    it('with consent, the same fallback uses speechSynthesis', async () => {
      const { a, f, spoken } = clipSetup({ networkOnly: true });
      a.setAllowNetwork(true);
      f.raw.state = 'suspended';
      a.say('Input source lost.', { priority: 'critical' });
      expect(texts(spoken)).toEqual(['Input source lost.']);
    });
    it('Screen reader: lines the page already announces (stage region, input-lost alert) are not repeated in the live region', () => {
      let stageShown = true;
      const { a, live } = clipSetup({ shownElsewhere: (t, c) => stageShown && (c === 'countdown' || t === 'Input source lost.') });
      a.setVoiceMode('screenreader');
      expect(a.say('3', { category: 'countdown' })).toBe(true);
      expect(a.say('Input source lost.', { priority: 'critical' })).toBe(true);
      a.say('Cannot pause now.', { category: 'alerts' });
      expect(live).toEqual([['Cannot pause now.', false]]);
      expect(a.say('Get ready', { category: 'countdown' })).toBe(true); // the stage chip says "Get ready, round n of m"
      expect(a.say('Go', { category: 'countdown' })).toBe(true); // the stage chip announces the countdown itself
      expect(live).toEqual([['Cannot pause now.', false]]);
      stageShown = false; // e.g. another view: nothing else announces it, so the live region does
      a.say('3', { category: 'countdown' });
      expect(live.at(-1)).toEqual(['3', false]);
      a.say('Get ready', { category: 'countdown' });
      expect(live.filter(([t]) => t === 'Get ready')).toEqual([['Get ready', false]]); // once
      a.setEnabled('countdown', false); // the Countdown toggle governs Get ready too
      expect(a.say('Get ready', { category: 'countdown' })).toBe(false);
      expect(live.filter(([t]) => t === 'Get ready')).toHaveLength(1);
    });
  });
});

describe('announcer stopNormal (chart out of view)', () => {
  it('drops queued and current non-critical speech; critical alerts keep playing', () => {
    const spoken: UtteranceLike[] = [];
    const synth = { speaking: false, speak: (u: UtteranceLike) => void spoken.push(u), cancel: vi.fn(), getVoices: () => [{ name: 'A', lang: 'en-GB', localService: true }] };
    const a = createAnnouncer({ synth, createUtterance: (text) => ({ text, rate: 1, pitch: 0, volume: 0, lang: '', voice: null, onstart: null, onend: null, onerror: null }) });
    a.say('Round 1 complete.', { category: 'roundSummary' });
    a.say('Input source lost.', { priority: 'critical' });
    a.say('Next up.', { category: 'instructions' });
    a.stopNormal();
    expect(synth.cancel).toHaveBeenCalled();
    expect(spoken.map((u) => u.text)).toEqual(['Round 1 complete.', 'Input source lost.']);
    spoken.at(-1)!.onend!();
    expect(spoken.map((u) => u.text)).toEqual(['Round 1 complete.', 'Input source lost.']); // Next up. was dropped
    a.say('Input source lost.', { priority: 'critical' });
    synth.cancel.mockClear();
    a.stopNormal(); // a critical line in progress is not cut
    expect(synth.cancel).not.toHaveBeenCalled();
  });
});
