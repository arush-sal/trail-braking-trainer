// Train Inputs (DESIGN.md section 5): drill channels only (throttle also appears on overlap), a
// pedal gauge with a target notch for brake/throttle, a wheel dial for steering, and big tabular
// values. Unavailable reads n/a, never 0 (R-005). Gauges fill via CSSOM custom properties (React's
// style prop) and SVG attributes, never markup style attributes (CSP style-src 'self').
import type { CSSProperties } from 'react';
import type { Axis } from '../../input/types';
import type { Values } from './live';

const NAME: Record<Axis, string> = { brake: 'Brake', steering: 'Steering', throttle: 'Throttle' };
const LETTER: Record<Axis, string> = { brake: 'B', steering: 'S', throttle: 'T' };
export const show = (a: Axis, v: number | null) => {
  if (v === null) return 'n/a';
  const r = Math.round(v * 100);
  return `${a === 'steering' && r > 0 ? '+' : ''}${r}%`;
};

/** SVG arc on the dial (centre 32,32, r 26) from a0 to a1 degrees (0 = top). */
export function arc(a0: number, a1: number, r = 26, cx = 32, cy = 32) {
  const pt = (a: number) => { const rad = (a * Math.PI) / 180; return `${(cx + r * Math.sin(rad)).toFixed(2)} ${(cy - r * Math.cos(rad)).toFixed(2)}`; };
  if (Math.abs(a1 - a0) < 0.5) return `M${pt(a0)}`;
  const [s, e] = a1 > a0 ? [a0, a1] : [a1, a0];
  return `M${pt(s)} A${r} ${r} 0 ${e - s > 180 ? 1 : 0} 1 ${pt(e)}`;
}

export function Pedal({ a, v, target }: { a: Axis; v: number | null; target: number | undefined }) {
  const style = { '--v': (v ?? 0).toFixed(3), '--target': target === undefined ? '-1' : target.toFixed(3) } as CSSProperties;
  return (
    <span className={a === 'throttle' ? 'pedal pedal--t' : 'pedal'} style={style} aria-hidden="true">
      <span className="pedal__fill" /><span className="pedal__notch" />
    </span>
  );
}

export function Dial({ v, target }: { v: number | null; target: number | undefined }) {
  const deg = (v ?? 0) * 120;
  return (
    <svg className="dial" viewBox="0 -6 64 62" aria-hidden="true">
      <path className="dial__track" d="M9.48 45 A26 26 0 1 1 54.52 45" />
      <path className="dial__val" d={arc(0, v === null ? 0 : deg)} />
      <line className="dial__tick" x1="32" y1="14" x2="32" y2="18" />
      <line className="dial__tick" x1="13.6" y1="21.4" x2="16.4" y2="24.2" />
      <line className="dial__tick" x1="50.4" y1="21.4" x2="47.6" y2="24.2" />
      {target !== undefined && <g data-target="" transform={`rotate(${(target * 120).toFixed(1)} 32 32)`}><path className="dial__notch" d="M32 4 L27.5 -4 H36.5Z" /></g>}
      <g transform={`rotate(${deg.toFixed(1)} 32 32)`}><line className="dial__needle" x1="32" y1="32" x2="32" y2="12" /></g>
      <circle className="dial__hub" cx="32" cy="32" r="4" />
    </svg>
  );
}

export function InputsPanel({ channels, values, targets, overlap }: {
  channels: Axis[]; values: Values; targets: Partial<Record<Axis, number>> | null; overlap: boolean;
}) {
  const shown = (['brake', 'steering', 'throttle'] as Axis[]).filter((a) => channels.includes(a) || (a === 'throttle' && overlap));
  return (
    <section className="inputs" aria-labelledby="h-inputs">
      <h2 id="h-inputs" className="inputs__title">Inputs</h2>
      {shown.map((a) => (
        <div key={a} className="irow" data-ch={a} data-na={values[a] === null ? '1' : undefined} data-overlap={a === 'throttle' && overlap ? '1' : undefined}>
          <span className={`ch ch--lg ch--${LETTER[a].toLowerCase()}`} aria-hidden="true">{LETTER[a]}</span>
          <span className="sr-only">{NAME[a]}</span>
          {a === 'steering' ? <Dial v={values[a]} target={targets?.[a]} /> : <Pedal a={a} v={values[a]} target={targets?.[a]} />}
          <p className="irow__v num">{show(a, values[a])}</p>
        </div>
      ))}
    </section>
  );
}
