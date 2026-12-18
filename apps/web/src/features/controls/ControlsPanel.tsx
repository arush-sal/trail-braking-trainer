// Device sheets for commands and speech (DESIGN.md section 5): Customize keys, Set up voice and
// Change speech. Behaviour is unchanged from the former Controls panel; only layout moved.
import { memo, useEffect, useReducer, useState } from 'react';
import { ACTIONS, ACTION_LABEL, type Action, type Bindings } from '../../controls/bindings';
import type { Voice } from '../../controls/voice';
import { TOGGLEABLE, type Announcer, type Toggleable, type VoiceMode, type VoiceStyle } from '../../audio/speech/announcer';
import { Badge, Button, SegmentedControl, Slider, Switch } from '../../ui/components';
import { keyName } from '../device/summaries';

const TOGGLE_LABEL: Record<Toggleable, string> = {
  instructions: 'Exercise instructions', brief: 'Session brief', countdown: 'Countdown', roundSummary: 'Round summaries', sessionSummary: 'Session summary',
};
const STYLES: { value: VoiceStyle; label: string }[] = [{ value: 'engineer', label: 'Engineer' }, { value: 'plain', label: 'Plain' }];
const MODES: { value: VoiceMode; label: string }[] = [{ value: 'builtin', label: 'Built-in' }, { value: 'system', label: 'System voice' }, { value: 'screenreader', label: 'Screen reader' }];
const MODE_HINT: Record<VoiceMode, string> = {
  builtin: 'Our own voice for countdown, calls and alerts. Lines with numbers use the system voice below.',
  system: 'Your browser or system voice for everything.',
  screenreader: 'No speech audio: lines go to your screen reader.',
};
const MIC_TEXT: Record<Voice['status'], string> = {
  idle: 'Voice commands off.',
  listening: 'Listening for commands.',
  denied: 'Microphone permission denied. Allow it in the browser site settings, or use keys and buttons.',
  unsupported: 'Voice commands are not supported in this browser. Use keys and buttons.',
  error: 'Microphone or recognition error. Use keys and buttons.',
  network: 'Speech service unreachable. Use keys and buttons.',
};
const X = () => <svg className="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17" /></svg>;

/** Re-render on a service's own change events. */
function useSub(...subs: ((cb: () => void) => () => unknown)[]) {
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const offs = subs.map((s) => s(bump));
    return () => offs.forEach((f) => f());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, subs);
}

/** Customize keys: one row per command, keys as keycaps. Learning is scoped to this sheet. */
export function KeysPanel({ bindings }: { bindings: Bindings }) {
  useSub(bindings.subscribe);
  const { keys, buttons } = bindings.list();
  const { learning, message } = bindings.state();
  return (
    <>
      <p className="hint">Learn key waits for the next key press; Esc cancels. Training inputs are never command buttons.</p>
      <p role="status" aria-live="polite" className="bind__status">
        {learning ? (learning.kind === 'keyboard' ? 'Press a key to bind' : 'Press a gamepad button to bind') + ` for ${ACTION_LABEL[learning.action]}.` : message}
      </p>
      <ul className="binds">
        {ACTIONS.map((a: Action) => {
          const mine = keys.filter((k) => k.action === a);
          const pads = buttons.filter((b) => b.action === a);
          const learnKey = learning?.action === a && learning.kind === 'keyboard';
          const learnPad = learning?.action === a && learning.kind === 'gamepad';
          return (
            <li key={a} className={['bind', mine.length === 0 && !learnKey && 'is-unbound', learnKey && 'is-learning'].filter(Boolean).join(' ')}>
              <p className="bind__name">{ACTION_LABEL[a]}</p>
              <div className="bind__caps">
                {learnKey && <span className="bindcap"><kbd className="bindcap__key">Press a key</kbd></span>}
                {!learnKey && mine.length === 0 && <span className="bindcap"><kbd className="bindcap__key">unbound</kbd></span>}
                {!learnKey && mine.map((k) => (
                  <span key={k.code} className="bindcap">
                    <kbd className="bindcap__key">{keyName(k.code)}</kbd>
                    <button type="button" className="bind__x" aria-label={`Clear key ${k.code.replace(/^Key/, '')}`} onClick={() => bindings.unbindKey(k.code)}><X /></button>
                  </span>
                ))}
              </div>
              {learnKey
                ? <Button variant="outline" size="sm" onClick={() => bindings.cancelLearn()}>Cancel</Button>
                : <Button variant="outline" size="sm" aria-label={`Learn key for ${ACTION_LABEL[a]}`} onClick={() => bindings.learn(a, 'keyboard')}>Learn key</Button>}
              <div className="bind__pad">
                {pads.length === 0 && !learnPad && <span className="padchip padchip--none">none</span>}
                {learnPad && <span className="padchip padchip--wait">Press a wheel button...</span>}
                {pads.map((b) => (
                  <span key={`${b.deviceId}:${b.index}`} className="padchip">
                    button {b.index}<span className="sr-only"> on {b.deviceId}</span>
                    <button type="button" className="padchip__x" aria-label={`Clear button ${b.index} on ${b.deviceId}`} onClick={() => bindings.unbindButton(b.deviceId, b.index)}><X /></button>
                  </span>
                ))}
                {learnPad
                  ? <Button variant="ghost" size="sm" onClick={() => bindings.cancelLearn()}>Cancel</Button>
                  : <Button variant="ghost" size="sm" aria-label={`Learn button for ${ACTION_LABEL[a]}`} onClick={() => bindings.learn(a, 'gamepad')}>Learn button</Button>}
              </div>
            </li>
          );
        })}
      </ul>
    </>
  );
}

/** Set up voice: privacy notice, acknowledgement, Enable, Check on-device speech. Consent flow unchanged. */
export function VoicePanel({ voice }: { voice: Voice }) {
  useSub(voice.subscribe);
  const [ack, setAck] = useState(false);
  const on = voice.status === 'listening';
  return (
    <>
      <p>
        Voice recognition is done by your browser and may be sent to a remote service, depending on the browser
        and its settings. It is not guaranteed to work offline or in every browser.
      </p>
      <p className="vcmds"><span className="label">Say</span> {['start', 'pause', 'resume', 'done', 'skip', 'retry', 'stop'].map((c) => <kbd key={c} className="kbd">{c}</kbd>)} <span className="hint">(say stop twice to confirm)</span></p>
      {voice.supported && (voice.locality === 'on-device-requested' ? (
        <p className="hint">On-device recognition is requested for the active recognizer. Your browser decides the final processing; this is not an offline guarantee.</p>
      ) : (
        <p><strong>Voice audio may be processed remotely by your browser&apos;s speech service.</strong> On-device speech is used only if it is installed and the active recognizer reports it.</p>
      ))}
      <p role="status" aria-label="Microphone status">
        <Badge tone={on ? 'ok' : voice.status === 'idle' ? undefined : 'warn'}>
          <span className="lamp" aria-hidden="true" />
          {MIC_TEXT[voice.status]}
          {voice.status === 'listening' && (voice.locality === 'on-device-requested' ? ' On-device recognition requested.' : ' Recognition may use a remote service.')}
          {voice.suppressed && ' Paused while the app speaks.'}
        </Badge>
      </p>
      {voice.supported && <Button variant="outline" className="vstart" onClick={() => void voice.refreshOnDevice()}>Check on-device speech</Button>}
      {voice.supported && voice.onDevice === 'downloadable' && (
        <Button variant="outline" className="vstart" onClick={() => void voice.installOnDevice()}>Install on-device speech</Button>
      )}
      {voice.supported && voice.onDevice === 'downloading' && <p className="hint">On-device speech is downloading.</p>}
      {voice.supported && !on && (
        <label className="check"><input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />I have read the privacy notice</label>
      )}
      {voice.supported && (on ? (
        <Button variant="outline" className="vstart" onClick={() => voice.disable()}>Disable voice commands</Button>
      ) : (
        <Button variant="primary" className="vstart" disabled={!ack} onClick={() => void voice.enable({ privacyAcknowledged: ack })}>Enable voice commands</Button>
      ))}
      <p className="hint">Keys and buttons always work.</p>
    </>
  );
}

// memo: props are stable page services, so the App's 10 Hz tick does not re-render (and
// re-reconcile a possibly >10k-entry voice <select>) here; updates arrive via the subscriptions.
/** Change speech: categories, style, radio blip, rate, voice, network consent, Test voice. */
export const SpeechPanel = memo(function SpeechPanel({ announcer }: { announcer: Announcer }) {
  useSub(announcer.onVoicesChanged);
  const [enabled, setEnabled] = useState(() => Object.fromEntries(TOGGLEABLE.map((c) => [c, announcer.isEnabled(c)])) as Record<Toggleable, boolean>);
  const [rate, setRate] = useState(announcer.rate);
  const [style, setStyle] = useState(announcer.style);
  const [blip, setBlip] = useState(announcer.radioBlip);
  const [voiceName, setVoiceName] = useState(announcer.selectedVoice ?? ''); // the announcer keeps the choice across sheet open/close
  const [showAll, setShowAll] = useState(false);
  const [net, setNet] = useState(announcer.allowNetwork);
  const [mode, setMode] = useState(announcer.voiceMode);

  const ranked = announcer.rankedVoices();
  const prefix = announcer.lang.toLowerCase().split('-')[0]!;
  // Some browsers expose thousands of voices: keep the DOM bounded (page-language voices first, then capped "all").
  const pool = showAll ? ranked : ranked.filter((v) => v.lang.toLowerCase().replace('_', '-').split('-')[0] === prefix);
  const voices = pool.slice(0, showAll ? 200 : 50);
  const chosen = voiceName && !voices.some((v) => v.name === voiceName) ? ranked.find((v) => v.name === voiceName) : undefined;
  if (chosen) voices.push(chosen);
  const hidden = ranked.length - voices.length;
  const auto = announcer.activeVoice();

  return (
    <>
      <SegmentedControl legend="Voice" name="voice-mode" value={mode} options={MODES}
        onChange={(v) => { announcer.setVoiceMode(v); setMode(announcer.voiceMode); }} />
      <p className="hint">{MODE_HINT[mode]}</p>
      {!announcer.supported && mode !== 'screenreader' && (
        <p role="status">Speech output is not available in this browser. {mode === 'builtin' ? 'The Built-in voice still speaks the countdown, calls and alerts.' : 'Audio tones still work.'}</p>
      )}
      <fieldset className="spk">
        <legend className="label">Speak</legend>
        {TOGGLEABLE.map((c) => (
          <Switch key={c} label={TOGGLE_LABEL[c]} checked={enabled[c]}
            onChange={(v) => { announcer.setEnabled(c, v); setEnabled({ ...enabled, [c]: v }); }} />
        ))}
        <p className="hint">Source loss, errors and command rejections are always spoken.</p>
      </fieldset>
      <SegmentedControl legend="Voice style" name="voice-style" value={style} options={STYLES}
        onChange={(v) => { announcer.setStyle(v); setStyle(announcer.style); setBlip(announcer.radioBlip); }} />
      <p className="hint">{style === 'engineer' ? 'Team radio, coaching cues.' : 'Brief, facts only.'}</p>
      {announcer.supported && mode !== 'screenreader' && (
        <>
          <Switch label="Radio blip before summaries (off by default in Plain)" checked={blip} onChange={(v) => { announcer.setRadioBlip(v); setBlip(announcer.radioBlip); }} />
          <Slider label="Speech rate" value={rate} min={0.5} max={2} step={0.1} format={(v) => v.toFixed(1)}
            onChange={(r) => { announcer.setRate(r); setRate(announcer.rate); }} />
          {ranked.length > 0 && (
            <label className="field">
              <span className="label">Voice</span>
              <select className="input" value={voiceName} onChange={(e) => { setVoiceName(e.target.value); announcer.setVoice(e.target.value || null); }}>
                <option value=''>Automatic{auto && voiceName === '' ? ` (${auto.name}, ${auto.lang})` : ''}</option>
                {voices.map((v) => <option key={v.name} value={v.name} disabled={v.localService !== true && !net}>{v.name} ({v.lang}, {v.localService === undefined ? 'unknown' : v.localService ? 'local' : 'network'})</option>)}
              </select>
            </label>
          )}
          {ranked.length > 0 && (
            <label className="check">
              <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} />Show all languages{hidden > 0 ? ` (${hidden} voices hidden)` : ''}
            </label>
          )}
          <label className="check">
            <input
              type="checkbox" checked={net}
              onChange={(e) => { announcer.setAllowNetwork(e.target.checked); setNet(announcer.allowNetwork); if (!e.target.checked) { setVoiceName(''); announcer.setVoice(null); } }}
            />Allow network voices: spoken text, including your results, may be sent to the browser vendor&apos;s speech service
          </label>
          {announcer.networkOnly && (
            <p role="status">No local voice is installed. Round and session summaries are not spoken. Countdown and alerts use the browser default voice, which may be a network voice.</p>
          )}
        </>
      )}
      {(announcer.supported || mode !== 'system') && <Button variant="outline" className="vstart" onClick={() => announcer.test()}>Test voice</Button>}
    </>
  );
});
