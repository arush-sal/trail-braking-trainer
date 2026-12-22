// Owns the page's single gamepad adapter (useGamepad) for the whole app and shares it by context, so
// its 10 Hz refresh re-renders only the consumers (Device, Settings), not the whole tree.
import { createContext, useContext, useEffect, type ReactNode } from 'react';
import type { PadPart } from '../../app/phoneSetup';
import { useGamepad, type GamepadOptions, type GamepadState } from './useGamepad';

const Ctx = createContext<GamepadState | null>(null);

/** `phone`: hands calibration to the paired phone while mounted (R-047). */
export function GamepadHost({ children, phone, ...opts }: GamepadOptions & { children: ReactNode; phone?: (pad: PadPart | null) => void }) {
  const g = useGamepad(opts);
  const { adapter, refresh, waitFor } = g;
  const { active } = opts;
  useEffect(() => {
    phone?.({ active, adapter, refresh, detect: waitFor });
    return () => phone?.(null);
  }, [phone, active, adapter, refresh, waitFor]);
  return <Ctx value={g}>{children}</Ctx>;
}

/** Render-prop consumer: re-renders on adapter refreshes while the `children` element stays unchanged. */
export function WithGamepad({ children }: { children: (g: GamepadState) => ReactNode }) {
  const g = useContext(Ctx);
  if (!g) throw new Error('WithGamepad needs a GamepadHost');
  return <>{children(g)}</>;
}
