import { useSyncExternalStore } from 'react';

// Client-side views (no router dependency). Hosting serves index.html for unknown paths
// (SPA fallback), so every path below is a real, shareable URL.
export const ROUTES = [
  { path: '/', label: 'Main' },
  { path: '/device', label: 'Device' },
  { path: '/train', label: 'Train' },
  { path: '/history', label: 'History' },
  { path: '/guide', label: 'Guide' },
] as const;
export type Path = (typeof ROUTES)[number]['path'];

const BASE = import.meta.env.BASE_URL;

/** Map a location pathname to a view; anything unknown (or outside the base) is Main. */
export function toPath(pathname: string, base = BASE): Path {
  const root = base.replace(/\/$/, '');
  if (pathname !== root && !pathname.startsWith(`${root}/`)) return '/';
  const p = pathname.slice(root.length).replace(/\/$/, '') || '/';
  return ROUTES.find((r) => r.path === p)?.path ?? '/';
}

export const href = (p: Path) => BASE.replace(/\/$/, '') + p;

export function navigate(p: Path) {
  if (location.pathname === href(p)) return; // no duplicate history entry for the current view
  history.pushState(null, '', href(p));
  window.dispatchEvent(new PopStateEvent('popstate'));
}

const subscribe = (cb: () => void) => {
  window.addEventListener('popstate', cb);
  return () => window.removeEventListener('popstate', cb);
};

export const usePath = () => useSyncExternalStore(subscribe, () => toPath(location.pathname));
