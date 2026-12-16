import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { SessionState } from '../../wasm/sessionBridge';
import { StageChip, type StageProps } from './StageChip';

afterEach(cleanup);
const base: StageProps = { state: 'IDLE', countdown: null, restLeft: null, round: 3, rounds: 8 };
const chip = () => document.querySelector<HTMLElement>('.stage')!;
const status = () => screen.getByRole('status');

describe('StageChip mapping', () => {
  it('is hidden when idle, and the status is empty but present', () => {
    render(<StageChip {...base} />);
    expect(chip().hidden).toBe(true);
    expect(status().textContent).toBe('');
  });

  const cases: [SessionState, string, string][] = [
    ['PREPARE', 'prepare', 'Get ready'],
    ['ACTIVE', 'active', 'Practising'],
    ['PAUSED', 'paused', 'Paused'],
    ['SOURCE_LOST', 'source_lost', 'Input lost'],
    ['COMPLETE', 'complete', 'Session complete'],
    ['ABORTED', 'aborted', 'Stopped'],
  ];
  it.each(cases)('%s -> data-stage=%s, "%s"', (state, stage, text) => {
    render(<StageChip {...base} state={state} />);
    expect(chip().hidden).toBe(false);
    expect(chip().dataset.stage).toBe(stage);
    expect(chip().querySelector('.stage__text')!.textContent).toBe(text);
  });

  it('REST counts down in the chip', () => {
    render(<StageChip {...base} state="REST" restLeft={4} />);
    expect(chip().querySelector('.stage__text')!.textContent).toBe('Rest 4 s');
  });

  it('COUNTDOWN is the 3x5 light sequence plus the numeral', () => {
    const { rerender } = render(<StageChip {...base} state="COUNTDOWN" countdown={3} />);
    expect(chip().dataset.stage).toBe('countdown');
    expect(chip().querySelectorAll('.stage__group')).toHaveLength(3);
    expect(chip().querySelectorAll('.stage__group .led')).toHaveLength(15);
    expect(chip().querySelectorAll('.stage__group.is-lit')).toHaveLength(1);
    expect(chip().querySelector('.stage__n')!.textContent).toBe('3');
    rerender(<StageChip {...base} state="COUNTDOWN" countdown={1} />);
    expect(chip().querySelectorAll('.stage__group.is-lit')).toHaveLength(3);
    expect(chip().querySelector('.stage__n')!.textContent).toBe('1');
    expect(chip().querySelector('.stage__lights')!.getAttribute('aria-hidden')).toBe('true');
  });
});

describe('StageChip announcements (one polite status)', () => {
  it('announces each stage change once, countdown ticks replace the text, rest does not tick', () => {
    const { rerender } = render(<StageChip {...base} />);
    const st = status();
    expect(st.getAttribute('aria-live') ?? 'polite').toBe('polite');
    rerender(<StageChip {...base} state="PREPARE" />);
    expect(st.textContent).toBe('Get ready, round 3 of 8.');
    rerender(<StageChip {...base} state="COUNTDOWN" countdown={3} />);
    expect(st.textContent).toBe('Countdown, 3');
    rerender(<StageChip {...base} state="COUNTDOWN" countdown={2} />);
    expect(st.textContent).toBe('Countdown, 2');
    rerender(<StageChip {...base} state="ACTIVE" />);
    expect(st.textContent).toBe('Practising, round 3 of 8.');
    rerender(<StageChip {...base} state="REST" restLeft={5} round={4} />);
    expect(st.textContent).toBe('Round 3 done. Rest 5 seconds.');
    rerender(<StageChip {...base} state="REST" restLeft={4} round={4} />);
    expect(st.textContent).toBe('Round 3 done. Rest 5 seconds.'); // not every second
    expect(screen.getAllByRole('status')).toHaveLength(1);
  });

  it('a repeated render of the same state does not re-announce', () => {
    const { rerender } = render(<StageChip {...base} state="PAUSED" />);
    expect(status().textContent).toBe('Paused.');
    status().textContent = 'x'; // anything changing it again would be a second announcement
    rerender(<StageChip {...base} state="PAUSED" round={3} />);
    expect(status().textContent).toBe('x');
  });
});
