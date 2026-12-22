// Dev server only (see main.tsx): fixed states for reviewing the screens in a browser, e.g. /?demo=active.
import type { SnapshotMsg } from '@web/companion/protocol';
import type { Problem, Session, State } from './session';

const label = 'Brake release into steering';
const running = { pause: true, stop: true, retry: true, skip: true, complete: false };
const at = (over: Partial<SnapshotMsg>, ready: Partial<{ audio: 'on' | 'locked'; visible: boolean }> = {}): State => ({
  view: 'connected',
  ready: { type: 'ready', audio: 'on', visible: true, view: 'train', ...ready },
  snapshot: { type: 'snapshot', state: 'ACTIVE', round: 3, rounds: 8, roundsDone: 2, label, allowed: running, ...over },
});
const idle: Partial<SnapshotMsg> = { state: 'IDLE', round: 0, rounds: 0, roundsDone: 0, allowed: { start: true } };
const problem = (p: Problem): State => ({ view: 'unpaired', problem: p });

export const DEMOS: Record<string, State> = {
  pair: { view: 'unpaired' },
  'pair-code': problem('code'),
  'pair-camera': problem('camera'),
  'pair-network': problem('network'),
  'pair-left': problem('left'),
  claiming: { view: 'pairing', step: 'claim' },
  confirm: { view: 'pairing', step: 'waiting', confirm: '0427', offline: false },
  'confirm-offline': { view: 'pairing', step: 'waiting', confirm: '0427', offline: true },
  permission: { view: 'permission', denied: false },
  'permission-denied': { view: 'permission', denied: true },
  searching: { view: 'connecting', why: 'searching' },
  'pc-offline': { view: 'connecting', why: 'pc-offline' },
  unreachable: { view: 'connecting', why: 'unreachable' },
  offline: { view: 'connecting', why: 'offline' },
  idle: at(idle),
  'idle-hidden': at(idle, { visible: false }),
  'idle-locked': at(idle, { audio: 'locked' }),
  'idle-no-drill': at({ ...idle, label: '', allowed: {} }),
  prepare: at({ state: 'PREPARE', round: 1, roundsDone: 0, allowed: { pause: true, stop: true } }),
  countdown: at({ state: 'COUNTDOWN' }),
  active: at({}),
  'active-100': at({ round: 100, rounds: 100, roundsDone: 99, label: 'Trail braking, progressive release with a late throttle pick-up and a long custom name' }),
  rest: at({ state: 'REST', roundsDone: 3, round: 4, allowed: { pause: true, stop: true } }),
  paused: at({ state: 'PAUSED', allowed: { resume: true, retry: true, stop: true } }),
  'input-lost': at({ state: 'SOURCE_LOST', allowed: { stop: true } }),
  complete: at({ state: 'COMPLETE', round: 8, roundsDone: 8, allowed: { start: true } }),
  stopped: at({ state: 'ABORTED', allowed: { start: true } }),
  replaced: { view: 'replaced' },
  'update-app': { view: 'incompatible', update: 'app' },
  'update-site': { view: 'incompatible', update: 'site' },
};

/** Commands are refused, so the notice can be seen too. */
export function demoSession(name: string | null): Session | null {
  const state = name ? DEMOS[name] : undefined;
  if (!state) return null;
  const none = () => undefined;
  return {
    state, name: 'Pixel 7', subscribe: () => none, start: async () => undefined, scan: none, cancel: () => true, retry: none, openSettings: none, setActive: none,
    command: async () => 'Not available right now.', unpair: async () => false, rename: async (n) => n.trim() !== '',
  };
}
