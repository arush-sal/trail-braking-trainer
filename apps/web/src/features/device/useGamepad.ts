// The Gamepad / wheel source for the Device view. One adapter for the page's lifetime: its mappings
// survive navigation, sheets and switching to GT7 and back. It polls only while `active`; going
// inactive (another source picked) discards any running range capture and detect.
import { useCallback, useEffect, useRef, useState } from 'react';
import { createGamepadAdapter, type DeviceInfo, type Mappings, type PadLike } from '../../input/gamepad/adapter';
import { defaultMapping } from '../../input/gamepad/normalize';
import type { Axis, InputFrame } from '../../input/types';
import { toast } from '../../ui/toast';

const DISPLAY_MS = 100; // ~10 Hz UI refresh; polls never trigger renders
const NAME: Record<Axis, string> = { brake: 'Brake', steering: 'Steering', throttle: 'Throttle' };

export type GamepadOptions = {
  active: boolean;
  /** Every polled InputFrame (not rate-limited). */
  onFrame?: (f: InputFrame) => void;
  /** Every poll: device button values and the training mappings (keeps training inputs out of command bindings). */
  onPads?: (pads: readonly DeviceInfo[], mappings: Mappings) => void;
  getGamepads?: () => readonly (PadLike | null)[];
};

export function useGamepad({ active, onFrame, onPads, getGamepads }: GamepadOptions) {
  const [adapter] = useState(() =>
    createGamepadAdapter({
      getGamepads: getGamepads ?? (() => (typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : [])),
      onEvent: (e) => {
        if (e.type === 'capture-cancelled' && e.axis) toast({ title: `${NAME[e.axis]} range not saved`, body: 'The device disconnected. Calibrate again.', tone: 'warn' });
      },
    }),
  );
  const read = useCallback(() => ({ ...adapter.snapshot(), stats: adapter.stats() }), [adapter]);
  const [view, setView] = useState(read);
  const [detecting, setDetecting] = useState<Axis | null>(null);
  const cancelDetect = useRef<(() => void) | null>(null);
  const refresh = useCallback(() => setView(read()), [read]);

  useEffect(() => {
    adapter.setOnFrame((f) => {
      onFrame?.(f);
      if (onPads) {
        const s = adapter.snapshot();
        onPads(s.devices, s.mappings);
      }
    });
  }, [adapter, onFrame, onPads]);

  useEffect(() => {
    if (!active) return;
    adapter.start();
    const id = setInterval(refresh, DISPLAY_MS);
    return () => {
      clearInterval(id);
      adapter.stop(); // also discards captures: nothing partial is applied
      cancelDetect.current?.();
      cancelDetect.current = null;
      setDetecting(null);
      refresh();
    };
  }, [adapter, active, refresh]);

  const detect = (axis: Axis) => {
    cancelDetect.current?.();
    if (detecting === axis) { cancelDetect.current = null; setDetecting(null); return; }
    setDetecting(axis);
    cancelDetect.current = adapter.startDetect((d) => {
      adapter.setMapping(axis, defaultMapping(d.deviceId, d.kind, d.index));
      cancelDetect.current = null;
      setDetecting(null);
      refresh();
    });
  };

  return { adapter, view, detecting, detect, refresh };
}
export type GamepadState = ReturnType<typeof useGamepad>;
