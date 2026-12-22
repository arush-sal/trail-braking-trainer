// The second screen (R-048): the inputs while a session runs, the last round while resting, and the site's own
// results view after it. Live values come ten times a second, so they redraw the bars only, never the screen.
import { useDeferredValue, useSyncExternalStore, type CSSProperties } from 'react';
import { ResultsView } from '@web/features/results/ResultsView';
import { show } from '@web/features/train/InputsPanel';
import { debriefMetrics } from '@web/features/train/live';
import type { RoundSummary } from '@web/companion/protocol';
import type { Axis } from '@web/input/types';
import { Sheet } from '@web/ui/components';
import type { PhoneResults, Session } from './session';

const AXES = ['brake', 'steering', 'throttle'] as const satisfies readonly Axis[];
const CH = { brake: ['b', 'Brake'], steering: ['s', 'Steering'], throttle: ['t', 'Throttle'] } as const;

export function LiveBars({ live, controls }: { live: Session['live']; controls: readonly Axis[] | undefined }) {
  const v = useSyncExternalStore(live.subscribe, live.get);
  return (
    <div className="bars" data-quiet={!v || undefined}>
      {AXES.filter((a) => !controls?.length || controls.includes(a)).map((a) => {
        const [k, name] = CH[a];
        const now = v?.[k] ?? null;
        const goal = v?.target?.[k];
        const from = a === 'steering' ? 0.5 : 0;
        const at = (n: number) => (a === 'steering' ? (n + 1) / 2 : n); // place on the track, 0..1
        const style = { '--lo': Math.min(from, at(now ?? 0)), '--hi': Math.max(from, at(now ?? 0)), '--goal': at(goal ?? 0) } as CSSProperties;
        return (
          <div key={a} className="bar" data-ch={a} style={style} {...(now === null
            ? { role: 'img', 'aria-label': `${name}, no reading` } // a meter always has a value, and 0 would be a lie
            : { role: 'meter', 'aria-label': name, 'aria-valuemin': a === 'steering' ? -100 : 0, 'aria-valuemax': 100, 'aria-valuenow': Math.round(now * 100),
              'aria-valuetext': show(a, now) + (goal === undefined ? '' : `, target ${show(a, goal)}`) })}>
            <span className={`ch ch--${k} ch--lg`} aria-hidden="true">{k.toUpperCase()}</span>
            <span className="bar__track" aria-hidden="true"><span className="bar__fill" />{goal !== undefined && <span className="bar__goal" />}</span>
            <span className="bar__v num" aria-hidden="true">{v && show(a, now)}</span>
          </div>
        );
      })}
    </div>
  );
}

/** The last round in up to three numbers, as the site shows them while resting; null when nothing was measured. */
export const lastRound = (r: RoundSummary | null, controls: readonly Axis[] | undefined) => {
  if (!r) return null;
  const items = debriefMetrics({ apiVersion: 1, mode: 'guided', rounds: [{ ...r, display: {} }], consistency: [], recommendations: [] }, r.round, [...(controls ?? AXES)]);
  return items.length > 0 && (
    <dl className="last" role="group" aria-label={`Round ${r.round}`}>
      {items.map((i) => <div key={i.label}><dt>{i.label}</dt><dd><span className="num">{i.value}</span><small>{i.unit}</small></dd></div>)}
    </dl>
  );
};

export function Results({ results, open, onClose }: { results: PhoneResults | null; open: boolean; onClose: () => void }) {
  const r = useDeferredValue(results); // a long session's charts keep arriving while it is read
  return (
    <div className="results">
      <Sheet title="Results" open={open && !!r} onClose={onClose} side="bottom">
        {r && <ResultsView results={r.results} charts={r.charts} />}
      </Sheet>
    </div>
  );
}
