import { useSyncExternalStore } from 'react';

// Client-side views (no router dependency). Hosting serves index.html for unknown paths
// (the Worker's page fallback, ADR 0020), so every path below is a real, shareable URL.
export const ROUTES = [
  { path: '/', label: 'Main' },
  { path: '/device', label: 'Device' },
  { path: '/train', label: 'Train' },
  { path: '/history', label: 'History' },
  { path: '/guide', label: 'Guide' },
  { path: '/feedback', label: 'Feedback', nav: false }, // footer and Device links, not the header nav
  { path: '/account', label: 'Account', nav: false },
  { path: '/account/email', label: 'Sign in', nav: false }, // opened from a sign-in email
  { path: '/pair', label: 'Pair a phone', nav: false }, // a pairing QR opened by a camera app
  { path: '/privacy', label: 'Privacy', nav: false },
] as const;
export type Path = (typeof ROUTES)[number]['path'];
/** The header/menu views, in order (also the L1/R1 page order). */
export const NAV_ROUTES = ROUTES.filter((r) => !('nav' in r));

const BASE = import.meta.env.BASE_URL;

/** Map a location pathname to a view; anything unknown (or outside the base) is Main. */
export function toPath(pathname: string, base = BASE): Path {
  const root = base.replace(/\/$/, '');
  if (pathname !== root && !pathname.startsWith(`${root}/`)) return '/';
  const p = pathname.slice(root.length).replace(/\/$/, '') || '/';
  return ROUTES.find((r) => r.path === p)?.path ?? '/';
}

export const href = (p: Path) => BASE.replace(/\/$/, '') + p;

export function navigate(p: Path, search = '', hash = '') {
  if (location.pathname === href(p) && location.search === search && location.hash === hash) return; // no duplicate history entry
  history.pushState(null, '', href(p) + search + hash);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

const subscribe = (cb: () => void) => {
  window.addEventListener('popstate', cb);
  return () => window.removeEventListener('popstate', cb);
};

export const usePath = () => useSyncExternalStore(subscribe, () => toPath(location.pathname));

/** The current location.search (e.g. "?kind=hardware"), following navigation. */
export const useSearch = () => useSyncExternalStore(subscribe, () => location.search);
