// Device view one-liners (DESIGN.md section 5): plain summaries instead of big forms. Pure, so
// each is unit-tested; the view re-renders them from the live services.
import { ACTIONS, type Action } from '../../controls/bindings';
import type { Voice } from '../../controls/voice';
import type { Toggleable, VoiceMode, VoiceStyle } from '../../audio/speech/announcer';
import type { Mappings } from '../../input/gamepad/adapter';
import type { Mapping } from '../../input/gamepad/normalize';
import { MAX_GAIN } from '../../audio/synth/mapping';
import type { Axis } from '../../input/types';
import type { Tones } from '../../audio/sonify/SonifyEngine';
import { SOUNDS } from '../../audio/sonify/beeps';

const SHORT: Record<Action, string> = {
  start: 'start', togglePause: 'pause/resume', pause: 'pause', resume: 'resume', complete: 'complete', skip: 'skip', retry: 'retry', stop: 'stop',
};
/** KeyboardEvent.code as people say it: KeyG -> G, Digit1 -> 1, Escape -> Esc. */
export const keyName = (code: string) => (code === 'Escape' ? 'Esc' : code.replace(/^(Key|Digit)/, ''));

export function keysSummary({ keys, buttons }: { keys: { code: string; action: Action }[]; buttons: readonly { deviceId: string; index: number; action: Action }[] }) {
  const parts = ACTIONS.flatMap((a) => keys.filter((k) => k.action === a).map((k) => `${keyName(k.code)} ${SHORT[a]}`));
  const text = parts.length ? `${parts.join(', ')}.` : 'No keys set.';
  const n = buttons.length;
  return n ? `${text} ${n} wheel button${n === 1 ? '' : 's'}.` : text;
}

const MIC: Record<Voice['status'], string> = {
  idle: 'Voice commands off.',
  listening: 'Voice commands on, listening.',
  denied: 'Microphone blocked; keys and buttons still work.',
  unsupported: 'Not supported in this browser.',
  error: 'Microphone error; keys and buttons still work.',
  network: 'Speech service unreachable; keys and buttons still work.',
};
export const voiceSummary = (status: Voice['status'], supported: boolean) => (supported ? MIC[status] : MIC.unsupported);

const and = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}` : (xs[0] ?? ''));
const MODE: Record<VoiceMode, string> = { builtin: 'Built-in voice', system: 'System voice', screenreader: 'Screen reader' };
export function speechSummary({ supported, mode, style, enabled }: { supported: boolean; mode: VoiceMode; style: VoiceStyle; enabled: Record<Toggleable, boolean> }) {
  if (!supported && mode === 'system') return 'Speech output is not available in this browser.';
  const on: string[] = [];
  if (enabled.instructions) on.push('instructions');
  if (enabled.brief) on.push('session brief');
  if (enabled.countdown) on.push('countdown');
  if (enabled.roundSummary && enabled.sessionSummary) on.push('summaries');
  else if (enabled.roundSummary) on.push('round summaries');
  else if (enabled.sessionSummary) on.push('session summary');
  const who = `${MODE[mode]}, ${style === 'plain' ? 'Plain' : 'Engineer'} style`;
  return on.length ? `${who}; ${and(on)} on.` : `${who}; only alerts are ${mode === 'screenreader' ? 'announced' : 'spoken'}.`;
}

export type SourceKind = 'gamepad' | 'gt7' | 'test';
type Values = Record<Axis, number | null>;

/** Step checks, only when genuinely done: [input live, calibrated, test tone heard (user said so) on running session audio]. */
export function stepsDone({ source, values, mappings, capturing, audio, heard, devices }: {
  source: SourceKind; values: Values; mappings: Mappings; capturing: boolean; audio: string; heard: boolean;
  /** Keys of the connected devices: a channel counts only while its device is connected. */
  devices: readonly string[];
}): [boolean, boolean, boolean] {
  const live = values.brake !== null || values.steering !== null || values.throttle !== null;
  let cal: boolean;
  if (source === 'gamepad') {
    const ok = (m: Mapping | undefined) => m?.calibrated === true && devices.includes(m.deviceId);
    const mapped = Object.values(mappings).filter((m): m is Mapping => !!m);
    cal = !capturing && (ok(mappings.brake) || (mapped.length > 0 && mapped.every(ok)));
  } else {
    cal = values.brake !== null; // the collector (or test driver) already sends 0-100% values
  }
  return [live, cal, heard && audio === 'running'];
}

export function cardStatus(m: Mapping | undefined, capturing: boolean, connected = true): { label: string; tone: 'ok' | 'warn' | 'signal' | undefined } {
  if (!m) return { label: 'unmapped', tone: undefined };
  if (!connected) return { label: 'device not connected', tone: 'warn' };
  if (capturing) return { label: 'capturing', tone: 'signal' };
  return m.calibrated ? { label: 'calibrated', tone: 'ok' } : { label: 'uncalibrated', tone: 'warn' };
}

/** Gain as a percent of the hearing-safety cap: the one way volume is shown (sliders and the Settings summary). */
export const gainPct = (v: number) => `${Math.round((v / MAX_GAIN) * 100)}%`;

/** One line for the Settings Sound row. */
export function toneSummary({ style, sounds }: Pick<Tones, 'style' | 'sounds'>) {
  if (style === 'continuous') return 'Classic continuous tones.';
  return `Pulse: ${(['brake', 'steering', 'throttle'] as const).map((a) => `${a} ${SOUNDS[sounds[a]].short}`).join(', ')}.`;
}
export function soundSummary({ audio, volume, heard, tones, muted }: { audio: string; volume: number; heard: boolean; tones?: Pick<Tones, 'style' | 'sounds'>; muted?: boolean }) {
  const s = muted ? 'Sound off. Press Enable sound to turn it back on.' : audio !== 'running' ? `Sound ${audio}. Press Check sound.` : heard ? `Sound on, volume ${gainPct(volume)}. Tone confirmed.` : 'Sound on, not confirmed yet.';
  return tones ? `${s} ${toneSummary(tones)}` : s;
}
