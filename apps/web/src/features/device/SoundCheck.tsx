// Check sound: Enable sound / Disable sound, Test tone, the "Did you hear the tone?" confirm, session volume,
// the Sound on/locked badge and More options (previews + latency). Rendered in Device step 3 AND
// the Settings "Sound" sheet; both read the same state (useSoundCheck, owned by App) and the same
// engines: svc.sonify for the session, one ToneEngine and one SonifyEngine for the previews.
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { TEST_TONE_MS, SonifyEngine } from '../../audio/sonify/SonifyEngine';
import { ToneEngine } from '../../audio/synth/ToneEngine';
import { MAX_GAIN } from '../../audio/synth/mapping';
import { fmtLatency } from '../../audio/synth/env';
import type { InputFrame } from '../../input/types';
import { Badge, Button, Disclosure, Slider, Switch } from '../../ui/components';
import { AudioCheck, LatTiles, useTonePreview, type TonePreview } from '../audio/AudioCheck';
import { SonifyCheck, useSonifyPreview, type SonifyPreview } from '../audio/SonifyCheck';
import { gainPct } from './summaries';

/** The tone plays, then we ask; "no" shows help. */
export type Ask = 'idle' | 'playing' | 'ask' | 'no';
export type SoundCheckState = {
  heard: boolean;
  setHeard: (v: boolean) => void;
  ask: Ask;
  setAsk: (a: Ask) => void;
  /** Re-render every reader after a volume change. */
  bump: () => void;
  tone: ToneEngine;
  sonifyCheck: SonifyEngine;
  /** The previews' controls and their single update loops, shared by every rendering. */
  tonePreview: TonePreview;
  sonifyPreview: SonifyPreview;
  /** Disable sound: suspend both preview engines and mark them turned off (the user turns them back on). */
  previewsOff: () => void;
};

/** One instance, in App: lifting this keeps the two renderings in step. */
export function useSoundCheck(getLatestFrame: () => InputFrame | null): SoundCheckState {
  const [heard, setHeard] = useState(false);
  const [ask, setAsk] = useState<Ask>('idle');
  const [, setN] = useState(0);
  const tone = useMemo(() => new ToneEngine(), []);
  const sonifyCheck = useMemo(() => new SonifyEngine(), []);
  useEffect(() => () => { void tone.dispose(); void sonifyCheck.dispose(); }, [tone, sonifyCheck]);
  const tonePreview = useTonePreview(tone, getLatestFrame);
  const sonifyPreview = useSonifyPreview(sonifyCheck);
  useEffect(() => {
    if (ask !== 'playing') return;
    const t = setTimeout(() => setAsk('ask'), TEST_TONE_MS);
    return () => clearTimeout(t);
  }, [ask]);
  const previewsOff = () => {
    tonePreview.off[1](true); sonifyPreview.off[1](true);
    void tone.suspend(); void sonifyCheck.suspend();
  };
  return { heard, setHeard, ask, setAsk, bump: () => setN((n) => n + 1), tone, sonifyCheck, tonePreview, sonifyPreview, previewsOff };
}

/** Callback-ref helper: focus `el` once when `flag` was raised (after the render that shows it). */
function focusOnce(el: HTMLElement | null, flag: { current: boolean }) {
  if (el && flag.current) { flag.current = false; el.focus(); }
}
const Check = () => <svg className="dstep__ok" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" /></svg>;

export type SoundCheckProps = {
  sc: SoundCheckState;
  /** The SAME session audio engine Train uses. */
  sonify: SonifyEngine;
  audioState: string;
  getLatestFrame: () => InputFrame | null;
  setup: { changed: () => void; keepAwake?: boolean; setKeepAwake?: (v: boolean) => void };
  /** Shown after the confirm when sound is checked (Device adds "finish the steps"). */
  okText: string;
  /** Hide the "Sound checked" line (Device shows the completion panel instead). */
  hideOk?: boolean;
  /** Rendered between the confirm and More options. A `[data-after-yes]` element inside takes focus after Yes. */
  after?: ReactNode;
};

export function SoundCheck({ sc, sonify, audioState, getLatestFrame, setup, okText, hideOk, after }: SoundCheckProps) {
  const { heard, setHeard, ask, setAsk } = sc;
  const id = useId();
  const yesRef = useRef<HTMLButtonElement>(null);
  const focusOk = useRef(false); // after "Yes": focus the "Sound checked" line or the completion heading
  const focusHelp = useRef(false); // after "No": focus Play again, not the page
  const helpRef = (el: HTMLElement | null) => focusOnce(el, focusHelp);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => { if (ask === 'ask') yesRef.current?.focus(); }, [ask]);
  useEffect(() => { // after Yes: the "Sound checked" line or the completion heading
    if (heard && focusOk.current) { focusOk.current = false; root.current?.querySelector<HTMLElement>('[data-after-yes]')?.focus(); }
  }, [heard]);
  const running = audioState === 'running';
  const off = useSyncExternalStore((cb) => sonify.onState(cb), () => sonify.muted); // Disable sound (ADR 0013)
  const on = running && !off;
  // Enable sound: unmute, and unlock/resume when the context is not running (the click is the gesture).
  const enable = () => { sonify.setMuted(false); if (!running) void sonify.unlock(); };
  const vol = sonify.volume; // read live: Forget (in Settings) resets it
  // One click: Test tone also enables sound (the click is the user gesture resume() needs).
  const play = async () => {
    setHeard(false); // asking again: only the latest answer counts
    sonify.setMuted(false); // asking for a tone turns sound back on
    if (sonify.state !== 'running') await sonify.unlock();
    if (sonify.testTone() && sonify.state === 'running') setAsk('playing');
  };
  const lat = sonify.latency.summary();
  // The preview check plays the session's tone style and beep sounds (after a Settings change or Forget).
  useEffect(() => { sc.sonifyCheck.setTones(sonify.tones); });
  return (
    <div className="sndroot" ref={root}>
      <div className="snd">
        {on
          ? <Button size="lg" variant="outline" onClick={() => { sonify.setMuted(true); sc.previewsOff(); }}>Disable sound</Button>
          : <Button size="lg" variant="primary" onClick={enable}>Enable sound</Button>}
        <Button size="lg" variant={on ? 'primary' : 'outline'} aria-disabled={ask === 'playing'} onClick={() => void play()}>
          {ask === 'playing' ? 'Playing...' : 'Test tone'}
        </Button>
        <Badge tone={on ? 'ok' : audioState === 'locked' || off ? undefined : 'warn'}>
          <span className="lamp" aria-hidden="true" />{off ? 'Sound off' : running ? 'Sound on' : `Sound ${audioState}`}
        </Badge>
      </div>
      <span className="snd__vol">
        <Slider label="Volume" value={vol} min={0} max={MAX_GAIN} step={0.01} format={gainPct}
          onChange={(v) => { sonify.setVolume(v); sc.bump(); setup.changed(); }} />
      </span>
      <div className="snd__ask" aria-live="polite">
        {ask === 'ask' && (
          <div className="ask" role="group" aria-labelledby={`${id}-ask`}>
            <p className="ask__q" id={`${id}-ask`}>Did you hear the tone?</p>
            <div className="ask__btns">
              <Button ref={yesRef} variant="primary" onClick={() => { setHeard(true); setAsk('idle'); focusOk.current = true; }}>Yes, I heard it</Button>
              <Button variant="outline" onClick={() => { setHeard(false); setAsk('no'); focusHelp.current = true; }}>No</Button>
            </div>
          </div>
        )}
        {ask === 'no' && (
          <div className="ask">
            <p className="ask__q" id={`${id}-help`}>If you heard nothing</p>
            <ul className="ask__help" aria-labelledby={`${id}-help`}>
              <li>Unmute your computer and this browser tab.</li>
              <li>Check the output device: headphones or speakers.</li>
              <li>Raise the Volume slider.</li>
            </ul>
            <div className="ask__btns"><Button ref={helpRef} variant="primary" onClick={() => void play()}>Play again</Button></div>
          </div>
        )}
      </div>
      {heard && running && !hideOk && ask === 'idle' && (
        <p className="snd__ok" tabIndex={-1} data-after-yes><Check />{okText}</p>
      )}
      {after}
      <Disclosure summary="More options">
        <div className="sndmore">
          {setup.setKeepAwake && (
            <div className="sndmore__keep">
              <Switch label="Keep Bluetooth audio awake" checked={setup.keepAwake ?? true} onChange={(v) => { setup.setKeepAwake!(v); sc.bump(); }} />
              <p className="hint">Plays an inaudible signal during sessions so short cues are not cut off.</p>
            </div>
          )}
          <div className="sndmore__lat">
            <h3 className="scard__h">Session latency</h3>
            <LatTiles stats={lat} extra={[['Output (reported)', fmtLatency(sonify.audioLatency().totalMs ?? null)]]} />
            <p className="hint">Reported latency is not acoustic end-to-end. The checks below use their own audio.</p>
          </div>
          <div className="sndmore__cards">
            <AudioCheck getLatestFrame={getLatestFrame} engine={sc.tone} preview={sc.tonePreview} />
            <SonifyCheck engine={sc.sonifyCheck} preview={sc.sonifyPreview} />
          </div>
        </div>
      </Disclosure>
    </div>
  );
}
