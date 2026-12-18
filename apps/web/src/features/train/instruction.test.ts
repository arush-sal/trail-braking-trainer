import { describe, expect, it } from 'vitest';
import { PRESETS } from '../drills/presets';
import type { DrillDefinition, Snapshot } from '../../wasm/sessionBridge';
import { brief, describePhase, instruction, phaseLabel, roundDurationMs, type ActiveConfig } from './instruction';

const def = (id: string) => PRESETS.find((p) => p.id === id)!.def;
const guided = (id: string): ActiveConfig => ({ drill: def(id) });
const snap = (s: Partial<Snapshot>): Snapshot => ({ apiVersion: 1, state: 'ACTIVE', round: 1, rounds: 8, roundsDone: 0, ...s });
const at = (cfg: ActiveConfig, ms: number) => instruction(snap({ elapsedMs: ms }), cfg);

describe('describePhase: text from the target ramps', () => {
  const cases: [string, number, string][] = [
    ['hold-brake-40', 0, 'Hold brake 40%'],
    ['hold-throttle-60', 0, 'Hold throttle 60%'],
    ['hold-steering-30', 0, 'Steering to +30 and hold'],
    ['sweep-brake-up', 0, 'Apply brake 0 to 100'],
    ['sweep-brake-down', 0, 'Release brake 100 to 0'],
    ['sweep-throttle-up', 0, 'Apply throttle 0 to 100'],
    ['sweep-steering', 0, 'Steering to +100'],
    ['prog-fast-start', 0, 'Release brake 80 to 0'],
    ['prog-throttle', 0, 'Apply throttle 0 to 80'],
    ['stage-bs', 0, 'Hold brake 60%'],
    ['stage-bs', 1, 'Release brake 60 to 0 while steering to +50'],
    ['stage-bs', 2, 'Steering to +50 and hold'],
    ['stage-full', 3, 'Steering to 0 while applying throttle 0 to 80'],
    ['stage-full', 4, 'Hold throttle 80%'],
    ['stage-coast', 3, 'Coast, no inputs'],
  ];
  it.each(cases)('%s phase %i: %s', (id, i, text) => {
    expect(describePhase(def(id).phases[i]!).text).toBe(text);
  });

  it('emphasises the main clause only', () => {
    expect(describePhase(def('stage-bs').phases[1]!).em).toBe('Release brake 60 to 0');
  });

  it('a phase name wins over generated text', () => {
    expect(describePhase({ name: 'Trail off', durationMs: 1000, targets: { brake: { from: 0.5, to: 0 } } })).toEqual({ text: 'Trail off', em: 'Trail off' });
  });

  it('signs negative steering and keeps 0 unsigned', () => {
    expect(describePhase({ targets: { steering: { from: 0, to: -0.3 } } }).text).toBe('Steering to -30');
    expect(describePhase({ targets: { brake: { from: 0.2, to: 0.2 }, steering: { from: -0.25, to: -0.25 } } }).text).toBe('Hold brake 20% while holding steering -25');
  });
});

describe('phaseLabel (chart bands)', () => {
  it('names each phase briefly', () => {
    expect(def('stage-bs').phases.map(phaseLabel)).toEqual(['hold', 'release + steer', 'steer hold']);
    expect(def('stage-coast').phases.map(phaseLabel)).toEqual(['hold', 'release + steer', 'steer', 'coast', 'throttle', 'throttle hold']);
  });
});

describe('instruction for every preset', () => {
  it.each(PRESETS.map((p) => [p.id]))('%s: ACTIVE at 0 ms has an instruction; timed drills get a Next with a time', (id) => {
    const d = def(id);
    const s = at(guided(id), 0);
    expect(s.text.length).toBeGreaterThan(5);
    expect(s.text).toContain(s.em);
    if (d.timing === 'selfPaced') {
      expect(s.text).toMatch(/^Reach .* and hold$/);
      expect(s.next).toBeNull();
    } else {
      expect(s.next).toMatch(/ at \d+\.\d s$/);
    }
  });
});

describe('instruction: timed phases from elapsed time', () => {
  const bs = guided('stage-bs'); // 1.5 s, 2 s, 1.5 s
  it('finds the current phase from elapsed time and the durations', () => {
    expect(at(bs, 0)).toEqual({ text: 'Hold brake 60%', em: 'Hold brake 60%', next: 'Release brake 60 to 0 while steering to +50 at 1.5 s' });
    expect(at(bs, 1499).text).toBe('Hold brake 60%');
    expect(at(bs, 1500).text).toBe('Release brake 60 to 0 while steering to +50');
    expect(at(bs, 2400).next).toBe('Steering to +50 and hold at 3.5 s');
    expect(at(bs, 4000)).toMatchObject({ text: 'Steering to +50 and hold', next: 'End of round at 5.0 s' });
    expect(at(bs, 9000).text).toBe('Steering to +50 and hold'); // clamped to the last phase
  });
  it('the round length is the sum of phase durations', () => {
    expect(roundDurationMs(bs)).toBe(5000);
    expect(roundDurationMs({ controls: ['brake'], session: { roundDurationMs: 7000 } })).toBe(7000);
    expect(roundDurationMs({ controls: ['brake'] })).toBeNull();
    expect(roundDurationMs(guided('hold-brake-40-sp'))).toBeNull();
  });
});

describe('instruction: self-paced and freeform', () => {
  it('self-paced describes the terminal target, no Next time', () => {
    expect(at(guided('hold-brake-40-sp'), 2500)).toEqual({ text: 'Reach brake 40% and hold', em: 'Reach brake 40%', next: null });
    expect(at(guided('stage-sp'), 0).text).toBe('Reach throttle 80% and hold');
  });
  it('freeform is a neutral instruction with no Next', () => {
    expect(at({ controls: ['brake', 'steering'] }, 1000)).toEqual({ text: 'Free practice: brake, steering', em: 'Free practice', next: null });
  });
});

describe('instruction: other states', () => {
  const bs = guided('stage-bs');
  it('idle or no session: press Start', () => {
    expect(instruction(snap({ state: 'IDLE' }), null)).toEqual({ text: "Press Start when you're ready", em: 'Start', next: null });
    expect(instruction(snap({ state: 'IDLE' }), bs).next).toBeNull(); // never the edited-for-next form
  });
  it('countdown and prepare: get ready for the first phase', () => {
    expect(instruction(snap({ state: 'COUNTDOWN' }), bs)).toEqual({
      text: 'Get ready: hold brake 60%', em: 'hold brake 60%', next: 'Release brake 60 to 0 while steering to +50 at 1.5 s',
    });
    expect(instruction(snap({ state: 'PREPARE' }), guided('hold-brake-40-sp'))).toMatchObject({ text: 'Get ready: reach brake 40% and hold', next: null });
    expect(instruction(snap({ state: 'COUNTDOWN' }), { controls: ['brake'] }).text).toBe('Get ready: free practice: brake');
  });
  it('rest, paused, source lost, complete, stopped', () => {
    expect(instruction(snap({ state: 'REST', round: 4, roundsDone: 3 }), bs)).toEqual({ text: 'Round 3 done', em: 'done', next: 'Round 4: hold brake 60%' });
    expect(instruction(snap({ state: 'PAUSED', round: 2, elapsedMs: 2000 }), bs)).toMatchObject({ text: 'Paused: resume when ready', next: 'Round 2 continues where it stopped' });
    expect(instruction(snap({ state: 'PAUSED', round: 2 }), bs, { resumeKey: 'Space' })).toMatchObject({ text: 'Press Space to resume', em: 'resume' });
    expect(instruction(snap({ state: 'SOURCE_LOST', round: 2 }), bs)).toMatchObject({ text: 'Reconnect the input', next: 'Round 2 restarts when input returns' });
    expect(instruction(snap({ state: 'COMPLETE', roundsDone: 8 }), bs)).toEqual({ text: 'Session complete: 8 of 8 rounds', em: 'Session complete', next: null });
    expect(instruction(snap({ state: 'ABORTED' }), bs)).toEqual({ text: 'Press Start for a new session', em: 'Start', next: null });
  });
});

it('drill type guard: an empty drill never throws', () => {
  const d: DrillDefinition = { schemaVersion: 1, type: 'hold', timing: 'timed', controls: ['brake'], phases: [] };
  expect(at({ drill: d }, 0).text).toBe('Free practice: brake');
});

describe('brief: the spoken session brief from the drill phases', () => {
  it.each([
    ['hold-brake-40', 'Hold the brake at 40 percent.'],
    ['hold-brake-40-sp', 'Reach 40 percent brake and hold it.'],
    ['hold-steering-30', 'Hold the steering at 30 percent.'],
    ['sweep-brake-up', 'Press the brake to 100 percent, steadily.'],
    ['prog-fast-start', 'Ease off the brake from 80 percent to zero, fast at first, then gently.'],
    ['prog-throttle', 'Squeeze the throttle to 80 percent, gently at first, then faster.'],
    ['stage-bs', 'Hold the brake at 60 percent, then ease off to zero as you steer in to 50 percent, then hold the steering.'],
    ['stage-direct', 'Hold the brake at 70 percent, then ease off to zero as you steer in to 50 percent. Unwind the steering as you squeeze the throttle to 80 percent, then hold the throttle.'],
    ['sweep-brake-sp', 'Press the brake to 100 percent, steadily. Take it at your own pace.'],
  ])('%s', (id, text) => expect(brief(def(id))).toBe(text));
  it('every preset gets a short brief built only from its own target values', () => {
    for (const { id, def: d } of PRESETS) {
      const b = brief(d)!;
      expect(b, id).toMatch(/^[A-Z][^.]*\.( [A-Z][^.]*\.){0,2}$/);
      expect(b, id).not.toMatch(/undefined|NaN|null/);
      const said = [...b.matchAll(/(\d+) percent/g)].map((m) => Number(m[1]));
      const real = d.phases.flatMap((ph) => Object.values(ph.targets ?? {}).flatMap((r) => [Math.round(Math.abs(r.from) * 100), Math.round(Math.abs(r.to) * 100)]));
      for (const n of said) expect(real, `${id}: ${n}`).toContain(n);
    }
  });
  it('a custom drill is described from its phases; a named phase is said by name; no phases means no brief', () => {
    const custom: DrillDefinition = { schemaVersion: 1, name: 'x', type: 'hold', timing: 'timed', controls: ['brake', 'steering'], phases: [{ durationMs: 1000, targets: { steering: { from: 0, to: -0.25 } } }, { durationMs: 1000, name: 'Breathe out' }] };
    expect(brief(custom)).toBe('Steer in to minus 25 percent, then breathe out.');
    expect(brief({ ...custom, phases: [] })).toBeNull();
  });
});
