import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DEFAULT_SETUP, SETUP_KEY, createSetupStore, parseSetup, type Setup, type StorageLike } from './setupStore';

const mem = () => {
  const m = new Map<string, string>();
  return { m, s: { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) } as StorageLike };
};
const brake = { deviceId: 'Wheel (Vendor: 046d Product: c266)#0', kind: 'axis' as const, index: 1, invert: true, min: -0.9, max: 1, center: 0, deadzone: 0.02, calibrated: true };
const full: Setup = {
  ...DEFAULT_SETUP,
  source: 'gamepad',
  mappings: { brake },
  keys: [{ code: 'KeyK', action: 'start' }],
  buttons: [{ deviceId: brake.deviceId, index: 3, action: 'skip' }],
  speech: { enabled: { instructions: false, brief: false, countdown: true, roundSummary: true, sessionSummary: false }, style: 'plain', radioBlip: true, rate: 1.2, voice: 'Daniel', allowNetwork: true, mode: 'screenreader' },
  volume: 0.2,
  tones: { style: 'continuous', sounds: { brake: 'glass', steering: 'click', throttle: 'sensor' }, bed: false },
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('parseSetup (strict: anything bad, unknown or old is ignored, never thrown)', () => {
  it('round-trips a full setup', () => {
    expect(parseSetup(JSON.stringify(full))).toEqual(full);
  });
  it('ignores a payload over 64 KB without parsing it', () => {
    const parse = vi.spyOn(JSON, 'parse');
    expect(parseSetup(JSON.stringify({ ...full, speech: { ...full.speech, voice: 'x'.repeat(70_000) } }))).toBeNull();
    expect(parse).not.toHaveBeenCalled();
    parse.mockRestore();
  });
  it.each([
    ['null', null], ['not JSON', '{'], ['an array', '[]'], ['old version', JSON.stringify({ ...full, v: 0 })],
    ['unknown field', JSON.stringify({ ...full, results: [] })],
    ['test source', JSON.stringify({ ...full, source: 'test' })],
    ['unknown axis', JSON.stringify({ ...full, mappings: { clutch: brake } })],
    ['bad mapping kind', JSON.stringify({ ...full, mappings: { brake: { ...brake, kind: 'hat' } } })],
    ['out-of-range calibration', JSON.stringify({ ...full, mappings: { brake: { ...brake, min: -5 } } })],
    ['NaN-like deadzone', JSON.stringify({ ...full, mappings: { brake: { ...brake, deadzone: 'x' } } })],
    ['unknown action', JSON.stringify({ ...full, keys: [{ code: 'KeyK', action: 'eject' }] })],
    ['bad key code', JSON.stringify({ ...full, keys: [{ code: '<script>', action: 'start' }] })],
    ['bad style', JSON.stringify({ ...full, speech: { ...full.speech, style: 'robot' } })],
    ['unknown voice mode', JSON.stringify({ ...full, speech: { ...full.speech, mode: 'robot' } })],
    ['rate out of range', JSON.stringify({ ...full, speech: { ...full.speech, rate: 9 } })],
    ['volume out of range', JSON.stringify({ ...full, volume: 3 })],
    ['missing speech', JSON.stringify({ ...full, speech: undefined })],
    ['unknown tone style', JSON.stringify({ ...full, tones: { ...full.tones, style: 'wobble' } })],
    ['unknown beep sound', JSON.stringify({ ...full, tones: { ...full.tones, sounds: { ...full.tones.sounds, brake: 'cowbell' } } })],
    ['missing channel sound', JSON.stringify({ ...full, tones: { style: 'pulse', sounds: { brake: 'gate', steering: 'wood' } } })],
    ['extra tones key', JSON.stringify({ ...full, tones: { ...full.tones, wobble: true } })],
    ['non-boolean bed', JSON.stringify({ ...full, tones: { ...full.tones, bed: 'yes' } })],
  ])('rejects %s', (_, raw) => {
    expect(parseSetup(raw as string | null)).toBeNull();
  });
});

describe('voice mode migration (setups saved before the Built-in voice)', () => {
  const old = (sp: Partial<Setup['speech']>) => { const rest: Partial<Setup['speech']> = { ...full.speech, ...sp }; delete rest.mode; return JSON.stringify({ ...full, speech: rest }); };
  it('defaults to Built-in, keeps System voice for a user who had picked a voice', () => {
    expect(parseSetup(old({ voice: null }))!.speech.mode).toBe('builtin');
    expect(parseSetup(old({ voice: 'Daniel' }))!.speech.mode).toBe('system');
  });
  it('the default setup is Built-in', () => expect(DEFAULT_SETUP.speech.mode).toBe('builtin'));
});

describe('session brief migration (setups saved before the Session brief switch)', () => {
  it('a setup without the brief key loads with it on; an explicit off is honoured; a bad value is rejected', () => {
    const enabled: Partial<Setup['speech']['enabled']> = { ...full.speech.enabled };
    delete enabled.brief;
    expect(parseSetup(JSON.stringify({ ...full, speech: { ...full.speech, enabled } }))!.speech.enabled.brief).toBe(true);
    expect(parseSetup(JSON.stringify(full))!.speech.enabled.brief).toBe(false);
    expect(parseSetup(JSON.stringify({ ...full, speech: { ...full.speech, enabled: { ...enabled, brief: 'yes' } } }))).toBeNull();
    expect(DEFAULT_SETUP.speech.enabled.brief).toBe(true);
  });
});

describe('tones migration (setups saved before the Pulse style)', () => {
  it('a setup without tones loads as Pulse with the owner beep sounds', () => {
    const rest: Partial<Setup> = { ...full };
    delete rest.tones;
    expect(parseSetup(JSON.stringify(rest))!.tones).toEqual({ style: 'pulse', sounds: { brake: 'gate', steering: 'wood', throttle: 'pop' }, bed: false });
  });
  it('tones with no bed key load with the bed off (owner default); a saved bed: true is honoured', () => {
    const t = parseSetup(JSON.stringify({ ...full, tones: { style: 'pulse', sounds: full.tones.sounds } }))!.tones;
    expect(t).toEqual({ style: 'pulse', sounds: full.tones.sounds, bed: false });
    expect(parseSetup(JSON.stringify({ ...full, tones: { ...full.tones, bed: true } }))!.tones.bed).toBe(true);
  });
  it('the Success tone switch: absent = on; a saved success: false is honoured; a bad value is rejected', () => {
    expect(parseSetup(JSON.stringify(full))!.tones.success ?? true).toBe(true);
    expect(parseSetup(JSON.stringify({ ...full, tones: { ...full.tones, success: false } }))!.tones.success).toBe(false);
    expect(parseSetup(JSON.stringify({ ...full, tones: { ...full.tones, success: 'no' } }))).toBeNull();
  });
  it('the default setup is Pulse with the owner defaults, position tone off', () => expect(DEFAULT_SETUP.tones).toEqual({ style: 'pulse', sounds: { brake: 'gate', steering: 'wood', throttle: 'pop' }, bed: false }));
});

describe('createSetupStore', () => {
  it('loads a saved setup; saves are debounced and hold only the setup key', () => {
    const { m, s } = mem();
    m.set(SETUP_KEY, JSON.stringify(full));
    let cur: Setup = full;
    const st = createSetupStore({ storage: s, collect: () => cur });
    expect(st.saved).toEqual(full);
    expect(st.available).toBe(true);
    cur = { ...full, volume: 0.1 };
    st.schedule();
    st.schedule();
    expect(parseSetup(m.get(SETUP_KEY)!)!.volume).toBe(0.2); // not yet
    vi.advanceTimersByTime(400);
    expect(parseSetup(m.get(SETUP_KEY)!)!.volume).toBe(0.1);
    expect([...m.keys()]).toEqual([SETUP_KEY]);
  });
  it('bad data is ignored (fresh start) and later overwritten', () => {
    const { m, s } = mem();
    m.set(SETUP_KEY, '{"v":1,"results":[1]}');
    const st = createSetupStore({ storage: s, collect: () => full });
    expect(st.saved).toBeNull();
    st.flush();
    expect(parseSetup(m.get(SETUP_KEY)!)).toEqual(full);
  });
  it('a setup equal to the defaults is not stored (removes the key)', () => {
    const { m, s } = mem();
    m.set(SETUP_KEY, JSON.stringify(full));
    const st = createSetupStore({ storage: s, collect: () => ({ ...DEFAULT_SETUP, keys: [...DEFAULT_SETUP.keys].reverse() }) });
    st.flush();
    expect(m.has(SETUP_KEY)).toBe(false);
  });
  it('clear() (Forget) removes the key and cancels a pending save', () => {
    const { m, s } = mem();
    m.set(SETUP_KEY, JSON.stringify(full));
    const st = createSetupStore({ storage: s, collect: () => full });
    st.schedule();
    st.clear();
    vi.advanceTimersByTime(1000);
    expect(m.has(SETUP_KEY)).toBe(false);
  });
  it('clear() reports whether the saved setup was really removed', () => {
    const { m, s } = mem();
    m.set(SETUP_KEY, JSON.stringify(full));
    expect(createSetupStore({ storage: s, collect: () => full }).clear()).toBe(true);
    const stuck = createSetupStore({ storage: { ...s, removeItem: () => { throw new DOMException('denied', 'SecurityError'); } }, collect: () => full });
    expect(stuck.clear()).toBe(false);
    expect(createSetupStore({ storage: null, collect: () => full }).clear()).toBe(true); // nothing saved, nothing to clear
  });
  it('storage unavailable (missing, throwing, quota): tab-only, never throws', () => {
    const none = createSetupStore({ storage: null, collect: () => full });
    expect(none.saved).toBeNull();
    expect(none.available).toBe(false);
    expect(() => { none.schedule(); none.flush(); none.clear(); }).not.toThrow();
    const boom = () => { throw new DOMException('denied', 'SecurityError'); };
    const bad = createSetupStore({ storage: { getItem: boom, setItem: boom, removeItem: boom }, collect: () => full });
    expect(bad.saved).toBeNull();
    expect(bad.available).toBe(false);
    expect(() => bad.flush()).not.toThrow();
    const { s } = mem();
    const quota = createSetupStore({ storage: { ...s, setItem: () => { throw new DOMException('full', 'QuotaExceededError'); } }, collect: () => full });
    expect(quota.available).toBe(true);
    expect(() => quota.flush()).not.toThrow();
    expect(quota.available).toBe(false); // the UI then stops claiming the setup is saved
  });
});

// Only two modules touch browser storage: setupStore (device setup, ADR 0014) and the history store
// (finished sessions in IndexedDB, ADR 0023). Traces in progress, metrics and drills are never stored elsewhere.
it('guard: no other source file uses browser storage', () => {
  const root = resolve(existsSync('src/app') ? 'src' : 'apps/web/src'); // vitest runs from apps/web
  const hits: string[] = [];
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) { if (f !== 'test') walk(p); } // src/test: the vitest setup clears storage between tests
      else if (/\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && /localStorage|sessionStorage|indexedDB|document\.cookie/.test(readFileSync(p, 'utf8'))) hits.push(p.slice(root.length + 1));
    }
  };
  walk(root);
  expect(hits.sort()).toEqual(['app/setupStore.ts', 'features/account/client.ts', 'history/store.ts']); // the second: one signed-in marker, ADR 0024
});

describe('keepAwake (optional key)', () => {
  it('absent loads fine; false round-trips; a non-boolean is rejected', () => {
    expect(parseSetup(JSON.stringify(full))!.keepAwake).toBeUndefined();
    expect(parseSetup(JSON.stringify({ ...full, keepAwake: false }))!.keepAwake).toBe(false);
    expect(parseSetup(JSON.stringify({ ...full, keepAwake: 'no' }))).toBeNull();
  });
});
