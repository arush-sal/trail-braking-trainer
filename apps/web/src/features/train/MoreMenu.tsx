// "More" command menu, native (ADR 0013: no Radix): a menu button plus a role=menu list with a
// roving tabindex. Arrow keys / Home / End move focus, Esc closes and returns focus to the button,
// Tab or a click outside closes it. Focus inside [role=menu] suppresses the global shortcuts
// (controls/bindings overlay policy), and Esc is consumed here so it never stops the session.
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Chev } from '../../ui/components';

export type MenuItem = { id: string; label: string; kbd?: string; disabled?: boolean };

export function MoreMenu({ items, onSelect, up, className }: { items: MenuItem[]; onSelect: (id: string) => void; up?: boolean; className?: string }) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const btn = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const id = useId();

  useEffect(() => { if (open) refs.current[active]?.focus(); }, [open, active]);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);

  const show = (i: number) => { setActive(i); setOpen(true); };
  const close = (refocus = true) => { setOpen(false); if (refocus) btn.current?.focus(); };
  const n = items.length;

  const onMenuKey = (e: KeyboardEvent) => {
    const move: Record<string, number> = { ArrowDown: (active + 1) % n, ArrowUp: (active - 1 + n) % n, Home: 0, End: n - 1 };
    if (e.key in move) { e.preventDefault(); setActive(move[e.key]!); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === 'Tab') close(false);
  };
  const onBtnKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); show(0); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); show(n - 1); }
  };

  return (
    <div className={`more${up ? ' more--up' : ''}${className ? ` ${className}` : ''}`} ref={box}>
      <button
        ref={btn} type="button" className="btn btn--ghost more__btn" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined}
        onClick={() => (open ? close() : show(0))} onKeyDown={onBtnKey}
      >
        More<Chev />
      </button>
      {open && (
        <div className="menu is-open" role="menu" id={id} aria-label="More commands" onKeyDown={onMenuKey}>
          {items.map((it, i) => (
            <button
              key={it.id} ref={(el) => { refs.current[i] = el; }} type="button" role="menuitem" className="menu__item"
              tabIndex={i === active ? 0 : -1} aria-disabled={it.disabled || undefined} aria-keyshortcuts={it.kbd}
              onClick={() => { if (it.disabled) return; close(); onSelect(it.id); }}
              onFocus={() => setActive(i)}
            >
              <span>{it.label}</span>{it.kbd && <kbd className="kbd">{it.kbd}</kbd>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
