// Fused stage chip (DESIGN.md section 4): the single stage indicator, hidden when idle. State comes
// from the session clock only; motion is CSS (train.css) and never gates state. One persistent
// polite status announces each stage change once; countdown ticks replace its text (no queue).
import { useState } from 'react';
import type { SessionState } from '../../wasm/sessionBridge';

export type StageProps = {
  state: SessionState;
  /** Whole seconds left in COUNTDOWN (from the core's countdown events), or null. */
  countdown: number | null;
  /** Whole seconds left in REST, or null. */
  restLeft: number | null;
  round: number;
  rounds: number;
};

const TEXT: Partial<Record<SessionState, string>> = {
  PREPARE: 'Get ready', COUNTDOWN: 'Countdown', ACTIVE: 'Practising', REST: 'Rest', PAUSED: 'Paused',
  SOURCE_LOST: 'Input lost', COMPLETE: 'Session complete', ABORTED: 'Stopped',
};
const ICON: Partial<Record<SessionState, string>> = {
  PAUSED: 'M9 6v12M15 6v12', SOURCE_LOST: 'M12 4 L21.5 20 H2.5 Z M12 10v4 M12 17v.5', COMPLETE: 'M5 12.5l4.5 4.5L19 7.5', ABORTED: 'M6.5 6.5h11v11h-11z',
};

function announcement({ state, countdown, restLeft, round, rounds }: StageProps): string {
  switch (state) {
    case 'IDLE': return '';
    case 'COUNTDOWN': return countdown === null ? 'Countdown' : `Countdown, ${countdown}`;
    case 'REST': return `Round ${Math.max(0, round - 1)} done.${restLeft === null ? '' : ` Rest ${restLeft} seconds.`}`;
    case 'PREPARE': case 'ACTIVE': return `${TEXT[state]}, round ${round} of ${rounds}.`;
    default: return `${TEXT[state]}.`;
  }
}

/** Groups of the 3x5 lights lit for n seconds left: one at 3, two at 2, three at 1. */
const litGroups = (n: number | null) => (n === null ? 0 : Math.min(3, Math.max(1, 4 - n)));

export function StageChip(props: StageProps) {
  const { state, countdown, restLeft } = props;
  const key = state === 'COUNTDOWN' ? `C${countdown}` : state;
  const [said, setSaid] = useState({ key: 'IDLE', text: '' });
  // Only a new stage (or countdown second) changes the live text; everything else is read at that moment.
  if (said.key !== key) setSaid({ key, text: announcement(props) });
  const lit = litGroups(countdown);
  const icon = ICON[state];
  const text = state === 'REST' && restLeft !== null ? `Rest ${restLeft} s` : (TEXT[state] ?? '');
  return (
    <>
      <span className="stage" data-stage={state.toLowerCase()} hidden={state === 'IDLE'}>
        {icon && <svg className="stage__icon" viewBox="0 0 24 24" aria-hidden="true"><path d={icon} /></svg>}
        {state === 'COUNTDOWN' && (
          <>
            <span className="stage__lights" aria-hidden="true">
              {[0, 1, 2].map((g) => (
                <span key={g} className={g < lit ? 'stage__group is-lit' : 'stage__group'}>
                  {[0, 1, 2, 3, 4].map((i) => <span key={i} className="led" />)}
                </span>
              ))}
            </span>
            <span className="stage__n num" key={countdown ?? 'x'} aria-hidden="true">{countdown ?? ''}</span>
          </>
        )}
        <span className="stage__text" aria-hidden="true">{text}</span>
        <span className="sr-only">{state === 'COUNTDOWN' && countdown !== null ? `Countdown, ${countdown}` : text}</span>
      </span>
      <p className="sr-only" role="status" aria-atomic="true">{said.text}</p>
    </>
  );
}
