import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { DeviceView } from './DeviceView';
import { useGamepad } from './useGamepad';
import { SettingsSheet } from '../settings/SettingsSheet';
import { createServices } from '../../app/services';
import { IDBFactory } from 'fake-indexeddb';
import { fakeCtx } from '../../audio/sonify/fakeCtx';
import type { InputFrame } from '../../input/types';
import type { DeviceInfo, Mappings } from '../../input/gamepad/adapter';
import { clearToasts, Toaster } from '../../ui/toast';
import { TEST_TONE_MS } from '../../audio/sonify/SonifyEngine';
import { useSoundCheck } from './SoundCheck';
import { DEFAULT_SETUP } from '../../app/setupStore';

type Pad = { id: string; index: number; connected: boolean; mapping: string; timestamp: number; axes: number[]; buttons: { value: number }[] };
let pads: Pad[] = [];
const fake = (): Pad => ({ id: 'Fake Wheel (Vendor: 1 Product: 2)', index: 0, connected: true, mapping: '', timestamp: 5, axes: [0.25, -1], buttons: [{ value: 0 }, { value: 0.5 }] });

beforeEach(() => {
  vi.useFakeTimers();
  pads = [fake()];
  Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: () => pads });
});
afterEach(() => {
  cleanup();
  clearToasts();
  vi.useRealTimers();
  delete (navigator as unknown as { getGamepads?: unknown }).getGamepads;
});

const val = (f: InputFrame | null, a: 'brake' | 'steering' | 'throttle') => (f && f[a].available ? f[a].normalized : null);

let lastSound: ReturnType<typeof useSoundCheck> | null = null;
function Harness({ svc, source = 'gamepad', onPads }: { svc: ReturnType<typeof createServices>; source?: 'gamepad' | 'gt7'; onPads?: (p: readonly DeviceInfo[], m: Mappings) => void }) {
  const [f, setF] = useState<InputFrame | null>(null);
  const [audio, setAudio] = useState(svc.sonify.state);
  svc.sonify.onState(setAudio);
  const [settings, setSettings] = useState(false);
  const sound = useSoundCheck(() => f);
  useEffect(() => { lastSound = sound; });
  const onP = onPads ?? (() => undefined);
  const g = useGamepad({ active: source === 'gamepad', onFrame: setF, onPads: onP, saved: svc.setup.saved?.mappings, onMappings: svc.setup.setMappings });
  return (
    <>
      <SettingsSheet open={settings} onClose={() => setSettings(false)} bindings={svc.bindings} voice={svc.voice} announcer={svc.announcer}
        setup={svc.setup} g={g} hz={60} onForgotten={() => setAudio(svc.sonify.state)}
        sound={sound} sonify={svc.sonify} audioState={audio} getLatestFrame={() => f} history={svc.history} />
      <DeviceView
        source={source} onSource={() => undefined} values={{ brake: val(f, 'brake'), steering: val(f, 'steering'), throttle: val(f, 'throttle') }}
        hz={60} onFrame={setF} g={g} onOpenSettings={() => setSettings(true)} getLatestFrame={() => f}
        sonify={svc.sonify} audioState={audio} sound={sound}
        setup={svc.setup}
      />
      <Toaster />
    </>
  );
}
const mk = (storage?: Storage | null) => createServices({ audioCtx: () => fakeCtx().ctx as never, synth: null, storage });
const press = (b: HTMLElement) => { b.focus(); fireEvent.click(b); }; // a real click focuses the opener
const openSettings = () => press(screen.getByRole('button', { name: 'Open Settings' }));
const tick = (ms = 300) => act(() => { vi.advanceTimersByTime(ms); });
const card = (name: string) => within(screen.getByRole('region', { name }));
const status = (name: string) => card(name).getByText(/^(unmapped|uncalibrated|calibrated|capturing|device not connected)$/).textContent;
const mapSteering = () => {
  fireEvent.change(screen.getByLabelText('Steering device'), { target: { value: `${fake().id}#0` } });
  tick();
};

describe('DeviceView', () => {
  it('header stepper: three in-page step links, the first current, no checks until done', () => {
    render(<Harness svc={mk()} />);
    const steps = within(screen.getByRole('navigation', { name: 'Setup steps' })).getAllByRole('link');
    expect(steps.map((a) => a.textContent)).toEqual(['1Pick input', '2Calibrate', '3Check sound']);
    expect(steps.map((a) => a.getAttribute('aria-label'))).toEqual(['Pick input', 'Calibrate', 'Check sound']);
    expect(steps.map((a) => a.getAttribute('href'))).toEqual(['#dv-s1', '#dv-s2', '#dv-s3']);
    expect(steps[0]!.getAttribute('aria-current')).toBe('step');
    expect(steps.filter((a) => a.classList.contains('is-done'))).toHaveLength(0);
  });

  it('summary line, frame rate and the connected devices under Details', () => {
    render(<Harness svc={mk()} />);
    tick();
    expect(screen.getByText(/1 device/).closest('p')!.textContent).toBe('Direct Device 1 device, input 60 Hz');
    expect(screen.getByTestId('rate').textContent).toBe('60 Hz');
    expect(screen.getByText('Fake Wheel (Vendor: 1 Product: 2)', { selector: '.dev__name' })).toBeTruthy();
    expect(screen.getByText('2 axes, 2 buttons')).toBeTruthy();
  });

  it('no devices: says how to make the device appear', () => {
    pads = [];
    render(<Harness svc={mk()} />);
    tick();
    const p = screen.getByText(/No gamepads detected/);
    expect(p.textContent).toMatch(/press a pedal or button/i);
    expect(p.textContent).toMatch(/reconnect/i);
  });

  it('no Gamepad API: explains it and offers the GT7 source', () => {
    delete (navigator as unknown as { getGamepads?: unknown }).getGamepads;
    render(<Harness svc={mk()} />);
    const a = screen.getByRole('alert');
    expect(a.textContent).toMatch(/does not provide the Gamepad API/);
    expect(a.textContent).toMatch(/train with the GT7 collector source/);
  });

  it('cards: unmapped reads n/a (never 0) with Not mapped plus Detect; mapping gives a live value; Invert flips it', () => {
    render(<Harness svc={mk()} />);
    tick();
    for (const n of ['Brake', 'Steering', 'Throttle']) {
      expect(status(n)).toBe('unmapped');
      expect(card(n).getByText(/^Not mapped/)).toBeTruthy();
      expect(card(n).getByRole('button', { name: `Detect ${n.toLowerCase()}` })).toBeTruthy();
      expect(card(n).queryByRole('button', { name: /Calibrate/ })).toBeNull();
    }
    expect(screen.getByTestId('norm-steering').textContent).toBe('n/a');
    expect(card('Throttle').queryByText(/Optional/i)).toBeNull(); // under the cards, so all three stay the same size
    expect(screen.getByText('Throttle is optional: only drills with throttle use it.')).toBeTruthy();
    mapSteering();
    expect(screen.getByTestId('norm-steering').textContent).toBe('+25%');
    expect(status('Steering')).toBe('uncalibrated');
    fireEvent.click(screen.getByRole('switch', { name: 'Invert steering' }));
    tick();
    expect(screen.getByTestId('norm-steering').textContent).toBe('-25%');
  });

  it('Detect maps the moved control; Calibrate range shows capture progress, Stop applies it', () => {
    render(<Harness svc={mk()} />);
    tick();
    fireEvent.click(screen.getByRole('button', { name: 'Detect brake' }));
    expect(card('Brake').getByText('Move the brake now...')).toBeTruthy();
    pads[0]!.axes[1] = 1; // move axis 1 from -1 to 1
    tick();
    expect((screen.getByLabelText('Brake device') as HTMLSelectElement).value).toBe(`${fake().id}#0`);
    expect(screen.getByTestId('norm-brake').textContent).toBe('100%');
    fireEvent.click(screen.getByRole('button', { name: 'Calibrate brake range' }));
    tick();
    expect(status('Brake')).toBe('capturing');
    expect(card('Brake').getByText('Press fully, release, then Stop.')).toBeTruthy();
    pads[0]!.axes[1] = 0.2;
    tick();
    const bar = screen.getByRole('region', { name: 'Brake' }).querySelector<HTMLElement>('.rbar')!;
    expect(bar.style.getPropertyValue('--clo')).toBe('0.6000'); // seen 0.2..1 on the -1..1 axis
    expect(bar.style.getPropertyValue('--chi')).toBe('1.0000');
    fireEvent.click(screen.getByRole('button', { name: 'Stop and save brake range' }));
    tick();
    expect(status('Brake')).toBe('calibrated');
    expect(screen.getByText('Brake calibrated')).toBeTruthy();
    expect(screen.getByTestId('norm-brake').textContent).toBe('0%'); // 0.2 is the new minimum
  });

  it('Cancel discards the capture and keeps the previous calibration', () => {
    render(<Harness svc={mk()} />);
    tick();
    mapSteering();
    fireEvent.click(screen.getByRole('button', { name: 'Calibrate steering range' }));
    pads[0]!.axes[0] = 0.9;
    tick();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel steering capture' }));
    tick();
    expect(status('Steering')).toBe('uncalibrated');
    expect(card('Steering').getByText(/Range -1\.00 to 1\.00/)).toBeTruthy();
  });

  it('GT7 source: cards show values without calibration controls; steering is not sent', () => {
    render(<Harness svc={mk()} source="gt7" />);
    expect(screen.queryByRole('button', { name: /Detect/ })).toBeNull();
    expect(card('Steering').getByText('Not sent by GT7.')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'GT7 collector' })).toBeTruthy();
    expect(screen.getByText('not connected', { exact: false }).closest('p')!.textContent).toMatch(/^GT7 collector not connected/);
  });

  it('G923: shows the public-info suggestion with its source; applies only on click', () => {
    pads = [{ ...fake(), id: 'G923 (STANDARD GAMEPAD Vendor: 046d Product: c266)' }];
    render(<Harness svc={mk()} />);
    tick();
    expect(screen.getByText(/public info, unverified locally/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Source' }).getAttribute('href')).toMatch(/^https:\/\//);
    fireEvent.change(screen.getByLabelText('Brake device'), { target: { value: `${pads[0]!.id}#0` } });
    tick();
    expect(screen.getByRole('switch', { name: 'Invert brake' }).getAttribute('aria-checked')).toBe('false'); // never auto-applied
    fireEvent.click(screen.getByRole('button', { name: /Apply suggestion/ }));
    tick();
    expect(screen.getByRole('switch', { name: 'Invert brake' }).getAttribute('aria-checked')).toBe('true');
  });

  it('Fanatec DD base offers the pedal invert suggestion (never auto-applied)', () => {
    pads = [{ ...fake(), id: '0eb7-0020-Fanatec Wheel' }];
    render(<Harness svc={mk()} />);
    tick();
    expect(screen.getByText(/verified on ClubSport DD\+ with CSL Elite Pedals V2/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Apply suggestion/ })).toBeTruthy();
  });

  it('with no device yet, Pick input prompts to turn the wheel or press a pedal', () => {
    pads = [];
    render(<Harness svc={mk()} />);
    tick();
    const prompt = screen.getByRole('status', { name: /detect/i });
    expect(prompt.textContent).toMatch(/Turn the wheel or press a pedal to detect it/);
  });

  it('feeds every poll button values and current mappings to onPads (command bindings)', () => {
    const seen: { pads: readonly DeviceInfo[]; mapped: number }[] = [];
    render(<Harness svc={mk()} onPads={(p, m) => seen.push({ pads: p, mapped: Object.keys(m).length })} />);
    tick(100);
    expect(seen.length).toBeGreaterThan(3);
    expect(seen.at(-1)!.pads).toEqual([expect.objectContaining({ key: `${fake().id}#0`, buttons: [0, 0.5] })]);
    expect(seen.at(-1)!.mapped).toBe(0);
  });

  it('Enable sound unlocks the SAME session engine Train uses; Test tone plays on it; step 3 waits for "Yes, I heard it"', async () => {
    const svc = mk();
    const unlock = vi.spyOn(svc.sonify, 'unlock');
    const tone = vi.spyOn(svc.sonify, 'testTone');
    render(<Harness svc={svc} />);
    // one Test tone: the audition checks under More options say "Play preview tone"
    expect(screen.getAllByRole('button', { name: 'Test tone' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Enable sound' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Turn preview audio on' })).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Play preview tone' })).toBeTruthy();
    const snd = within(screen.getByRole('region', { name: 'Check sound' }));
    expect(snd.getAllByRole('button').map((b) => b.textContent).slice(0, 2)).toEqual(['Enable sound', 'Test tone']); // Enable sound first while locked
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Enable sound' })); });
    expect(unlock).toHaveBeenCalledTimes(1);
    expect(svc.sonify.state).toBe('running');
    expect(screen.queryByRole('button', { name: 'Enable sound' })).toBeNull();
    expect(snd.getByText('Sound on')).toBeTruthy(); // the badge sits with the controls, inside the section
    // Every enable has a disable: Disable sound mutes the session engine; Enable sound turns it back on (no new context).
    await act(async () => { fireEvent.click(snd.getByRole('button', { name: 'Disable sound' })); });
    expect([svc.sonify.muted, svc.announcer.muted, svc.sonify.state]).toEqual([true, true, 'running']);
    expect(snd.getByText('Sound off')).toBeTruthy();
    await act(async () => { fireEvent.click(snd.getByRole('button', { name: 'Enable sound' })); });
    expect([svc.sonify.muted, svc.announcer.muted]).toEqual([false, false]);
    expect(unlock).toHaveBeenCalledTimes(1); // still running: unmuting needs no new unlock
    expect(snd.getByText('Sound on')).toBeTruthy();
    // Disable sound silences everything the app produces: the Pitch and Sonification previews are suspended
    // and marked off (no "suspended" warning); Enable sound leaves them off.
    const previews = [lastSound!.tone, lastSound!.sonifyCheck];
    const sus = previews.map((e) => vi.spyOn(e, 'suspend').mockResolvedValue());
    const res = previews.map((e) => vi.spyOn(e, 'unlock').mockResolvedValue());
    await act(async () => { fireEvent.click(snd.getByRole('button', { name: 'Disable sound' })); });
    expect(sus.map((m) => m.mock.calls.length)).toEqual([1, 1]);
    expect([lastSound!.tonePreview.off[0], lastSound!.sonifyPreview.off[0]]).toEqual([true, true]);
    await act(async () => { fireEvent.click(snd.getByRole('button', { name: 'Enable sound' })); });
    expect(res.map((m) => m.mock.calls.length)).toEqual([0, 0]);
    const step3 = () => within(screen.getByRole('navigation', { name: 'Setup steps' })).getByRole('link', { name: /Check sound/ });
    expect(step3().classList.contains('is-done')).toBe(false); // running audio alone is not a sound check
    fireEvent.click(snd.getByRole('button', { name: 'Test tone' }));
    expect(tone).toHaveBeenCalledTimes(1);
    expect(tone.mock.results[0]!.value).toBe(true);
    expect(snd.getByRole('button', { name: 'Playing...' })).toBeTruthy();
    expect(snd.queryByText('Did you hear the tone?')).toBeNull();
    tick(TEST_TONE_MS);
    const q = snd.getByRole('group', { name: 'Did you hear the tone?' });
    expect(q.closest('[aria-live="polite"]')).toBeTruthy();
    expect(document.activeElement).toBe(within(q).getByRole('button', { name: 'Yes, I heard it' }));
    expect(snd.getByRole('button', { name: 'Test tone' })).toBeTruthy();
    expect(step3().classList.contains('is-done')).toBe(false);
    fireEvent.click(within(q).getByRole('button', { name: 'Yes, I heard it' }));
    expect(step3().classList.contains('is-done')).toBe(true);
    expect(step3().getAttribute('aria-label')).toBe('Check sound, done');
    expect(snd.queryByRole('group', { name: 'Did you hear the tone?' })).toBeNull();
    expect(document.activeElement!.textContent).toMatch(/^Sound checked/); // steps 1 and 2 are not done yet
    expect(screen.queryByText("You're set up.")).toBeNull();
  });

  it('Settings > Sound: tone style and per-channel beep sounds with Preview; saved, summarised, used by the preview check', async () => {
    const svc = mk();
    const preview = vi.spyOn(svc.sonify, 'previewBeeps');
    render(<Harness svc={svc} />);
    openSettings();
    expect(screen.getByText(/Pulse: brake classic, steering wood, throttle engine\./)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Check sound' }));
    const sheet = within(screen.getByRole('dialog', { name: 'Sound' }));
    const style = sheet.getByRole('group', { name: 'Tone style' });
    expect((within(style).getByRole('radio', { name: 'Pulse' }) as HTMLInputElement).checked).toBe(true);
    const steer = sheet.getByLabelText('Steering beep sound') as HTMLSelectElement;
    expect(steer.value).toBe('wood');
    expect([...steer.options].map((o) => o.value)).toEqual(['gate', 'wood', 'pop', 'blip', 'glass', 'click', 'sensor']);
    fireEvent.change(steer, { target: { value: 'glass' } });
    expect(svc.sonify.tones.sounds.steering).toBe('glass');
    expect(lastSound!.sonifyCheck.tones.sounds.steering).toBe('glass'); // the preview check plays what the session will
    await act(async () => { fireEvent.click(sheet.getByRole('button', { name: 'Preview steering' })); });
    expect(svc.sonify.state).toBe('running'); // the click is the gesture that enables sound
    expect(preview).toHaveBeenCalledWith('steering', 'glass');
    const bed = sheet.getByRole('switch', { name: 'Position tone under beeps' });
    expect(bed.getAttribute('aria-checked')).toBe('false'); // off by default (owner)
    fireEvent.click(bed);
    expect(svc.sonify.tones.bed).toBe(true);
    fireEvent.click(bed);
    expect(svc.sonify.tones.bed).toBe(false);
    const green = sheet.getByRole('switch', { name: 'Success tone' });
    expect(green.getAttribute('aria-checked')).toBe('true'); // on by default (owner)
    fireEvent.click(green);
    expect(svc.sonify.tones.success).toBe(false);
    fireEvent.click(green);
    expect(svc.sonify.tones.success ?? true).toBe(true);
    fireEvent.click(within(style).getByRole('radio', { name: 'Classic continuous' }));
    expect(svc.sonify.tones.style).toBe('continuous');
    expect(lastSound!.sonifyCheck.tones.style).toBe('continuous');
    expect(sheet.queryByLabelText('Steering beep sound')).toBeNull(); // beeps only matter in Pulse
    expect(sheet.queryByRole('switch', { name: 'Position tone under beeps' })).toBeNull();
    expect(sheet.queryByRole('switch', { name: 'Success tone' })).toBeNull(); // Pulse only
    tick(400);
    expect(JSON.parse(localStorage.getItem('tbt.setup.v1') ?? 'null')?.tones).toEqual({ style: 'continuous', sounds: { brake: 'gate', steering: 'glass', throttle: 'pop' }, bed: false });
  });

  it('Test tone while locked enables sound and plays in one click', async () => {
    const svc = mk();
    const tone = vi.spyOn(svc.sonify, 'testTone');
    render(<Harness svc={svc} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Test tone' })); });
    expect(svc.sonify.state).toBe('running');
    expect(tone).toHaveReturnedWith(true);
    tick(TEST_TONE_MS);
    expect(screen.getByRole('group', { name: 'Did you hear the tone?' })).toBeTruthy();
  });

  it('No shows short help and Play again, which replays the tone and asks again', async () => {
    const svc = mk();
    const tone = vi.spyOn(svc.sonify, 'testTone');
    render(<Harness svc={svc} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Enable sound' })); });
    fireEvent.click(screen.getByRole('button', { name: 'Test tone' }));
    tick(TEST_TONE_MS);
    fireEvent.click(screen.getByRole('button', { name: 'No' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Play again' })); // focus never falls to the page
    const help = screen.getByRole('list', { name: 'If you heard nothing' });
    const items = within(help).getAllByRole('listitem').map((li) => li.textContent);
    expect(items).toHaveLength(3);
    expect(items[0]).toMatch(/mute/i);
    expect(items[1]).toMatch(/output device/i);
    expect(items[2]).toMatch(/Volume/);
    const step3 = within(screen.getByRole('navigation', { name: 'Setup steps' })).getByRole('link', { name: /Check sound/ });
    expect(step3.classList.contains('is-done')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Play again' }));
    expect(tone).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('list', { name: 'If you heard nothing' })).toBeNull();
    tick(TEST_TONE_MS);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Yes, I heard it' }));
  });

  it('only the latest answer counts: Yes, then Play again and No, unticks step 3 and hides the completion', async () => {
    render(<Harness svc={mk()} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Enable sound' })); });
    const step3 = () => within(screen.getByRole('navigation', { name: 'Setup steps' })).getByRole('link', { name: /Check sound/ });
    fireEvent.click(screen.getByRole('button', { name: 'Test tone' }));
    tick(TEST_TONE_MS);
    fireEvent.click(screen.getByRole('button', { name: 'Yes, I heard it' }));
    expect(step3().classList.contains('is-done')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Test tone' }));
    expect(step3().classList.contains('is-done')).toBe(false); // asking again: the old answer no longer counts
    tick(TEST_TONE_MS);
    fireEvent.click(screen.getByRole('button', { name: 'No' }));
    expect(step3().classList.contains('is-done')).toBe(false);
    expect(screen.queryByText(/^Sound checked/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Play again' }));
    tick(TEST_TONE_MS);
    fireEvent.click(screen.getByRole('button', { name: 'Yes, I heard it' }));
    expect(step3().classList.contains('is-done')).toBe(true);
  });

  it('a calibrated channel whose device disconnects reads "device not connected", unticks step 2, and comes back with the device', () => {
    render(<Harness svc={mk()} />);
    tick();
    mapSteering();
    fireEvent.click(screen.getByRole('button', { name: 'Calibrate steering range' }));
    tick();
    pads[0]!.axes[0] = 0.9;
    tick();
    fireEvent.click(screen.getByRole('button', { name: 'Stop and save steering range' }));
    tick();
    const step2 = () => within(screen.getByRole('navigation', { name: 'Setup steps' })).getByRole('link', { name: /Calibrate/ });
    expect(step2().classList.contains('is-done')).toBe(true);
    const keep = pads;
    pads = [];
    tick();
    expect(status('Steering')).toBe('device not connected');
    expect(step2().classList.contains('is-done')).toBe(false);
    tick(400);
    expect(JSON.parse(localStorage.getItem('tbt.setup.v1')!).mappings.steering.calibrated).toBe(true); // kept for when it returns
    pads = keep;
    tick();
    expect(status('Steering')).toBe('calibrated');
    expect(step2().classList.contains('is-done')).toBe(true);
  });

  it('Forget cancels a running Detect: the late detection does not recreate or save a mapping', () => {
    render(<Harness svc={mk()} />);
    tick();
    fireEvent.click(screen.getByRole('button', { name: 'Detect brake' }));
    openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Forget saved setup' }));
    fireEvent.click(within(screen.getByRole('group', { name: 'Forget saved setup' })).getByRole('button', { name: 'Forget' }));
    pads[0]!.axes[1] = 1; // the control moves after Forget
    tick();
    tick(400);
    expect(status('Brake')).toBe('unmapped');
    expect(card('Brake').queryByText('Move the brake now...')).toBeNull();
    expect(localStorage.getItem('tbt.setup.v1')).toBeNull();
  });

  it('Forget that cannot clear storage says so and keeps the setup', () => {
    const svc = mk();
    const forget = vi.spyOn(svc.setup, 'forget').mockReturnValue(false);
    render(<Harness svc={svc} />);
    tick();
    mapSteering();
    openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Forget saved setup' }));
    fireEvent.click(within(screen.getByRole('group', { name: 'Forget saved setup' })).getByRole('button', { name: 'Forget' }));
    expect(forget).toHaveBeenCalled();
    expect(screen.getByText("Couldn't clear saved setup")).toBeTruthy();
    expect(screen.queryByText('Saved setup forgotten')).toBeNull();
    expect(status('Steering')).toBe('uncalibrated'); // in-memory setup untouched
  });

  it('Next CTAs appear once a step is done and move focus to the next step; all done shows the completion panel and Go to Train', async () => {
    history.pushState(null, '', '/device');
    render(<Harness svc={mk()} />);
    tick();
    const s1 = within(document.getElementById('dv-s1')!);
    const s2 = within(document.getElementById('dv-s2')!);
    expect(s1.queryByRole('link', { name: 'Next: Calibrate' })).toBeNull();
    mapSteering(); // live value: step 1 done
    fireEvent.click(s1.getByRole('link', { name: 'Next: Calibrate' }));
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Calibrate' }));
    expect(s2.queryByRole('link', { name: 'Next: Check sound' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Calibrate steering range' }));
    tick();
    pads[0]!.axes[0] = 0.9;
    tick();
    fireEvent.click(screen.getByRole('button', { name: 'Stop and save steering range' }));
    tick();
    expect(status('Steering')).toBe('calibrated');
    tick(); // every mapped channel calibrated: step 2 done
    fireEvent.click(s2.getByRole('link', { name: 'Next: Check sound' }));
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Check sound' }));
    expect(screen.queryByText("You're set up.")).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Enable sound' })); });
    fireEvent.click(screen.getByRole('button', { name: 'Test tone' }));
    tick(TEST_TONE_MS);
    fireEvent.click(screen.getByRole('button', { name: 'Yes, I heard it' }));
    const done = screen.getByRole('region', { name: "You're set up." });
    expect(document.activeElement).toBe(within(done).getByRole('heading', { name: "You're set up." }));
    expect(done.textContent).toMatch(/Setup is saved in this browser\./);
    const go = within(done).getByRole('link', { name: 'Go to Train' });
    expect(go.getAttribute('href')).toBe('/train');
    fireEvent.click(go);
    expect(location.pathname).toBe('/train'); // client-side: no page load
    history.pushState(null, '', '/');
  });

  it('saved setup: a mapping waits until its device is connected; only then is the channel calibrated and step 2 done', () => {
    const brake = { deviceId: `${fake().id}#0`, kind: 'axis', index: 1, invert: false, min: -1, max: 0.5, center: 0, deadzone: 0, calibrated: true };
    localStorage.setItem('tbt.setup.v1', JSON.stringify({ ...DEFAULT_SETUP, mappings: { brake } }));
    pads = [];
    render(<Harness svc={mk()} />);
    tick();
    expect(status('Brake')).toBe('unmapped'); // never calibrated without its device
    expect(screen.getByText(`Saved setup for ${fake().id} not connected.`)).toBeTruthy();
    const step2 = () => within(screen.getByRole('navigation', { name: 'Setup steps' })).getByRole('link', { name: /Calibrate/ });
    expect(step2().classList.contains('is-done')).toBe(false);
    tick(1000);
    expect(JSON.parse(localStorage.getItem('tbt.setup.v1')!).mappings.brake).toEqual(brake); // still saved while pending
    pads = [fake()];
    tick();
    tick();
    expect(status('Brake')).toBe('calibrated');
    expect(screen.queryByText(/Saved setup for/)).toBeNull();
    expect(screen.getByTestId('norm-brake').textContent).toBe('0%'); // axis 1 at -1 = the saved minimum
    expect(step2().classList.contains('is-done')).toBe(true);
  });

  it('mapping and volume changes are saved; Forget saved setup (confirmed) clears storage and resets setup', () => {
    const svc = mk();
    render(<Harness svc={svc} />);
    tick();
    mapSteering();
    fireEvent.change(screen.getByLabelText('Volume'), { target: { value: '0.25' } });
    svc.bindings.bindKey('KeyK', 'start');
    tick(400);
    const saved = JSON.parse(localStorage.getItem('tbt.setup.v1')!);
    expect(saved.mappings.steering.deviceId).toBe(`${fake().id}#0`);
    expect(saved.volume).toBe(0.25);
    openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Forget saved setup' }));
    const ask = screen.getByRole('group', { name: 'Forget saved setup' });
    expect(document.activeElement).toBe(within(ask).getByRole('button', { name: 'Cancel' })); // opens on the safe choice
    tick(300); // live refreshes do not move focus
    expect(document.activeElement).toBe(within(ask).getByRole('button', { name: 'Cancel' }));
    fireEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Forget saved setup' }));
    expect(localStorage.getItem('tbt.setup.v1')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Forget saved setup' }));
    fireEvent.click(within(screen.getByRole('group', { name: 'Forget saved setup' })).getByRole('button', { name: 'Forget' }));
    tick(400);
    expect(localStorage.getItem('tbt.setup.v1')).toBeNull();
    expect(status('Steering')).toBe('unmapped');
    expect(svc.sonify.volume).toBe(0.15);
    expect((screen.getByLabelText('Volume') as HTMLInputElement).value).toBe('0.15');
    expect(screen.getByText('G start, Space pause/resume, Enter complete, S skip, R retry, Esc stop.')).toBeTruthy();
    expect(screen.getByText('Saved setup forgotten')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Forget saved setup' }));
  });

  it('without storage the completion line stays honest (tab only) and there is nothing to forget', async () => {
    render(<Harness svc={mk(null)} />);
    tick();
    mapSteering();
    fireEvent.click(screen.getByRole('button', { name: 'Calibrate steering range' }));
    tick();
    pads[0]!.axes[0] = 0.9;
    tick();
    fireEvent.click(screen.getByRole('button', { name: 'Stop and save steering range' }));
    tick();
    expect(screen.getByText('Range saved for this tab.')).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Test tone' })); });
    tick(TEST_TONE_MS);
    fireEvent.click(screen.getByRole('button', { name: 'Yes, I heard it' }));
    expect(screen.getByRole('region', { name: "You're set up." }).textContent).toMatch(/Setup is kept while this tab is open\. Reloading the page resets it\./);
    expect(screen.queryByRole('button', { name: 'Forget saved setup' })).toBeNull();
  });

  it('More options: session latency reads "Not measured yet" with no samples', () => {
    render(<Harness svc={mk()} />);
    const more = screen.getByText('More options').closest('details')!;
    expect(within(more).getAllByText('Not measured yet')).toHaveLength(2); // session update and the pitch check
    expect(more.textContent).not.toMatch(/0\.0 \/ 0\.0/);
  });

  it('More options: "Keep Bluetooth audio awake" is on by default, with a hint, and drives the keep-alive', () => {
    const svc = mk(null);
    render(<Harness svc={svc} />);
    const more = within(screen.getByText('More options').closest('details')!);
    const sw = more.getByRole('switch', { name: 'Keep Bluetooth audio awake' });
    expect(sw.getAttribute('aria-checked')).toBe('true');
    expect(more.getByText(/inaudible signal/)).toBeTruthy();
    fireEvent.click(sw);
    expect([svc.setup.keepAwake, svc.keepAlive.enabled, sw.getAttribute('aria-checked')]).toEqual([false, false, 'false']);
  });

  it('settings rows: plain summaries from the live services, each opening its sheet', () => {
    render(<Harness svc={mk()} />);
    expect(screen.queryByRole('button', { name: 'Customize keys' })).toBeNull(); // not on the Device page any more
    expect(screen.queryByRole('button', { name: 'Forget saved setup' })).toBeNull();
    expect(screen.getByText('Keys, voice and speech are in Settings')).toBeTruthy();
    openSettings();
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeTruthy();
    expect(screen.getByText('G start, Space pause/resume, Enter complete, S skip, R retry, Esc stop.')).toBeTruthy();
    expect(screen.getByText(/^Voice$/).parentElement!.textContent).toMatch(/Voice commands off\.|Not supported/);
    expect(screen.getByText(/^Speech$/).parentElement!.textContent).toBe('Speech Built-in voice, Engineer style; instructions, session brief, countdown and summaries on.'); // no speechSynthesis here: the Built-in voice still speaks fixed lines
    for (const [btn, title] of [['Check sound', 'Sound'], ['Customize keys', 'Keys'], ['Set up voice', 'Voice commands'], ['Change speech', 'Speech'], ['Diagnostics', 'Diagnostics']]) {
      press(screen.getByRole('button', { name: btn! }));
      expect(screen.getByRole('dialog', { name: title })).toBeTruthy();
      fireEvent.keyDown(screen.getByRole('dialog', { name: title }), { key: 'Escape' });
      fireEvent.click(within(screen.getByRole('dialog', { name: title })).getByRole('button', { name: 'Close' }));
      expect(screen.queryByRole('dialog', { name: title })).toBeNull();
      expect(screen.getByRole('dialog', { name: 'Settings' })).toBeTruthy(); // only the top sheet closed
      expect(document.activeElement).toBe(screen.getByRole('button', { name: btn! })); // focus back on its row button
    }
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Settings' })).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Open Settings' }));
  });

  it('Settings has an About this build note with the honesty text', () => {
    render(<Harness svc={mk()} />);
    openSettings();
    const about = screen.getByTestId('about-build');
    expect(about.closest('details')!.querySelector('summary')!.textContent).toBe('About this build');
    expect(about.textContent).toMatch(/Tested so far on a few setups only \(see Tested with in the Guide\)/);
    expect(about.textContent).toMatch(/collector v0\.3\.0.*not yet verified with a live PS5/);
    expect(about.textContent).toMatch(/GT7 steering is\s+unavailable/);
    expect(about.textContent).toMatch(/Finished sessions are saved in this browser and never uploaded/);
    expect(about.textContent).toMatch(/saved in this browser/);
  });

  it('Settings: a History switch keeps or stops saving finished sessions in this browser (R-049)', async () => {
    vi.useRealTimers(); // fake-indexeddb schedules its work on real timers
    const svc = createServices({ audioCtx: () => fakeCtx().ctx as never, synth: null, idb: new IDBFactory() });
    render(<Harness svc={svc} />);
    openSettings();
    const sw = await screen.findByRole('switch', { name: 'Keep training history in this browser' });
    await vi.waitFor(() => expect(sw.getAttribute('aria-checked')).toBe('true')); // on by default
    fireEvent.click(sw);
    await vi.waitFor(async () => expect(await svc.history.enabled()).toBe(false));
    await vi.waitFor(() => expect(sw.getAttribute('aria-checked')).toBe('false'));
  });

  it('Diagnostics sheet: raw axes and buttons, normalized, capabilities, copyable report', () => {
    render(<Harness svc={mk()} />);
    tick();
    openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Diagnostics' }));
    const d = within(screen.getByRole('dialog', { name: 'Diagnostics' }));
    expect(d.getByTestId('raw-axis-0').textContent).toBe('0.250');
    expect(d.getByTestId('raw-button-1').textContent).toBe('0.500');
    expect(d.getByText('Gamepad API')).toBeTruthy();
    expect(d.getByText('Frame rate').nextElementSibling!.textContent).toBe('60 Hz');
    fireEvent.click(d.getByRole('button', { name: 'Copy diagnostics report' }));
    const report = JSON.parse(d.getByTestId('report').textContent!);
    expect(report).toHaveProperty('userAgent');
    expect(report).toHaveProperty('capabilities');
    expect(report).toHaveProperty('visibilityLog');
  });

  it('learning a key inside the Customize keys sheet binds it there; Esc cancels learning without closing the sheet', () => {
    const svc = mk();
    render(<Harness svc={svc} />);
    const off = svc.bindings.attach(window);
    openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Customize keys' }));
    const sheet = within(screen.getByRole('dialog', { name: 'Keys' }));
    const learn = sheet.getByRole('button', { name: 'Learn key for Start' });
    learn.focus();
    fireEvent.click(learn);
    fireEvent.keyDown(document.activeElement!, { code: 'Escape' });
    expect(sheet.getByText('Learning cancelled.')).toBeTruthy();
    expect(screen.getByRole('dialog', { name: 'Keys' })).toBeTruthy();
    const again = sheet.getByRole('button', { name: 'Learn key for Start' });
    again.focus();
    fireEvent.click(again);
    fireEvent.keyDown(document.activeElement!, { code: 'KeyH' });
    expect(sheet.getByText('Bound KeyH.')).toBeTruthy();
    expect(svc.bindings.list().keys).toContainEqual({ code: 'KeyH', action: 'start' });
    fireEvent.click(sheet.getByRole('button', { name: 'Close' }));
    expect(screen.getByText('G start, H start, Space pause/resume, Enter complete, S skip, R retry, Esc stop.')).toBeTruthy();
    off();
  });

  describe('Settings > Sound', () => {
    const step3 = () => within(screen.getByRole('navigation', { name: 'Setup steps' })).getByRole('link', { name: /Check sound/ });
    const sheet = () => within(screen.getByRole('dialog', { name: 'Sound' }));
    const closeTop = (name: string) => fireEvent.click(within(screen.getByRole('dialog', { name })).getByRole('button', { name: 'Close' }));
    const soundRow = () => screen.getByText(/^Sound$/).parentElement!.textContent;

    it('is the first row, with a live one-line summary', async () => {
      const svc = mk();
      render(<Harness svc={svc} />);
      openSettings();
      const rows = [...document.querySelectorAll('.setline strong')].map((e) => e.textContent);
      expect(rows.slice(0, 4)).toEqual(['Sound', 'Keys', 'Voice', 'Speech']);
      expect(soundRow()).toBe('Sound Sound locked. Press Check sound. Pulse: brake classic, steering wood, throttle engine.');
      press(screen.getByRole('button', { name: 'Check sound' }));
      await act(async () => { fireEvent.click(sheet().getByRole('button', { name: 'Enable sound' })); });
      closeTop('Sound');
      expect(soundRow()).toBe('Sound Sound on, not confirmed yet. Pulse: brake classic, steering wood, throttle engine.');
    });

    it('opens stacked, Esc/Close closes only it and focus returns to its button', () => {
      render(<Harness svc={mk()} />);
      openSettings();
      const btn = screen.getByRole('button', { name: 'Check sound' });
      press(btn);
      expect(screen.getByRole('dialog', { name: 'Sound' })).toBeTruthy();
      fireEvent.keyDown(screen.getByRole('dialog', { name: 'Sound' }), { key: 'Escape' });
      closeTop('Sound');
      expect(screen.queryByRole('dialog', { name: 'Sound' })).toBeNull();
      expect(screen.getByRole('dialog', { name: 'Settings' })).toBeTruthy();
      expect(document.activeElement).toBe(btn);
    });

    it('Test tone and the confirm work inside the sheet; Yes there ticks Device step 3, with no second AudioContext', async () => {
      let contexts = 0;
      const svc = createServices({ audioCtx: () => { contexts++; return fakeCtx().ctx as never; }, synth: null });
      const tone = vi.spyOn(svc.sonify, 'testTone');
      render(<Harness svc={svc} />);
      openSettings();
      press(screen.getByRole('button', { name: 'Check sound' }));
      await act(async () => { fireEvent.click(sheet().getByRole('button', { name: 'Test tone' })); });
      expect(tone).toHaveBeenCalledTimes(1);
      tick(TEST_TONE_MS);
      fireEvent.click(sheet().getByRole('button', { name: 'No' }));
      expect(sheet().getByText('If you heard nothing')).toBeTruthy();
      await act(async () => { fireEvent.click(sheet().getByRole('button', { name: 'Play again' })); });
      expect(tone).toHaveBeenCalledTimes(2);
      tick(TEST_TONE_MS);
      expect(step3().classList.contains('is-done')).toBe(false);
      fireEvent.click(sheet().getByRole('button', { name: 'Yes, I heard it' }));
      expect(document.activeElement!.textContent).toBe('Sound checked.');
      expect(step3().classList.contains('is-done')).toBe(true); // Device step 3, same state
      expect(contexts).toBe(1); // svc.sonify only; the preview engines stay locked
      closeTop('Sound');
      expect(soundRow()).toMatch(/^Sound Sound on, volume \d+%\. Tone confirmed\. Pulse: .*$/);
    });

    it('shows volume as a percent of the cap everywhere (slider and summary)', async () => {
      const svc = mk();
      svc.sonify.setVolume(0.15);
      render(<Harness svc={svc} />);
      const snd = within(screen.getByRole('region', { name: 'Check sound' }));
      expect(snd.getByRole('slider', { name: 'Volume' }).closest('.field')!.textContent).toMatch(/50%/);
      expect(document.body.textContent).not.toMatch(/\b0\.15\b/);
      await act(async () => { fireEvent.click(snd.getByRole('button', { name: 'Enable sound' })); });
      await act(async () => { fireEvent.click(snd.getByRole('button', { name: 'Test tone' })); });
      tick(TEST_TONE_MS);
      fireEvent.click(screen.getByRole('button', { name: 'Yes, I heard it' }));
      openSettings();
      expect(soundRow()).toBe('Sound Sound on, volume 50%. Tone confirmed. Pulse: brake classic, steering wood, throttle engine.');
    });

    it('runs ONE update loop per preview, and the sheet shares the Device previews\' controls', () => {
      const loops = () => spy.mock.calls.filter((c) => c[1] === 16).length;
      const spy = vi.spyOn(globalThis, 'setInterval');
      render(<Harness svc={mk()} />);
      const base = loops(); // Pitch check + Sonification check (+ the page's own 16 ms timers)
      expect(base).toBeGreaterThanOrEqual(2);
      openSettings();
      press(screen.getByRole('button', { name: 'Check sound' }));
      expect(screen.getAllByRole('region', { name: 'Sonification check' })).toHaveLength(2); // both surfaces render them
      expect(loops()).toBe(base); // ...but opening the sheet started no second loop
      const mode = (root: HTMLElement) => within(root).getByLabelText('Mode') as HTMLSelectElement;
      const [onDevice, inSheet] = screen.getAllByRole('region', { name: 'Sonification check' }) as [HTMLElement, HTMLElement];
      fireEvent.change(mode(inSheet), { target: { value: 'guided-dual' } });
      expect(mode(onDevice).value).toBe('guided-dual'); // one state, two views
      const axis = (root: HTMLElement) => within(root).getByLabelText('Axis') as HTMLSelectElement;
      const [toneDevice, toneSheet] = screen.getAllByRole('region', { name: 'Audio check' }) as [HTMLElement, HTMLElement];
      fireEvent.change(axis(toneDevice), { target: { value: 'throttle' } });
      expect(axis(toneSheet).value).toBe('throttle');
      const mute = (root: HTMLElement) => within(root).getByRole('switch', { name: 'Preview mute' });
      fireEvent.click(mute(toneSheet));
      expect(mute(toneDevice).getAttribute('aria-checked')).toBe('true');
      spy.mockRestore();
    });

    it('Yes on Device shows in Settings, and volume changed in one place shows in the other', async () => {
      const svc = mk();
      render(<Harness svc={svc} />);
      await act(async () => { fireEvent.click(within(screen.getByRole('region', { name: 'Check sound' })).getByRole('button', { name: 'Test tone' })); });
      tick(TEST_TONE_MS);
      fireEvent.click(screen.getByRole('button', { name: 'Yes, I heard it' }));
      openSettings();
      expect(soundRow()).toMatch(/Tone confirmed\. Pulse:/);
      press(screen.getByRole('button', { name: 'Check sound' }));
      fireEvent.change(sheet().getByRole('slider', { name: 'Volume' }), { target: { value: '0.12' } });
      expect(svc.sonify.volume).toBeCloseTo(0.12);
      closeTop('Sound');
      closeTop('Settings');
      expect((within(screen.getByRole('region', { name: 'Check sound' })).getByRole('slider', { name: 'Volume' }) as HTMLInputElement).value).toBe('0.12');
    });
  });
});
