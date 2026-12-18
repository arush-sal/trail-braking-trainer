import { describe, expect, it } from 'vitest';
import { DEFAULT_KEYS } from '../../controls/bindings';
import { defaultMapping } from '../../input/gamepad/normalize';
import { cardStatus, keysSummary, soundSummary, speechSummary, toneSummary, stepsDone, voiceSummary } from './summaries';

const keys = (m: Record<string, string>) => Object.entries(m).map(([code, action]) => ({ code, action })) as never;

describe('keysSummary', () => {
  it('reads the live default bindings in command order', () => {
    expect(keysSummary({ keys: keys(DEFAULT_KEYS), buttons: [] })).toBe('G start, Space pause/resume, Enter complete, S skip, R retry, Esc stop.');
  });
  it('follows learned and cleared keys, digits, and counts gamepad buttons', () => {
    expect(keysSummary({ keys: keys({ Digit1: 'start', KeyX: 'stop' }), buttons: [{ deviceId: 'w', index: 3, action: 'skip' }] }))
      .toBe('1 start, X stop. 1 wheel button.');
    expect(keysSummary({ keys: [], buttons: [] })).toBe('No keys set.');
  });
});

describe('voiceSummary', () => {
  it('is one short line per microphone state', () => {
    expect(voiceSummary('idle', true)).toBe('Voice commands off.');
    expect(voiceSummary('listening', true)).toBe('Voice commands on, listening.');
    expect(voiceSummary('denied', true)).toBe('Microphone blocked; keys and buttons still work.');
    expect(voiceSummary('idle', false)).toBe('Not supported in this browser.');
  });
});

describe('speechSummary', () => {
  const all = { instructions: true, brief: true, countdown: true, roundSummary: true, sessionSummary: true };
  it('names the voice, the style and the spoken categories', () => {
    expect(speechSummary({ supported: true, mode: 'builtin', style: 'engineer', enabled: all })).toBe('Built-in voice, Engineer style; instructions, session brief, countdown and summaries on.');
    expect(speechSummary({ supported: true, mode: 'system', style: 'plain', enabled: { ...all, brief: false, countdown: false, sessionSummary: false } }))
      .toBe('System voice, Plain style; instructions and round summaries on.');
    expect(speechSummary({ supported: true, mode: 'screenreader', style: 'engineer', enabled: { instructions: false, brief: false, countdown: false, roundSummary: false, sessionSummary: false } }))
      .toBe('Screen reader, Engineer style; only alerts are announced.');
    expect(speechSummary({ supported: false, mode: 'system', style: 'engineer', enabled: all })).toBe('Speech output is not available in this browser.');
    expect(speechSummary({ supported: false, mode: 'builtin', style: 'engineer', enabled: all })).toBe('Built-in voice, Engineer style; instructions, session brief, countdown and summaries on.');
  });
});

describe('stepsDone', () => {
  const live = { brake: 0, steering: null, throttle: null };
  const none = { brake: null, steering: null, throttle: null };
  const cal = { ...defaultMapping('p#0', 'axis', 0), calibrated: true };
  const raw = defaultMapping('p#0', 'axis', 1);
  it('1: a source is picked AND live frames carry a value (0 counts, n/a does not)', () => {
    expect(stepsDone({ source: 'gamepad', values: live, mappings: {}, capturing: false, audio: 'locked', heard: false, devices: ['p#0'] })[0]).toBe(true);
    expect(stepsDone({ source: 'gamepad', values: none, mappings: {}, capturing: false, audio: 'locked', heard: false, devices: ['p#0'] })[0]).toBe(false);
  });
  it('2: brake calibrated, or every mapped channel calibrated; never while capturing', () => {
    const d = (mappings: object, capturing = false) => stepsDone({ source: 'gamepad', values: live, mappings, capturing, audio: 'locked', heard: false, devices: ['p#0'] })[1];
    expect(d({})).toBe(false);
    expect(d({ brake: raw })).toBe(false);
    expect(d({ brake: cal, steering: raw })).toBe(true);
    expect(d({ steering: cal, throttle: cal })).toBe(true);
    expect(d({ steering: cal, throttle: raw })).toBe(false);
    expect(d({ brake: cal }, true)).toBe(false);
  });
  it('2: a channel counts only while its mapped device is connected', () => {
    const d = (mappings: object, devices: string[]) => stepsDone({ source: 'gamepad', values: live, mappings, capturing: false, audio: 'locked', heard: false, devices })[1];
    expect(d({ brake: cal }, ['p#0'])).toBe(true);
    expect(d({ brake: cal }, [])).toBe(false);
    expect(d({ steering: cal, throttle: { ...cal, deviceId: 'q#0' } }, ['p#0'])).toBe(false);
    expect(d({ steering: cal, throttle: { ...cal, deviceId: 'q#0' } }, ['p#0', 'q#0'])).toBe(true);
  });
  it('2 for GT7: the collector sends calibrated values, so done once live brake arrives', () => {
    expect(stepsDone({ source: 'gt7', values: live, mappings: {}, capturing: false, audio: 'locked', heard: false, devices: ['p#0'] })[1]).toBe(true);
    expect(stepsDone({ source: 'gt7', values: none, mappings: {}, capturing: false, audio: 'locked', heard: false, devices: ['p#0'] })[1]).toBe(false);
  });
  it('3: the user confirmed hearing the test tone AND the session audio is still running', () => {
    const d = (audio: string, heard: boolean) => stepsDone({ source: 'gamepad', values: none, mappings: {}, capturing: false, audio, heard, devices: [] })[2];
    expect(d('running', true)).toBe(true);
    expect(d('running', false)).toBe(false); // an unlocked context alone is not a sound check
    expect(d('suspended', true)).toBe(false);
    expect(d('locked', true)).toBe(false);
  });
});

describe('cardStatus', () => {
  it('unmapped / uncalibrated / calibrated / capturing', () => {
    expect(cardStatus(undefined, false)).toEqual({ label: 'unmapped', tone: undefined });
    expect(cardStatus(defaultMapping('p#0', 'axis', 0), false)).toEqual({ label: 'uncalibrated', tone: 'warn' });
    expect(cardStatus({ ...defaultMapping('p#0', 'axis', 0), calibrated: true }, false)).toEqual({ label: 'calibrated', tone: 'ok' });
    expect(cardStatus({ ...defaultMapping('p#0', 'axis', 0), calibrated: true }, true)).toEqual({ label: 'capturing', tone: 'signal' });
    expect(cardStatus({ ...defaultMapping('p#0', 'axis', 0), calibrated: true }, false, false)).toEqual({ label: 'device not connected', tone: 'warn' });
  });
});

describe('soundSummary', () => {
  it('locked or suspended audio says what to press', () => {
    expect(soundSummary({ audio: 'locked', volume: 0.15, heard: false })).toBe('Sound locked. Press Check sound.');
    expect(soundSummary({ audio: 'suspended', volume: 0.15, heard: true })).toBe('Sound suspended. Press Check sound.');
  });
  it('running: volume as a percent of the cap, and whether the tone was confirmed', () => {
    expect(soundSummary({ audio: 'running', volume: 0.09, heard: true })).toBe('Sound on, volume 30%. Tone confirmed.');
    expect(soundSummary({ audio: 'running', volume: 0.09, heard: false })).toBe('Sound on, not confirmed yet.');
    expect(soundSummary({ audio: 'running', volume: 0, heard: true })).toBe('Sound on, volume 0%. Tone confirmed.');
  });
  it('muted (Disable sound): says the sound is off', () => {
    expect(soundSummary({ audio: 'running', volume: 0.09, heard: true, muted: true })).toBe('Sound off. Press Enable sound to turn it back on.');
  });
  it('names the tone style and, for Pulse, each channel beep sound', () => {
    const sounds = { brake: 'gate', steering: 'wood', throttle: 'pop' } as const;
    expect(toneSummary({ style: 'pulse', sounds })).toBe('Pulse: brake classic, steering wood, throttle engine.');
    expect(toneSummary({ style: 'continuous', sounds })).toBe('Classic continuous tones.');
    expect(soundSummary({ audio: 'running', volume: 0.09, heard: true, tones: { style: 'pulse', sounds } }))
      .toBe('Sound on, volume 30%. Tone confirmed. Pulse: brake classic, steering wood, throttle engine.');
  });
});
