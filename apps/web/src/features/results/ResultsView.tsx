// History "Debrief" (DESIGN.md section 5): a round list driving the desired-vs-actual charts (the
// focal point), four metric tiles, one card per suggestion, and everything else (all metrics,
// compare rounds, trends) behind one "More detail" disclosure. Data honesty: n/a and N/A with a
// reason, never 0; no combined total. Styles: styles/history.css.
import { Fragment, useId, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent } from 'react';
import { fmtNum, linePath, ticks, unitShort } from './chartMath';
import type { Axis } from '../../input/types';
import type { Metric, Outcome, Recommendation, RoundResult, SessionResults } from '../../wasm/sessionBridge';
import { Badge, Button, Disclosure, SegmentedControl, Switch } from '../../ui/components';

const AXES: Axis[] = ['brake', 'steering', 'throttle'];
const NAME: Record<Axis, string> = { brake: 'Brake', steering: 'Steering', throttle: 'Throttle' };
const LETTER: Record<Axis, 'b' | 's' | 't'> = { brake: 'b', steering: 's', throttle: 't' };
// Fixed y domains so every panel/round is comparable point for point. Brake/throttle 0..100 %; steering signed %, provisional.
const Y: Record<Axis, [number, number]> = { brake: [0, 100], throttle: [0, 100], steering: [-100, 100] };
const UNIT: Record<Axis, string> = { brake: '%', throttle: '%', steering: 'signed %, provisional' };
const OUT: Record<Outcome, { word: string; tone: 'ok' | 'skip' | 'lost' }> = {
  completedTimed: { word: 'completed', tone: 'ok' }, completedAuto: { word: 'completed', tone: 'ok' }, completedManual: { word: 'completed', tone: 'ok' },
  skipped: { word: 'skipped', tone: 'skip' }, invalidSourceLost: { word: 'source lost', tone: 'lost' }, aborted: { word: 'stopped', tone: 'skip' },
  retried: { word: 'retried', tone: 'skip' },
};
const outcome = (r: RoundResult) =>
  r.outcome === 'retried' && (r.retries ?? 1) > 1 ? { ...OUT.retried, word: `retried ${r.retries} times` } : OUT[r.outcome] ?? { word: r.outcome, tone: 'skip' as const };
const short = (r: RoundResult) => `R${r.round}.${r.attempt}`;
const roundLabel = (r: RoundResult) => `Round ${r.round}, attempt ${r.attempt}, ${outcome(r).word}`;
const slot = (r: RoundResult) => `var(--series-${((r.round - 1) % 8) + 1})`;
const pct = (v: number | null | undefined) => (v == null ? null : v * 100);
const cx = (...c: (string | false | undefined)[]) => c.filter(Boolean).join(' ');

const MAE_IDS = ['accuracy.mae', 'accuracy.shapeMae'];
const TOL_IDS = ['accuracy.withinTolerance', 'accuracy.shapeWithinTolerance'];
const usable = (m: Metric | undefined): m is Metric & { value: number } => !!m && m.applicable && m.value != null;
/** First metric with one of `ids` for axis `a` (or with no axis); N/A metrics included. */
const findM = (list: Metric[], ids: string[], a?: Axis) => list.find((m) => ids.includes(m.id) && (a === undefined || m.axis === undefined || m.axis === a));

type XMode = 'time' | 'norm';
type Line = { key: string; label: string; xs: number[]; ys: (number | null)[]; kind: 'actual' | 'desired'; color?: string; testid?: string };
type Zoom = { lo: number; hi: number };

/** Build plot series for one round/axis. Never mutates inputs; invalid frames become null (gaps). */
function roundLines(r: RoundResult, axis: Axis, mode: XMode, filtered: boolean): { lines: Line[]; note?: string; domain: [number, number]; norm: boolean; byDuration?: boolean } | null {
  const sh = r.shape?.[axis];
  if (mode === 'norm' && sh) {
    return { lines: [
      { key: 'd', label: 'Desired (shape)', xs: sh.u, ys: sh.desired.map((v) => v * 100), kind: 'desired', testid: `path-${axis}-desired` },
      { key: 'a', label: 'Actual', xs: sh.u, ys: sh.actual.map(pct), kind: 'actual', testid: `path-${axis}-actual` },
    ], note: filtered ? 'Filtered trace is not available in the normalized view; showing raw.' : undefined, domain: [0, 1], norm: true };
  }
  const tr = r.display[axis];
  if (!tr) return null;
  const src = filtered && tr.filtered ? tr.filtered : tr.actual;
  const byDuration = mode === 'norm' && r.durationMs > 0;
  const xs = tr.t.map((t) => (byDuration ? t / r.durationMs : t / 1000));
  const lines: Line[] = [];
  if (tr.desired) lines.push({ key: 'd', label: 'Desired', xs, ys: tr.desired.map(pct), kind: 'desired', testid: `path-${axis}-desired` });
  lines.push({ key: 'a', label: 'Actual', xs, ys: src.map((v, i) => (tr.valid[i] ? pct(v) : null)), kind: 'actual', testid: `path-${axis}-actual` });
  return { lines, note: filtered && !tr.filtered ? 'No filtered trace for this channel; showing raw.' : undefined, norm: byDuration, byDuration,
    domain: byDuration ? [0, Math.max(1, ...xs)] : [0, Math.max(r.durationMs / 1000, ...xs, 0.001)] };
}

// Phones get a narrower viewBox so the SVG is not scaled down and tick labels stay >= 12 px.
const NARROW = '(max-width: 600px)';
const useNarrow = () => useSyncExternalStore(
  (cb) => { const m = window.matchMedia?.(NARROW); m?.addEventListener('change', cb); return () => m?.removeEventListener('change', cb); },
  () => window.matchMedia?.(NARROW).matches ?? false,
);

function Chart(p: { axis: Axis; lines: Line[]; domain: [number, number]; zoom: Zoom; xLabel: string; phases?: RoundResult['phases']; title: string; className?: string }) {
  const { axis, lines, domain, zoom, xLabel, phases, title } = p;
  const clip = useId();
  const W = useNarrow() ? 360 : 640, H = 168, L = 40, R = 8, T = 10, B = 34;
  const span = domain[1] - domain[0];
  const x0 = domain[0] + zoom.lo * span, x1 = domain[0] + zoom.hi * span;
  const sx = (v: number) => L + ((v - x0) / (x1 - x0)) * (W - L - R);
  const [y0, y1] = Y[axis];
  const sy = (v: number) => T + (1 - (v - y0) / (y1 - y0)) * (H - T - B);
  const fmtX = (v: number) => (span <= 1.0001 && domain[1] === 1 ? v.toFixed(2) : v.toFixed(1));
  const ch = LETTER[axis];
  return (
    <svg className={cx('chart chart--hist', p.className)} viewBox={`0 0 ${W} ${H}`} role="img" aria-labelledby={`${clip}-t ${clip}-d`}>
      <title id={`${clip}-t`}>{title}</title>
      <desc id={`${clip}-d`}>{`Retrospective plot of ${axis} in ${UNIT[axis]} against ${xLabel}, from ${fmtX(x0)} to ${fmtX(x1)}. Dashed line is desired, solid is actual. Gaps are unavailable samples. A data table is available.`}</desc>
      <defs><clipPath id={clip}><rect x={L} y={T} width={W - L - R} height={H - T - B} /></clipPath></defs>
      <rect className="c-plot" x={L} y={T} width={W - L - R} height={H - T - B} rx={4} />
      {ticks(y0, y1, 2).map((v) => (
        <g key={v}><line className={v === 0 && y0 < 0 ? 'c-grid c-grid--zero' : 'c-grid'} x1={L} x2={W - R} y1={sy(v)} y2={sy(v)} /><text className="c-tick" x={L - 8} y={sy(v) + 4} textAnchor="end">{v}</text></g>
      ))}
      {ticks(x0, x1, 4).map((v) => (<text key={v} className="c-tick" x={sx(v)} y={H - 16} textAnchor="middle">{fmtX(v)}</text>))}
      <text className="c-tick" x={(L + W - R) / 2} y={H - 2} textAnchor="middle">{xLabel}</text>
      <g clipPath={`url(#${clip})`}>
        {phases?.map((ph) => (
          <g key={ph.index}><line className="c-phase" x1={sx(ph.startMs / 1000)} x2={sx(ph.startMs / 1000)} y1={T} y2={H - B} /><text className="c-phase-label" x={sx(ph.startMs / 1000) + 4} y={T + 13}>{ph.name ?? `phase ${ph.index + 1}`}</text></g>
        ))}
        {lines.map((l) => (
          <path key={l.key} className={cx(l.kind === 'desired' ? 'c-target' : 'c-actual', !l.color && `c-${ch}`, l.color && 'cmp-line')} data-testid={l.testid}
            style={l.color ? { stroke: l.color } : undefined} d={linePath(l.xs, l.ys, sx, sy)} />
        ))}
      </g>
    </svg>
  );
}

function DataTable({ caption, lines, zoom, domain }: { caption: string; lines: Line[]; zoom: Zoom; domain: [number, number] }) {
  const lo = domain[0] + zoom.lo * (domain[1] - domain[0]), hi = domain[0] + zoom.hi * (domain[1] - domain[0]);
  const cell = (v: number | null | undefined) => (v == null ? 'gap' : fmtNum(v));
  // each series has its own x column: series may be sampled at different coordinates, never assume simultaneity
  const n = Math.max(...lines.map((l) => l.xs.length));
  const idx = Array.from({ length: n }, (_, i) => i);
  const inWin = (l: Line, i: number) => i < l.xs.length && l.xs[i] >= lo && l.xs[i] <= hi;
  return (
    <div className="scroller hist-table" role="region" aria-label={caption} tabIndex={0}>
      <table className="table"><caption className="values__cap">{caption}</caption>
        <thead><tr>{lines.map((l) => <th key={l.key} colSpan={2}>{l.label}</th>)}</tr>
          <tr>{lines.map((l) => <Fragment key={l.key}><th>x</th><th className="r">value</th></Fragment>)}</tr></thead>
        <tbody>{idx.map((i) => lines.some((l) => inWin(l, i)) ? (
          <tr key={i}>{lines.map((l) => <Fragment key={l.key}>{inWin(l, i) ? <><td>{fmtNum(l.xs[i])}</td><td className="r">{cell(l.ys[i])}</td></> : <><td /><td /></>}</Fragment>)}</tr>) : null)}</tbody>
      </table>
    </div>
  );
}

const direction = (better: string) =>
  better === 'lower' ? 'lower is better' : better === 'higher' ? 'higher is better' : '0 is ideal (signed; closer to 0 is better)';

function MetricCell({ m, details }: { m?: Metric; details: boolean }) {
  if (!m) return <td className="muted">-</td>;
  const meta = `${direction(m.better)} · ${m.coverage == null ? 'coverage unknown' : `coverage ${Math.round(m.coverage * 100)}%`} · ${m.formulaVersion}`;
  if (!m.applicable || m.value == null)
    return <td title={meta}><span className="na">{`N/A — ${m.reason ?? 'not applicable'}`}</span>{details && <small className="md">{meta}</small>}</td>;
  return (
    <td title={meta} className="num">{m.unit === 'fraction' ? m.value.toFixed(2) : `${fmtNum(m.value)} ${unitShort(m.unit)}`}{m.coverage != null && m.coverage < 0.8 && <span className="lowcov"> (low coverage)</span>}{details && <small className="md">{meta}</small>}</td>
  );
}

const mkey = (m: Metric) => `${m.id}|${m.axis ?? ''}`;

function MetricTable({ title, cols, pick, details, sel }: { title: string; cols: RoundResult[]; pick: (r: RoundResult) => Metric[]; details: boolean; sel: number }) {
  const rows = useMemo(() => {
    const seen = new Map<string, Metric>();
    for (const r of cols) for (const m of pick(r)) if (!seen.has(mkey(m))) seen.set(mkey(m), m);
    return [...seen.values()];
  }, [cols, pick]);
  return (
    <section className="hsub">
      <h4 className="hh4">{title}</h4>
      {rows.length === 0 ? <p className="hint">No {title.toLowerCase()} metrics.</p> : (
        <div className="scroller" role="region" aria-label={`${title} metrics by round`} tabIndex={0}>
          <table className="table mtable"><thead><tr><th>Metric</th>{cols.map((r, i) => <th key={`${r.round}.${r.attempt}`} className={cx('num', i === sel && 'is-sel')}>{short(r)}</th>)}</tr></thead>
            <tbody>{rows.map((row) => (
              <tr key={mkey(row)}><th scope="row">{row.label}{row.axis ? ` (${row.axis})` : ''}</th>
                {cols.map((r) => <MetricCell key={`${r.round}.${r.attempt}`} m={pick(r).find((m) => mkey(m) === mkey(row))} details={details} />)}</tr>
            ))}</tbody></table>
        </div>
      )}
    </section>
  );
}

function Spark({ label, unit, better, vals }: { label: string; unit: string; better: string; vals: (number | null)[] }) {
  const id = useId();
  const nums = vals.filter((v): v is number => v != null);
  if (!nums.length) return null;
  let lo = Math.min(...nums), hi = Math.max(...nums);
  if (lo === hi) { lo -= 1; hi += 1; }
  const W = 160, H = 48, sx = (i: number) => 8 + (i * (W - 16)) / Math.max(vals.length - 1, 1), sy = (v: number) => 6 + (1 - (v - lo) / (hi - lo)) * (H - 12);
  const d = linePath(vals.map((_, i) => i), vals, sx, sy);
  return (
    <figure className="spark">
      <svg className="spark__svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-labelledby={`${id}t ${id}d`}>
        <title id={`${id}t`}>{`${label} per round`}</title>
        <desc id={`${id}d`}>{vals.map((v, i) => `round ${i + 1}: ${v == null ? 'no value' : fmtNum(v)}`).join('; ')}</desc>
        <path className="spark__line" d={d} />
        {vals.map((v, i) => (v == null ? null : <circle key={i} className="spark__dot" cx={sx(i)} cy={sy(v)} r={3} />))}
      </svg>
      <figcaption className="hint">{label} ({unitShort(unit) || 'count'}, {direction(better)}); range {fmtNum(Math.min(...nums))} to {fmtNum(Math.max(...nums))}</figcaption>
    </figure>
  );
}

/** One card per recommendation. Apply opens an inline confirm (closed by default); only Confirm applies, and only to the next session. */
function Suggestion({ rec, onApply }: { rec: Recommendation; onApply?: (r: Recommendation) => void }) {
  const [confirming, setConfirming] = useState(false);
  const [applied, setApplied] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const id = useId();
  const close = () => { setConfirming(false); btn.current?.focus(); };
  const ch = rec.change;
  return (
    <article className="hsugg">
      <p className="hsugg__text">{rec.text}</p>
      {ch && onApply && (
        <>
          <div className="hsugg__actions">
            <Button ref={btn} variant="outline" aria-expanded={confirming} aria-controls={id} aria-disabled={applied || undefined} onClick={() => setConfirming(true)}>
              {applied ? 'Applied to next session' : 'Apply to next session'}
            </Button>
            <p className="hint" role="status" aria-label="Suggestion status">{applied ? `The next session uses ${JSON.stringify(ch.to)}. This session's results do not change.` : ''}</p>
          </div>
          {confirming && (
            <div className="confirm" id={id} role="alertdialog" aria-modal="false" aria-labelledby={`${id}-t`}
              onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } }}>
              <p className="confirm__title" id={`${id}-t`}>Change {ch.path} from {JSON.stringify(ch.from)} to {JSON.stringify(ch.to)} for the next session?</p>
              <div className="confirm__actions">
                <Button variant="primary" autoFocus onClick={() => { onApply(rec); setApplied(true); close(); }}>Confirm apply</Button>
                <Button variant="ghost" onClick={close}>Cancel</Button>
              </div>
            </div>
          )}
        </>
      )}
    </article>
  );
}

type Tile = { key: string; label: string; ch?: Axis; m: Metric; sub?: string; subProv?: boolean };
function tilesFor(r: RoundResult, primary: Axis): Tile[] {
  const mae = findM(r.accuracy, MAE_IDS, primary) ?? findM(r.accuracy, ['accuracy']);
  const tol = findM(r.accuracy, TOL_IDS, primary);
  const steerTol = primary !== 'steering' ? r.accuracy.find((m) => TOL_IDS.includes(m.id) && m.axis === 'steering') : undefined;
  const start = findM(r.timing, ['timing.startDelay'], primary) ?? findM(r.timing, ['timing']);
  const end = findM(r.timing, ['timing.endDelay'], primary);
  const out: (Tile | null)[] = [
    mae ? { key: 'mae', label: 'Mean abs. error', ch: primary, m: mae, sub: 'lower is better' } : null,
    tol ? { key: 'tol', label: 'Within tolerance', ch: primary, m: tol, sub: usable(steerTol) ? `steering ${steerTol.value.toFixed(2)}` : undefined, subProv: usable(steerTol) } : null,
    start ? { key: 'start', label: 'Start delay', m: start } : null,
    end ? { key: 'end', label: 'End delay', m: end } : null,
  ];
  return out.filter((t): t is Tile => t !== null);
}
const when = (v: number) => (v > 0 ? 'late' : v < 0 ? 'early' : 'on time');
const Prov = () => <Badge tone="sim" className="prov">provisional</Badge>;
function tileValue(t: Tile): { v: string; unit?: string; sub?: string } {
  const m = t.m;
  if (!usable(m)) return { v: 'N/A', sub: m.reason ?? 'not applicable' };
  if (t.key === 'tol') return { v: m.value.toFixed(2), sub: t.sub };
  if (t.key === 'start' || t.key === 'end') {
    const ms = Math.round(m.value * 1000);
    return { v: `${ms > 0 ? '+' : ''}${ms}`, unit: 'ms', sub: when(ms) };
  }
  return { v: fmtNum(m.value), unit: unitShort(m.unit), sub: t.sub };
}

/**
 * label: the region's accessible name; past sessions pass their own so several can coexist.
 * charts: how many rounds, from the first, have their chart data; a phone gets it after the numbers.
 */
export function ResultsView({ results, onApplyRecommendation, label = 'Session results', charts = Infinity }: { results: SessionResults; onApplyRecommendation?: (rec: Recommendation) => void; label?: string; charts?: number }) {
  const [idx, setIdx] = useState(0);
  const [filtered, setFiltered] = useState(false);
  const [mode, setMode] = useState<XMode>('norm');
  const [zoom, setZoom] = useState<Zoom>({ lo: 0, hi: 1 });
  const [table, setTable] = useState(false);
  const [details, setDetails] = useState(false);
  const [ovAxis, setOvAxis] = useState<Axis>('brake');
  const [ovMode, setOvMode] = useState<XMode>('time');
  const [ovRounds, setOvRounds] = useState<number[]>([]);
  const [entering, setEntering] = useState(true); // entry motion plays once per results view
  const ids = useId();
  const rounds = results.rounds;
  const sel = Math.min(idx, rounds.length - 1);
  const round = rounds[sel];

  const level = Math.round(1 / (zoom.hi - zoom.lo));
  const zoomTo = (f: number) => setZoom((z) => {
    const span = Math.min(1, Math.max(1 / 16, (z.hi - z.lo) * f)), c = (z.lo + z.hi) / 2;
    const lo = Math.min(Math.max(c - span / 2, 0), 1 - span);
    return { lo, hi: lo + span };
  });
  const pan = (dir: number) => setZoom((z) => {
    const s = z.hi - z.lo, lo = Math.min(Math.max(z.lo + dir * s * 0.25, 0), 1 - s);
    return { lo, hi: lo + s };
  });
  const reset = () => setZoom({ lo: 0, hi: 1 });
  const onKey = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === '+' || e.key === '=') zoomTo(0.5);
    else if (e.key === '-' || e.key === '_') zoomTo(2);
    else if (e.key === 'ArrowLeft') pan(-1);
    else if (e.key === 'ArrowRight') pan(1);
    else if (e.key === '0') reset();
    else return;
    e.preventDefault();
  };

  // The headline channel: the first one with a usable mean error in any round (the list's MAE column and the first tile).
  const primary = useMemo<Axis>(() => AXES.find((a) => rounds.some((r) => usable(findM(r.accuracy, MAE_IDS, a)))) ?? AXES.find((a) => rounds.some((r) => r.display[a])) ?? 'brake', [rounds]);

  const eff: XMode = round?.selfPaced ? mode : 'time';
  const panels = round ? AXES.map((a) => ({ axis: a, data: roundLines(round, a, eff, filtered) })) : [];

  // overlay series
  const ov = ovRounds.map((i) => rounds[i]).filter(Boolean).flatMap((r) => {
    const d = roundLines(r, ovAxis, ovMode, filtered);
    if (!d) return [];
    const a = d.lines.find((l) => l.kind === 'actual')!;
    return [{ r, byDuration: d.byDuration, domain: d.domain, line: { ...a, key: `o${r.round}.${r.attempt}`, label: `Round ${r.round}.${r.attempt}`, color: slot(r), testid: `overlay-path-r${r.round}` } as Line, desired: d.lines.find((l) => l.kind === 'desired') }];
  });
  const ovDomain: [number, number] = [0, Math.max(...ov.map((o) => o.domain[1]), ovMode === 'norm' ? 1 : 0.001)];
  const ovDesired = ov.find((o) => o.desired)?.desired;
  const ovLines: Line[] = [...(ovDesired ? [{ ...ovDesired, label: 'Desired (first selected round)' }] : []), ...ov.map((o) => o.line)];

  // trends: first metric per category/axis, matched by id across rounds
  const trends = useMemo(() => {
    const out: { label: string; unit: string; better: string; vals: (number | null)[] }[] = [];
    const seen = new Set<string>();
    for (const cat of ['accuracy', 'smoothness', 'timing'] as const)
      for (const r of rounds) for (const m of r[cat]) {
        const k = `${cat}|${m.axis ?? ''}`;
        if (seen.has(k)) continue;
        seen.add(k);
        out.push({ label: `${cat} - ${m.label}${m.axis ? ` (${m.axis})` : ''}`, unit: m.unit, better: m.better,
          vals: rounds.map((rr) => { const x = rr[cat].find((y) => mkey(y) === mkey(m)); return x && x.applicable ? x.value : null; }) });
      }
    return out;
  }, [rounds]);

  const pickers = useMemo(() => ({ accuracy: (r: RoundResult) => r.accuracy, smoothness: (r: RoundResult) => r.smoothness, timing: (r: RoundResult) => r.timing }), []);

  if (!round) return <section className="hist" aria-label={label}><p className="lede">No rounds recorded.</p></section>;
  const xLabel = (d: NonNullable<ReturnType<typeof roundLines>>) => (d.norm ? (d.byDuration ? 'Progress (normalized by round duration)' : 'Progress (normalized over measured round duration)') : 'Time (s)');
  const drillName = results.drill?.name ?? (results.mode === 'freeform' ? 'Freeform' : 'Guided drill');
  const completed = rounds.filter((r) => r.outcome.startsWith('completed')).length;
  const tiles = tilesFor(round, primary);
  const scored = round.accuracy.length + round.smoothness.length + round.timing.length > 0;
  const out = outcome(round);
  const atMin = level <= 1, atMax = zoom.hi - zoom.lo <= 1 / 16 + 1e-9;
  const choose = (i: number) => { setIdx(i); reset(); };
  let reveal = 0;
  const rv = (last = false) => ({ 'data-reveal': last ? 'last' : '', style: { '--i': reveal++ } as CSSProperties });

  return (
    <section className={cx('hist', entering && 'is-entering')} aria-label={label}
      onAnimationEnd={(e) => { if ((e.target as HTMLElement).dataset.reveal === 'last') setEntering(false); }}>
      <div className="hhead">
        <p className="lede">Review only, not needed while driving.</p>
        <p className="hsess">{drillName}. {rounds.length} {rounds.length === 1 ? 'attempt' : 'attempts'}, {completed} completed.</p>
      </div>

      <div className="hfocus">
        <section className="hlaps" aria-labelledby={`${ids}-laps`} {...rv()}>
          <div className="hlaps__head">
            <h2 id={`${ids}-laps`} className="hh2">Rounds</h2>
            <span className="hlaps__col" aria-hidden="true"><span className={`ch ch--${LETTER[primary]}`}>{LETTER[primary].toUpperCase()}</span> MAE{primary === 'steering' && <Prov />}</span>
          </div>
          <ol className="hlaps__list" aria-label="Choose a round">
            {rounds.map((r, i) => {
              const o = outcome(r);
              const m = findM(r.accuracy, MAE_IDS, primary);
              return (
                <li key={`${r.round}.${r.attempt}`}>
                  <button type="button" className={cx('lap', `lap--${o.tone}`)} aria-current={i === sel ? 'true' : undefined} data-outcome={r.outcome} onClick={() => choose(i)}>
                    <span className="lap__id num">{short(r)}</span>
                    <span className="sr-only"> (round {r.round}, attempt {r.attempt}), </span>
                    <span className={`lap__out lap__out--${o.tone}`}><span className="lamp" aria-hidden="true" />{o.word}</span>
                    <span className="lap__mae">
                      {usable(m) ? <><span className="num">{fmtNum(m.value)}</span><small>{unitShort(m.unit)}</small></> : <span className="muted">n/a</span>}
                      <span className="sr-only">, {primary} mean error{primary === 'steering' ? ' (provisional)' : ''}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </section>

        <section className="hchart" aria-labelledby={`${ids}-round`} {...rv()}>
          <div className="hchart__head">
            <h2 id={`${ids}-round`} className="hh2 hchart__title"><span className="num">{short(round)}</span><span className="sr-only">, {out.word}</span></h2>
            <span className={`lap__out lap__out--${out.tone}`} aria-hidden="true"><span className="lamp" />{out.word}</span>
            <div className="hzoom" role="group" aria-label="Zoom and pan">
              <button type="button" className="hkey" aria-label="Zoom out" title="Zoom out" aria-keyshortcuts="-" aria-disabled={atMin || undefined} onClick={() => !atMin && zoomTo(2)}>&minus;</button>
              <button type="button" className="hkey" aria-label="Zoom in" title="Zoom in" aria-keyshortcuts="+" aria-disabled={atMax || undefined} onClick={() => !atMax && zoomTo(0.5)}>+</button>
              <button type="button" className="hkey" aria-label="Pan left" title="Pan left" aria-keyshortcuts="ArrowLeft" aria-disabled={zoom.lo <= 0 || undefined} onClick={() => pan(-1)}>
                <svg className="hkey__arrow" viewBox="0 0 16 16" aria-hidden="true"><path d="M10 4 L4 8 L10 12 M4 8 H13" /></svg>
              </button>
              <button type="button" className="hkey" aria-label="Pan right" title="Pan right" aria-keyshortcuts="ArrowRight" aria-disabled={zoom.hi >= 1 || undefined} onClick={() => pan(1)}>
                <svg className="hkey__arrow" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 4 L12 8 L6 12 M12 8 H3" /></svg>
              </button>
              <button type="button" className="hkey" aria-label="Reset zoom" title="Reset zoom" aria-keyshortcuts="0" aria-disabled={atMin || undefined} onClick={reset}>0</button>
              <span className="hzoom__level num" role="status" aria-label="Zoom">{level}x</span>
            </div>
          </div>
          <div className="hplot" role="group" aria-label="Input charts. Plus and minus zoom, arrows pan, 0 resets." aria-keyshortcuts="+ - ArrowLeft ArrowRight 0" tabIndex={0} onKeyDown={onKey}>
            {sel >= charts ? <p className="hint">Loading the charts.</p> : panels.map(({ axis, data }) => data ? (
              <div key={axis} className="hpanel">
                <p className="hpanel__name"><span className={`ch ch--${LETTER[axis]}`} aria-hidden="true">{LETTER[axis].toUpperCase()}</span>{NAME[axis]} <span className="muted">({UNIT[axis]})</span></p>
                {data.note && <p className="hint">{data.note}</p>}
                <Chart axis={axis} lines={data.lines} domain={data.domain} zoom={zoom} xLabel={xLabel(data)}
                  phases={data.norm ? undefined : round.phases} title={`${axis} ${data.lines.some((l) => l.kind === 'desired') ? 'desired vs actual' : 'actual'}, ${roundLabel(round)}`} />
              </div>
            ) : <p key={axis} className="hint hpanel__none"><span className={`ch ch--${LETTER[axis]}`} aria-hidden="true">{LETTER[axis].toUpperCase()}</span>{NAME[axis]}: no data for this round.</p>)}
          </div>
          <ul className="legend" aria-label="Legend">
            <li><svg className="legend__sw" viewBox="0 0 24 8" aria-hidden="true"><line className="lg-target" x1="0" y1="4" x2="24" y2="4" /></svg>Desired</li>
            <li><svg className="legend__sw" viewBox="0 0 24 8" aria-hidden="true"><line className="lg-actual" x1="0" y1="4" x2="24" y2="4" /></svg>Actual</li>
            <li>Gaps: no valid sample</li>
          </ul>
          <Disclosure summary="Chart tools" className="htools">
            <div className="htools__row">
              <Switch label="Filtered trace" checked={filtered} onChange={setFiltered} />
              <p className="hint" role="status" aria-label="Trace source">{filtered ? 'Showing filtered input (smoothing used for the smoothness metric)' : 'Showing raw input'}</p>
            </div>
            <div className="htools__row">
              <Switch label="Data table" checked={table} onChange={setTable} />
              <p className="hint">Keys on the chart: <kbd className="kbd">+</kbd> <kbd className="kbd">-</kbd> zoom, <kbd className="kbd">Left</kbd> <kbd className="kbd">Right</kbd> pan, <kbd className="kbd">0</kbd> reset.</p>
            </div>
            {round.selfPaced && (
              <SegmentedControl legend="Horizontal axis" name={`${ids}-xmode`} value={mode} onChange={setMode}
                options={[{ value: 'norm', label: 'Normalized progress' }, { value: 'time', label: 'Raw time' }]} />
            )}
            {table && panels.map(({ axis, data }) => data && <DataTable key={axis} caption={`${axis} values, ${roundLabel(round)}`} lines={data.lines} zoom={zoom} domain={data.domain} />)}
          </Disclosure>
        </section>
      </div>

      {scored ? (
        tiles.length > 0 && (
          <dl className="htiles" role="group" aria-label="Selected round" {...rv()}>
            {tiles.map((t) => {
              const v = tileValue(t);
              const na = v.v === 'N/A';
              return (
                <div key={t.key} className={cx('htile', na && 'is-na')} title={na ? v.sub : undefined}>
                  <dt>
                    {t.ch && <><span className={`ch ch--${LETTER[t.ch]}`} aria-hidden="true">{LETTER[t.ch].toUpperCase()}</span><span className="sr-only">{NAME[t.ch]} </span></>}
                    <span>{t.label}</span>{t.ch === 'steering' && <Prov />}
                  </dt>
                  <dd><span className="htile__v num">{v.v}</span>{v.unit && <small>{v.unit}</small>}</dd>
                  {v.sub && <dd className="htile__sub"><span>{v.sub}</span>{t.subProv && !na && <Prov />}</dd>}
                </div>
              );
            })}
          </dl>
        )
      ) : <p className="hint htiles__note">Not measured: {out.word}.</p>}

      <section className="hsuggs" aria-labelledby={`${ids}-sugg`} {...rv()}>
        <h2 id={`${ids}-sugg`} className="hh2">Suggestions</h2>
        <p className="hint">Based on this session only.{onApplyRecommendation && ' Nothing changes unless you apply it.'}</p>
        {results.recommendations.length === 0 ? <p className="muted">No suggestions.</p>
          : results.recommendations.map((r) => <Suggestion key={r.id} rec={r} onApply={onApplyRecommendation} />)}
      </section>

      <div {...rv(true)}>
      <Disclosure className="hmore" summary={<><span className="hh2">More detail</span><span className="hmore__what">All metrics, compare rounds, trends</span></>}>
        {/* a div, not a section: each metric group below is its own section (tests find a group by its heading) */}
        <div className="hsub">
          <h3 className="hh3">All metrics</h3>
          <p className="hint">Each measure stands alone; there is no combined total. N/A: the measure does not apply.</p>
          <Switch label="Metric details (direction, coverage, formula)" checked={details} onChange={setDetails} />
          <MetricTable title="Accuracy" cols={rounds} pick={pickers.accuracy} details={details} sel={sel} />
          <MetricTable title="Smoothness" cols={rounds} pick={pickers.smoothness} details={details} sel={sel} />
          <MetricTable title="Timing" cols={rounds} pick={pickers.timing} details={details} sel={sel} />
          <section className="hsub">
            <h4 className="hh4">Consistency</h4>
            <div className="scroller" role="region" aria-label="Consistency metrics" tabIndex={0}>
              <table className="table mtable"><thead><tr><th>Metric (whole session)</th><th>Value</th></tr></thead>
                <tbody>{results.consistency.map((m) => <tr key={mkey(m)}><th scope="row">{m.label}{m.axis ? ` (${m.axis})` : ''}</th><MetricCell m={m} details={details} /></tr>)}</tbody></table>
            </div>
          </section>
        </div>

        <section className="hsub" aria-labelledby={`${ids}-cmp`}>
          <h3 id={`${ids}-cmp`} className="hh3">Compare rounds (one channel)</h3>
          <div className="cmp__bar">
            <SegmentedControl legend="Channel" name={`${ids}-ovaxis`} value={ovAxis} onChange={setOvAxis} options={AXES.map((a) => ({ value: a, label: NAME[a] }))} />
            <SegmentedControl legend="Horizontal axis" name={`${ids}-ovmode`} value={ovMode} onChange={setOvMode}
              options={[{ value: 'time', label: 'Time (s)' }, { value: 'norm', label: 'Normalized progress' }]} />
          </div>
          <fieldset className="cmp__rounds">
            <legend className="label">Rounds</legend>
            {rounds.map((r, i) => (
              <label key={i} className={cx('cmp__chk', ovRounds.includes(i) && 'is-on')}>
                <input type="checkbox" aria-label={`Overlay round ${r.round}${r.attempt > 1 ? ` attempt ${r.attempt}` : ''}`} checked={ovRounds.includes(i)}
                  onChange={(e) => setOvRounds((s) => (e.target.checked ? [...s, i] : s.filter((x) => x !== i)))} />
                <span className="cmp__sw" aria-hidden="true" style={{ background: slot(r) } as CSSProperties} />
                <span className="num">{short(r)}</span>
              </label>
            ))}
          </fieldset>
          {ov.length > 0 && (
            <>
              <Chart axis={ovAxis} lines={ovLines} domain={ovDomain} zoom={zoom} className="chart--cmp"
                xLabel={ovMode === 'norm' ? (ov.some((o) => o.byDuration) ? 'Progress (normalized by round duration)' : 'Progress (normalized over measured round duration)') : 'Time (s)'} title={`${ovAxis} overlay of ${ov.length} rounds`} />
              {table && <DataTable caption={`${ovAxis} overlay values`} lines={ovLines} zoom={zoom} domain={ovDomain} />}
            </>
          )}
        </section>

        <section className="hsub" aria-labelledby={`${ids}-trends`}>
          <h3 id={`${ids}-trends`} className="hh3">Session trends</h3>
          <div className="trends">{trends.map((t) => <Spark key={t.label} {...t} />)}</div>
        </section>
      </Disclosure>
      </div>
    </section>
  );
}
