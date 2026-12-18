// Device setup saved in this browser (ADR 0014): one versioned localStorage key holding strictly
// validated JSON. Only setup lives here; session results, traces, metrics and drills never do (R-027).
// Bad, unknown or old data is ignored (fresh start). Without storage it degrades to tab-only.
import { ACTIONS, DEFAULT_KEYS, type Action } from '../controls/bindings';
import { TOGGLEABLE, VOICE_MODES, type Toggleable, type VoiceMode, type VoiceStyle } from '../audio/speech/announcer';
import { DEFAULT_GAIN, MAX_GAIN } from '../audio/synth/mapping';
import { DEFAULT_TONES, TONE_STYLES, type ToneStyle, type Tones } from '../audio/sonify/SonifyEngine';
import { isBeepId } from '../audio/sonify/beeps';
import type { Mappings } from '../input/gamepad/adapter';
import type { Mapping } from '../input/gamepad/normalize';

export const SETUP_KEY = 'tbt.setup.v1';
const SAVE_MS = 300;
const MAX_BYTES = 64 * 1024; // a real setup is a few KB; anything bigger is not ours

export type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export type SpeechSetup = {
  enabled: Record<Toggleable, boolean>; style: VoiceStyle;
  /** null: follows the voice style (the user never toggled it). */
  radioBlip: boolean | null;
  rate: number; voice: string | null;
  /** Set only by the user's explicit "Allow network voices". */
  allowNetwork: boolean;
  /** Built-in clips, System voice or Screen reader. Absent in setups saved before it existed (migrated on load). */
  mode: VoiceMode;
};
export type Setup = {
  v: 1;
  source: 'gamepad' | 'gt7';
  mappings: Mappings;
  keys: { code: string; action: Action }[];
  buttons: { deviceId: string; index: number; action: Action }[];
  speech: SpeechSetup;
  volume: number;
  /** "Keep Bluetooth audio awake" (ADR 0018). Absent = on; saved only when the user turned it off. */
  keepAwake?: boolean;
  /** Controller navigation, L1/R1 pages and D-pad/stick scroll (Settings > Keys). Absent = on; saved only when off. */
  padNav?: boolean;
  /** Tone style and per-channel beep sounds. Absent in setups saved before Pulse (migrated on load). */
  tones: Tones;
};

export const DEFAULT_SETUP: Setup = {
  v: 1, source: 'gamepad', mappings: {},
  keys: Object.entries(DEFAULT_KEYS).map(([code, action]) => ({ code, action })),
  buttons: [],
  speech: { enabled: { instructions: true, brief: true, countdown: true, roundSummary: true, sessionSummary: true }, style: 'engineer', radioBlip: null, rate: 1, voice: null, allowNetwork: false, mode: 'builtin' },
  volume: DEFAULT_GAIN,
  tones: { ...DEFAULT_TONES, sounds: { ...DEFAULT_TONES.sounds } },
};

type O = Record<string, unknown>;
const obj = (x: unknown, keys: string[], optional: string[] = []): x is O =>
  typeof x === 'object' && x !== null && !Array.isArray(x)
  && Object.keys(x).every((k) => keys.includes(k) || optional.includes(k)) && keys.every((k) => k in x);
const num = (x: unknown, lo: number, hi: number): x is number => typeof x === 'number' && Number.isFinite(x) && x >= lo && x <= hi;
const int = (x: unknown, hi: number): x is number => Number.isInteger(x) && num(x, 0, hi);
const str = (x: unknown, re: RegExp, max: number): x is string => typeof x === 'string' && x.length > 0 && x.length <= max && re.test(x);
const bool = (x: unknown): x is boolean => typeof x === 'boolean';
const action = (x: unknown): x is Action => ACTIONS.includes(x as Action);
const ANY = /^[\s\S]*$/;

const mapping = (m: unknown): m is Mapping =>
  obj(m, ['deviceId', 'kind', 'index', 'invert', 'min', 'max', 'center', 'deadzone'], ['calibrated'])
  && str(m.deviceId, ANY, 512) && (m.kind === 'axis' || m.kind === 'button') && int(m.index, 255) && bool(m.invert)
  && num(m.min, -1, 1) && num(m.max, -1, 1) && (m.min as number) < (m.max as number) && num(m.center, -1, 1)
  && num(m.deadzone, 0, 0.99) && (m.calibrated === undefined || bool(m.calibrated));
const speech = (s: unknown): s is SpeechSetup =>
  obj(s, ['enabled', 'style', 'radioBlip', 'rate', 'voice', 'allowNetwork'], ['mode'])
  && (s.mode === undefined || VOICE_MODES.includes(s.mode as VoiceMode))
  && obj(s.enabled, TOGGLEABLE.filter((k) => k !== 'brief'), ['brief']) && Object.values(s.enabled as O).every(bool)
  && (s.style === 'engineer' || s.style === 'plain') && (s.radioBlip === null || bool(s.radioBlip))
  && num(s.rate, 0.5, 2) && (s.voice === null || str(s.voice, ANY, 256)) && bool(s.allowNetwork);

const tones = (t: unknown): t is Tones =>
  obj(t, ['style', 'sounds'], ['bed', 'success']) && TONE_STYLES.includes(t.style as ToneStyle) && (t.bed === undefined || bool(t.bed))
  && (t.success === undefined || bool(t.success))
  && obj(t.sounds, ['brake', 'steering', 'throttle']) && Object.values(t.sounds as O).every(isBeepId);

/** The saved setup, or null for anything missing, malformed, unknown or from another version. Never throws. */
export function parseSetup(raw: string | null): Setup | null {
  let d: unknown;
  if (raw === null || raw.length > MAX_BYTES) return null;
  try { d = JSON.parse(raw); } catch { return null; }
  if (!obj(d, ['v', 'source', 'mappings', 'keys', 'buttons', 'speech', 'volume'], ['keepAwake', 'tones', 'padNav']) || d.v !== 1) return null;
  if (d.keepAwake !== undefined && !bool(d.keepAwake)) return null;
  if (d.padNav !== undefined && !bool(d.padNav)) return null;
  if (d.source !== 'gamepad' && d.source !== 'gt7') return null;
  const maps = d.mappings;
  if (!obj(maps, [], ['brake', 'steering', 'throttle']) || !Object.values(maps).every(mapping)) return null;
  const keys = d.keys, buttons = d.buttons;
  if (!Array.isArray(keys) || keys.length > 64 || !keys.every((k) => obj(k, ['code', 'action']) && str(k.code, /^[A-Za-z0-9]+$/, 32) && action(k.action))) return null;
  if (!Array.isArray(buttons) || buttons.length > 64 || !buttons.every((b) => obj(b, ['deviceId', 'index', 'action']) && str(b.deviceId, ANY, 512) && int(b.index, 255) && action(b.action))) return null;
  if (!speech(d.speech) || !num(d.volume, 0, MAX_GAIN) || (d.tones !== undefined && !tones(d.tones))) return null;
  d.tones ??= { style: DEFAULT_SETUP.tones.style, sounds: { ...DEFAULT_SETUP.tones.sounds } };
  (d.tones as Tones).bed ??= false; // no key: the default (off); an explicit bed: true is honoured
  // Saved before the voice setting: Built-in, unless the user had chosen a system voice by name.
  const sp = d.speech as SpeechSetup;
  sp.mode ??= sp.voice === null ? 'builtin' : 'system';
  sp.enabled.brief ??= true; // saved before the Session brief switch: on, the default
  return d as Setup;
}

/** Order-independent form, so a setup equal to the defaults is recognised (and not stored). */
const canon = (s: Setup) => JSON.stringify({ ...s, keys: [...s.keys].sort((a, b) => a.code.localeCompare(b.code)) });

export function createSetupStore({ storage, collect }: { storage: StorageLike | null; collect: () => Setup }) {
  let available = storage !== null;
  let saved: Setup | null = null;
  try { saved = storage ? parseSetup(storage.getItem(SETUP_KEY)) : null; } catch { available = false; }
  let timer: ReturnType<typeof setTimeout> | null = null;
  const cancel = () => { if (timer) clearTimeout(timer); timer = null; };
  const flush = () => {
    cancel();
    if (!available || !storage) return;
    try {
      const s = collect();
      if (canon(s) === canon(DEFAULT_SETUP)) storage.removeItem(SETUP_KEY);
      else storage.setItem(SETUP_KEY, JSON.stringify(s));
    } catch { available = false; } // quota or disabled: tab-only from here on
  };
  return {
    /** What was restored on load (null = fresh start). */
    saved,
    get available() { return available; },
    /** Debounced save of collect(). */
    schedule() { if (!available) return; cancel(); timer = setTimeout(flush, SAVE_MS); },
    flush,
    /** Forget: drop the key and any pending save. False when the key could not be removed. */
    clear(): boolean {
      cancel();
      try { storage?.removeItem(SETUP_KEY); return true; } catch { return false; }
    },
  };
}
export type SetupStore = ReturnType<typeof createSetupStore>;

/** window.localStorage, or null where reading it throws (sandboxed frames, disabled storage). */
export function browserStorage(): StorageLike | null {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}
