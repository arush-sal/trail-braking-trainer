import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServices } from './services';
import type { SynthLike, UtteranceLike } from '../audio/speech/announcer';
import type { RecognitionLike } from '../controls/voice';
import { fakeCtx } from '../audio/sonify/fakeCtx';

afterEach(() => vi.useRealTimers());

function fakeSynth() {
  const spoken: string[] = [];
  const synth: SynthLike = { speaking: false, speak: (u) => void spoken.push(u.text), cancel: () => undefined, getVoices: () => [] };
  const createUtterance = (text: string): UtteranceLike => ({ text, rate: 1, voice: null, onstart: null, onend: null, onerror: null });
  return { spoken, speech: { synth, createUtterance } };
}

describe('createServices', () => {
  it('speaks the stop confirmation prompt when voice needs a second "stop"', async () => {
    const s = fakeSynth();
    let rec: RecognitionLike | null = null;
    class Rec {
      continuous = false; interimResults = false; lang = ''; maxAlternatives = 1;
      onstart = null; onend = null; onerror = null; onresult: RecognitionLike['onresult'] = null;
      constructor() { rec = this as unknown as RecognitionLike; }
      start() {} stop() {} abort() {}
    }
    const svc = createServices({ ...s.speech, voiceCtor: Rec as never, queryMic: async () => 'granted' });
    await svc.voice.enable({ privacyAcknowledged: true });
    rec!.onresult!({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: 'stop', confidence: 0.9 } }] } as never);
    expect(s.spoken).toEqual(['Say stop again to confirm.']);
  });

  it('voice failures after enabling are spoken (eyes-free), not only shown', async () => {
    const s = fakeSynth();
    let rec: RecognitionLike | null = null;
    class Rec {
      continuous = false; interimResults = false; lang = ''; maxAlternatives = 1;
      onstart = null; onend = null; onerror: RecognitionLike['onerror'] = null; onresult = null;
      constructor() { rec = this as unknown as RecognitionLike; }
      start() {} stop() {} abort() {}
    }
    const svc = createServices({ ...s.speech, voiceCtor: Rec as never, queryMic: async () => 'granted' });
    await svc.voice.enable({ privacyAcknowledged: true });
    rec!.onerror!({ error: 'not-allowed' });
    expect(s.spoken).toEqual(['Microphone denied. Use buttons.']);
    const d = fakeSynth();
    const svc2 = createServices({ ...d.speech, voiceCtor: Rec as never, queryMic: async () => 'denied' });
    await svc2.voice.enable({ privacyAcknowledged: true });
    expect(d.spoken).toEqual(['Microphone denied. Use buttons.']);
  });

  it('session audio suspended or closed after running is spoken once per transition', async () => {
    const s = fakeSynth();
    const f = fakeCtx();
    const svc = createServices({ ...s.speech, audioCtx: () => f.ctx, getGamepads: () => [], raf: null });
    await svc.sonify.unlock();
    expect(s.spoken).toEqual([]);
    f.raw.state = 'suspended';
    f.raw.onstatechange!();
    f.raw.onstatechange!();
    expect(s.spoken).toEqual(['Audio paused. Press enable audio.']);
    await svc.sonify.unlock();
    expect(s.spoken).toHaveLength(1);
  });

  it('polls gamepad command buttons independently of the training source, only while needed', () => {
    vi.useFakeTimers();
    const s = fakeSynth();
    const pad = { id: 'Pad', index: 0, connected: true, timestamp: 0, axes: [], buttons: [{ value: 0 }, { value: 0 }] };
    const getGamepads = vi.fn(() => [pad]);
    const svc = createServices({ ...s.speech, getGamepads, raf: null });
    const stop = svc.watchPads();
    getGamepads.mockClear(); // the connect check: no standard-mapping pad, so no navigation poll
    vi.advanceTimersByTime(100);
    expect(getGamepads).not.toHaveBeenCalled(); // no button binding, not learning: no polling
    svc.bindings.learn('stop', 'gamepad');
    vi.advanceTimersByTime(50);
    pad.buttons[1]!.value = 1;
    vi.advanceTimersByTime(50);
    expect(svc.bindings.list().buttons).toEqual([{ deviceId: 'Pad#0', index: 1, action: 'stop' }]);
    pad.buttons[1]!.value = 0;
    vi.advanceTimersByTime(50);
    pad.buttons[1]!.value = 1;
    vi.advanceTimersByTime(50);
    expect(s.spoken).toEqual(['Cannot stop now.']); // dispatched; no session yet -> rejected aloud
    svc.bindings.unbindButton('Pad#0', 1);
    getGamepads.mockClear();
    vi.advanceTimersByTime(100);
    expect(getGamepads).not.toHaveBeenCalled();
    stop();
  });

  it('a gamepad button mapped as a training input cannot be bound as a command', () => {
    const svc = createServices({ ...fakeSynth().speech, getGamepads: () => [], raf: null });
    svc.setTrainingMappings({ brake: { deviceId: 'Pad#0', kind: 'button', index: 7 } as never });
    expect(svc.bindings.bindButton('Pad#0', 7, 'stop')).toEqual({ ok: false, reason: 'training-input' });
  });

  it('test hooks exist only in the e2e build mode, and the trace is bounded', () => {
    expect(createServices({ ...fakeSynth().speech }).hook).toBeUndefined(); // MODE 'test' (dev is the same)
    vi.stubEnv('MODE', 'e2e');
    try {
      const svc = createServices({ ...fakeSynth().speech, getGamepads: () => [], raf: null });
      for (let i = 0; i < 5000; i++) svc.trace!({ say: String(i) });
      expect(svc.hook!.phrases.length).toBeLessThanOrEqual(1000);
      expect(svc.hook!.phrases.at(-1)).toBe('4999');
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('saved setup (tbt.setup.v1)', () => {
  const store = () => {
    const m = new Map<string, string>();
    return { m, storage: { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) } };
  };
  const mapping = { deviceId: 'Wheel#0', kind: 'axis' as const, index: 1, invert: true, min: -0.9, max: 1, center: 0, deadzone: 0, calibrated: true };

  it('keys, speech, volume, source and mappings round-trip through storage; sound confirmation is not part of it', () => {
    vi.useFakeTimers();
    const { m, storage } = store();
    const a = createServices({ synth: null, storage });
    a.bindings.bindKey('KeyK', 'start');
    a.bindings.bindButton('Wheel#0', 3, 'skip');
    a.announcer.setStyle('plain');
    a.announcer.setRate(1.25);
    a.announcer.setEnabled('countdown', false);
    a.announcer.setAllowNetwork(true);
    a.announcer.setVoice('Daniel');
    a.announcer.setVoiceMode('screenreader');
    a.sonify.setVolume(0.2);
    a.setup.changed();
    a.setup.setTones({ style: 'continuous', sounds: { brake: 'glass', steering: 'wood', throttle: 'pop' }, bed: false });
    a.setup.setSource('gt7');
    a.setup.setMappings({ brake: mapping });
    vi.advanceTimersByTime(400);
    expect([...m.keys()]).toEqual(['tbt.setup.v1']);
    expect(Object.keys(JSON.parse(m.get('tbt.setup.v1')!)).sort()).toEqual(['buttons', 'keys', 'mappings', 'source', 'speech', 'tones', 'v', 'volume']);
    const b = createServices({ synth: null, storage });
    expect(b.bindings.list().keys).toContainEqual({ code: 'KeyK', action: 'start' });
    expect(b.bindings.list().buttons).toEqual([{ deviceId: 'Wheel#0', index: 3, action: 'skip' }]);
    expect([b.announcer.style, b.announcer.rate, b.announcer.isEnabled('countdown'), b.announcer.allowNetwork, b.announcer.selectedVoice]).toEqual(['plain', 1.25, false, true, 'Daniel']);
    expect(b.announcer.voiceMode).toBe('screenreader');
    expect(b.announcer.radioBlipChosen).toBe(false); // never toggled: still follows the style
    expect(b.sonify.volume).toBe(0.2);
    expect(b.sonify.tones).toEqual({ style: 'continuous', sounds: { brake: 'glass', steering: 'wood', throttle: 'pop' }, bed: false });
    expect(b.setup.source).toBe('gt7');
    expect(b.setup.saved?.mappings).toEqual({ brake: mapping });
    vi.useRealTimers();
  });

  it('a setup saved before the voice setting loads as Built-in; Screen reader lines reach the live region, not speech', () => {
    const { m, storage } = store();
    const old = { v: 1, source: 'gamepad', mappings: {}, keys: [], buttons: [], volume: 0.2,
      speech: { enabled: { instructions: true, brief: true, countdown: true, roundSummary: true, sessionSummary: true }, style: 'plain', radioBlip: null, rate: 1, voice: null, allowNetwork: false } };
    m.set('tbt.setup.v1', JSON.stringify(old));
    const s = fakeSynth();
    const a = createServices({ ...s.speech, storage });
    expect(a.announcer.voiceMode).toBe('builtin');
    a.announcer.setVoiceMode('screenreader');
    a.announcer.say('Paused.');
    a.announcer.say('Input source lost.', { priority: 'critical' });
    expect(s.spoken).toEqual([]);
    expect(document.querySelector('[aria-live="polite"]')!.textContent).toBe('Paused.');
    expect(document.querySelector('[aria-live="assertive"]')!.textContent).toBe('Input source lost.');
  });

  it('Screen reader: each line is announced once; the Train view stage region owns countdown, Go, pause/resume/stop and input lost', () => {
    const s = fakeSynth();
    const a = createServices({ ...s.speech, storage: null });
    a.announcer.setVoiceMode('screenreader');
    const view = document.createElement('section'); // the shown Train view
    view.className = 'view';
    view.dataset.view = 'train';
    const stage = document.createElement('span');
    stage.dataset.stage = 'countdown'; // StageChip, mounted on the Train view during a session
    view.append(stage);
    document.body.append(view);
    const polite = () => [...document.querySelectorAll('[aria-live="polite"] p')].map((p) => p.textContent);
    const assertive = () => [...document.querySelectorAll('[aria-live="assertive"] p')].map((p) => p.textContent);
    const before = [polite().length, assertive().length];
    for (const t of ['3', 'Go!']) a.announcer.say(t, { category: 'countdown' });
    for (const t of ['Input source lost. Check the device.', 'Brake input lost.', 'Session stopped.']) a.announcer.say(t, { priority: 'critical' });
    for (const t of ['Paused. Take your time.', 'Resumed.']) a.announcer.say(t);
    a.announcer.say('Cannot pause now.', { category: 'alerts' });
    expect([polite().slice(before[0]), assertive().slice(before[1])]).toEqual([['Cannot pause now.'], []]);
    view.hidden = true; // another view (Train stays mounted, hidden): nothing else announces the countdown
    a.announcer.say('2', { category: 'countdown' });
    expect(polite().at(-1)).toBe('2');
    view.remove();
  });

  it('the test source is never saved; consent is not invented', () => {
    vi.useFakeTimers();
    const { m, storage } = store();
    const a = createServices({ synth: null, storage });
    a.setup.setSource('test');
    a.bindings.bindKey('KeyK', 'start');
    vi.advanceTimersByTime(400);
    const saved = JSON.parse(m.get('tbt.setup.v1')!);
    expect(saved.source).toBe('gamepad');
    expect(saved.speech.allowNetwork).toBe(false);
    vi.useRealTimers();
  });

  it('forget() clears storage and resets keys, speech and volume in memory', () => {
    vi.useFakeTimers();
    const { m, storage } = store();
    const a = createServices({ synth: null, storage });
    a.bindings.bindKey('KeyK', 'start');
    a.announcer.setStyle('plain');
    a.sonify.setVolume(0.2);
    a.setup.setTones({ style: 'continuous' });
    vi.advanceTimersByTime(400);
    expect(m.has('tbt.setup.v1')).toBe(true);
    a.setup.forget();
    vi.advanceTimersByTime(400);
    expect(m.has('tbt.setup.v1')).toBe(false);
    expect(a.bindings.list().keys).not.toContainEqual({ code: 'KeyK', action: 'start' });
    expect([a.announcer.style, a.announcer.radioBlipChosen, a.sonify.volume, a.setup.source]).toEqual(['engineer', false, 0.15, 'gamepad']);
    expect(a.sonify.tones).toEqual({ style: 'pulse', sounds: { brake: 'gate', steering: 'wood', throttle: 'pop' }, bed: false });
    vi.useRealTimers();
  });

  it('forget() that cannot delete the saved setup reports false and leaves the setup in memory as it was', () => {
    vi.useFakeTimers();
    const { m, storage } = store();
    const a = createServices({ synth: null, storage: { ...storage, removeItem: () => { throw new Error('denied'); } } });
    a.bindings.bindKey('KeyK', 'start');
    a.announcer.setStyle('plain');
    vi.advanceTimersByTime(400);
    expect(a.setup.forget()).toBe(false);
    expect(a.bindings.list().keys).toContainEqual({ code: 'KeyK', action: 'start' });
    expect(a.announcer.style).toBe('plain');
    expect(m.has('tbt.setup.v1')).toBe(true);
    expect(createServices({ synth: null, storage }).setup.forget()).toBe(true);
    vi.useRealTimers();
  });

  it('a page hide flushes a pending save at once', () => {
    vi.useFakeTimers();
    const { m, storage } = store();
    const a = createServices({ synth: null, storage });
    const off = a.setup.watch(window);
    a.bindings.bindKey('KeyK', 'start');
    window.dispatchEvent(new Event('pagehide'));
    expect(m.has('tbt.setup.v1')).toBe(true);
    off();
    vi.useRealTimers();
  });
});

describe('Bluetooth keep-alive wiring (ADR 0018)', () => {
  const svcWith = () => {
    const f = fakeCtx();
    const svc = createServices({ ...fakeSynth().speech, audioCtx: () => f.ctx, getGamepads: () => [], raf: null, storage: null });
    return { f, svc };
  };
  const bridge = () => {
    let fn: ((b: { events: []; snapshot: { state: string } }) => void) | null = null;
    return { subscribe: (f: typeof fn) => { fn = f; return () => { fn = null; }; }, step: (state: string) => fn?.({ events: [], snapshot: { state } }) };
  };

  it('starts on the unlock gesture itself (Enable sound / Test tone), then follows the session', async () => {
    vi.useFakeTimers();
    const { svc } = svcWith();
    const b = bridge();
    const off = svc.watchSession(b as never);
    await svc.sonify.unlock();
    expect(svc.keepAlive.active).toBe(true); // the unlock window
    b.step('PREPARE');
    vi.advanceTimersByTime(20_000);
    expect(svc.keepAlive.active).toBe(true); // the session keeps it
    b.step('COMPLETE');
    expect(svc.keepAlive.active).toBe(false);
    svc.sonify.testTone();
    expect(svc.keepAlive.active).toBe(true); // Test tone opens the window again
    off();
  });

  it('the switch is saved only when off, restored, and Forget turns it back on', () => {
    vi.useFakeTimers();
    const m = new Map<string, string>();
    const storage = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
    const a = createServices({ synth: null, storage });
    expect(a.setup.keepAwake).toBe(true);
    a.setup.setKeepAwake(false);
    vi.advanceTimersByTime(400);
    expect(JSON.parse(m.get('tbt.setup.v1')!).keepAwake).toBe(false);
    const b = createServices({ synth: null, storage });
    expect([b.setup.keepAwake, b.keepAlive.enabled]).toEqual([false, false]);
    b.setup.forget();
    expect([b.setup.keepAwake, b.keepAlive.enabled]).toEqual([true, true]);
  });

  it('session mute (Disable sound) reaches the announcer and keep-alive; it is never saved and a reload starts unmuted', async () => {
    vi.useFakeTimers();
    const m = new Map<string, string>();
    const storage = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
    const f = fakeCtx();
    const a = createServices({ ...fakeSynth().speech, audioCtx: () => f.ctx, getGamepads: () => [], raf: null, storage });
    await a.sonify.unlock();
    expect(a.keepAlive.active).toBe(true);
    a.sonify.setMuted(true);
    expect([a.announcer.muted, a.keepAlive.active, a.keepAlive.enabled]).toEqual([true, false, true]);
    a.sonify.setVolume(0.05); a.setup.changed(); // force a save
    vi.advanceTimersByTime(400);
    expect(m.get('tbt.setup.v1')).not.toMatch(/mute/i);
    const b = createServices({ synth: null, storage });
    expect([b.sonify.muted, b.announcer.muted]).toEqual([false, false]);
    a.sonify.setMuted(false);
    expect([a.announcer.muted, a.keepAlive.active]).toEqual([false, true]);
  });

  for (const how of ['screenreader', 'muted'] as const) {
    it(`${how}: source lost reaches the live region once on another view (Train hidden), never twice on Train`, () => {
      document.body.innerHTML = '<section class="view" data-view="train" hidden><div class="stage" data-stage="active"></div></section>';
      const train = document.querySelector<HTMLElement>('[data-view="train"]')!;
      const { svc } = svcWith();
      if (how === 'screenreader') svc.announcer.setVoiceMode('screenreader');
      else svc.sonify.setMuted(true);
      const lines = () => [...document.querySelectorAll('[aria-live] p')].map((p) => p.textContent);
      expect(svc.announcer.say('Input source lost.', { priority: 'critical' })).toBe(true);
      expect(lines()).toEqual(['Input source lost.']); // Device shown: nothing else announces it
      train.hidden = false; // Train shown: its stage status and alert region announce it
      svc.announcer.say('Input source lost.', { priority: 'critical' });
      expect(lines()).toEqual(['Input source lost.']);
      document.body.innerHTML = '';
    });
  }

  it('e2e hook reports the keep-alive and never counts it as an alert or speech', async () => {
    vi.stubEnv('MODE', 'e2e');
    try {
      const { svc } = svcWith();
      await svc.sonify.unlock();
      expect(svc.hook!.keepAlive()).toBe(true);
      expect([svc.hook!.alerts, svc.hook!.phrases, svc.hook!.audio().alertsScheduled]).toEqual([[], [], 0]);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('controller navigation (L1/R1 pages, D-pad/stick scroll)', () => {
  const mk = (storage: ReturnType<typeof memStore> | null = null) => {
    const pad = { id: 'Std', index: 0, connected: true, mapping: 'standard', timestamp: 0, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ value: 0 })) };
    const pads: (typeof pad | null)[] = [pad];
    const getGamepads = vi.fn(() => pads);
    const svc = createServices({ synth: null, getGamepads, raf: null, storage });
    return { svc, pad, pads, getGamepads };
  };
  const memStore = () => {
    const m = new Map<string, string>();
    return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
  };
  const press = (pad: { buttons: { value: number }[] }, i: number) => {
    pad.buttons[i]!.value = 1; vi.advanceTimersByTime(300);
    pad.buttons[i]!.value = 0; vi.advanceTimersByTime(300);
  };
  beforeEach(() => { vi.spyOn(document, 'hasFocus').mockReturnValue(true); }); // jsdom: false
  afterEach(() => { vi.mocked(document.hasFocus).mockRestore(); history.replaceState(null, '', '/'); document.body.innerHTML = ''; });

  it('R1 goes to the next page and L1 back, stopping at the ends', () => {
    vi.useFakeTimers();
    const { svc, pad } = mk();
    const off = svc.watchPads();
    vi.advanceTimersByTime(50);
    press(pad, 5);
    expect(location.pathname).toBe('/device');
    press(pad, 5); press(pad, 5); press(pad, 5); press(pad, 5);
    expect(location.pathname).toBe('/guide'); // no wrap
    press(pad, 4);
    expect(location.pathname).toBe('/history');
    off();
  });

  it('disabled while a session is running, while a modal is open, and when the setting is off', () => {
    vi.useFakeTimers();
    const { svc, pad } = mk();
    const off = svc.watchPads();
    vi.advanceTimersByTime(50);
    svc.runnerRef.current = { getSnapshot: () => ({ state: 'ACTIVE' }) } as never;
    press(pad, 5);
    expect(location.pathname).toBe('/');
    svc.runnerRef.current = { getSnapshot: () => ({ state: 'COMPLETE' }) } as never;
    document.body.innerHTML = '<dialog open></dialog>';
    press(pad, 5);
    expect(location.pathname).toBe('/');
    document.body.innerHTML = '';
    svc.setup.setPadNav(false);
    press(pad, 5);
    expect(location.pathname).toBe('/');
    svc.setup.setPadNav(true);
    press(pad, 5);
    expect(location.pathname).toBe('/device');
    off();
  });

  it('ignores the pad while another window (GT7 over Remote Play) has focus; command buttons still work', () => {
    vi.useFakeTimers();
    const scroll = vi.fn();
    vi.stubGlobal('scrollBy', scroll);
    const focus = vi.mocked(document.hasFocus).mockReturnValue(false);
    const { svc, pad } = mk();
    const dispatch = vi.fn(() => ({ ok: true }));
    svc.runnerRef.current = { getSnapshot: () => ({ state: 'COMPLETE' }), dispatcher: { dispatch }, allowed: () => true } as never;
    svc.bindings.bindButton('Std#0', 8, 'pause');
    const off = svc.watchPads();
    vi.advanceTimersByTime(50);
    press(pad, 5); press(pad, 13);
    pad.axes[3] = 1; vi.advanceTimersByTime(200); pad.axes[3] = 0; // right stick: the GT7 camera
    expect([location.pathname, scroll.mock.calls.length]).toEqual(['/', 0]);
    press(pad, 8);
    expect(dispatch).toHaveBeenCalledWith('pause', 'button');
    // Held in the game while the focus comes back: not a press. The next one is.
    pad.buttons[5]!.value = 1; vi.advanceTimersByTime(100);
    focus.mockReturnValue(true); vi.advanceTimersByTime(300);
    expect(location.pathname).toBe('/');
    pad.buttons[5]!.value = 0; vi.advanceTimersByTime(300);
    press(pad, 5);
    expect(location.pathname).toBe('/device');
    off();
    vi.unstubAllGlobals();
  });

  it('a button bound as a command or mapped for training never navigates', () => {
    vi.useFakeTimers();
    const { svc, pad } = mk();
    svc.bindings.bindButton('Std#0', 5, 'skip');
    svc.setTrainingMappings({ brake: { deviceId: 'Std#0', kind: 'button', index: 4 } as never });
    const off = svc.watchPads();
    vi.advanceTimersByTime(50);
    press(pad, 5); press(pad, 4);
    expect(location.pathname).toBe('/');
    off();
  });

  it('polls only while a standard pad is connected, the tab is visible and the setting is on', () => {
    vi.useFakeTimers();
    const { svc, pads, getGamepads } = mk();
    const off = svc.watchPads();
    vi.advanceTimersByTime(50);
    expect(getGamepads).toHaveBeenCalled();
    pads[0] = null;
    window.dispatchEvent(new Event('gamepaddisconnected'));
    getGamepads.mockClear();
    vi.advanceTimersByTime(100);
    expect(getGamepads).not.toHaveBeenCalled();
    pads[0] = { id: 'Wheel', index: 0, connected: true, mapping: '', timestamp: 0, axes: [], buttons: [] };
    window.dispatchEvent(new Event('gamepadconnected'));
    getGamepads.mockClear();
    vi.advanceTimersByTime(100);
    expect(getGamepads).not.toHaveBeenCalled(); // non-standard: no navigation poll
    off();
  });

  it('no stick scrolling while typing in an input', () => {
    vi.useFakeTimers();
    const scroll = vi.fn();
    vi.stubGlobal('scrollBy', scroll);
    const { svc, pad } = mk();
    const off = svc.watchPads();
    vi.advanceTimersByTime(50);
    document.body.innerHTML = '<input id="i">';
    document.getElementById('i')!.focus();
    pad.axes[1] = 1;
    vi.advanceTimersByTime(100);
    expect(scroll).not.toHaveBeenCalled();
    (document.activeElement as HTMLElement).blur();
    vi.advanceTimersByTime(100);
    expect(scroll).toHaveBeenCalled();
    off();
    vi.unstubAllGlobals();
  });

  it('during a session A, B and focus moves do nothing, except inside an open sheet; B never sends a command', () => {
    vi.useFakeTimers();
    Element.prototype.scrollIntoView = vi.fn();
    const { svc, pad } = mk();
    const dispatch = vi.fn();
    svc.runnerRef.current = { getSnapshot: () => ({ state: 'ACTIVE' }), dispatcher: { dispatch }, allowed: () => true } as never;
    document.body.innerHTML = '<main><section class="view"><button id="v1">1</button><button id="v2">2</button></section></main>';
    const clicked = vi.fn();
    document.getElementById('v1')!.addEventListener('click', clicked);
    document.getElementById('v1')!.focus();
    const off = svc.watchPads();
    vi.advanceTimersByTime(50);
    press(pad, 15); press(pad, 0); press(pad, 1);
    expect([document.activeElement?.id, clicked.mock.calls.length]).toEqual(['v1', 0]);
    document.body.insertAdjacentHTML('beforeend', '<dialog open id="s"><button id="s1">1</button><button id="s2">2</button></dialog><dialog open id="t"><button id="t1">1</button></dialog>');
    press(pad, 15);
    expect(document.activeElement?.id).toBe('t1'); // only within the top sheet
    press(pad, 1);
    expect([...document.querySelectorAll('dialog[open]')].map((d) => d.id)).toEqual(['s']); // one sheet at a time
    press(pad, 1);
    expect(document.querySelectorAll('dialog[open]')).toHaveLength(0);
    press(pad, 1); // nothing open: nothing happens
    expect(dispatch).not.toHaveBeenCalled();
    off();
  });

  it('idle: D-pad right moves focus and A presses the focused control; off when the setting is off', () => {
    vi.useFakeTimers();
    Element.prototype.scrollIntoView = vi.fn();
    const { svc, pad } = mk();
    document.body.innerHTML = '<main><section class="view"><h1 tabindex="-1" id="h">T</h1><button id="v1">1</button></section></main>';
    const clicked = vi.fn();
    document.getElementById('v1')!.addEventListener('click', clicked);
    document.getElementById('h')!.focus();
    const off = svc.watchPads();
    vi.advanceTimersByTime(50);
    svc.setup.setPadNav(false);
    press(pad, 15);
    expect(document.activeElement?.id).toBe('h');
    svc.setup.setPadNav(true);
    press(pad, 15); press(pad, 0);
    expect([document.activeElement?.id, clicked.mock.calls.length]).toEqual(['v1', 1]);
    off();
  });

  it('B bound to stop: with a sheet open B closes it and no stop is sent; with none open the binding fires', () => {
    vi.useFakeTimers();
    const { svc, pad } = mk();
    const dispatch = vi.fn(() => ({ ok: true }));
    svc.runnerRef.current = { getSnapshot: () => ({ state: 'ACTIVE' }), dispatcher: { dispatch }, allowed: () => true } as never;
    svc.bindings.bindButton('Std#0', 1, 'stop');
    document.body.innerHTML = '<dialog open id="s"><button>1</button></dialog>';
    const off = svc.watchPads();
    vi.advanceTimersByTime(50);
    press(pad, 1);
    expect([document.querySelectorAll('dialog[open]').length, dispatch.mock.calls.length]).toEqual([0, 0]);
    press(pad, 1);
    expect(dispatch).toHaveBeenCalledWith('stop', 'button');
    off();
  });

  it('B bound to stop: with a sheet open but another window focused, the command wins', () => {
    vi.useFakeTimers();
    vi.mocked(document.hasFocus).mockReturnValue(false);
    const { svc, pad } = mk();
    const dispatch = vi.fn(() => ({ ok: true }));
    svc.runnerRef.current = { getSnapshot: () => ({ state: 'ACTIVE' }), dispatcher: { dispatch }, allowed: () => true } as never;
    svc.bindings.bindButton('Std#0', 1, 'stop');
    document.body.innerHTML = '<dialog open id="s"><button>1</button></dialog>';
    const off = svc.watchPads();
    vi.advanceTimersByTime(50);
    press(pad, 1);
    expect(dispatch).toHaveBeenCalledWith('stop', 'button');
    expect(document.querySelectorAll('dialog[open]').length).toBe(1);
    off();
  });

  it('gamepad learning blocks scrolling; a running session with no sheet open does not', () => {
    vi.useFakeTimers();
    const scroll = vi.fn();
    vi.stubGlobal('scrollBy', scroll);
    const { svc, pad } = mk();
    const off = svc.watchPads();
    vi.advanceTimersByTime(50);
    svc.bindings.learn('skip', 'gamepad');
    pad.axes[1] = 1;
    vi.advanceTimersByTime(100);
    expect(scroll).not.toHaveBeenCalled();
    svc.bindings.cancelLearn();
    svc.runnerRef.current = { getSnapshot: () => ({ state: 'ACTIVE' }) } as never;
    vi.advanceTimersByTime(100);
    expect(scroll).toHaveBeenCalled();
    off();
    vi.unstubAllGlobals();
  });

  it('keyboard learning: no focus moves, A or scrolling; B cancels the learn like Esc and leaves the sheet open', () => {
    vi.useFakeTimers();
    Element.prototype.scrollIntoView = vi.fn();
    const scroll = vi.fn();
    HTMLElement.prototype.scrollBy = scroll as never;
    const { svc, pad } = mk();
    document.body.innerHTML = '<dialog open id="k"><div class="sheet__body"><button id="k1">1</button><button id="k2">2</button></div></dialog>';
    const clicked = vi.fn();
    document.getElementById('k1')!.addEventListener('click', clicked);
    document.getElementById('k1')!.focus();
    svc.bindings.learn('stop', 'keyboard');
    const off = svc.watchPads();
    vi.advanceTimersByTime(50);
    press(pad, 15); press(pad, 0); press(pad, 13);
    expect([document.activeElement?.id, clicked.mock.calls.length, scroll.mock.calls.length]).toEqual(['k1', 0, 0]);
    press(pad, 1);
    expect([svc.bindings.state().learning, svc.bindings.state().message, document.querySelectorAll('dialog[open]').length]).toEqual([null, 'Learning cancelled.', 1]);
    off();
  });

  it('the command/navigation poll runs on its own timer, never on animation frames (throttled in WebKit, Low Power Mode, occluded windows)', () => {
    vi.useFakeTimers();
    const raf = vi.fn(() => 1);
    vi.stubGlobal('requestAnimationFrame', raf);
    const pad = { id: 'Std', index: 0, connected: true, mapping: 'standard', timestamp: 0, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ value: 0 })) };
    const getGamepads = vi.fn(() => [pad]);
    const svc = createServices({ synth: null, getGamepads, storage: null }); // default raf
    const off = svc.watchPads();
    getGamepads.mockClear();
    vi.advanceTimersByTime(160);
    expect(getGamepads.mock.calls.length).toBeGreaterThanOrEqual(8); // about every 16 ms
    expect(raf).not.toHaveBeenCalled();
    off();
    vi.unstubAllGlobals();
  });

  it('no pad: no timer at all; a standard pad at rest or inside the deadzone: no scroll or focus calls', () => {
    vi.useFakeTimers();
    const winScroll = vi.fn();
    vi.stubGlobal('scrollBy', winScroll);
    const elScroll = vi.fn();
    HTMLElement.prototype.scrollBy = elScroll as never;
    const into = vi.fn();
    Element.prototype.scrollIntoView = into;
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    document.body.innerHTML = '<main><section class="view"><button>1</button></section></main>';
    const none = createServices({ synth: null, getGamepads: () => [null, null], storage: null });
    const timers = vi.getTimerCount();
    const offNone = none.watchPads();
    expect(vi.getTimerCount()).toBe(timers); // nothing scheduled without a standard pad
    offNone();
    const { svc, pad } = mk();
    const off = svc.watchPads();
    pad.axes[0] = 0.24; pad.axes[1] = -0.24; pad.axes[2] = 0.49; pad.axes[3] = 0.25;
    vi.advanceTimersByTime(1000);
    expect([winScroll, elScroll, into, focus].map((f) => f.mock.calls.length)).toEqual([0, 0, 0, 0]);
    off();
    focus.mockRestore();
    vi.unstubAllGlobals();
  });

  it('the setting defaults on, is saved only when off, restored, and Forget turns it back on', () => {
    vi.useFakeTimers();
    const storage = memStore();
    const a = mk(storage).svc;
    expect(a.setup.padNav).toBe(true);
    a.setup.setPadNav(false);
    vi.advanceTimersByTime(400);
    expect(JSON.parse(storage.m.get('tbt.setup.v1')!).padNav).toBe(false);
    const b = mk(storage).svc;
    expect(b.setup.padNav).toBe(false);
    b.setup.forget();
    expect(b.setup.padNav).toBe(true);
  });
});

describe('companion host (ADR 0021)', () => {
  const base = { audioCtx: () => fakeCtx().ctx as never, synth: null, storage: null };

  it('is never created without Web Locks (jsdom, old browsers): no devices check, no relay socket', () => {
    const svc = createServices(base);
    expect(svc.companion()).toBeNull();
  });

  it('is created once, on first use; idle when accounts are off', async () => {
    const fetch = vi.fn(async () => new Response('{"error":"not_found"}', { status: 404 }));
    const locks = { request: vi.fn(async () => undefined), query: vi.fn(async () => ({})) };
    const svc = createServices({ ...base, companion: { fetch, locks } });
    const host = svc.companion()!;
    expect(svc.companion()).toBe(host);
    await host.start();
    expect(fetch).toHaveBeenCalledWith('/api/devices', expect.objectContaining({ credentials: 'same-origin' }));
    expect(locks.request).not.toHaveBeenCalled();
    expect(host.status.state).toBe('idle');
  });

  it('opens the relay on this origin with the subprotocol once paired and holding the lock', async () => {
    const fetch = vi.fn(async () => new Response('[{"deviceId":"d1","status":"active"}]', { status: 200 }));
    const locks = { request: vi.fn((_n: string, _o: unknown, cb: () => Promise<void>) => cb()), query: vi.fn(async () => ({})) };
    const opened: [string, string[]][] = [];
    class WS {
      onopen = null; onmessage = null; onclose = null;
      constructor(url: string, protocols: string[]) { opened.push([url, protocols]); }
      send() {} close() {}
    }
    const svc = createServices({ ...base, companion: { fetch, locks, WebSocket: WS } });
    const host = svc.companion()!;
    await host.start();
    expect(opened).toEqual([[`ws://${location.host}/api/relay`, ['tbt.companion.v1']]]);
    expect(host.status.state).toBe('waiting');
    host.stop();
  });

  it('gives a phone the inputs, the seconds left and the results of the running session', async () => {
    const svc = createServices(base);
    const deps = svc.phoneFeed;
    const none = { brake: null, steering: null, throttle: null };
    expect([deps.values(), deps.seconds(), deps.results()]).toEqual([none, null, null]);

    const m = (normalized: number, available = true) => ({ raw: null, normalized, available });
    const quality = { gap: false, stale: false, calibrated: true };
    svc.pushFrame({ brake: m(0.4), steering: m(-0.1), throttle: m(0, false), receivedMonoMs: performance.now(), quality } as never);
    expect(deps.values()).toEqual({ brake: 0.4, steering: -0.1, throttle: null });
    svc.pushFrame({ brake: m(0.4), steering: m(-0.1), throttle: m(0, false), receivedMonoMs: performance.now() - 1000, quality } as never);
    expect(deps.values()).toEqual(none); // stale: the input stopped
    for (const q of [{ gap: true }, { stale: true }]) {
      svc.pushFrame({ brake: m(0.4), steering: m(-0.1), throttle: m(0.2), receivedMonoMs: performance.now(), quality: { ...quality, ...q } } as never);
      expect(deps.values()).toEqual(none); // as on the PC's own chart
    }

    let emit!: (s: unknown) => void;
    const results = { apiVersion: 1, mode: 'freeform', rounds: [], consistency: [], recommendations: [] };
    svc.runnerRef.current = { active: { config: { session: { restMs: 8000 } } } } as never;
    const off = svc.watchSession({ subscribe: (cb: never) => ((emit = cb), () => undefined), results: () => results } as never);
    const step = (state: string, ...events: unknown[]) => emit({ events, snapshot: { state } });
    step('COUNTDOWN', { kind: 'stateChanged', from: 'PREPARE', to: 'COUNTDOWN', atMs: performance.now() }, { kind: 'countdown', remaining: 3, atMs: performance.now() });
    expect(deps.seconds()).toBe(3);
    step('ACTIVE', { kind: 'stateChanged', from: 'COUNTDOWN', to: 'ACTIVE', atMs: performance.now() });
    expect(deps.seconds()).toBeNull();
    step('REST', { kind: 'stateChanged', from: 'ACTIVE', to: 'REST', atMs: performance.now() });
    expect(deps.seconds()).toBe(8);
    expect(deps.stage()).toBe(3); // one per change
    expect(deps.results()).toBe(results);
    off();
    expect([deps.seconds(), deps.results()]).toEqual([null, null]);
  });
});
