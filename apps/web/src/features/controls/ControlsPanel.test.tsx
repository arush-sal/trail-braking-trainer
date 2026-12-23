import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { KeysPanel, SpeechPanel, VoicePanel } from './ControlsPanel';
import type { Bindings } from '../../controls/bindings';
import type { Voice } from '../../controls/voice';
import type { Announcer } from '../../audio/speech/announcer';
import { createBindings } from '../../controls/bindings';
import { createAnnouncer } from '../../audio/speech/announcer';

afterEach(cleanup);

/** The three Device sheets' content, side by side (each opens in its own sheet in the app). */
const ControlsPanel = ({ bindings, voice, announcer }: { bindings: Bindings; voice: Voice; announcer: Announcer }) => (
  <><KeysPanel bindings={bindings} /><VoicePanel voice={voice} /><SpeechPanel announcer={announcer} /></>
);

const mkBindings = () => createBindings({ dispatch: () => ({ ok: true }), allowed: () => true, isTrainingInput: () => false });
const mkVoice = (over: Record<string, unknown> = {}) => ({
  status: 'idle', supported: true, locality: 'browser-default', suppressed: false,
  onDevice: 'unknown', refreshOnDevice: vi.fn(async () => 'unknown'), installOnDevice: vi.fn(async () => true),
  subscribe: () => () => {}, enable: vi.fn(async () => ({ ok: true })), disable: vi.fn(), ...over,
});
const mkAnnouncer = () => createAnnouncer({ synth: null });

describe('ControlsPanel', () => {
  it('shows the privacy notice before voice can be enabled; enable needs acknowledgement', async () => {
    const voice = mkVoice();
    render(<ControlsPanel bindings={mkBindings()} voice={voice as never} announcer={mkAnnouncer()} />);
    expect(screen.getByText(/may be sent to a remote service/i)).toBeTruthy();
    const enable = screen.getByRole('button', { name: /enable voice/i }) as HTMLButtonElement;
    expect(enable.disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: /i have read/i }));
    expect(enable.disabled).toBe(false);
    fireEvent.click(enable);
    await waitFor(() => expect(voice.enable).toHaveBeenCalledWith({ privacyAcknowledged: true }));
  });
  it('does not re-render (re-rank voices) when the parent re-renders with the same props', () => {
    const props = { bindings: mkBindings(), voice: mkVoice() as never, announcer: mkAnnouncer() };
    const ranked = vi.spyOn(props.announcer, 'rankedVoices');
    const { rerender } = render(<ControlsPanel {...props} />);
    rerender(<ControlsPanel {...props} />);
    rerender(<ControlsPanel {...props} />);
    expect(ranked).toHaveBeenCalledTimes(1);
  });
  it('shows unsupported voice and missing speech output', () => {
    render(<ControlsPanel bindings={mkBindings()} voice={mkVoice({ status: 'unsupported', supported: false }) as never} announcer={mkAnnouncer()} />);
    expect(screen.getByText(/not supported in this browser/i)).toBeTruthy();
    expect(screen.getByText(/speech output is not available/i)).toBeTruthy();
  });
  it('shows mic status text for denied', () => {
    render(<ControlsPanel bindings={mkBindings()} voice={mkVoice({ status: 'denied' }) as never} announcer={mkAnnouncer()} />);
    expect(screen.getByRole('status', { name: /microphone status/i }).textContent).toMatch(/denied/i);
  });
  it('lists default keys and learns a new one; conflict is shown', () => {
    const b = mkBindings();
    render(<ControlsPanel bindings={b} voice={mkVoice() as never} announcer={mkAnnouncer()} />);
    expect(screen.getByText('Enter')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Learn key for Pause' }));
    expect(screen.getByText(/press a key to bind for Pause/i)).toBeTruthy();
    act(() => { b.handleKey({ code: 'Enter', repeat: false, ctrlKey: false, altKey: false, metaKey: false, preventDefault() {} }); });
    expect(screen.getByText(/already bound to Complete round/i)).toBeTruthy();
  });
  it('gamepad learn button enters learn mode; clear removes a key', () => {
    const b = mkBindings();
    render(<ControlsPanel bindings={b} voice={mkVoice() as never} announcer={mkAnnouncer()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Learn button for Skip round' }));
    expect(b.state().learning).toEqual({ action: 'skip', kind: 'gamepad' });
    expect(screen.getByText(/press a gamepad button/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear key S' }));
    expect(b.list().keys.some((k) => k.code === 'KeyS')).toBe(false);
  });
  it('speech toggles and test button drive the announcer', () => {
    const a = createAnnouncer({ synth: { speaking: false, speak() {}, cancel() {}, getVoices: () => [] }, createUtterance: (text) => ({ text, rate: 1, voice: null, onstart: null, onend: null, onerror: null }) });
    const setEnabled = vi.spyOn(a, 'setEnabled');
    const test = vi.spyOn(a, 'test');
    render(<ControlsPanel bindings={mkBindings()} voice={mkVoice() as never} announcer={a} />);
    fireEvent.click(screen.getByRole('switch', { name: 'Round summaries' }));
    expect(setEnabled).toHaveBeenCalledWith('roundSummary', false);
    fireEvent.click(screen.getByRole('button', { name: /test voice/i }));
    expect(test).toHaveBeenCalled();
  });
  it('Voice: Built-in (default) / System voice / Screen reader drives the announcer; Screen reader hides the audio-only controls', () => {
    const a = createAnnouncer({ synth: { speaking: false, speak() {}, cancel() {}, getVoices: () => [{ name: 'A', lang: 'en-GB', localService: true }] }, createUtterance: (text) => ({ text, rate: 1, voice: null, onstart: null, onend: null, onerror: null }) });
    render(<SpeechPanel announcer={a} />);
    const group = screen.getByRole('group', { name: 'Voice' });
    const radio = (n: RegExp) => within(group).getByRole('radio', { name: n }) as HTMLInputElement;
    expect(radio(/built-in/i).checked).toBe(true);
    expect(screen.getByRole('combobox', { name: /voice/i })).toBeTruthy(); // fallback voice for lines without a clip
    fireEvent.click(radio(/system voice/i));
    expect(a.voiceMode).toBe('system');
    expect(screen.getByRole('checkbox', { name: /allow network voices/i })).toBeTruthy();
    fireEvent.click(radio(/screen reader/i));
    expect(a.voiceMode).toBe('screenreader');
    expect(screen.queryByRole('combobox', { name: /voice/i })).toBeNull();
    expect(screen.queryByRole('slider', { name: /speech rate/i })).toBeNull();
    expect(screen.getByRole('group', { name: 'Voice style' })).toBeTruthy(); // the style applies in every mode
  });
  it('voice style (Engineer default / Plain) and radio blip toggle drive the announcer', () => {
    const a = createAnnouncer({ synth: { speaking: false, speak() {}, cancel() {}, getVoices: () => [] }, createUtterance: (text) => ({ text, rate: 1, voice: null, onstart: null, onend: null, onerror: null }) });
    render(<ControlsPanel bindings={mkBindings()} voice={mkVoice() as never} announcer={a} />);
    const group = screen.getByRole('group', { name: 'Voice style' });
    const eng = within(group).getByRole('radio', { name: /engineer/i }) as HTMLInputElement;
    const plain = within(group).getByRole('radio', { name: /plain/i }) as HTMLInputElement;
    expect(eng.checked).toBe(true);
    fireEvent.click(plain);
    expect(a.style).toBe('plain');
    expect(plain.checked).toBe(true);
    expect(localStorage.length).toBe(0); // the panel never writes storage itself; services saves the setup (ADR 0014)
    const blip = screen.getByRole('switch', { name: /radio blip/i });
    expect(blip.getAttribute('aria-checked')).toBe('false'); // Plain defaults the blip off
    fireEvent.click(eng);
    expect(blip.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(blip);
    expect(a.radioBlip).toBe(false);
    expect(blip.getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText(/off by default in plain/i)).toBeTruthy();
  });
  it('notice follows the active recognizer locality, not mere pack availability', () => {
    const { unmount } = render(<ControlsPanel bindings={mkBindings()} voice={mkVoice({ onDevice: 'available' }) as never} announcer={mkAnnouncer()} />);
    expect(screen.getByText(/may be processed remotely/i)).toBeTruthy();
    expect(screen.queryByText(/on-device recognition is requested/i)).toBeNull();
    unmount();
    render(<ControlsPanel bindings={mkBindings()} voice={mkVoice({ onDevice: 'available', locality: 'on-device-requested' }) as never} announcer={mkAnnouncer()} />);
    expect(screen.queryByText(/may be processed remotely/i)).toBeNull();
    expect(screen.getByText(/on-device recognition is requested/i)).toBeTruthy();
  });
  it('offers on-device install when downloadable, from a click', async () => {
    const voice = mkVoice({ onDevice: 'downloadable' });
    render(<ControlsPanel bindings={mkBindings()} voice={voice as never} announcer={mkAnnouncer()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Install on-device speech' }));
    await waitFor(() => expect(voice.installOnDevice).toHaveBeenCalled());
  });
  it('mount never probes on-device availability; only the Check button does', async () => {
    const voice = mkVoice();
    render(<ControlsPanel bindings={mkBindings()} voice={voice as never} announcer={mkAnnouncer()} />);
    expect(voice.refreshOnDevice).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Check on-device speech' }));
    await waitFor(() => expect(voice.refreshOnDevice).toHaveBeenCalledTimes(1));
  });
  it('the voice picker shows the announcer chosen voice after the sheet reopens, and Automatic clears it', () => {
    const synth = {
      speaking: false, speak() {}, cancel() {},
      getVoices: () => [{ name: 'Plain', lang: 'en-US', localService: true }, { name: 'Other', lang: 'en-US', localService: true }],
    };
    const a = createAnnouncer({ synth, lang: 'en-US', createUtterance: (text) => ({ text, rate: 1, voice: null, onstart: null, onend: null, onerror: null }) });
    const { unmount } = render(<SpeechPanel announcer={a} />);
    fireEvent.change(screen.getByRole('combobox', { name: /voice/i }), { target: { value: 'Other' } });
    expect(a.selectedVoice).toBe('Other');
    unmount(); // the Speech sheet closes (its content unmounts)
    render(<SpeechPanel announcer={a} />);
    const select = screen.getByRole('combobox', { name: /voice/i }) as HTMLSelectElement;
    expect(select.value).toBe('Other');
    fireEvent.change(select, { target: { value: '' } });
    expect(a.selectedVoice).toBeNull();
    expect(select.value).toBe('');
  });
  it('an open sheet follows a speech switch changed from the phone', () => {
    const a = mkAnnouncer();
    render(<SpeechPanel announcer={a} />);
    const countdown = () => screen.getByRole('switch', { name: /countdown/i }).getAttribute('aria-checked');
    expect(countdown()).toBe('true');
    act(() => a.setEnabled('countdown', false));
    expect(countdown()).toBe('false');
  });
  it('voice picker lists ranked voices with local/network labels, in memory only', () => {
    const synth = {
      speaking: false, speak() {}, cancel() {},
      getVoices: () => [{ name: 'Plain', lang: 'en-US', localService: true }, { name: 'Google US English', lang: 'en-US', localService: false }],
    };
    const a = createAnnouncer({ synth, lang: 'en-US', createUtterance: (text) => ({ text, rate: 1, voice: null, onstart: null, onend: null, onerror: null }) });
    const setVoice = vi.spyOn(a, 'setVoice');
    render(<ControlsPanel bindings={mkBindings()} voice={mkVoice() as never} announcer={a} />);
    const opts = screen.getAllByRole('option').map((o) => o.textContent);
    expect(opts[0]).toMatch(/Automatic.*Plain/);
    expect(opts[1]).toMatch(/Google US English.*network/);
    expect((screen.getAllByRole('option')[1] as HTMLOptionElement).disabled).toBe(true);
    expect(opts[2]).toMatch(/Plain.*local/);
    fireEvent.change(screen.getByRole('combobox', { name: /voice/i }), { target: { value: 'Plain' } });
    expect(setVoice).toHaveBeenCalledWith('Plain');
    expect(localStorage.length).toBe(0);
  });
  it('network voices need explicit in-memory consent; notice when no local voice', () => {
    const synth = { speaking: false, speak() {}, cancel() {}, getVoices: () => [{ name: 'Net', lang: 'en-US', localService: false }] };
    const a = createAnnouncer({ synth, lang: 'en-US', createUtterance: (text) => ({ text, rate: 1, voice: null, onstart: null, onend: null, onerror: null }) });
    render(<ControlsPanel bindings={mkBindings()} voice={mkVoice() as never} announcer={a} />);
    expect(screen.getByText(/no local voice/i)).toBeTruthy();
    const box = screen.getByRole('checkbox', { name: /allow network voices.*may be sent to the browser vendor's speech service/i }) as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect((screen.getByRole('option', { name: /^Net \(/ }) as HTMLOptionElement).disabled).toBe(true);
    fireEvent.click(box);
    expect(a.allowNetwork).toBe(true);
    expect((screen.getByRole('option', { name: /^Net \(/ }) as HTMLOptionElement).disabled).toBe(false);
    expect(screen.queryByText(/no local voice/i)).toBeNull();
    expect(localStorage.length).toBe(0);
  });
  it('keeps the voice picker bounded with thousands of voices; show-all is also capped', () => {
    const many = Array.from({ length: 13000 }, (_, i) => ({ name: `V${i}`, lang: i < 300 ? 'en-US' : `x${i % 50}-XX`, localService: true }));
    const synth = { speaking: false, speak() {}, cancel() {}, getVoices: () => many };
    const a = createAnnouncer({ synth, lang: 'en-US', createUtterance: (text) => ({ text, rate: 1, voice: null, onstart: null, onend: null, onerror: null }) });
    render(<ControlsPanel bindings={mkBindings()} voice={mkVoice() as never} announcer={a} />);
    const count = () => screen.getAllByRole('option').length;
    expect(count()).toBeLessThanOrEqual(1 + 50 + 1);
    expect(screen.getByText(/12950 voices hidden/)).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox', { name: /show all languages/i }));
    expect(count()).toBeLessThanOrEqual(1 + 200 + 1);
    expect(screen.getByText(/12800 voices hidden/)).toBeTruthy();
  });
  it('always includes the selected voice even when outside the page language', () => {
    const voices = [{ name: 'Plain', lang: 'en-US', localService: true }, { name: 'Deutsch', lang: 'de-DE', localService: true }];
    const synth = { speaking: false, speak() {}, cancel() {}, getVoices: () => voices };
    const a = createAnnouncer({ synth, lang: 'en-US', createUtterance: (text) => ({ text, rate: 1, voice: null, onstart: null, onend: null, onerror: null }) });
    render(<ControlsPanel bindings={mkBindings()} voice={mkVoice() as never} announcer={a} />);
    expect(screen.queryByRole('option', { name: /Deutsch/ })).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: /show all languages/i }));
    fireEvent.change(screen.getByRole('combobox', { name: /voice/i }), { target: { value: 'Deutsch' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /show all languages/i }));
    expect(screen.getByRole('option', { name: /Deutsch/ })).toBeTruthy();
  });
});
