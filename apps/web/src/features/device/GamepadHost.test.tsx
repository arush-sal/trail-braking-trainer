import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { GamepadHost, WithGamepad } from './GamepadHost';
import type { PadPart } from '../../app/phoneSetup';
import type { Mappings } from '../../input/gamepad/adapter';

const pad = { id: 'Pedals', index: 0, connected: true, mapping: '', timestamp: 1, axes: [-1, 0], buttons: [] };
const getGamepads = () => [pad];

beforeEach(() => {
  vi.useFakeTimers();
  pad.axes = [-1, 0];
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
const tick = (ms = 300) => act(() => { vi.advanceTimersByTime(ms); });

function show(source: 'gamepad' | 'gt7' = 'gamepad') {
  const phone: { pad: PadPart | null } = { pad: null };
  const saves: Mappings[] = [];
  const onMappings = (m: Mappings) => void saves.push(m);
  const ui = (s: string) => (
    <GamepadHost active={s === 'gamepad'} getGamepads={getGamepads} onMappings={onMappings} phone={(p) => void (phone.pad = p)}>
      <WithGamepad>{(g) => <><p>{`waiting: ${g.detecting ?? 'none'}`}</p><button onClick={() => g.detect('brake')}>Detect brake</button></>}</WithGamepad>
    </GamepadHost>
  );
  const r = render(ui(source));
  tick();
  return { phone, saves, use: (s: 'gamepad' | 'gt7') => { r.rerender(ui(s)); tick(); }, unmount: r.unmount };
}

describe('calibration for the phone (R-047)', () => {
  it('detects on the PC, shows it there, saves it and tells the phone', () => {
    const { phone, saves } = show();
    const done = vi.fn();
    act(() => void phone.pad!.detect('brake', done));
    expect(screen.getByText('waiting: brake')).toBeTruthy();
    pad.axes = [0.9, 0];
    tick();
    expect(done.mock.calls).toEqual([[true]]);
    expect(screen.getByText('waiting: none')).toBeTruthy();
    expect(saves.at(-1)?.brake).toMatchObject({ deviceId: 'Pedals#0', kind: 'axis', index: 0 });
  });

  it('a cancelled or replaced wait ends with false, once, and maps nothing', () => {
    const { phone, saves } = show();
    const [a, b] = [vi.fn(), vi.fn()];
    let cancelA = () => {};
    act(() => { cancelA = phone.pad!.detect('brake', a); });
    act(() => void phone.pad!.detect('throttle', b));
    expect(a.mock.calls).toEqual([[false]]);
    act(() => cancelA()); // the old cancel must not end the new wait
    expect(b).not.toHaveBeenCalled();
    expect(screen.getByText('waiting: throttle')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Detect brake' })); // someone at the PC takes over
    expect(b.mock.calls).toEqual([[false]]);
    fireEvent.click(screen.getByRole('button', { name: 'Detect brake' })); // and cancels
    pad.axes = [0.9, 0];
    tick();
    expect(saves).toEqual([]);
  });

  it('ends the wait when another source takes over, and says the gamepad is not in use', () => {
    const { phone, use, unmount } = show();
    const done = vi.fn();
    act(() => void phone.pad!.detect('brake', done));
    use('gt7');
    expect(done.mock.calls).toEqual([[false]]);
    expect(phone.pad!.active).toBe(false);
    unmount();
    expect(phone.pad).toBeNull();
  });
});
