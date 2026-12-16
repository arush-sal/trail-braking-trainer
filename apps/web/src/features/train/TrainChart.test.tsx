import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import type { InputFrame, Measurement } from '../../input/types';
import type { Snapshot } from '../../wasm/sessionBridge';
import { PRESETS } from '../drills/presets';
import { createTrace } from './trace';
import { DeviationHeader, TrainChart, placeLabels, type ChartProps } from './TrainChart';

afterEach(cleanup);
const m = (v: number | null): Measurement => (v === null ? { available: false, rawValue: null, rawUnit: 'none', normalized: null } : { available: true, rawValue: v, rawUnit: 'normalized', normalized: v });
const frame = (b: number | null, s: number | null = null): InputFrame => ({
  schemaVersion: 1, source: 'gamepad', sourceId: 'x', sequence: 0, receivedMonoMs: 0, brake: m(b), steering: m(s), throttle: m(0), quality: { gap: false, stale: false, calibrated: false },
});
const snap = (elapsedMs: number, b: number, s: number): Snapshot => ({
  apiVersion: 1, state: 'ACTIVE', round: 1, rounds: 1, roundsDone: 0, elapsedMs, target: { phase: 0, values: { brake: b, steering: s }, terminal: null, done: false },
});
const bs = PRESETS.find((p) => p.id === 'stage-bs')!.def;
const props = (o: Partial<ChartProps> = {}): ChartProps => ({
  channels: ['brake', 'steering'], drill: bs, durationMs: 5000, targetCurve: null, tolerance: { brake: 0.08, steering: 0.08 },
  trace: createTrace(), live: true, playhead: 'live', currentPhase: 0, ...o,
});
const lanes = () => [...document.querySelectorAll('.c-lane')].map((e) => e.textContent);

describe('TrainChart lanes per drill channels', () => {
  it('brake only: one lane, 0-100 with gridlines and labels', () => {
    render(<TrainChart {...props({ channels: ['brake'] })} />);
    expect(lanes()).toEqual(['Brake %']);
    expect([...document.querySelectorAll('.c-tick')].map((e) => e.textContent)).toEqual(expect.arrayContaining(['0', '25', '50', '75', '100']));
    expect(screen.queryByRole('button', { name: 'provisional' })).toBeNull();
  });
  it('steering appears (labelled provisional) only when in the drill', () => {
    render(<TrainChart {...props()} />);
    expect(lanes()).toEqual(['Brake %', 'Steering %']);
    expect(screen.getByRole('button', { name: 'provisional' })).toBeTruthy();
    expect([...document.querySelectorAll('.c-tick')].map((e) => e.textContent)).toEqual(expect.arrayContaining(['+50', '0', '-50']));
  });
  it('throttle gets a lane only when it is in the drill', () => {
    render(<TrainChart {...props({ channels: ['brake', 'steering', 'throttle'] })} />);
    expect(lanes()).toEqual(['Brake %', 'Steering %', 'Throttle %']);
  });
  it('timed drills show phase bands with labels; the current one is marked', () => {
    render(<TrainChart {...props({ currentPhase: 1 })} />);
    const labels = [...document.querySelectorAll('.c-phase-label')];
    expect(labels.map((e) => e.textContent)).toEqual(['Phase 1: hold', 'Phase 2: release + steer', 'Phase 3: steer hold']);
    expect(labels[1]!.classList.contains('is-current')).toBe(true);
    expect(document.querySelectorAll('.c-phase')).toHaveLength(2);
  });
  it('is an image with a text alternative', () => {
    render(<TrainChart {...props()} />);
    expect(screen.getByRole('img', { name: /Target vs actual, brake and steering/ })).toBeTruthy();
  });
});

describe('TrainChart drawing', () => {
  it('draws the dashed target, tolerance band, solid actual, the playhead label and riding labels', async () => {
    const trace = createTrace();
    const targetCurve = { x: [0, 1500, 3500, 5000], values: { brake: [0.6, 0.6, 0, 0], steering: [0, 0, 0.5, 0.5] } };
    render(<TrainChart {...props({ trace, targetCurve })} />);
    expect(document.querySelector('.c-target.c-b')!.getAttribute('d')).toMatch(/^M[\d.]+ [\d.]+L/);
    expect(document.querySelector('.c-band')!.getAttribute('points')).toMatch(/\d/);
    trace.step(snap(0, 0.6, 0), frame(0.55, 0));
    trace.step(snap(2400, 0.21, 0.22), frame(0.18, 0.22));
    await waitFor(() => expect(document.querySelector('.c-actual.c-b')!.getAttribute('d')).toMatch(/^M[\d.]+ [\d.]+L[\d.]+ [\d.]+$/));
    expect(document.querySelector('.c-playhead-label text')!.textContent).toBe('2.4 s');
    expect([...document.querySelectorAll('.c-label text')].map((e) => e.textContent)).toEqual(['B 21 / 18', 'S +22 / +22']);
  });
  it('a gap breaks the actual line into two segments', async () => {
    const trace = createTrace();
    render(<TrainChart {...props({ trace, channels: ['brake'] })} />);
    trace.step(snap(0, 0.6, 0), frame(0.5));
    trace.step(snap(100, 0.6, 0), frame(0.5));
    trace.step(snap(200, 0.6, 0), null);
    trace.step(snap(300, 0.6, 0), frame(0.5));
    trace.step(snap(400, 0.6, 0), frame(0.5));
    await waitFor(() => expect(document.querySelector('.c-actual.c-b')!.getAttribute('d')!.match(/M/g)).toHaveLength(2));
  });
  it('without a preview curve the target comes from the snapshot target samples', async () => {
    const trace = createTrace();
    render(<TrainChart {...props({ trace })} />);
    trace.step(snap(0, 0.6, 0), frame(0.5));
    trace.step(snap(100, 0.6, 0), frame(0.5));
    await waitFor(() => expect(document.querySelector('.c-target.c-b')!.getAttribute('d')).toMatch(/^M[\d.]+ [\d.]+L/));
  });
});

describe('placeLabels', () => {
  it('pushes overlapping labels apart and keeps them inside the lane', () => {
    const items = placeLabels([{ y: 50, h: 20 }, { y: 52, h: 20 }, { y: 98, h: 20 }], 0, 100, 4);
    const ys = items.map((i) => i.y).sort((a, b) => a - b);
    expect(ys[1]! - ys[0]!).toBeGreaterThanOrEqual(24);
    expect(ys[2]! - ys[1]!).toBeGreaterThanOrEqual(24);
    expect(ys[2]).toBeLessThanOrEqual(90);
  });
});

describe('DeviationHeader', () => {
  it('signed pp plus in tolerance, and the strip (aria-hidden)', () => {
    render(<DeviationHeader dev={{ pp: 3, inTol: true, axis: 'brake' }} overlap={false} />);
    expect(screen.getByText('+3 pp')).toBeTruthy();
    expect(screen.getByText('in tolerance')).toBeTruthy();
    const strip = document.querySelector('.leds')!;
    expect(strip.getAttribute('aria-hidden')).toBe('true');
    expect(strip.querySelectorAll('.led')).toHaveLength(15);
    expect((strip as HTMLElement).hidden).toBe(false);
  });
  it('outside tolerance', () => {
    render(<DeviationHeader dev={{ pp: -12, inTol: false, axis: 'steering' }} overlap={false} />);
    expect(screen.getByText('-12 pp')).toBeTruthy();
    expect(screen.getByText('outside')).toBeTruthy();
    expect(screen.getByText('Steering vs target')).toBeTruthy();
  });
  it('no live deviation hides the strip', () => {
    render(<DeviationHeader dev={null} overlap={false} />);
    expect((document.querySelector('.leds') as HTMLElement).hidden).toBe(true);
  });
  it('overlap: steady red outer LEDs and the text, no flashing class', () => {
    render(<DeviationHeader dev={null} overlap />);
    expect(screen.getByText('Overlap: brake and throttle both pressed')).toBeTruthy();
    const leds = [...document.querySelectorAll<HTMLElement>('.leds .led')];
    expect((document.querySelector('.leds') as HTMLElement).hidden).toBe(false);
    expect([0, 1, 2, 12, 13, 14].map((i) => leds[i]!.dataset.l)).toEqual(Array(6).fill('r'));
    expect(leds.filter((l) => l.dataset.l)).toHaveLength(6);
    expect(document.querySelector('.leds')!.className).not.toMatch(/flash|blink|pulse/);
  });
});
