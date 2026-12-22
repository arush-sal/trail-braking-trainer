// Past sessions saved in this browser (ADR 0023, R-049). Each row is a native <details>; its
// results load when opened. Delete one, or Delete all after an inline confirm.
import { useEffect, useRef, useState, type SyntheticEvent } from 'react';
import type { HistoryEntry, HistoryStore, HistorySummary } from '../../history/store';
import { Button, Chev } from '../../ui/components';
import { ResultsView } from '../results/ResultsView';

const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function note(store: HistoryStore, on: boolean) {
  if (!store.available()) {
    return store.error() === 'quota'
      ? "Browser storage is full, so new sessions aren't saved. Delete some to make room."
      : "This browser can't keep history (private mode or blocked storage).";
  }
  return on ? 'Finished sessions are saved in this browser, never uploaded.' : 'History is off. Turn it on in Settings.';
}

function PastRow({ s, store, onDeleted }: { s: HistorySummary; store: HistoryStore; onDeleted: () => void }) {
  const [entry, setEntry] = useState<HistoryEntry | null>(null);
  const onToggle = (e: SyntheticEvent<HTMLDetailsElement>) => {
    if (e.currentTarget.open && !entry) void store.get(s.id).then(setEntry);
  };
  return (
    <li>
      <details className="disclose past__item" onToggle={onToggle}>
        <summary>
          <span className="past__when tnum">{when.format(s.endedAt)}</span>
          <strong className="past__label">{s.label}</strong>
          <span className="past__meta tnum">{s.rounds} {s.rounds === 1 ? 'round' : 'rounds'}</span>
          {s.outcome === 'stopped' && <span className="past__tag">Stopped</span>}
          <Chev />
        </summary>
        <div className="disclose__body past__body">
          {entry && (entry.results.apiVersion === 1
            ? <ResultsView results={entry.results} label={`Results, ${s.label}, ${when.format(s.endedAt)}`} />
            : <p className="hint">Saved by a newer version of the trainer; reload to see it.</p>)}
          <Button variant="outline" size="sm" onClick={() => { onDeleted(); void store.remove(s.id); }}>Delete session</Button>
        </div>
      </details>
    </li>
  );
}

export function PastSessions({ store }: { store: HistoryStore }) {
  const [list, setList] = useState<HistorySummary[] | null>(null);
  const [on, setOn] = useState(true);
  const [ask, setAsk] = useState(false);
  const focus = useRef<'cancel' | 'deleteAll' | 'heading' | null>(null); // where focus goes after the next render
  const take = (target: typeof focus.current) => (el: HTMLElement | null) => {
    if (el && focus.current === target) { focus.current = null; el.focus(); }
  };
  useEffect(() => {
    let live = true;
    const load = () => void Promise.all([store.list(), store.enabled()]).then(([l, e]) => { if (live) { setList(l); setOn(e); } });
    load();
    const off = store.subscribe(load);
    return () => { live = false; off(); };
  }, [store]);
  if (!list) return null;
  return (
    <section className="past" aria-labelledby="h-past">
      <div className="past__head">
        <h2 id="h-past" className="hh2" tabIndex={-1} ref={take('heading')}>Past sessions</h2>
        {list.length > 0 && !ask && <Button variant="link" ref={take('deleteAll')} onClick={() => { focus.current = 'cancel'; setAsk(true); }}>Delete all</Button>}
      </div>
      <p className="hint">{note(store, on)}</p>
      {ask && (
        <div className="forget" role="group" aria-label="Delete all history">
          <p>Delete every session saved in this browser?</p>
          <Button variant="danger" size="sm" onClick={() => { focus.current = 'heading'; setAsk(false); void store.clear(); }}>Delete all</Button>
          <Button variant="ghost" size="sm" ref={take('cancel')} onClick={() => { focus.current = 'deleteAll'; setAsk(false); }}>Cancel</Button>
        </div>
      )}
      {list.length > 0 && <ul className="past__list" aria-label="Past sessions">{list.map((s) => <PastRow key={s.id} s={s} store={store} onDeleted={() => { focus.current = 'heading'; }} />)}</ul>}
    </section>
  );
}
