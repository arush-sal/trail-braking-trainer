// Page-wide services: one audio engine, announcer, voice, binding set and gamepad command poll.
// Commands reach the session runner once the core has loaded (runnerRef).
import { createHistoryStore } from '../history/store';
import { SonifyEngine, type SonifyCtx, type Tones } from '../audio/sonify/SonifyEngine';
import { createKeepAlive } from '../audio/keepAlive';
import type { AudioAlert } from '../audio/sonify/types';
import { createAnnouncer, type AnnouncerOptions, type SpeechPath } from '../audio/speech/announcer';
import { createClipPlayer, type ClipCtx } from '../audio/voice/clips';
import { PRELOAD_LINES, STAGE_ANNOUNCED } from '../audio/speech/fixed';
import { createLiveRegion } from '../audio/speech/liveRegion';
import { audioSuspended, commandRejected, confirmStop, micState } from '../audio/speech/phrases';
import type { LatencySummary } from '../audio/synth/mapping';
import { CHANGE_SESSION_EVENT, createBindings, editable } from '../controls/bindings';
import { B_BUTTON, SHEET_BUTTONS, closeTop, createPadNav, moveFocus, pressFocused, scrollPage } from '../controls/padNav';
import { NAV_ROUTES, navigate, toPath } from './route';
import { createVoice, type VoiceOptions } from '../controls/voice';
import type { Command, CommandSource, DispatchResult } from '../controls/dispatcher';
import { createGamepadAdapter, type AdapterOptions, type Mappings } from '../input/gamepad/adapter';
import { MAX_FRAME_GAP_MS, type InputFrame } from '../input/types';
import type { SessionBridge, SessionEvent } from '../wasm/sessionBridge';
import type { RunnerOptions, SessionRunner } from '../features/session/sessionRunner';
import { INITIAL_CLOCK, restLeft, restMsOf, stageClock } from '../features/train/live';
import { value } from '../features/train/trace';
import type { TestDriver } from '../testing/driver';
import { DEFAULT_GAIN } from '../audio/synth/mapping';
import { TOGGLEABLE } from '../audio/speech/announcer';
import { DEFAULT_SETUP, browserStorage, createSetupStore, type Setup, type SpeechSetup, type StorageLike } from './setupStore';
import { createCompanionHost, type CompanionHost, type HostDeps } from '../companion/host';
import { createLink } from '../companion/link';
import { createPhoneSetup } from './phoneSetup';

const HOOK_MAX = 1000;
export type HookAlert = AudioAlert & { latencyMs: number; scheduled: boolean };
/** Test-only tap, compiled in only for the `--mode e2e` build. Arrays are bounded. */
export type TestHook = {
  phrases: string[]; alerts: HookAlert[]; events: SessionEvent[];
  /** Every line as it started, with how it was delivered (Built-in clip, speechSynthesis or live region). */
  voicePaths: { text: string; path: SpeechPath }[];
  snapshot: () => unknown;
  audio: () => {
    state: string; updates: number; alertsScheduled: number; latency: LatencySummary; alertLatency: LatencySummary;
    /** Tone style and the pulse voice's recent beeps (audio-clock seconds); only ever the primary channel. */
    style: string; now: number; pulses: { ch: string; t: number; end: number; freq: number }[];
  };
  /** The Bluetooth keep-alive is sounding (ADR 0018); never an alert or a phrase. */
  keepAlive: () => boolean;
  /** Synthetic input driver; installed by App from src/testing/driver.ts (e2e build only). */
  driver?: TestDriver;
  /** The companion link, for the real-WebRTC test (tests/e2e/companion.spec.ts): no phone app exists here. */
  createLink: typeof createLink;
};

export type ServicesOptions = AnnouncerOptions & {
  audioCtx?: () => SonifyCtx;
  voiceCtor?: VoiceOptions['ctor'];
  queryMic?: VoiceOptions['queryMic'];
  getGamepads?: AdapterOptions['getGamepads'];
  /** Command/navigation poll: default none (a 16 ms timer). */
  raf?: AdapterOptions['raf'];
  /** Saved device setup; default the browser's storage (setupStore.browserStorage), null = tab-only. */
  storage?: StorageLike | null;
  /** Training history (ADR 0023); default the browser's IndexedDB, null = none. */
  idb?: IDBFactory | null;
  /** Companion host overrides (tests); the host exists only where Web Locks do. */
  companion?: Partial<HostDeps>;
};

/**
 * The Train stage chip is on screen: Train is the shown view (it stays mounted, hidden, on other views)
 * and the chip is laid out. Only then do its status and alert regions announce stage and loss lines.
 */
function stageShown() {
  const el = document.querySelector<HTMLElement>('.view[data-view="train"]:not([hidden]) [data-stage]');
  return !!el && !el.closest('[hidden]') && (el.checkVisibility?.() ?? true);
}

export function createServices(o: ServicesOptions = {}) {
  const sonify = new SonifyEngine(o.audioCtx);
  // Bluetooth keep-alive (ADR 0018): every Test tone, whichever view plays it, opens its wake window.
  const keepAlive = createKeepAlive({ ctx: () => sonify.context });
  const testTone = sonify.testTone.bind(sonify);
  sonify.testTone = () => { keepAlive.touch(); return testTone(); };
  // The radio blip uses the session AudioContext (alert bus); 0 ms while audio is locked, so speech never waits.
  let store: ReturnType<typeof createSetupStore> | null = null; // created once every service it reads exists
  // Built-in voice: clips play on the session AudioContext, straight to the output (not ducked, and
  // like speechSynthesis not affected by the session volume or mute).
  const clips = createClipPlayer({
    ctx: () => { const c = sonify.context; return c && 'decodeAudioData' in c ? (c as unknown as ClipCtx) : null; },
    preload: PRELOAD_LINES,
  });
  let live: ReturnType<typeof createLiveRegion> | null = null;
  let utterTap: AnnouncerOptions['onUtter'];
  const announcer = createAnnouncer({
    synth: o.synth, createUtterance: o.createUtterance, earcon: () => sonify.earcon(), onChange: () => store?.schedule(),
    clips, live: (t, c) => (live ??= createLiveRegion())(t, c), onUtter: (t, p) => utterTap?.(t, p),
    // Screen reader: one source per message. While the Train view's stage chip is shown, it (and the
    // input-lost alert) already announce these lines.
    shownElsewhere: (t, cat) => (cat === 'countdown' || STAGE_ANNOUNCED.has(t)) && stageShown(),
  });
  const runnerRef: { current: SessionRunner | null } = { current: null };
  let trainingMaps: Mappings = {};
  let mappings: Mappings = {}; // saved setup (below); also counts as training inputs before the Device view reports
  const isTrainingInput = (d: string, kind: 'axis' | 'button', i: number) =>
    [trainingMaps, mappings].some((ms) => Object.values(ms).some((m) => m?.deviceId === d && m.kind === kind && m.index === i));
  const dispatch = (c: Command, s: CommandSource): DispatchResult => {
    if (runnerRef.current) return runnerRef.current.dispatcher.dispatch(c, s);
    announcer.say(commandRejected(c), { category: 'alerts' });
    return { ok: false, reason: 'not-allowed' };
  };
  const bindings = createBindings({
    dispatch,
    allowed: (c) => runnerRef.current?.allowed(c) ?? false,
    onChangeSession: () => globalThis.dispatchEvent?.(new Event(CHANGE_SESSION_EVENT)),
    isTrainingInput,
  });
  const voice = createVoice({
    dispatch, ctor: o.voiceCtor, queryMic: o.queryMic,
    onEvent: (e) => { if (e.type === 'confirm-needed') announcer.say(confirmStop(), { priority: 'critical' }); },
  });

  // Saved device setup (ADR 0014). Only setup: results never pass through here (R-027).
  let source: Setup['source'] = 'gamepad';
  let padNav = true;
  const speech = (): SpeechSetup => ({
    enabled: Object.fromEntries(TOGGLEABLE.map((c) => [c, announcer.isEnabled(c)])) as SpeechSetup['enabled'],
    style: announcer.style, radioBlip: announcer.radioBlipChosen ? announcer.radioBlip : null,
    rate: announcer.rate, voice: announcer.selectedVoice, allowNetwork: announcer.allowNetwork, mode: announcer.voiceMode,
  });
  const applySpeech = (sp: SpeechSetup) => {
    for (const c of TOGGLEABLE) announcer.setEnabled(c, sp.enabled[c]);
    announcer.setStyle(sp.style);
    announcer.setRadioBlip(sp.radioBlip);
    announcer.setRate(sp.rate);
    announcer.setVoice(sp.voice);
    announcer.setAllowNetwork(sp.allowNetwork); // true only if the user ticked it before
    announcer.setVoiceMode(sp.mode);
  };
  const st = createSetupStore({
    storage: o.storage === undefined ? browserStorage() : o.storage,
    collect: () => ({ v: 1, source, mappings, ...bindings.list(), speech: speech(), volume: sonify.volume, tones: sonify.tones, ...(keepAlive.enabled ? {} : { keepAwake: false }), ...(padNav ? {} : { padNav: false }) }),
  });
  const saved = st.saved;
  if (saved) {
    ({ source, mappings } = saved);
    bindings.restore(saved);
    applySpeech(saved.speech);
    sonify.setVolume(saved.volume);
    keepAlive.setEnabled(saved.keepAwake ?? true);
    padNav = saved.padNav ?? true;
    sonify.setTones(saved.tones);
  }
  store = st;
  bindings.subscribe(() => st.schedule());
  const setup = {
    /** What was restored on load; mappings stay pending until their device is connected. */
    saved,
    get source() { return source; },
    get available() { return st.available; },
    setSource(k: Setup['source'] | 'test') { if (k !== 'test' && k !== source) { source = k; st.schedule(); } },
    setMappings(m: Mappings) { if (JSON.stringify(m) !== JSON.stringify(mappings)) { mappings = m; st.schedule(); } },
    /** "Keep Bluetooth audio awake" (Settings > Sound > More options). */
    get keepAwake() { return keepAlive.enabled; },
    setKeepAwake(v: boolean) { if (v !== keepAlive.enabled) { keepAlive.setEnabled(v); st.schedule(); } },
    /** "Controller navigation" (Settings > Keys): L1/R1 change page, D-pad or free stick scrolls. */
    get padNav() { return padNav; },
    setPadNav(v: boolean) { if (v !== padNav) { padNav = v; st.schedule(); checkNav(); } },
    /** Something else changed (the session volume). */
    changed: () => st.schedule(),
    /** Tone style / beep sounds (Settings > Sound): applied to the session engine and saved. */
    setTones(t: Partial<Tones>) { sonify.setTones(t); st.schedule(); },
    /** Forget saved setup: clear storage and reset keys, speech, volume, source and mappings in memory. */
    forget(): boolean {
      if (!st.clear()) return false; // could not delete: say so, keep the setup as it is
      bindings.reset();
      applySpeech(DEFAULT_SETUP.speech);
      sonify.setVolume(DEFAULT_GAIN);
      keepAlive.setEnabled(true);
      padNav = true;
      checkNav();
      sonify.setTones(DEFAULT_SETUP.tones);
      source = 'gamepad';
      mappings = {};
      st.clear(); // drop the saves the resets just scheduled
      return true;
    },
    /** Flush a pending save when the page is hidden or unloaded; returns the cleanup. */
    watch(target: EventTarget = window) {
      const f = () => st.flush();
      target.addEventListener('pagehide', f);
      return () => target.removeEventListener('pagehide', f);
    },
  };

  /** The page parts hand themselves over here while mounted; the companion host reads and changes the setup through it. */
  const phoneSetup = createPhoneSetup({ sonify, announcer, setup });

  // Eyes-free recovery cues (spec 8): voice failures and lost session audio are spoken, not only shown.
  // Built-in clips need a running AudioContext; while it is suspended lines fall back to speechSynthesis, which is still heard.
  let micWas = voice.status;
  voice.subscribe(() => {
    const s = voice.status;
    if (s !== micWas && (s === 'denied' || s === 'error' || s === 'network')) announcer.say(micState(s), { priority: 'critical' });
    micWas = s;
  });
  let audioWas = sonify.state;
  sonify.onState((s) => {
    // Disable sound (ADR 0013): one switch, the session engine's mute; speech and the keep-alive follow it.
    announcer.setMuted(sonify.muted);
    keepAlive.setMuted(sonify.muted);
    if (audioWas === 'running' && (s === 'suspended' || s === 'closed')) announcer.say(audioSuspended(), { priority: 'critical' });
    if (s === 'running') announcer.preloadClips(); // countdown, Go and critical alerts, as soon as audio is unlocked
    if (s === 'running' && audioWas !== 'running') keepAlive.touch(); // the unlock gesture itself wakes the sink
    else keepAlive.sync();
    audioWas = s;
  });

  // Command buttons and controller navigation work whatever the training source is: a separate,
  // lightweight poll that runs only while a button is bound or being learned, or (navigation) while a
  // standard-mapping pad is connected and the tab is visible. Same device keying as the Devices panel.
  const getGamepads = o.getGamepads ?? (() => (typeof navigator !== 'undefined' && 'getGamepads' in navigator ? navigator.getGamepads() : []));
  // Its own 16 ms timer, not animation frames: rAF is throttled (WebKit, Low Power Mode, occluded
  // windows) and a short button press would be missed. Paint sync buys nothing here.
  const pads = createGamepadAdapter({ getGamepads, raf: o.raf ?? null });
  // Pages never change during a session (ADR 0013): wheel shift paddles are often buttons 4/5. A, B and
  // focus moves (wheel buttons map there too) work mid-session only inside an open sheet (Settings).
  const running = () => !['IDLE', 'COMPLETE', 'ABORTED'].includes(runnerRef.current?.getSnapshot().state ?? 'IDLE');
  const sheetOpen = () => !!document.querySelector('dialog[open]');
  const learningPad = () => bindings.state().learning?.kind === 'gamepad';
  const learningKey = () => bindings.state().learning?.kind === 'keyboard';
  // Inside an open sheet, navigation owns A, B and the D-pad over the user's command bindings, so a B
  // bound to Stop closes Settings and never stops the session. With no sheet open, bindings win,
  // as they do while another window has focus (navigation is off then).
  // While a key is learned only B is navigation's (it cancels the learn, as Esc does).
  const owned = (i: number) => padNav && document.hasFocus() && sheetOpen() && !learningPad() && SHEET_BUTTONS.includes(i) && (i === B_BUTTON || !learningKey());
  const reduced = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  const nav = createPadNav({
    go: (d) => { const i = NAV_ROUTES.findIndex((x) => x.path === toPath(location.pathname)); const r = i < 0 ? undefined : NAV_ROUTES[i + d]; if (r) navigate(r.path); }, // off-nav views (Feedback): L1/R1 do nothing
    scroll: scrollPage,
    focus: (d) => moveFocus(d, !reduced()),
    press: pressFocused,
    back: () => { if (learningKey()) bindings.cancelLearn('Learning cancelled.'); else closeTop(); },
    viewport: () => window.innerHeight,
    isTrainingInput,
    isCommandButton: (d, i) => bindings.hasButton(d, i) && !owned(i),
    canNavigate: () => padNav && !running() && !learningPad() && !learningKey() && !sheetOpen(),
    // Scrolling stays allowed mid-session with no sheet open (owner-approved): the out-of-view pause
    // catches the chart leaving the view. Never while a button or key is being learned.
    canScroll: () => padNav && !learningPad() && !learningKey() && !editable(document.activeElement),
    canAct: () => padNav && !learningPad() && !learningKey() && (sheetOpen() || !running()),
    canBack: () => padNav && !learningPad() && (sheetOpen() || !running()),
    reducedMotion: reduced,
  });
  pads.setOnFrame(() => {
    const ds = pads.snapshot().devices;
    bindings.pollButtons(ds, (p, i) => navNeed && p.mapping === 'standard' && owned(i));
    // Another window has focus (GT7 over Remote Play): its presses are not ours. An empty poll also forgets held buttons.
    if (navNeed) nav.poll(document.hasFocus() ? ds : []);
  });
  let polling = false;
  let navNeed = false;
  const syncPoll = () => {
    const need = navNeed || bindings.list().buttons.length > 0 || bindings.state().learning?.kind === 'gamepad';
    if (need === polling) return;
    polling = need;
    if (need) pads.start(); else pads.stop();
  };
  let watching = false;
  function checkNav() {
    let standard = false;
    try { standard = [...getGamepads()].some((p) => p?.connected !== false && p?.mapping === 'standard'); } catch { /* shown by Diagnostics */ }
    navNeed = watching && padNav && standard && document.visibilityState !== 'hidden';
    syncPoll();
  }
  /** Start watching bindings and pads to run the command/navigation poll as needed; returns the cleanup. */
  const watchPads = () => {
    watching = true;
    const off = bindings.subscribe(syncPoll);
    const evs = [[window, 'gamepadconnected'], [window, 'gamepaddisconnected'], [document, 'visibilitychange']] as const;
    for (const [t, e] of evs) t.addEventListener(e, checkNav);
    checkNav();
    return () => {
      off();
      for (const [t, e] of evs) t.removeEventListener(e, checkNav);
      watching = false; navNeed = false; polling = false; pads.stop();
    };
  };

  let hook: TestHook | undefined;
  let trace: RunnerOptions['trace'];
  // MODE is replaced at build time, so a production bundle drops this block (checked by make test-e2e).
  if (import.meta.env.MODE === 'e2e') {
    const h: TestHook = {
      phrases: [], alerts: [], events: [], voicePaths: [], createLink,
      snapshot: () => runnerRef.current?.getSnapshot() ?? null,
      keepAlive: () => keepAlive.active,
      audio: () => ({ state: sonify.state, updates: sonify.latency.summary().count, alertsScheduled: sonify.alertLatency.summary().count, latency: sonify.latency.summary(), alertLatency: sonify.alertLatency.summary(), style: sonify.tones.style, now: sonify.context?.currentTime ?? 0, pulses: sonify.pulseLog() }),
    };
    const keep = <T,>(a: T[], v: T) => { a.push(v); if (a.length > HOOK_MAX) a.shift(); };
    let scheduled = 0;
    trace = (t) => {
      if ('say' in t) keep(h.phrases, t.say);
      else if ('event' in t) keep(h.events, t.event);
      else {
        const n = sonify.alertLatency.summary().count; // grows only when the alert was scheduled on a live AudioContext
        keep(h.alerts, { ...t.alert, latencyMs: performance.now() - t.alert.atMs, scheduled: n > scheduled });
        scheduled = n;
      }
    };
    utterTap = (text, path) => keep(h.voicePaths, { text, path });
    hook = h;
    (globalThis as unknown as { __tbtTest?: TestHook }).__tbtTest = h;
  }

  const history = createHistoryStore({ idb: o.idb });

  // What a paired phone's second screen shows (R-048).
  let frame: InputFrame | null = null;
  let clock = INITIAL_CLOCK;
  let stage = 0;
  let core: Partial<Pick<SessionBridge, 'results'>> | null = null;
  const phoneFeed: Pick<HostDeps, 'values' | 'seconds' | 'stage' | 'results'> = {
    values: () => {
      const f = frame && performance.now() - frame.receivedMonoMs <= MAX_FRAME_GAP_MS ? frame : null;
      return { brake: value(f, 'brake'), steering: value(f, 'steering'), throttle: value(f, 'throttle') };
    },
    seconds: () => clock.countdown ?? restLeft(clock, performance.now()),
    stage: () => stage,
    results: () => core?.results?.() ?? null,
  };

  // Companion host (ADR 0021), made on first use. Without Web Locks (old browsers, jsdom) there is none.
  let host: CompanionHost | null | undefined;
  const companion = (): CompanionHost | null => {
    if (host !== undefined) return host;
    const locks = o.companion?.locks ?? globalThis.navigator?.locks;
    if (!locks) return (host = null);
    const relayUrl = new URL('/api/relay', location.href);
    relayUrl.protocol = relayUrl.protocol === 'https:' ? 'wss:' : 'ws:';
    return (host = createCompanionHost({
      fetch: (u, i) => fetch(u, i), WebSocket, locks, doc: document, win: window, relayUrl: relayUrl.href,
      runner: () => runnerRef.current, dispatch, navigate,
      // Locked like the Train view's sound lamp: the AudioContext is not running, or sound is disabled.
      audio: () => (sonify.state === 'running' && !sonify.muted ? 'on' : 'locked'),
      view: () => toPath(location.pathname).slice(1) || 'main',
      appVersion: import.meta.env.VITE_APP_VERSION ?? 'dev',
      ...phoneFeed, history, setup: phoneSetup.port,
      ...o.companion,
    }));
  };

  return {
    sonify, keepAlive, announcer, runnerRef, bindings, voice, hook, trace, setup, companion, phoneFeed, phoneSetup,
    history,
    pushFrame: (f: InputFrame) => {
      frame = f;
      runnerRef.current?.pushFrame(f);
    },
    setTrainingMappings: (m: Mappings) => { trainingMaps = m; },
    watchPads,
    /** Keep-alive and a phone's clock follow the core session (PREPARE arrives on the first pump step after Start); returns the cleanup. */
    watchSession: (bridge: Pick<SessionBridge, 'subscribe'> & Partial<Pick<SessionBridge, 'results'>>) => {
      core = bridge;
      const off = bridge.subscribe(({ events, snapshot }) => {
        keepAlive.setSession(snapshot.state);
        for (const e of events) {
          if (e.kind === 'stateChanged') stage++;
          clock = stageClock(clock, e, restMsOf(runnerRef.current?.active?.config));
        }
        if (snapshot.state !== 'COUNTDOWN') clock = { ...clock, countdown: null };
      });
      return () => { off(); keepAlive.setSession('IDLE'); clock = INITIAL_CLOCK; core = null; stage++; };
    },
  };
}
export type Services = ReturnType<typeof createServices>;
