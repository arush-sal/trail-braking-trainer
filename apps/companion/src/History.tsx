// Past sessions (R-049): they stay in the PC's browser; the phone reads them over the LAN link and keeps none.
import { useDeferredValue, useEffect, useState } from 'react';
import type { HistorySummary } from '@web/companion/protocol';
import { ResultsView } from '@web/features/results/ResultsView';
import { Button, Sheet } from '@web/ui/components';
import type { PhoneResults, Session } from './session';

const when = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

type Props = { rows: HistorySummary[] | null; past: PhoneResults | null; session: Pick<Session, 'op' | 'openPast' | 'closePast'>; open: boolean; onClose: () => void };

export function History({ rows, past, session, open, onClose }: Props) {
  const [why, setWhy] = useState('');
  const [reading, setReading] = useState<HistorySummary | null>(null);
  const { op } = session;
  useEffect(() => {
    if (open) void op({ kind: 'historyList' }).then((r) => setWhy(r ?? ''));
  }, [open, op]);
  return (
    <div className="tall">
      <Sheet title="History" open={open} onClose={onClose} side="bottom">
        <p className="notice" role="status">{why}</p>
        {!rows && !why && <p className="lede">Loading</p>}
        {rows?.length === 0 && <p className="lede">No sessions yet. They are saved on your PC.</p>}
        {!!rows?.length && (
          <ul className="past">
            {rows.map((h) => (
              <li key={h.id}>
                <button type="button" className="past__row" onClick={() => setReading(h)}>
                  <strong>{h.label}</strong>
                  <small className="tnum">{when.format(h.endedAt)}, {h.rounds} {h.rounds === 1 ? 'round' : 'rounds'}{h.outcome === 'stopped' && <span className="past__tag">Stopped</span>}</small>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Sheet>
      {reading && <div className="results"><Past key={reading.id} row={reading} past={past?.id === reading.id ? past : null} session={session} onClose={() => setReading((now) => (now === reading ? null : now))} /></div>}
    </div>
  );
}

function Past({ row, past, session, onClose }: { row: HistorySummary; past: PhoneResults | null; session: Props['session']; onClose: () => void }) {
  const [why, setWhy] = useState('');
  const [asking, setAsking] = useState(false);
  const { openPast, closePast } = session;
  useEffect(() => {
    void openPast(row.id).then((r) => setWhy(r ?? ''));
    return closePast;
  }, [openPast, closePast, row.id]);
  const r = useDeferredValue(past); // a long session's charts keep arriving while it is read
  async function remove() {
    setAsking(false);
    const no = await session.op({ kind: 'historyDelete', session: row.id });
    if (no) setWhy(no);
    else onClose();
  }
  return (
    <Sheet title={row.label} open onClose={onClose} side="bottom">
      <p className="notice" role="status">{why}</p>
      {r ? <ResultsView results={r.results} charts={r.charts} label={`Results, ${row.label}`} /> : !why && <p className="lede">Loading</p>}
      {asking ? (
        <div className="ask">
          <Button variant="danger" onClick={() => void remove()}>Delete from your PC</Button>
          {/* Last, where Delete was: a double tap keeps it. */}
          <Button variant="outline" onClick={() => setAsking(false)}>Keep it</Button>
        </div>
      ) : <Button variant="outline" onClick={() => setAsking(true)}>Delete</Button>}
    </Sheet>
  );
}
