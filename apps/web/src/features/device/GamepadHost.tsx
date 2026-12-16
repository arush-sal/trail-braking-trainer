// Owns the page's single gamepad adapter (useGamepad) for the whole app and shares it by context, so
// its 10 Hz refresh re-renders only the consumers (Device, Settings), not the whole tree.
import { createContext, useContext, type ReactNode } from 'react';
import { useGamepad, type GamepadOptions, type GamepadState } from './useGamepad';

const Ctx = createContext<GamepadState | null>(null);

export function GamepadHost({ children, ...opts }: GamepadOptions & { children: ReactNode }) {
  return <Ctx value={useGamepad(opts)}>{children}</Ctx>;
}

/** Render-prop consumer: re-renders on adapter refreshes while the `children` element stays unchanged. */
export function WithGamepad({ children }: { children: (g: GamepadState) => ReactNode }) {
  const g = useContext(Ctx);
  if (!g) throw new Error('WithGamepad needs a GamepadHost');
  return <>{children(g)}</>;
}
