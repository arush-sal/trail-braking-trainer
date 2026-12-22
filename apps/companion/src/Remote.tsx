// The Remote screen (R-046), read from a rig at arm's length: the stage in the site's words and colours, the
// drill, the round, and big controls at the bottom. The PC decides what is allowed (`allowed`, absent = no).
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Command } from '@web/controls/dispatcher';
import { StageChip } from '@web/features/train/StageChip';
import { Button, Sheet } from '@web/ui/components';
import { LiveBars, lastRound } from './SecondScreen';
import type { Session, State } from './session';

const NOTICE_MS = 6000;
const ICON = {
  start: 'M7 4.5v15l12.5-7.5z', resume: 'M7 4.5v15l12.5-7.5z', pause: 'M6.5 5H10v14H6.5zM14 5h3.5v14H14z', stop: 'M6 6h12v12H6z',
  retry: 'M5 5v5h5M5.5 10a7.5 7.5 0 1 1-.8 5', complete: 'M5 12.5l4.5 4.5L19 7.5', skip: 'M6 5.5l8.5 6.5L6 18.5zM18 5.5v13',
} satisfies Record<Command, string>;
const LABEL: Record<Command, string> = { start: 'Start', resume: 'Resume', pause: 'Pause', stop: 'Stop', retry: 'Retry round', complete: 'Complete', skip: 'Skip' };
const SECONDARY = ['retry', 'complete', 'skip'] as const;

type Props = { state: Extract<State, { view: 'connected' }>; session: Pick<Session, 'command' | 'live'>; /** Between sessions; absent when there is nothing to open. */
  onResults?: () => void; onSetup?: () => void; onHistory?: () => void };

export function Remote({ state: { ready, snapshot: s, round: last }, session: { command, live }, onResults, onSetup, onHistory }: Props) {
  const over = s.state === 'IDLE' || s.state === 'COMPLETE' || s.state === 'ABORTED';
  const stage = s.held ? 'PAUSED' : s.state;
  const more = over ? ([['Results', onResults], ['Setup', onSetup], ['History', onHistory]] as const).filter(([, open]) => open) : [];
  const primary = over ? 'start' : stage === 'PAUSED' || stage === 'SOURCE_LOST' ? 'resume' : 'pause';

  // Start, Resume and Retry need the trainer tab in front with its sound on: the PC refuses them otherwise.
  const blocked = !ready.visible ? 'Bring the trainer tab to the front on your PC.' : ready.audio === 'locked' ? 'Click Enable sound on your PC.' : '';
  const can = (c: Command) => s.allowed[c] === true && !(blocked && (c === 'start' || c === 'resume' || c === 'retry'));

  const [refused, setRefused] = useState('');
  useEffect(() => {
    if (!refused) return;
    const t = setTimeout(() => setRefused(''), NOTICE_MS);
    return () => clearTimeout(t);
  }, [refused]);
  const busy = useRef(new Set<Command>());
  const [sent, setSent] = useState<Command | null>(null);
  async function press(c: Command) {
    if (busy.current.has(c)) return; // one answer per press
    busy.current.add(c);
    navigator.vibrate?.(12);
    setSent(c);
    setRefused('');
    const why = await command(c);
    busy.current.delete(c);
    setSent(null);
    setRefused(why ?? '');
  }

  // Android's text size scales every label, and no CSS unit tells: when one no longer fits, the keys go one per line.
  const keys = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const fit = () => {
      const el = keys.current!;
      el.removeAttribute('data-large');
      el.toggleAttribute('data-large', [...el.children].some((k) => k.scrollWidth > k.clientWidth));
    };
    fit();
    addEventListener('resize', fit);
    return () => removeEventListener('resize', fit);
  }, [over, primary, more.length]);

  const [asking, setAsking] = useState(false);
  if (asking && !can('stop')) setAsking(false); // it ended by itself

  const noDrill = over && !s.label;
  const why = (primary !== 'pause' && blocked) || refused || (noDrill ? 'Pick a drill on your PC.' : stage === 'SOURCE_LOST' ? 'The round restarts when your inputs are back.' : '');
  const key = (c: Command, size: string) => (
    <Button key={c} keycap={c === primary ? 'signal' : 'default'} className={`key ${size}${sent === c ? ' is-sent' : ''}`} data-cmd={c}
      aria-disabled={!can(c)} aria-describedby={c === primary && why ? 'why' : undefined} onClick={() => (c === 'stop' ? setAsking(true) : void press(c))}>
      <svg className="key__icon" viewBox="0 0 24 24" aria-hidden="true"><path d={ICON[c]} /></svg>{LABEL[c]}
    </Button>
  );

  const round = s.state === 'COMPLETE' ? s.roundsDone : s.round;
  return (
    <main className="remote" data-stage={stage.toLowerCase()} data-over={over || undefined} data-clock={s.seconds !== undefined || undefined}>
      <div className="remote__info">
        <div className="remote__stage">
          {s.state === 'IDLE' && can('start') && <span className="stage stage--ready">Ready</span>}
          {/* An older site sends no seconds: the chip then shows the word instead of the lights. */}
          <StageChip state={stage} countdown={stage === 'COUNTDOWN' ? (s.seconds ?? null) : null} restLeft={stage === 'REST' ? (s.seconds ?? null) : null} round={s.round} rounds={s.rounds} />
        </div>
        <h1 className="remote__drill">{s.label || 'No drill yet'}</h1>
        {s.rounds > 0 && (
          <div className="remote__round">
            <p className="sr-only">Round {round} of {s.rounds}</p>
            <p className="remote__n num" aria-hidden="true">{round}<small>/{s.rounds}</small></p>
            <span className="laps" aria-hidden="true" ref={(el) => { el?.style.setProperty('--n', String(s.rounds)); el?.style.setProperty('--done', String(s.roundsDone)); el?.style.setProperty('--now', String(over ? 0 : s.round)); }} data-fine={s.rounds > 24 || undefined} />
          </div>
        )}
        {!over && ((stage === 'REST' && lastRound(last, s.controls)) || <LiveBars live={live} controls={s.controls} />)}
      </div>
      <div className="remote__keys" role="group" aria-label="Controls" ref={keys} data-more={more.length || undefined}>
        <p className="notice" id="why" role="status" aria-label="Notice" data-tone={stage === 'SOURCE_LOST' && !refused ? 'err' : undefined}>{why}</p>
        {/* The main control comes first for screen readers and switch access; CSS puts it under the thumb. */}
        {key(primary, 'key--main')}
        {!over && SECONDARY.map((c) => key(c, 'key--sm'))}
        {!over && key('stop', 'key--stop')}
        {more.map(([name, open]) => <Button key={name} keycap="default" className="key key--sm key--more" onClick={open}>{name}</Button>)}
      </div>
      <div className="question">
        <Sheet title="Stop the session?" open={asking} onClose={() => setAsking(false)} side="bottom">
          <Button keycap="default" className="big" onClick={() => setAsking(false)}>Keep going</Button>
          <Button keycap="danger" className="big" onClick={() => { setAsking(false); void press('stop'); }}>Stop session</Button>
        </Sheet>
      </div>
    </main>
  );
}
