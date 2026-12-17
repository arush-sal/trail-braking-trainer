// Cockpit v3 base components (ADR 0013): native elements styled by src/styles/*.css. No runtime
// style injection (CSP style-src 'self'); per-element custom properties are CSSOM writes.
import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type MouseEvent, type ReactNode, type Ref } from 'react';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

export const Chev = () => (
  <svg className="chev" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4" /></svg>
);

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  ref?: Ref<HTMLButtonElement>;
  variant?: 'default' | 'primary' | 'outline' | 'ghost' | 'danger' | 'link';
  size?: 'sm' | 'lg';
  /** Render as a keycap (e2 elevation) instead of a flat button. */
  keycap?: 'default' | 'signal' | 'danger';
  keycapSize?: 'lg';
  /** Key chip shown on a keycap, e.g. "Space". */
  kbd?: string;
};

/** `aria-disabled` keeps the button focusable (and announced) but rejects activation. */
export function Button({ variant = 'default', size, keycap, keycapSize, kbd, className, onClick, children, type = 'button', ...rest }: ButtonProps) {
  const off = rest['aria-disabled'] === true || rest['aria-disabled'] === 'true';
  const cls = keycap
    ? cx('keycap', keycap !== 'default' && `keycap--${keycap}`, keycapSize && `keycap--${keycapSize}`, className)
    : cx('btn', variant !== 'default' && `btn--${variant}`, size && `btn--${size}`, className);
  const click = (e: MouseEvent<HTMLButtonElement>) => {
    if (off) { e.preventDefault(); return; }
    onClick?.(e);
  };
  return (
    <button type={type} className={cls} onClick={click} {...rest}>
      {keycap ? <span className="keycap__label">{children}</span> : children}
      {kbd && <kbd className="kbd">{kbd}</kbd>}
    </button>
  );
}

export function Badge({ tone, className, children }: { tone?: 'ok' | 'warn' | 'err' | 'signal' | 'sim'; className?: string; children: ReactNode }) {
  return <span className={cx('badge', tone && `badge--${tone}`, className)}>{children}</span>;
}

export function Switch({ label, checked, onChange, disabled }: { label: ReactNode; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  const id = useId();
  return (
    <span className="switch-row">
      <button type="button" role="switch" id={id} className="switch" aria-checked={checked} disabled={disabled} onClick={() => onChange(!checked)} />
      <label htmlFor={id}>{label}</label>
    </span>
  );
}

/** `name` overrides the accessible name when the visible label is shared, e.g. "Brake deadzone" for "Deadzone". */
export function Slider({ label, value, min, max, step = 1, onChange, format = String, name }: {
  label: string; value: number; min: number; max: number; step?: number; onChange: (v: number) => void; format?: (v: number) => string; name?: string;
}) {
  const id = useId();
  const pct = max > min ? ((value - min) / (max - min)) * 100 : 0;
  return (
    <span className="field">
      <span className="slider-head"><label className="label" htmlFor={id}>{label}</label><output htmlFor={id}>{format(value)}</output></span>
      <input id={id} className="slider" type="range" min={min} max={max} step={step} value={value} aria-label={name}
        style={{ '--pct': `${pct}%` } as CSSProperties} onChange={(e) => onChange(Number(e.target.value))} />
    </span>
  );
}

export function Stepper({ label, value, min, max, step = 1, onChange, name = label }: { label: string; value: number; min: number; max: number; step?: number; onChange: (v: number) => void; name?: string }) {
  const id = useId();
  const set = (v: number) => onChange(Math.min(max, Math.max(min, v)));
  return (
    <span className="field">
      <span className="label" id={id}>{label}</span>
      <span className="stepper" role="group" aria-labelledby={id}>
        <button type="button" className="stepper__btn" aria-label={`Decrease ${name}`} disabled={value <= min} onClick={() => set(value - step)}>-</button>
        <output className="stepper__value" aria-live="polite">{value}</output>
        <button type="button" className="stepper__btn" aria-label={`Increase ${name}`} disabled={value >= max} onClick={() => set(value + step)}>+</button>
      </span>
    </span>
  );
}

/**
 * Stepper with a typeable number input in the middle (session sheet: rounds, rest, countdown).
 * A text draft lets the user clear the field while typing; committed values are clamped. `invalid`
 * and `describedBy` link a field error (aria-invalid + aria-describedby), shown via `children`.
 */
export function NumberStepper({ label, value, min, max, step = 1, onChange, invalid, describedBy, children }: {
  label: string; value: number; min: number; max: number; step?: number; onChange: (v: number) => void;
  invalid?: boolean; describedBy?: string; children?: ReactNode;
}) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const set = (v: number) => onChange(Math.min(max, Math.max(min, Math.round(v / step) * step)));
  const shown = draft !== null && (draft === '' || Number(draft) === value) ? draft : String(value);
  return (
    <span className="field">
      <label className="label" htmlFor={id}>{label}</label>
      <span className="stepper">
        <button type="button" className="stepper__btn" aria-label={`Decrease ${label}`} disabled={value <= min} onClick={() => set(value - step)}>-</button>
        <input
          id={id} className="stepper__input" type="number" inputMode="decimal" min={min} max={max} step={step} value={shown}
          aria-invalid={invalid || undefined} aria-describedby={describedBy}
          onChange={(e) => {
            setDraft(e.target.value);
            const n = Number(e.target.value);
            if (e.target.value !== '' && Number.isFinite(n)) set(n);
          }}
          onBlur={() => setDraft(null)}
        />
        <button type="button" className="stepper__btn" aria-label={`Increase ${label}`} disabled={value >= max} onClick={() => set(value + step)}>+</button>
      </span>
      {children}
    </span>
  );
}

/** One level only: never nest a Disclosure in a Disclosure (DESIGN.md rule 2). */
export function Disclosure({ summary, className, children, open }: { summary: ReactNode; className?: string; children: ReactNode; open?: boolean }) {
  return (
    <details className={cx('disclose', className)} open={open}>
      <summary>{summary}<Chev /></summary>
      <div className="disclose__body">{children}</div>
    </details>
  );
}

export function SegmentedControl<T extends string>({ legend, name, value, options, onChange }: {
  legend: string; name: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void;
}) {
  return (
    <fieldset className="seg">
      <legend className="label">{legend}</legend>
      <span className="toggle-group">
        {options.map((o) => (
          <label key={o.value} className="seg__item">
            <input type="radio" name={name} value={o.value} checked={value === o.value} onChange={() => onChange(o.value)} />
            <span className="toggle-group__item">{o.label}</span>
          </label>
        ))}
      </span>
    </fieldset>
  );
}

const LOCK = 'is-scroll-locked';
let locks = 0; // open sheets holding the page scroll lock (sheets may overlap)
const lock = (d: 1 | -1) => {
  locks = Math.max(0, locks + d);
  document.documentElement.classList.toggle(LOCK, locks > 0);
};

/**
 * Side sheet on a native modal <dialog>: named, focus moves in and is contained by the browser,
 * Esc closes it (the dialog's cancel), and focus returns to the opener, or to the visible view's
 * heading if the opener is gone. Scroll lock is a reference-counted class on <html> (no injected styles). Closed sheets render nothing, so their content mounts on open.
 */
/**
 * returnFocus: where focus goes when the sheet closes (default: the element that had it, else the view's h1).
 * Train's Change session sheet returns to its setup line, never the button: Space/Enter would reopen it (ADR 0013).
 */
export function Sheet({ title, open, onClose, side, wide, returnFocus, children }: { title: string; open: boolean; onClose: () => void; side?: 'left' | 'bottom'; wide?: boolean; returnFocus?: () => HTMLElement | null; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  const onCloseRef = useRef(onClose);
  const returnRef = useRef(returnFocus);
  useEffect(() => { onCloseRef.current = onClose; returnRef.current = returnFocus; });
  useEffect(() => {
    const d = ref.current;
    if (!open || !d) return;
    const opener = document.activeElement as HTMLElement | null;
    const closed = () => onCloseRef.current();
    d.addEventListener('close', closed);
    if (!d.open) d.showModal();
    lock(1);
    return () => {
      d.removeEventListener('close', closed);
      if (d.open) d.close();
      lock(-1);
      const target = returnRef.current?.() ?? (opener?.isConnected ? opener : document.querySelector<HTMLElement>('.view:not([hidden]) > h1'));
      target?.focus?.();
    };
  }, [open]);
  if (!open) return null;
  return (
    <dialog ref={ref} className={cx('sheet', side && `sheet--${side}`, wide && 'sheet--wide', 'is-open-anim')} aria-labelledby={id}>
      <div className="sheet__head">
        <h2 className="sheet__title" id={id}>{title}</h2>
        <Button variant="ghost" size="sm" onClick={() => ref.current?.close()}>Close</Button>
      </div>
      <div className="sheet__body">{children}</div>
    </dialog>
  );
}
