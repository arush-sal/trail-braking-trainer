// One global toaster (DESIGN.md: our own, not Sonner, which injects CSS): at most 3 messages, each
// removed after 5 s. Each toast is its own live region: role=status (polite), or role=alert
// (assertive) for the error tone. Not for announcements already made elsewhere.
import { useSyncExternalStore } from 'react';

export type Toast = { id: number; title: string; body?: string; tone?: 'ok' | 'warn' | 'err' };
const MAX = 3;
const TTL_MS = 5000;

let items: Toast[] = [];
let next = 1;
const subs = new Set<() => void>();
const timers = new Map<number, ReturnType<typeof setTimeout>>();
const emit = () => { for (const cb of [...subs]) cb(); };

const remove = (id: number) => {
  clearTimeout(timers.get(id));
  timers.delete(id);
  items = items.filter((t) => t.id !== id);
  emit();
};

export function toast(t: Omit<Toast, 'id'>): number {
  const id = next++;
  items = [...items, { ...t, id }];
  while (items.length > MAX) remove(items[0]!.id);
  timers.set(id, setTimeout(() => remove(id), TTL_MS));
  emit();
  return id;
}

export function clearToasts() {
  for (const id of [...timers.keys()]) clearTimeout(timers.get(id));
  timers.clear();
  items = [];
  emit();
}

const subscribe = (cb: () => void) => { subs.add(cb); return () => { subs.delete(cb); }; };

export function Toaster() {
  const list = useSyncExternalStore(subscribe, () => items);
  return (
    <ol className="toaster" aria-label="Messages">
      {list.map((t) => (
        <li key={t.id} className={t.tone && t.tone !== 'ok' ? `toast toast--${t.tone}` : 'toast'}>
          <span className="lamp" aria-hidden="true" />
          <div className="toast__text" role={t.tone === 'err' ? 'alert' : 'status'}>
            <span className="toast__title">{t.title}</span>
            {t.body && <span className="toast__body"> {t.body}</span>}
          </div>
        </li>
      ))}
    </ol>
  );
}
