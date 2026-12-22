// Settings (opened from the header gear, available on every view): the Sound, Keys, Voice and Speech
// rows (and Phone once a paired phone can connect), then Diagnostics, Forget saved setup and the honesty notes. Each row opens its existing
// sheet on top (a nested modal dialog). Lives in App so a running session is never disturbed.
import { useEffect, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import type { CompanionHost, HostState } from '../../companion/host';
import type { HistoryStore } from '../../history/store';
import type { Bindings } from '../../controls/bindings';
import type { Voice } from '../../controls/voice';
import { TOGGLEABLE, type Announcer } from '../../audio/speech/announcer';
import type { Mappings } from '../../input/gamepad/adapter';
import type { Setup } from '../../app/setupStore';
import { Button, Disclosure, Sheet, Switch } from '../../ui/components';
import { toast } from '../../ui/toast';
import { KeysPanel, SpeechPanel, VoicePanel } from '../controls/ControlsPanel';
import { Diagnostics } from '../device/gamepad';
import { keysSummary, soundSummary, speechSummary, voiceSummary } from '../device/summaries';
import { SoundCheck, type SoundCheckState } from '../device/SoundCheck';
import type { SonifyEngine, Tones } from '../../audio/sonify/SonifyEngine';
import { ToneSettings } from './ToneSettings';
import type { InputFrame } from '../../input/types';
import type { GamepadState } from '../device/useGamepad';

type SheetId = 'sound' | 'keys' | 'voice' | 'speech' | 'diag' | null;
export type SettingsProps = {
  open: boolean;
  onClose: () => void;
  bindings: Bindings;
  voice: Voice;
  announcer: Announcer;
  setup: { available: boolean; forget: () => boolean; saved: Setup | null; setMappings: (m: Mappings) => void; changed: () => void; setTones: (t: Partial<Tones>) => void; keepAwake?: boolean; setKeepAwake?: (v: boolean) => void; padNav?: boolean; setPadNav?: (v: boolean) => void };
  /** Browser-local training history (ADR 0023); the switch is hidden when absent. */
  history?: HistoryStore;
  g: GamepadState;
  hz: number | null;
  /** Check sound: the same state and session engine Device step 3 uses. */
  sound: SoundCheckState;
  sonify: SonifyEngine;
  audioState: string;
  getLatestFrame: () => InputFrame | null;
  /** After a confirmed Forget: back to the default source (and a fresh volume read). */
  onForgotten: () => void;
  /** Companion host (ADR 0021); null where there is none. */
  phone?: CompanionHost | null;
};

/** Callback-ref helper: focus `el` once when `flag` was raised (after the render that shows it). */
function focusOnce(el: HTMLElement | null, flag: { current: boolean }) {
  if (el && flag.current) { flag.current = false; el.focus(); }
}

/** Browser-local history switch (ADR 0023): on by default; reflects the store, which may refuse (no IndexedDB). */
function HistorySwitch({ history }: { history: HistoryStore }) {
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    const load = () => void history.enabled().then((v) => { if (live) setOn(v); });
    load();
    const off = history.subscribe(load);
    return () => { live = false; off(); };
  }, [history]);
  return (
    <div className="setline">
      <span className="setline__text"><strong>History</strong> <span>{history.error() === 'unavailable' ? "This browser can't keep history" : history.error() === 'quota' ? 'Storage full: delete sessions on History' : 'Finished sessions, this browser only'}</span></span>
      <Switch label="Keep training history in this browser" checked={!!on} disabled={on === null || history.error() === 'unavailable'} onChange={(v) => void history.setEnabled(v)} />
    </div>
  );
}

const PHONE_TEXT: Record<Exclude<HostState, 'idle'>, string> = {
  connected: 'Connected', 'other-tab': 'In use by another tab', waiting: 'Waiting for your phone',
  disconnected: 'Disconnected. Reload to reconnect.', replaced: 'Replaced by another tab', error: 'Unavailable',
};

/** Companion phone (ADR 0021). Idle (signed out, accounts off, nothing paired) shows nothing. */
export function PhoneRow({ host }: { host: CompanionHost }) {
  const s = useSyncExternalStore(host.subscribe, () => host.status);
  const text = useRef<HTMLSpanElement>(null);
  if (s.state === 'idle') return null;
  const disconnect = () => {
    s.peers.forEach((p) => host.disconnect(p.deviceId));
    text.current?.focus(); // the button goes away: keep focus on the row, which now says so
  };
  return (
    <div className="setline">
      <span className="setline__text"><strong>Phone</strong> <span ref={text} role="status" tabIndex={-1}>{PHONE_TEXT[s.state]}</span></span>
      {s.state === 'connected' && <Button variant="outline" onClick={disconnect}>Disconnect</Button>}
    </div>
  );
}

export function SettingsSheet({ open, onClose, bindings, voice, announcer, setup, g, hz, onForgotten, sound, sonify, audioState, getLatestFrame, history, phone }: SettingsProps) {
  const [sheet, setSheet] = useState<SheetId>(null);
  const [askForget, setAskForget] = useState(false);
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const padNav = setup.padNav ?? true;
  const focusForget = useRef(false); // back on "Forget saved setup" after the confirm closes
  const focusCancel = useRef(false); // the confirm opens on its safe choice
  const enabled = Object.fromEntries(TOGGLEABLE.map((c) => [c, announcer.isEnabled(c)])) as Parameters<typeof speechSummary>[0]['enabled'];
  const forget = () => {
    setAskForget(false);
    focusForget.current = true;
    if (!setup.forget()) { // storage first: if it refuses, nothing in memory changes
      toast({ title: "Couldn't clear saved setup", body: 'This browser refused. Your setup is unchanged.', tone: 'warn' });
      return;
    }
    g.forget();
    onForgotten();
    toast({ title: 'Saved setup forgotten', body: 'Keys, calibration, speech and volume are back to defaults.' });
  };
  const close = () => { setSheet(null); setAskForget(false); onClose(); };
  const row = (name: string, text: string, id: Exclude<SheetId, null>, label: string) => (
    <p className="setline"><span className="setline__text"><strong>{name}</strong> <span>{text}</span></span>
      <Button variant="outline" onClick={() => setSheet(id)}>{label}</Button></p>
  );
  return (
    <>
      <Sheet title="Settings" open={open} onClose={close}>
        <section className="dvrows" aria-label="Sound, keys, voice and speech">
          {row('Sound', soundSummary({ audio: audioState, volume: sonify.volume, heard: sound.heard, tones: sonify.tones, muted: sonify.muted }), 'sound', 'Check sound')}
          {row('Keys', keysSummary(bindings.list()), 'keys', 'Customize keys')}
          {row('Voice', voiceSummary(voice.status, voice.supported), 'voice', 'Set up voice')}
          {row('Speech', speechSummary({ supported: announcer.supported, mode: announcer.voiceMode, style: announcer.style, enabled }), 'speech', 'Change speech')}
          {history && <HistorySwitch history={history} />}
          {phone && <PhoneRow host={phone} />}
        </section>
        <p className="dvfoot"><Button variant="link" onClick={() => setSheet('diag')}>Diagnostics</Button>
          {setup.available && !askForget && <Button ref={(el) => focusOnce(el, focusForget)} variant="link" className="dvfoot__quiet" onClick={() => { setAskForget(true); focusCancel.current = true; }}>Forget saved setup</Button>}
          <span className="hint">Only a few setups are tested so far; see Tested with in the Guide.</span></p>
        {askForget && (
          <div className="forget" role="group" aria-label="Forget saved setup">
            <p>Forget the keys, calibration, speech and volume saved in this browser?</p>
            <Button variant="danger" size="sm" onClick={forget}>Forget</Button>
            <Button variant="ghost" size="sm" ref={(el) => focusOnce(el, focusCancel)} onClick={() => { setAskForget(false); focusForget.current = true; }}>Cancel</Button>
          </div>
        )}
        <Disclosure summary="About this build">
          <p className="hint" data-testid="about-build">
            Tested so far on a few setups only (see Tested with in the Guide). GT7 uses the
            gt7-telemetry-collector v0.3.0 stream (gt7.inputs.v1), not yet verified with a live PS5, and GT7 steering is
            unavailable. Finished sessions are saved in this browser and never uploaded (switch off under History). Device setup is saved in this browser.
          </p>
        </Disclosure>
      </Sheet>
      <Sheet title="Sound" wide open={open && sheet === 'sound'} onClose={() => setSheet(null)}>
        <SoundCheck sc={sound} sonify={sonify} audioState={audioState} getLatestFrame={getLatestFrame} setup={setup} okText="Sound checked."
          after={<ToneSettings sonify={sonify} setTones={(t) => { setup.setTones(t); sound.bump(); }} />} />
      </Sheet>
      <Sheet title="Keys" wide open={open && sheet === 'keys'} onClose={() => { bindings.cancelLearn(); setSheet(null); }}>
        <KeysPanel bindings={bindings} />
        {setup.setPadNav && (
          <div className="padnav">
            <Switch label="Controller navigation" checked={padNav} onChange={(v) => { setup.setPadNav!(v); bump(); }} />
            {padNav && <p className="hint">L1/R1 change page. D-pad or free stick scrolls and moves between controls. A selects, B goes back.</p>}
          </div>
        )}
      </Sheet>
      <Sheet title="Voice commands" open={open && sheet === 'voice'} onClose={() => setSheet(null)}>
        <VoicePanel voice={voice} />
      </Sheet>
      <Sheet title="Speech" open={open && sheet === 'speech'} onClose={() => setSheet(null)}>
        <SpeechPanel announcer={announcer} />
      </Sheet>
      <Sheet title="Diagnostics" wide open={open && sheet === 'diag'} onClose={() => setSheet(null)}>
        <Diagnostics g={g} hz={hz} />
      </Sheet>
    </>
  );
}
