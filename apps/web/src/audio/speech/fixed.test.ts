import { describe, expect, it } from 'vitest';
import { BRIEF_LINES, COUNTDOWN_MAX, FIXED_LINES, PRELOAD_LINES } from './fixed';
import { PRESETS } from '../../features/drills/presets';
import { brief } from '../../features/train/instruction';
import { BANK } from './bank';
import * as say from './phrases';
import { commandFailed } from '../../app/recovery';
import { COMMANDS } from '../../controls/dispatcher';

describe('fixed lines (pre-rendered voice clips)', () => {
  it('covers the countdown, every Go variant and the critical alerts with their exact spoken text', () => {
    for (let n = 1; n <= COUNTDOWN_MAX; n++) expect(FIXED_LINES).toContain(say.countdown(n));
    for (const t of ['Get ready', 'Go', 'Go!', 'Go, go!', 'Go now!', 'Input source lost.', 'Input source lost. Check the device.', 'Brake input lost.',
      'Steering input restored.', 'Throttle input lost.', 'Session stopped.', 'Session stopped. Standing down.', 'Paused.', 'Resumed. Back to it.',
      'Say stop again to confirm.', 'Audio paused. Press enable audio.', 'Voice commands on.', 'Microphone denied. Use buttons.',
      'Cannot pause now.', 'Cannot skip right now.', 'Cannot stop at this point.', 'Cannot start. No live input.',
      'Cannot start. Steering not available from this source.', 'Speech test. One, two, three.', 'Chequered flag. Session complete.',
      'Clean every round.', 'Tidy session, that.'])
      expect(FIXED_LINES).toContain(t);
    for (const c of COMMANDS) {
      expect(FIXED_LINES).toContain(say.commandRejected(c));
      for (const f of BANK.rejected) expect(FIXED_LINES).toContain(f({ cmd: c }));
      expect(FIXED_LINES).toContain(commandFailed(c, 'no live input source'));
    }
  });
  it('has no run-time numbers or unfilled slots, and no duplicates', () => {
    const nums = new Set(Array.from({ length: COUNTDOWN_MAX }, (_, i) => String(i + 1)));
    for (const t of FIXED_LINES) {
      expect(t).not.toMatch(/undefined|null|NaN/);
      if (!nums.has(t) && !BRIEF_LINES.includes(t)) expect(t).not.toMatch(/\d/);
    }
    expect(new Set(FIXED_LINES).size).toBe(FIXED_LINES.length);
  });
  it('preloads a subset: countdown, Go and critical alerts', () => {
    for (const t of PRELOAD_LINES) expect(FIXED_LINES).toContain(t);
    expect(PRELOAD_LINES).toEqual(expect.arrayContaining(['Get ready', 'Go', 'Go!', 'Input source lost.', 'Session stopped.']));
    expect(FIXED_LINES).not.toContain('Set'); // owner: Get ready, then Go; no Set
    for (const n of ['3', '2', '1']) expect(PRELOAD_LINES).not.toContain(n); // numbers are shown, not spoken
    // Every wording of the critical alerts, Engineer and Plain.
    for (const k of ['sourceLost', 'sourceRestored', 'stopped'] as const) for (const f of BANK[k]) expect(PRELOAD_LINES).toContain(f());
    for (const t of [say.sourceRestored(), say.stopped(), say.confirmStop()]) expect(PRELOAD_LINES).toContain(t);
  });
  it('has the brief of every preset drill, word for word (a custom drill falls back to the system voice)', () => {
    for (const p of PRESETS) expect(FIXED_LINES, p.id).toContain(brief(p.def));
    expect(BRIEF_LINES.length).toBe(PRESETS.length);
    expect(PRELOAD_LINES.filter((t) => BRIEF_LINES.includes(t))).toEqual([]); // loaded on first use, not pinned
  });
  it('leaves out clause fragments never spoken on their own (mega praise: Phase 2 stitching)', () => {
    for (const f of BANK.mega) expect(FIXED_LINES).not.toContain(f());
  });
});
