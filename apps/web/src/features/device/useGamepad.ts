// The Direct Device (gamepad / wheel) source for the Device view. One adapter for the page's lifetime: its mappings
// survive navigation, sheets and switching to GT7 and back. It polls only while `active`; going
// inactive (another source picked) discards any running range capture and detect.
import { useCallback, useEffect, useRef, useState } from 'react';
import { AXES, createGamepadAdapter, type GamepadAdapter, type DeviceInfo, type Mappings, type PadLike } from '../../input/gamepad/adapter';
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
  /** Saved mappings (ADR 0014): each is applied only once its device is connected, so a channel is never calibrated without it. */
  saved?: Mappings;
  /** Applied plus still-pending mappings, whenever they change (to save them). */
  onMappings?: (m: Mappings) => void;
};

/**
 * Saved mappings waiting for their device. sync() applies each once its device is connected (mapping
 * that channel yourself drops it) and reports applied plus pending mappings when they change.
 */
function savedMappings(saved: Mappings = {}) {
  const pending: Mappings = { ...saved };
  let last = JSON.stringify(saved);
  return {
    sync(adapter: GamepadAdapter, report?: (m: Mappings) => void) {
      const devs = adapter.snapshot().devices;
      for (const a of AXES) {
        const m = pending[a];
        if (!m) continue;
        if (adapter.getMappings()[a]) delete pending[a];
        else if (devs.some((d) => d.key === m.deviceId)) { adapter.setMapping(a, m); delete pending[a]; }
      }
      const all = { ...pending, ...adapter.getMappings() };
      const j = JSON.stringify(all);
      if (j !== last) { last = j; report?.(all); }
    },
    pending: (): Mappings => ({ ...pending }),
    clear() { for (const a of AXES) delete pending[a]; },
  };
}

export function useGamepad({ active, onFrame, onPads, getGamepads, saved, onMappings }: GamepadOptions) {
  const [adapter] = useState(() =>
    createGamepadAdapter({
      getGamepads: getGamepads ?? (() => (typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : [])),
      onEvent: (e) => {
        if (e.type === 'capture-cancelled' && e.axis) toast({ title: `${NAME[e.axis]} range not saved`, body: 'The device disconnected. Calibrate again.', tone: 'warn' });
      },
    }),
  );
  const [saves] = useState(() => savedMappings(saved));
  const read = useCallback(() => {
    saves.sync(adapter, onMappings);
    return { ...adapter.snapshot(), stats: adapter.stats(), pending: saves.pending() };
  }, [adapter, saves, onMappings]);
  const [view, setView] = useState(read);
  const [detecting, setDetecting] = useState<Axis | null>(null);
  const cancelDetect = useRef<(() => void) | null>(null);
  const refresh = useCallback(() => setView(read()), [read]);
  /** Forget saved setup: drop pending and applied mappings. */
  const forget = useCallback(() => {
    cancelDetect.current?.(); // a late detection must not recreate a mapping
    for (const a of AXES) adapter.cancelRangeCapture(a);
    saves.clear();
    for (const a of AXES) adapter.setMapping(a, null);
    refresh();
  }, [adapter, saves, refresh]);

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
      refresh();
    };
  }, [adapter, active, refresh]);

  /** Maps the next control that moves. `done` hears how it ended: true = mapped. Returns cancel. */
  const waitFor = useCallback((axis: Axis, done?: (ok: boolean) => void) => {
    cancelDetect.current?.();
    const end = (ok: boolean) => {
      cancelDetect.current = null;
      setDetecting(null);
      done?.(ok);
    };
    const stop = adapter.startDetect((d) => {
      adapter.setMapping(axis, defaultMapping(d.deviceId, d.kind, d.index));
      end(true);
      refresh();
    });
    const cancel = () => {
      if (cancelDetect.current !== cancel) return;
      stop();
      end(false);
    };
    cancelDetect.current = cancel;
    setDetecting(axis);
    return cancel;
  }, [adapter, refresh]);
  /** The Detect button: a second press cancels. */
  const detect = (axis: Axis) => void (detecting === axis ? cancelDetect.current?.() : waitFor(axis));

  return { adapter, view, detecting, detect, waitFor, refresh, forget };
}
export type GamepadState = ReturnType<typeof useGamepad>;
