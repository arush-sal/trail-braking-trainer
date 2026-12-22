import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGamepadAdapter } from './adapter';
import { defaultMapping } from './normalize';
import type { InputFrame } from '../types';

type Pad = { id: string; index: number; connected: boolean; mapping: string; timestamp: number; axes: number[]; buttons: { value: number }[] };
const pad = (id: string, index: number, axes: number[], buttons: number[] = [], timestamp = 1): Pad => ({
  id, index, connected: true, mapping: '', timestamp, axes, buttons: buttons.map((value) => ({ value })),
});

function setup(extra = {}) {
  let t = 0;
  const pads: (Pad | null)[] = [];
  const frames: InputFrame[] = [];
  const events: { type: string; axis?: string }[] = [];
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const target = new EventTarget();
  const a = createGamepadAdapter({
    getGamepads: () => pads, now: () => t, doc, target, raf: null, intervalMs: 20,
    onFrame: (f) => frames.push(f), onEvent: (e) => events.push(e), ...extra,
  });
  return { a, pads, frames, events, doc, target, tick: (ms = 20) => { t += ms; vi.advanceTimersByTime(20); } };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('adapter', () => {
  it('reads axes and buttons into an InputFrame', () => {
    const s = setup();
    s.pads.push(pad('Wheel', 0, [0.5], []), pad('Pedals', 1, [1, -1], [0, 0.75]));
    s.a.setMapping('steering', defaultMapping('Wheel#0', 'axis', 0));
    s.a.setMapping('brake', defaultMapping('Pedals#0', 'button', 1));
    s.a.setMapping('throttle', { ...defaultMapping('Pedals#0', 'axis', 0), invert: true });
    s.a.start();
    s.tick();
    const f = s.frames.at(-1)!;
    expect(f.source).toBe('gamepad');
    expect(f.steering).toMatchObject({ available: true, rawValue: 0.5, rawUnit: 'gamepad-axis', normalized: 0.5 });
    expect(f.brake).toMatchObject({ rawValue: 0.75, rawUnit: 'gamepad-button', normalized: 0.75 });
    expect(f.throttle.normalized).toBe(0);
    expect(f.quality).toEqual({ gap: false, stale: false, calibrated: false });
    s.a.stop();
  });

  it('unmapped channels are unavailable with null values', () => {
    const s = setup();
    s.a.start();
    s.tick();
    expect(s.frames.at(-1)!.brake).toMatchObject({ available: false, rawValue: null, normalized: null });
  });

  it('disconnect -> unavailable + event; other device never takes over; same id restores', () => {
    const s = setup();
    s.pads.push(pad('Pedals', 0, [1]));
    s.a.setMapping('brake', defaultMapping('Pedals#0', 'axis', 0));
    s.a.start();
    s.tick();
    expect(s.frames.at(-1)!.brake.available).toBe(true);
    s.pads[0] = null;
    s.pads.push(pad('Other', 1, [1]));
    s.target.dispatchEvent(new Event('gamepaddisconnected'));
    s.tick();
    expect(s.frames.at(-1)!.brake).toMatchObject({ available: false, rawValue: null, normalized: null });
    expect(s.events.filter((e) => e.type === 'source-lost')).toHaveLength(1);
    s.pads[0] = pad('Pedals', 2, [0]); // same id reconnects, different index
    s.tick();
    expect(s.frames.at(-1)!.brake).toMatchObject({ available: true, normalized: 0.5 });
    expect(s.events.map((e) => e.type)).toEqual(['source-lost', 'source-restored']);
    s.a.stop();
  });

  it('disambiguates identical ids by ordinal', () => {
    const s = setup();
    s.pads.push(pad('Same', 0, [0.2]), pad('Same', 1, [0.8]));
    s.a.setMapping('steering', defaultMapping('Same#1', 'axis', 0));
    s.a.start();
    s.tick();
    expect(s.frames.at(-1)!.steering.rawValue).toBe(0.8);
    s.a.stop();
  });

  it('flags gaps, counts missed polls, logs visibility and hidden intervals', () => {
    const s = setup();
    s.pads.push(pad('W', 0, [0]));
    s.a.setMapping('steering', defaultMapping('W#0', 'axis', 0));
    s.a.start();
    s.tick();
    s.tick();
    s.doc.visibilityState = 'hidden';
    s.doc.dispatchEvent(new Event('visibilitychange'));
    s.tick(1000); // single long interval while hidden
    expect(s.frames.at(-1)!.quality.gap).toBe(true);
    const st = s.a.stats();
    expect(st.visibilityLog.map((v) => v.state)).toEqual(['visible', 'hidden']);
    expect(st.hiddenIntervals.max).toBe(1000);
    expect(st.gaps.at(-1)).toMatchObject({ hidden: true, intervalMs: 1000 });
    expect(st.missedPolls).toBeGreaterThan(0);
    s.a.stop();
  });

  it('keeps reading when a visible page stops drawing, and leaves the reading to drawing otherwise', () => {
    let draw: (() => void) | null = null;
    const s = setup({ raf: (cb: () => void) => { draw = cb; return 1; }, caf: () => { draw = null; } });
    s.pads.push(pad('W', 0, [0]));
    s.a.setMapping('steering', defaultMapping('W#0', 'axis', 0));
    s.a.start();
    for (let i = 0; i < 10; i++) { s.tick(); draw!(); }
    expect(s.frames).toHaveLength(10); // one per drawn frame, none from the timer
    for (let i = 1; i <= 50; i++) { // a second without drawing: the newest reading never gets old
      s.tick();
      expect(200 + i * 20 - s.frames.at(-1)!.receivedMonoMs).toBeLessThanOrEqual(120);
    }
    expect(s.frames.some((f) => f.quality.gap)).toBe(false);
    s.a.stop();
  });

  it('a connected pedal at rest (timestamp frozen, values constant for seconds) is never lost', () => {
    const s = setup();
    s.pads.push(pad('Pedals', 0, [-1], [], 42)); // Chrome on Linux: no new reports while the pedal rests
    s.a.setMapping('brake', defaultMapping('Pedals#0', 'axis', 0));
    s.a.start();
    for (let i = 0; i < 250; i++) s.tick(); // 5 s
    expect(s.frames).toHaveLength(250);
    expect(s.frames.every((f) => f.brake.available && !f.quality.gap && !f.quality.stale)).toBe(true);
    expect(s.events).toEqual([]);
    s.a.stop();
  });

  it('a late poll within the core frame-gap limit (500 ms) is not a gap; a longer one is', () => {
    const s = setup();
    s.pads.push(pad('W', 0, [0]));
    s.a.setMapping('brake', defaultMapping('W#0', 'axis', 0));
    s.a.start();
    s.tick();
    s.tick(500); // main-thread stall up to the limit: the device is fine
    expect(s.frames.at(-1)!.quality.gap).toBe(false);
    s.tick(501); // samples really missing for longer than the core accepts
    expect(s.frames.at(-1)!.quality.gap).toBe(true);
    s.a.stop();
  });

  it('range capture applies calibration; detect finds moved control', () => {
    const s = setup();
    s.pads.push(pad('P', 0, [0, 0], []));
    s.a.setMapping('brake', defaultMapping('P#0', 'axis', 1));
    s.a.start();
    s.a.startRangeCapture('brake');
    s.tick();
    s.pads[0]!.axes[1] = 0.5;
    s.tick();
    s.a.stopRangeCapture('brake');
    expect(s.a.getMappings().brake).toMatchObject({ min: 0, max: 0.5, calibrated: true });
    expect(s.frames.at(-1)!.quality.calibrated).toBe(false); // frame was before stop
    s.tick();
    expect(s.frames.at(-1)!.quality.calibrated).toBe(true);
    let hit: unknown = null;
    s.a.startDetect((d) => (hit = d));
    s.pads[0]!.axes[0] = 1;
    s.tick();
    expect(hit).toMatchObject({ deviceId: 'P#0', kind: 'axis', index: 0 });
    s.a.stop();
  });

  it('range capture: live progress, cancel discards and restores the previous mapping exactly', () => {
    const s = setup();
    s.pads.push(pad('P', 0, [0, 0], []));
    const before = { ...defaultMapping('P#0', 'axis', 1), invert: true, deadzone: 0.05 };
    s.a.setMapping('brake', before);
    s.a.start();
    expect(s.a.captureRange('brake')).toBeNull();
    s.a.startRangeCapture('brake');
    s.tick();
    s.pads[0]!.axes[1] = 0.6;
    s.tick();
    expect(s.a.captureRange('brake')).toEqual({ min: 0, max: 0.6 });
    expect(s.a.cancelRangeCapture('brake')).toBe(true);
    expect(s.a.isCapturing('brake')).toBe(false);
    expect(s.a.getMappings().brake).toEqual(before);
    expect(s.a.stopRangeCapture('brake')).toBe(false); // nothing left to apply
    expect(s.a.getMappings().brake).toEqual(before);
    expect(s.a.cancelRangeCapture('brake')).toBe(false);
    s.a.stop();
  });

  it('disconnect mid-capture discards the capture: no partial range is applied, the mapping is unchanged', () => {
    const s = setup();
    s.pads.push(pad('P', 0, [0, 0], []));
    const before = defaultMapping('P#0', 'axis', 1);
    s.a.setMapping('brake', before);
    s.a.start();
    s.a.startRangeCapture('brake');
    s.tick();
    s.pads[0]!.axes[1] = 0.4; // partial travel seen
    s.tick();
    s.pads[0] = null;
    s.target.dispatchEvent(new Event('gamepaddisconnected'));
    s.tick();
    expect(s.a.isCapturing('brake')).toBe(false);
    expect(s.events.map((e) => e.type)).toEqual(['source-lost', 'capture-cancelled']);
    expect(s.events.at(-1)).toMatchObject({ axis: 'brake' });
    s.pads[0] = pad('P', 0, [0, 1]); // back, and moved further
    s.tick();
    expect(s.a.stopRangeCapture('brake')).toBe(false);
    expect(s.a.getMappings().brake).toEqual(before);
    s.a.stop();
  });

  it('stopping the source mid-capture (source change) discards every capture', () => {
    const s = setup();
    s.pads.push(pad('P', 0, [0, 0], []));
    const before = defaultMapping('P#0', 'axis', 1);
    s.a.setMapping('brake', before);
    s.a.start();
    s.a.startRangeCapture('brake');
    s.tick();
    s.pads[0]!.axes[1] = 0.5;
    s.tick();
    s.a.stop();
    expect(s.a.isCapturing('brake')).toBe(false);
    expect(s.a.stopRangeCapture('brake')).toBe(false);
    expect(s.a.getMappings().brake).toEqual(before);
  });

  it('remapping a channel to another control mid-capture discards the capture; editing invert keeps it', () => {
    const s = setup();
    s.pads.push(pad('P', 0, [0, 0], []));
    s.a.setMapping('brake', defaultMapping('P#0', 'axis', 1));
    s.a.start();
    s.a.startRangeCapture('brake');
    s.a.setMapping('brake', { ...defaultMapping('P#0', 'axis', 1), invert: true });
    expect(s.a.isCapturing('brake')).toBe(true);
    s.a.setMapping('brake', defaultMapping('P#0', 'axis', 0));
    expect(s.a.isCapturing('brake')).toBe(false);
    s.a.stop();
  });

  it('identical controllers: surviving one never takes over a mapped channel', () => {
    const s = setup();
    s.pads.push(pad('Same', 0, [0.2]), pad('Same', 1, [0.8]));
    s.a.setMapping('steering', defaultMapping('Same#0', 'axis', 0));
    s.a.start();
    s.tick();
    s.pads[0] = null;
    s.tick();
    expect(s.frames.at(-1)!.steering).toMatchObject({ available: false, rawValue: null });
    expect(s.events.map((e) => e.type)).toEqual(['source-lost']);
    s.pads[0] = pad('Same', 0, [0.4]); // the same one returns: only one free slot -> restored
    s.tick();
    expect(s.frames.at(-1)!.steering).toMatchObject({ available: true, rawValue: 0.4 });
    s.a.stop();
  });

  it('ambiguous reconnect of identical controllers stays unavailable and asks to reselect', () => {
    const s = setup();
    s.pads.push(pad('Same', 0, [0.2]), pad('Same', 1, [0.8]));
    s.a.setMapping('steering', defaultMapping('Same#0', 'axis', 0));
    s.a.start();
    s.tick();
    s.pads[0] = null;
    s.pads[1] = null;
    s.tick();
    s.pads[0] = pad('Same', 0, [0.9]); // two free slots, cannot tell which
    s.tick();
    expect(s.frames.at(-1)!.steering.available).toBe(false);
    expect(s.events.map((e) => e.type)).toContain('source-ambiguous');
    s.a.stop();
  });

  it('getGamepads throwing yields unavailable frames, an error event, and recovery', () => {
    let boom = false;
    const pads = [pad('W', 0, [0.5])];
    const s2 = setup({ getGamepads: () => { if (boom) throw new Error('SecurityError'); return pads; } });
    s2.a.setMapping('steering', defaultMapping('W#0', 'axis', 0));
    s2.a.start();
    s2.tick();
    expect(s2.frames.at(-1)!.steering.available).toBe(true);
    boom = true;
    s2.tick();
    s2.tick();
    expect(s2.frames.at(-1)!.steering).toMatchObject({ available: false, normalized: null });
    expect(s2.events.filter((e) => e.type === 'error')).toHaveLength(1);
    expect(s2.a.stats().error).toBe('SecurityError');
    boom = false;
    s2.tick();
    expect(s2.a.stats().error).toBeNull();
    s2.a.stop();
  });

  it('device Hz follows value changes even when timestamp is constant', () => {
    const s = setup();
    s.pads.push(pad('W', 0, [0], [], 7));
    s.a.start();
    s.tick();
    s.pads[0]!.axes[0] = 0.1;
    s.tick();
    s.pads[0]!.axes[0] = 0.2;
    s.tick();
    s.tick();
    const d = s.a.snapshot().devices[0]!;
    expect(d.hz).toBe(3);
    expect(d.unchanged).toBe(1);
    expect(d.changed).toBe(false);
    expect(d.timestamp).toBe(7);
    expect(d.vid).toBeNull();
    s.a.stop();
  });
});
