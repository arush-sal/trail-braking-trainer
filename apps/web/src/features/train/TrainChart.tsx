// Train chart (DESIGN.md sections 3-5): custom SVG, not a chart library. The static layer (lanes,
// grid, ticks, phase bands, dashed target, tolerance band) is React-rendered on layout changes; the
// live layer (actual lines, playhead, riding labels) is written per animation frame as SVG
// attributes from the trace buffer. The rAF loop only reads: it stops when the view is hidden or
// the tab is in the background and never drives ingestion, the core or audio.
import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { Axis } from '../../input/types';
import type { DrillDefinition } from '../../wasm/sessionBridge';
import { phaseLabel, phaseStarts } from './instruction';
import { LED_ZONES, ledStates, type Deviation } from './live';
import type { Trace } from './trace';

export type TargetCurve = { x: number[]; values: Partial<Record<Axis, number[]>> };
export type ChartProps = {
  channels: Axis[];
  /** Timed drill for phase bands; null for freeform / self-paced. */
  drill: DrillDefinition | null;
  /** Round length in ms; null grows with the trace (self-paced). */
  durationMs: number | null;
  /** Desired trajectory from the core (bridge.previewSamples); null = use the trace's target samples. */
  targetCurve: TargetCurve | null;
  tolerance: Partial<Record<Axis, number>>;
  trace: Trace;
  /** The Train view is visible (rAF runs only then). */
  live: boolean;
  /** live: at the trace's last time; zero: at 0 (idle, countdown); none: hidden (rest, complete). */
  playhead: 'live' | 'zero' | 'none';
  currentPhase: number;
};

type Lane = { id: Axis; cls: string; min: number; max: number; grid: number[]; label: string; weight: number; signed?: boolean };
const LANES: Record<Axis, Lane> = {
  brake: { id: 'brake', cls: 'c-b', min: 0, max: 100, grid: [0, 25, 50, 75, 100], label: 'Brake %', weight: 3 },
  steering: { id: 'steering', cls: 'c-s', min: -100, max: 100, grid: [-50, 0, 50], label: 'Steering %', weight: 2, signed: true },
  throttle: { id: 'throttle', cls: 'c-t', min: 0, max: 100, grid: [0, 50, 100], label: 'Throttle %', weight: 2 },
};
const LETTER: Record<Axis, string> = { brake: 'B', steering: 'S', throttle: 'T' };
const NAME: Record<Axis, string> = { brake: 'brake', steering: 'steering', throttle: 'throttle' };
const PAD_L = 34, PAD_R = 10, AXIS = 26, GAP = 10;
const fmtTick = (l: Lane, v: number) => (l.signed && v > 0 ? `+${v}` : `${v}`);
const sv = (a: Axis, v: number) => { const r = Math.round(v * 100); return a === 'steering' && r > 0 ? `+${r}` : `${r}`; };

/** Collision avoidance for riding labels: y = desired centre (px); returns the items adjusted. */
export function placeLabels<T extends { y: number; h: number }>(items: T[], lo: number, hi: number, gap = 4): T[] {
  const s = [...items].sort((a, b) => a.y - b.y);
  for (let i = 0; i < s.length; i++) {
    const min = i ? s[i - 1]!.y + (s[i - 1]!.h + s[i]!.h) / 2 + gap : lo + s[i]!.h / 2;
    if (s[i]!.y < min) s[i]!.y = min;
  }
  for (let i = s.length - 1; i >= 0; i--) {
    const max = i < s.length - 1 ? s[i + 1]!.y - (s[i + 1]!.h + s[i]!.h) / 2 - gap : hi - s[i]!.h / 2;
    if (s[i]!.y > max) s[i]!.y = max;
  }
  return items;
}

type Geo = { W: number; H: number; top: number; bottom: number; lanes: (Lane & { y0: number; h: number })[]; D: number };
function geometry(W: number, H: number, channels: Axis[], phases: boolean, D: number): Geo {
  const ls = (['brake', 'steering', 'throttle'] as Axis[]).filter((a) => channels.includes(a)).map((a) => LANES[a]);
  const top = phases ? 22 : 6;
  const avail = H - top - AXIS - GAP * Math.max(0, ls.length - 1);
  const tw = ls.reduce((s, l) => s + l.weight, 0) || 1;
  let cur = top;
  const lanes = ls.map((l) => { const h = (avail * l.weight) / tw; const g = { ...l, y0: cur, h }; cur += h + GAP; return g; });
  return { W, H, top, bottom: cur - GAP, lanes, D };
}
const xOf = (g: Geo, t: number) => PAD_L + (t / g.D) * (g.W - PAD_L - PAD_R);
const yOf = (l: Geo['lanes'][number], v: number) => l.y0 + (1 - (v - l.min) / (l.max - l.min)) * l.h;

function pathD(g: Geo, l: Geo['lanes'][number], ts: number[], vs: (number | null)[]) {
  let d = '';
  let pen = false;
  for (let i = 0; i < ts.length; i++) {
    const v = vs[i];
    if (v === null || v === undefined) { pen = false; continue; }
    d += `${pen ? 'L' : 'M'}${xOf(g, ts[i]!).toFixed(1)} ${yOf(l, v * 100).toFixed(1)}`;
    pen = true;
  }
  return d;
}
/** Append-only path cache: per frame only the new samples are formatted, unless the geometry or the trace was reset. */
type PathCache = { key: string; n: number; lastT: number; d: string; pen: boolean };
const newCache = (): PathCache => ({ key: '', n: 0, lastT: -1, d: '', pen: false });
function appendPath(c: PathCache, key: string, g: Geo, l: Geo['lanes'][number], ts: number[], vs: (number | null)[]) {
  if (c.key !== key || ts.length < c.n || (c.n > 0 && ts[c.n - 1] !== c.lastT)) Object.assign(c, newCache(), { key });
  for (let i = c.n; i < ts.length; i++) {
    const v = vs[i];
    if (v === null || v === undefined) { c.pen = false; continue; }
    c.d += `${c.pen ? 'L' : 'M'}${xOf(g, ts[i]!).toFixed(1)} ${yOf(l, v * 100).toFixed(1)}`;
    c.pen = true;
  }
  c.n = ts.length;
  c.lastT = ts.at(-1) ?? -1;
  return c.d;
}
// ponytail: fixed 30 fps cap for the live layer (10 fps under reduced motion); raise if traces look steppy.
const FRAME_MS = 33;
const REDUCED_FRAME_MS = 100;

function ticksX(D: number) {
  const step = D <= 6000 ? 1000 : D <= 12000 ? 2000 : 5000;
  const out: number[] = [];
  for (let t = 0; t <= D + 1; t += step) out.push(t);
  return out;
}

/** Fallback size before layout (jsdom, or a hidden view): corrected by the ResizeObserver. */
const DEFAULT = { W: 880, H: 360 };

/** Memoized: the parent re-renders at 10 Hz; the static layer only changes with its props. */
export const TrainChart = memo(function TrainChart(p: ChartProps) {
  const svg = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState(DEFAULT);
  const titleId = useId();
  const tipId = useId();
  const [grow, setGrow] = useState(10000); // self-paced domain, grows in 5 s steps
  const D = p.durationMs ?? grow;
  const phases = p.drill && p.drill.timing === 'timed' ? p.drill.phases : [];
  const g = useMemo(() => geometry(size.W, size.H, p.channels, phases.length > 0, D), [size, p.channels, phases.length, D]);

  useLayoutEffect(() => {
    const el = svg.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      if (r.width && r.height) setSize((s) => (Math.round(r.width) === s.W && Math.round(r.height) === s.H ? s : { W: Math.round(r.width), H: Math.round(r.height) }));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Live layer: refs written per frame.
  const live = useRef({ g, props: p, key: '' });
  useLayoutEffect(() => { live.current.g = g; live.current.props = p; });
  const actualRefs = useRef<Partial<Record<Axis, SVGPathElement | null>>>({});
  const targetRefs = useRef<Partial<Record<Axis, SVGPathElement | null>>>({});
  const labelRefs = useRef<Partial<Record<Axis, SVGGElement | null>>>({});
  const head = useRef<SVGGElement>(null);
  const future = useRef<SVGRectElement>(null);
  const caches = useRef(new Map<string, PathCache>());
  const cache = (k: string) => { let c = caches.current.get(k); if (!c) caches.current.set(k, (c = newCache())); return c; };

  useEffect(() => {
    if (!p.live) return;
    let raf = 0;
    const minGap = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? REDUCED_FRAME_MS : FRAME_MS;
    const geoOf = (g: Geo) => `${g.W}|${g.H}|${g.D}|${g.lanes.map((l) => l.id).join()}`;
    const keyOf = () => { const { g, props } = live.current; return `${props.trace.version}|${geoOf(g)}|${props.playhead}|${!!props.targetCurve}`; };
    const draw = () => {
      const { g, props } = live.current;
      const tr = props.trace;
      const geo = geoOf(g);
      const key = keyOf();
      if (key === live.current.key) return;
      live.current.key = key;
      const last = tr.last();
      if (props.durationMs === null && last && last.t + 2000 > g.D) setGrow(Math.ceil((last.t + 2000) / 5000) * 5000);
      for (const l of g.lanes) {
        actualRefs.current[l.id]?.setAttribute('d', appendPath(cache(`a${l.id}`), geo, g, l, tr.t, tr.actual[l.id]));
        if (!props.targetCurve) targetRefs.current[l.id]?.setAttribute('d', appendPath(cache(`t${l.id}`), geo, g, l, tr.t, tr.target[l.id]));
        const lab = labelRefs.current[l.id];
        if (!lab) continue;
        const a = last?.actual[l.id];
        const show = props.playhead !== 'none' && last && a !== null && a !== undefined;
        lab.classList.toggle('is-hidden', !show);
        if (!show) continue;
        const tg = last.target[l.id];
        const text = `${LETTER[l.id]} ${tg === null ? '' : `${sv(l.id, tg)} / `}${sv(l.id, a)}`;
        const w = 12 + text.length * 7.4;
        const px = xOf(g, last.t), py = yOf(l, a * 100);
        const [pl] = placeLabels([{ y: py, h: 20 }], l.y0 + 2, l.y0 + l.h - 2, 3);
        let lx = px + 10;
        if (lx + w > g.W - 2) lx = px - 10 - w;
        const [dot, rect, txt] = lab.children as unknown as [SVGCircleElement, SVGRectElement, SVGTextElement];
        dot.setAttribute('cx', px.toFixed(1)); dot.setAttribute('cy', py.toFixed(1));
        rect.setAttribute('x', lx.toFixed(1)); rect.setAttribute('y', (pl!.y - 10).toFixed(1)); rect.setAttribute('width', w.toFixed(1));
        txt.setAttribute('x', (lx + 6).toFixed(1)); txt.setAttribute('y', (pl!.y + 5).toFixed(1));
        if (txt.textContent !== text) txt.textContent = text;
      }
      const t = props.playhead === 'live' ? (last?.t ?? 0) : 0;
      const hidden = props.playhead === 'none';
      head.current?.classList.toggle('is-hidden', hidden);
      future.current?.classList.toggle('is-hidden', hidden);
      if (hidden || !head.current) return;
      const x = xOf(g, Math.min(t, g.D));
      const [line, knob, tag] = head.current.children as unknown as [SVGLineElement, SVGPathElement, SVGGElement];
      line.setAttribute('x1', x.toFixed(1)); line.setAttribute('x2', x.toFixed(1)); line.setAttribute('y1', `${g.top - 4}`); line.setAttribute('y2', g.bottom.toFixed(1));
      knob.setAttribute('d', `M${x.toFixed(1)} ${g.top} l-5 -7 h10 z`);
      const label = `${(t / 1000).toFixed(1)} s`;
      const w = 14 + label.length * 7.2, cx = Math.max(PAD_L + w / 2, Math.min(g.W - w / 2, x));
      const [rect, text] = tag.children as unknown as [SVGRectElement, SVGTextElement];
      rect.setAttribute('x', (cx - w / 2).toFixed(1)); rect.setAttribute('width', w.toFixed(1)); rect.setAttribute('y', (g.bottom + 4).toFixed(1));
      text.setAttribute('x', cx.toFixed(1)); text.setAttribute('y', (g.bottom + 18.5).toFixed(1));
      if (text.textContent !== label) text.textContent = label;
      future.current?.setAttribute('x', x.toFixed(1));
      future.current?.setAttribute('width', Math.max(0, xOf(g, g.D) - x).toFixed(1));
    };
    // A timer asks for at most one animation frame per FRAME_MS, so the renderer is not kept producing
    // 60 Hz frames (an always-on rAF loop starved the input and session timers under CPU load).
    const kick = () => {
      if (raf || document.visibilityState === 'hidden' || keyOf() === live.current.key) return; // nothing new: no frame
      raf = requestAnimationFrame(() => { raf = 0; draw(); });
    };
    live.current.key = '';
    kick();
    const id = setInterval(kick, minGap);
    return () => { clearInterval(id); cancelAnimationFrame(raf); };
  }, [p.live]);

  const x0 = xOf(g, 0), x1 = xOf(g, g.D);
  const starts = p.drill ? phaseStarts(p.drill) : [];
  const steerLane = g.lanes.find((l) => l.id === 'steering');
  const tc = p.targetCurve;
  const names = g.lanes.map((l) => NAME[l.id]).join(' and ');
  return (
    <div className="chartp__plot">
      <svg ref={svg} className="chart" viewBox={`0 0 ${g.W} ${g.H}`} role="img" aria-labelledby={titleId}>
        <title id={titleId}>{`Target vs actual, ${names}. Dashed lines are the target, solid lines are your input.`}</title>
        <g className="c-static">
          {g.lanes.map((l) => (
            <g key={l.id}>
              <rect className="c-plot" x={x0} y={l.y0} width={x1 - x0} height={l.h} rx={4} />
              {l.grid.map((v) => <line key={v} className={v === 0 && l.min < 0 ? 'c-grid c-grid--zero' : 'c-grid'} x1={x0} x2={x1} y1={yOf(l, v)} y2={yOf(l, v)} />)}
              {l.grid.map((v) => <text key={`t${v}`} className="c-tick" x={x0 - 6} y={yOf(l, v) + 4} textAnchor="end">{fmtTick(l, v)}</text>)}
              <text className="c-lane" x={x0 + 8} y={l.y0 + 15}>{l.label}</text>
            </g>
          ))}
          {ticksX(g.D).map((t, i, a) => (
            <text key={t} className="c-tick" x={xOf(g, t)} y={g.bottom + 16} textAnchor={i === 0 ? 'start' : i === a.length - 1 ? 'end' : 'middle'}>
              {i === a.length - 1 ? `${t / 1000} s` : t / 1000}
            </text>
          ))}
          {phases.map((ph, i) => {
            const a = starts[i]!, b = a + (ph.durationMs ?? 0);
            const full = `Phase ${i + 1}: ${phaseLabel(ph)}`;
            const fits = xOf(g, b) - xOf(g, a) >= full.length * 7 + 12;
            return (
              <g key={i}>
                {i > 0 && <line className="c-phase" x1={xOf(g, a)} x2={xOf(g, a)} y1={g.top - 6} y2={g.bottom} />}
                <text className={i === p.currentPhase ? 'c-phase-label is-current' : 'c-phase-label'} x={(xOf(g, a) + xOf(g, b)) / 2} y={13} textAnchor="middle">
                  {fits ? full : `P${i + 1}`}
                </text>
              </g>
            );
          })}
        </g>
        <g className="c-bands">
          {tc && g.lanes.map((l) => {
            const vs = tc.values[l.id];
            const tol = (p.tolerance[l.id] ?? 0) * 100;
            if (!vs || !tol) return null;
            const up = tc.x.map((t, i) => `${xOf(g, t).toFixed(1)},${yOf(l, Math.min(l.max, vs[i]! * 100 + tol)).toFixed(1)}`);
            const dn = tc.x.map((t, i) => `${xOf(g, t).toFixed(1)},${yOf(l, Math.max(l.min, vs[i]! * 100 - tol)).toFixed(1)}`).reverse();
            return <polygon key={l.id} className="c-band" points={[...up, ...dn].join(' ')} />;
          })}
        </g>
        <g className="c-lines">
          {g.lanes.map((l) => (
            <path key={`t${l.id}`} ref={(el) => { targetRefs.current[l.id] = el; }} className={`c-target ${l.cls}`}
              d={tc?.values[l.id] ? pathD(g, l, tc.x, tc.values[l.id]!) : undefined} />
          ))}
        </g>
      </svg>
      {/* Live layer: its own SVG (and compositing layer) so per-frame writes never re-raster the static chart. */}
      <svg className="chart chart--live" viewBox={`0 0 ${g.W} ${g.H}`} aria-hidden="true" focusable="false">
        <rect ref={future} className="c-futurefill" x={x1} y={g.top} width={0} height={Math.max(0, g.bottom - g.top)} />
        <g className="c-lines">
          {g.lanes.map((l) => <path key={`a${l.id}`} ref={(el) => { actualRefs.current[l.id] = el; }} className={`c-actual ${l.cls}`} />)}
        </g>
        <g className="c-top">
          <g ref={head} className="c-head">
            <line className="c-playhead" />
            <path className="c-playhead-knob" />
            <g className="c-playhead-label"><rect rx={4} height={20} /><text textAnchor="middle" /></g>
          </g>
          {g.lanes.map((l) => (
            <g key={l.id} ref={(el) => { labelRefs.current[l.id] = el; }} className={`c-label c-label--${LETTER[l.id].toLowerCase()} is-hidden`}>
              <circle r={4} className="c-dot" /><rect rx={4} height={20} /><text />
            </g>
          ))}
        </g>
      </svg>
      {steerLane && (
        <span className="tip lane-tip" style={{ '--x': `${PAD_L + 8 + 86}px`, '--y': `${Math.round(steerLane.y0 + 1)}px` } as CSSProperties}>
          <button type="button" className="lane-tip__btn" aria-describedby={tipId}>provisional</button>
          <span className="tip__body" role="tooltip" id={tipId}>The steering scale is provisional until a real wheel is calibrated.</span>
        </span>
      )}
    </div>
  );
});

/** Chart header: the signed deviation plus in tolerance / outside, and the 15-LED strip (aria-hidden). */
export function DeviationHeader({ dev, overlap }: { dev: Deviation | null; overlap: boolean }) {
  const leds = ledStates(dev?.pp ?? null, overlap);
  return (
    <div className="chartp__head" data-dev={dev ? (dev.inTol ? 'in' : 'out') : 'none'}>
      {dev && (
        <p className="readout">
          <span className="readout__v num">{`${dev.pp > 0 ? '+' : ''}${dev.pp} pp`}</span>
          <span className="readout__s">{dev.inTol ? 'in tolerance' : 'outside'}</span>
          <span className="readout__l">{`${dev.axis[0]!.toUpperCase()}${dev.axis.slice(1)} vs target`}</span>
        </p>
      )}
      {overlap && <p className="overlap">Overlap: brake and throttle both pressed</p>}
      <span className="leds" aria-hidden="true" hidden={!dev && !overlap}>
        {leds.map((l, i) => <span key={i} className="led" data-z={LED_ZONES[i]} data-l={l || undefined} />)}
      </span>
    </div>
  );
}
