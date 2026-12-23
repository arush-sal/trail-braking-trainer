import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPhoneSetup, type DrillPart, type PadPart } from './phoneSetup';
import type { SetupOp } from '../companion/host';
import { DETECT_MS, parseBrowserMessage } from '../companion/protocol';
import { PRESETS } from '../features/drills/presets';
import { createGamepadAdapter } from '../input/gamepad/adapter';
import { defaultMapping } from '../input/gamepad/normalize';
import type { DrillDefinition } from '../wasm/sessionBridge';

const HOLD = PRESETS.find((p) => p.id === 'hold-brake-40')!;

function env(o: { active?: boolean } = {}) {
  let t = 0;
  const pad = { id: 'Pedals', index: 0, connected: true, mapping: '', timestamp: 1, axes: [-1, 0, 0], buttons: [] as { value: number }[] };
  const adapter = createGamepadAdapter({ getGamepads: () => [pad], now: () => t, raf: null, intervalMs: 20, doc: Object.assign(new EventTarget(), { visibilityState: 'visible' }), target: new EventTarget() });
  adapter.start();
  const poll = (...axes: number[]) => { if (axes.length) pad.axes = axes; t += 20; vi.advanceTimersByTime(20); };
  const sound = { volume: 0.15, tones: { style: 'pulse' as 'pulse' | 'continuous' }, setVolume: vi.fn((v: number) => void (sound.volume = v)) };
  const off = new Set<string>();
  const saved = vi.fn();
  let detected: ((ok: boolean) => void) | undefined;
  const cancel = vi.fn(() => detected?.(false));
  const part: PadPart = { active: o.active ?? true, adapter, refresh: vi.fn(), detect: vi.fn((_a, done) => { detected = done; return cancel; }) };
  const drills: DrillPart = { selected: null, current: null, completion: 'either', choose: vi.fn(), custom: vi.fn(() => true), validate: (d) => ({ error: d.name === 'bad' ? 'phases[0]: too long' : undefined }) };
  const s = createPhoneSetup({
    sonify: sound as never,
    announcer: { isEnabled: (c) => !off.has(c), setEnabled: (c, on) => void (on ? off.delete(c) : off.add(c)) },
    setup: { changed: saved, setTones: (x) => void Object.assign(sound.tones, x) },
  });
  s.setPad(part);
  s.setDrills(drills);
  return { s, adapter, poll, sound, off, saved, part, drills, cancel, found: (ok: boolean) => detected!(ok), run: (op: SetupOp) => s.port.run(op) };
}
const brake = defaultMapping('Pedals#0', 'axis', 0);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('what the phone sees', () => {
  it('leaves out a drill the protocol cannot carry, instead of a setup the phone would drop', () => {
    const { s, drills } = env();
    for (const current of [{ ...HOLD.def, name: 'x'.repeat(300) }, { ...HOLD.def, phases: Array(40).fill(HOLD.def.phases[0]) }]) {
      s.setDrills({ ...drills, current });
      expect(s.port.read()!.drills).not.toHaveProperty('current');
    }
  });

  it('is nothing until the page parts are there', () => {
    const { s } = env();
    s.setDrills(null);
    expect(s.port.read()).toBeNull();
  });

  it('has channel status, sound and the presets, and passes the protocol', () => {
    const { s, adapter, off, drills } = env();
    adapter.setMapping('brake', { ...brake, calibrated: true, invert: true, deadzone: 0.04 });
    adapter.setMapping('steering', defaultMapping('Pedals#0', 'axis', 1));
    off.add('countdown');
    drills.selected = 'hold-brake-40';
    const m = s.port.read()!;
    expect(m.channels).toEqual({ brake: 'calibrated', steering: 'mapped', throttle: 'none' });
    expect(m.tuning).toEqual({ brake: { invert: true, deadzone: 0.04 }, steering: { invert: false, deadzone: 0 } });
    expect(m.sound).toMatchObject({ volume: 0.15, toneStyle: 'pulse', speech: { countdown: false, instructions: true } });
    expect(m.drills.selected).toBe('hold-brake-40');
    expect(m.drills).not.toHaveProperty('current'); // none that could be trained now
    const current = { ...HOLD.def, rounds: 3 };
    s.setDrills({ ...drills, current });
    expect(s.port.read()!.drills).toMatchObject({ current, completion: 'either' });
    expect(m.drills.presets).toHaveLength(PRESETS.length);
    expect(m.drills.presets).toContainEqual({ id: 'hold-brake-40', name: HOLD.def.name });
    expect(parseBrowserMessage({ type: 'setup', ...s.port.read()! })).toEqual({ type: 'setup', ...s.port.read()! });
  });
});

describe('calibration', () => {
  it('range: start, move, stop', () => {
    const { adapter, poll, run, part } = env();
    adapter.setMapping('brake', brake);
    poll(-1);
    expect(run({ kind: 'captureRange', axis: 'brake', step: 'start' })).toEqual({ ok: true });
    for (const v of [-0.9, 0, 0.8]) poll(v);
    expect(run({ kind: 'captureRange', axis: 'brake', step: 'stop' })).toEqual({ ok: true });
    expect(adapter.getMappings().brake).toMatchObject({ min: -0.9, max: 0.8, calibrated: true });
    expect(part.refresh).toHaveBeenCalled(); // shown on the PC, and saved
  });

  it('says when there was no movement, no running capture, or no mapped control', () => {
    const { adapter, poll, run } = env();
    expect(run({ kind: 'captureRange', axis: 'brake', step: 'start' })).toEqual({ ok: false, reason: 'not-mapped' });
    adapter.setMapping('brake', brake);
    expect(run({ kind: 'captureRange', axis: 'brake', step: 'stop' })).toEqual({ ok: false, reason: 'no-movement' });
    run({ kind: 'captureRange', axis: 'brake', step: 'start' });
    poll(-1);
    poll(-1);
    expect(run({ kind: 'captureRange', axis: 'brake', step: 'stop' })).toEqual({ ok: false, reason: 'no-movement' });
    expect(adapter.getMappings().brake).toEqual(brake);
  });

  it('a cancelled range changes nothing', () => {
    const { adapter, poll, run } = env();
    adapter.setMapping('brake', brake);
    poll(-1);
    run({ kind: 'captureRange', axis: 'brake', step: 'start' });
    poll(0.5);
    expect(run({ kind: 'captureRange', axis: 'brake', step: 'cancel' })).toEqual({ ok: true });
    expect(adapter.isCapturing('brake')).toBe(false);
    expect(adapter.getMappings().brake).toEqual(brake);
  });

  it('inverts, sets the centre and the deadzone, and keeps the rest of the mapping', () => {
    const { adapter, poll, run } = env();
    adapter.setMapping('steering', defaultMapping('Pedals#0', 'axis', 1));
    expect(run({ kind: 'setCenter', axis: 'steering' })).toEqual({ ok: false, reason: 'no-reading' });
    poll(-1, 0.1, 0);
    expect(run({ kind: 'invert', axis: 'steering', on: true })).toEqual({ ok: true });
    expect(run({ kind: 'deadzone', axis: 'steering', value: 0.05 })).toEqual({ ok: true });
    expect(run({ kind: 'setCenter', axis: 'steering' })).toEqual({ ok: true });
    expect(adapter.getMappings().steering).toMatchObject({ index: 1, invert: true, deadzone: 0.05, center: 0.1, calibrated: true });
    expect(run({ kind: 'invert', axis: 'throttle', on: true })).toEqual({ ok: false, reason: 'not-mapped' });
  });

  it('detect answers when the control was found', async () => {
    const { run, found, part } = env();
    const r = run({ kind: 'detect', axis: 'throttle' });
    expect(part.detect).toHaveBeenCalledWith('throttle', expect.any(Function));
    found(true);
    expect(await r).toEqual({ ok: true });
  });

  it('detect gives up after a while, so a later movement changes nothing', async () => {
    const { run, cancel } = env();
    const r = run({ kind: 'detect', axis: 'throttle' });
    await vi.advanceTimersByTimeAsync(DETECT_MS);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(await r).toEqual({ ok: false, reason: 'no-movement' });
  });

  it('detect can be cancelled from the phone, also when nothing waits', async () => {
    const { run, cancel } = env();
    expect(run({ kind: 'detect', axis: 'throttle', cancel: true })).toEqual({ ok: true });
    const r = run({ kind: 'detect', axis: 'throttle' });
    expect(run({ kind: 'detect', axis: 'throttle', cancel: true })).toEqual({ ok: true });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(await r).toEqual({ ok: false, reason: 'no-movement' });
  });

  it('is refused while another source than the gamepad drives the page', () => {
    const { adapter, run } = env({ active: false });
    adapter.setMapping('brake', brake);
    expect(run({ kind: 'invert', axis: 'brake', on: true })).toEqual({ ok: false, reason: 'no-gamepad' });
    expect(adapter.getMappings().brake).toEqual(brake);
  });
});

describe('drills', () => {
  it('selects a preset, and refuses one it does not have', () => {
    const { run, drills } = env();
    expect(run({ kind: 'selectDrill', preset: 'hold-brake-40' })).toEqual({ ok: true });
    expect(drills.choose).toHaveBeenCalledWith('hold-brake-40');
    expect(run({ kind: 'selectDrill', preset: 'gone' })).toEqual({ ok: false, reason: 'not-found' });
    expect(drills.choose).toHaveBeenCalledTimes(1);
  });

  it('checks a drill with the core, and sets only one the core accepts', () => {
    const { run, drills } = env();
    const bad = { ...HOLD.def, name: 'bad' } as DrillDefinition;
    expect(run({ kind: 'validateDrill', drill: HOLD.def })).toEqual({ ok: true });
    expect(run({ kind: 'validateDrill', drill: bad })).toEqual({ ok: false, reason: 'phases[0]: too long' });
    expect(run({ kind: 'setDrill', drill: bad })).toEqual({ ok: false, reason: 'phases[0]: too long' });
    expect(drills.custom).not.toHaveBeenCalled();
    expect(run({ kind: 'setDrill', drill: HOLD.def })).toEqual({ ok: true });
    expect(drills.custom).toHaveBeenLastCalledWith(HOLD.def, undefined);
    run({ kind: 'setDrill', drill: HOLD.def, completion: 'manual' });
    expect(drills.custom).toHaveBeenLastCalledWith(HOLD.def, 'manual');
  });

  it('says when the page cannot take a drill as it is', () => {
    const { run, drills } = env();
    vi.mocked(drills.custom).mockReturnValue(false);
    expect(run({ kind: 'setDrill', drill: HOLD.def })).toEqual({ ok: false, reason: 'unsupported' });
  });
});

describe('sound', () => {
  it('changes volume, tone style and speech switches, and saves them', () => {
    const { run, sound, off, saved } = env();
    expect(run({ kind: 'volume', value: 0.1 })).toEqual({ ok: true });
    expect(sound.volume).toBe(0.1);
    expect(run({ kind: 'speechToggle', category: 'countdown', on: false })).toEqual({ ok: true });
    expect(off.has('countdown')).toBe(true);
    expect(saved).toHaveBeenCalledTimes(2);
    expect(run({ kind: 'toneStyle', style: 'continuous' })).toEqual({ ok: true });
    expect(sound.tones.style).toBe('continuous');
  });
});
