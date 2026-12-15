// Hash router: #main #device #train #history #guide. Other hashes (in-page anchors) open the view
// that contains the target and scroll to it.
const VIEWS = ['main', 'device', 'train', 'history', 'guide'];
const subs = new Set();
let current = '';

export const currentView = () => current;
/** fn(view, previousView) after every view change. */
export function onViewChange(fn) { subs.add(fn); return () => subs.delete(fn); }

function resolve() {
  const id = decodeURIComponent(location.hash.slice(1));
  if (VIEWS.includes(id)) return { view: id, anchor: null };
  const el = id && document.getElementById(id);
  const sec = el && el.closest('.view');
  if (sec) return { view: sec.dataset.view, anchor: el };
  return { view: 'main', anchor: null };
}

function show({ focus }) {
  const { view, anchor } = resolve();
  const prev = current;
  current = view;
  document.querySelectorAll('.view').forEach((s) => { s.hidden = s.dataset.view !== view; });
  document.querySelectorAll('[data-nav]').forEach((a) => {
    if (a.getAttribute('href') === `#${view}`) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  document.documentElement.dataset.view = view;
  if (focus) {
    const target = anchor || document.querySelector(`.view[data-view="${view}"] h1`);
    if (anchor) anchor.scrollIntoView({ block: 'start' });
    else window.scrollTo(0, 0);
    target?.focus({ preventScroll: true });
  }
  subs.forEach((fn) => fn(view, prev));
}

export function initRouter() {
  window.addEventListener('hashchange', () => show({ focus: true }));
  show({ focus: false });
}
