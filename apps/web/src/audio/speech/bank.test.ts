import { describe, expect, it } from 'vitest';
import { BANK, createPicker, engineerRound, engineerSession, plainCue, pts, secs, type Args, type BankKey } from './bank';
import type { Stat } from './coach';
import type { Axis } from '../../input/types';

const seq = (seed: number, key: BankKey, n: number) => {
  const pick = createPicker(seed);
  return Array.from({ length: n }, () => pick(key, { n: 3, attempt: 1 }));
};

describe('phrase bank', () => {
  it('has 3-6 variants for every event', () => {
    for (const [k, v] of Object.entries(BANK)) {
      expect(v.length, k).toBeGreaterThanOrEqual(3);
      expect(v.length, k).toBeLessThanOrEqual(6);
    }
  });

  it('is deterministic under a seed', () => {
    expect(seq(42, 'roundComplete', 20)).toEqual(seq(42, 'roundComplete', 20));
    expect(seq(42, 'roundComplete', 20)).not.toEqual(seq(7, 'roundComplete', 20));
  });

  it('never repeats the last-used variant of an event', () => {
    for (const seed of [1, 2, 3, 99, 123456]) {
      const s = seq(seed, 'roundComplete', 200);
      for (let i = 1; i < s.length; i++) expect(s[i]).not.toBe(s[i - 1]);
      expect(new Set(s).size).toBe(BANK.roundComplete.length); // rotation reaches every variant
    }
  });

  it('keeps per-event memory separate', () => {
    const pick = createPicker(5);
    const a = pick('paused', {});
    pick('resumed', {});
    expect(pick('paused', {})).not.toBe(a);
  });

  it('every variant carries the facts', () => {
    const all = (k: BankKey, a: Args) => (BANK[k] as readonly ((x: Args) => string)[]).map((f) => f(a));
    for (const t of all('sessionStart', { facts: 'Brake ramp. 8 rounds.' })) expect(t).toContain('Brake ramp. 8 rounds.');
    for (const t of all('go', {})) expect(t).toMatch(/^Go\b/);
    for (const t of all('roundComplete', { n: 3, attempt: 2 })) expect(t).toMatch(/\bround 3, attempt 2\b/i);
    for (const t of all('roundSkipped', { n: 3, attempt: 1 })) expect(t).toMatch(/\bround 3\b.*skip|skip.*\bround 3\b/i);
    for (const t of all('roundInvalid', { n: 3, attempt: 1 })) expect(t).toMatch(/\bround 3\b.*input source lost/i);
    for (const t of all('sessionDone', {})) expect(t).toMatch(/session/i);
    // Critical alerts: key words first, unambiguous.
    for (const t of all('sourceLost', {})) expect(t).toMatch(/^Input source lost\./);
    for (const t of all('sourceRestored', {})) expect(t).toMatch(/^Input source restored\./);
    for (const t of all('stopped', {})) expect(t).toMatch(/^Session stopped\./);
    for (const t of all('paused', {})) expect(t).toMatch(/^Paused\./);
    for (const t of all('resumed', {})) expect(t).toMatch(/^Resumed\./);
    for (const t of all('rejected', { cmd: 'skip' })) expect(t).toMatch(/^Cannot skip\b/);
    for (const t of all('best', { n: 4 })) expect(t).toMatch(/\bround 4\b/i);
  });

  it('keeps lines short and clean', () => {
    const lines = Object.values(BANK).flatMap((v) => (v as readonly ((a: never) => string)[]).map((f) => f({ n: 3, attempt: 1, cmd: 'skip', facts: '', axis: 'brake', pct: 40, cue: 'heavy on the brake, about 7 over the trace', rest: 'Throttle spot on.', obs: 'the brake ran over the target twice', advice: 'aim a little lighter on the brake', num: '7', from: '8', to: '4' } as never)));
    for (const l of lines) {
      expect(l.length).toBeLessThan(110);
      expect(l).not.toMatch(/validated|proven|guarantee/i);
    }
  });

  it('never says "within": the numbers are mean errors and spreads, not bounds (Engineer bank and Plain cues)', () => {
    const args = { n: 3, attempt: 1, cmd: 'skip', facts: 'Brake ramp.', axis: 'brake', pct: 40, cue: 'heavy on the brake', rest: 'Throttle spot on.', obs: 'the brake ran over', advice: 'aim lighter', num: '4', from: '8', to: '4' } as never;
    const engineer = Object.values(BANK).flatMap((v) => (v as readonly ((a: never) => string)[]).map((f) => f(args)));
    const kinds = ['mega', 'clean', 'streak', 'better', 'heavy', 'light', 'late', 'early', 'outside'] as const;
    const plain = kinds.map((kind) => plainCue({ kind, axis: 'brake', n: 3, pct: 40 }));
    for (const l of [...engineer, ...plain]) expect(l).not.toMatch(/\bwithin\b/i);
  });

  it('Plain cue wording is factual', () => {
    expect(plainCue({ kind: 'heavy', axis: 'brake' })).toBe('Brake above target on average.');
    expect(plainCue({ kind: 'light', axis: 'throttle' })).toBe('Throttle below target on average.');
    expect(plainCue({ kind: 'late', axis: 'brake' })).toBe('Brake started late.');
    expect(plainCue({ kind: 'early', axis: 'brake' })).toBe('Brake started early.');
    expect(plainCue({ kind: 'mega' })).toBe('Mean error under 2 points.');
    expect(plainCue({ kind: 'clean' })).toBe('Mean error under 5 points.');
    expect(plainCue({ kind: 'streak', n: 3 })).toBe('3 rounds in a row under 5 points mean error.');
    expect(plainCue({ kind: 'better' })).toBe('Lower error than last round.');
    expect(plainCue({ kind: 'outside', axis: 'brake', pct: 40 })).toBe('Brake 40 percent in tolerance.');
  });

  it('timing wording is neutral to the action (the first move may be a release)', () => {
    const pick = createPicker(2);
    for (let i = 0; i < 9; i++) {
      for (const kind of ['late', 'early'] as const) {
        const l = engineerRound(pick, { n: 1, attempt: 1, cue: { kind, axis: 'brake', praise: false, value: kind === 'late' ? 0.4 : -0.4 }, stats: [st('brake', 7)] })!;
        expect(l).toMatch(new RegExp(`brake input started 0\\.4 seconds ${kind}|${kind} start on the brake input, 0\\.4 seconds|brake input ${kind} off the start, 0\\.4 seconds`, 'i'));
        expect(l).not.toMatch(/get on|came in|jumped/i);
      }
    }
  });

  it('heavy/light are pedal-only wording', () => {
    for (const k of ['heavy', 'light'] as const) for (const f of BANK[k]) expect(f({ axis: 'brake', num: '7' })).not.toMatch(/steering/i);
  });

  it('numbers are rounded for the ear', () => {
    expect([pts(6.8), pts(-6.2), pts(1.44), pts(0.06)]).toEqual(['7', '6', '1.4', '0.1']);
    expect([secs(0.42), secs(-0.3), secs(1.04)]).toEqual(['0.4 seconds', '0.3 seconds', '1 second']);
  });
});

const st = (axis: Axis, mae: number): Stat => ({ axis, mae });
describe('engineerRound', () => {
  const lines = (r: Parameters<typeof engineerRound>[1], k = 12) => { const pick = createPicker(4); return Array.from({ length: k }, () => engineerRound(pick, r)!); };

  it('leads with the cue and its one number, other channels get a word, no metric dump', () => {
    for (const l of lines({ n: 2, attempt: 1, cue: { kind: 'heavy', axis: 'brake', praise: false, value: 6.8 }, stats: [st('brake', 9.2), st('throttle', 0.8), st('steering', 4)] })) {
      expect(l).toMatch(/\bround 2\b/i);
      expect(l).toMatch(/brake.*\b7 over\b|heavy on the brake, about 7/i);
      expect(l).toMatch(/Throttle spot on, steering fine\.$/);
      expect(l).not.toMatch(/mean error|points|9\.2/);
      expect(l.length).toBeLessThan(110);
    }
    for (const l of lines({ n: 3, attempt: 1, cue: { kind: 'late', axis: 'brake', praise: false, value: 0.42 }, stats: [st('brake', 7.5), st('throttle', 9)] })) {
      expect(l).toMatch(/brake input (started 0\.4 seconds late|late off the start, 0\.4 seconds)|late start on the brake input, 0\.4 seconds/i);
      expect(l).toMatch(/Throttle about 9 off\.$/);
    }
  });

  it('whole-round praise needs no channel words', () => {
    for (const l of lines({ n: 1, attempt: 1, cue: { kind: 'mega', praise: true }, stats: [st('brake', 1.4), st('throttle', 0.8)] })) {
      expect(l).toMatch(/mega/i);
      expect(l).not.toMatch(/throttle|brake/i);
    }
    for (const l of lines({ n: 4, attempt: 1, cue: { kind: 'better', praise: true, from: 7.5, to: 3.9 }, stats: [st('brake', 3.9)] })) expect(l).toMatch(/\b8\b.*\b4\b/);
  });

  it('no cue: the worst channel error is the headline; nothing measured: null', () => {
    for (const l of lines({ n: 5, attempt: 2, cue: null, stats: [st('brake', 6.4), st('throttle', 8.1)] })) {
      expect(l).toMatch(/\bround 5, attempt 2\b/i);
      expect(l).toMatch(/throttle (about 8|error about 8|averaging 8)/i);
      expect(l).toMatch(/Brake about 6 off\.$/);
    }
    expect(engineerRound(createPicker(1), { n: 1, attempt: 1, cue: null, stats: [] })).toBeNull();
  });

  it('varies the structure, not only the opener', () => {
    const l = lines({ n: 2, attempt: 1, cue: { kind: 'heavy', axis: 'brake', praise: false, value: 7 }, stats: [st('brake', 9)] }, 30);
    expect(l.some((x) => /^Round 2\b/.test(x))).toBe(true);
    expect(l.some((x) => !/^(Round|That's)/.test(x))).toBe(true); // cue-first variant
  });
});

describe('engineerSession', () => {
  const lines = (s: Parameters<typeof engineerSession>[1]) => { const pick = createPicker(3); return Array.from({ length: 12 }, () => engineerSession(pick, s)); };
  it('best round, repeated-cue takeaway worded from the bias, consistency, suggestions', () => {
    for (const l of lines({ best: 1, cue: { kind: 'heavy', axis: 'brake', praise: false, value: 6 }, count: 2, spreadPp: 3.1, suggestions: 1 })) {
      expect(l).toMatch(/session/i);
      expect(l).toMatch(/\bround 1\b/i);
      expect(l).toMatch(/brake ran over the target twice/i);
      expect(l).toMatch(/aim a little lighter on the brake/i);
      expect(l).toMatch(/spread (between rounds )?about 3 points/i);
      expect(l).toMatch(/1 suggestion on screen\.$/);
      expect(l).not.toMatch(/good session|spread of mean error|easing off|consistent|within/i);
    }
  });
  it('timing takeaway advice is neutral to the action', () => {
    for (const [kind, re] of [['late', /brake input started late twice.*start the brake input a touch sooner|start the brake input a touch sooner.*brake input started late twice/i], ['early', /brake input started early twice.*wait a beat longer before moving the brake|wait a beat longer before moving the brake.*brake input started early twice/i]] as const)
      for (const l of lines({ best: 1, cue: { kind, axis: 'brake', praise: false, value: 0.4 }, count: 2, suggestions: 0 })) expect(l).toMatch(re);
  });
  it('"good session" only when every round was clean; counts only when rounds were missed', () => {
    for (const l of lines({ best: 2, cue: { kind: 'clean', praise: true }, count: 3, suggestions: 0 })) expect(l).toMatch(/^(Good|Strong|Tidy) session.*\bround 2\b.*clean/i);
    for (const l of lines({ counts: '3 of 4 rounds completed.', suggestions: 0 })) expect(l).toMatch(/session.* 3 of 4 rounds completed\.$/i);
  });
});
