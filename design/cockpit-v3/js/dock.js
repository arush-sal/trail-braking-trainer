// Reviewer dock ("Prototype", every view): Theme (Pace / Slate / Charcoal), Train state, Sound locked.
// Desktop: fixed bottom-right pill with a popover body. <= 640px: a section inside the Menu sheet.
import { setState, onStateChange, lastFrame } from './session.js';
import { setToggle } from './ui.js';

// Representative time inside each state when picked from the dock.
const T = { idle: 0, countdown: 1.5, active: 2.4, paused: 2.4, rest: 1, complete: 0, source_lost: 2.4, overlap: 2.4, aborted: 2.4 };
const THEMES = ['pace', 'slate', 'charcoal'];

/** Apply a theme to the whole prototype, keep it in the URL (?theme=) and tell listeners (tb:theme). */
export function setTheme(name) {
  const theme = THEMES.includes(name) ? name : 'pace';
  document.documentElement.dataset.theme = theme;
  const u = new URL(location.href);
  if (theme === 'pace') u.searchParams.delete('theme'); else u.searchParams.set('theme', theme);
  history.replaceState(history.state, '', u);
  const g = document.querySelector('[data-theme-group]');
  if (g) setToggle(g, theme);
  document.dispatchEvent(new CustomEvent('tb:theme', { detail: { theme } }));
}
// Apply ?theme= as early as this module runs.
setTheme(new URLSearchParams(location.search).get('theme') || 'pace');

export function initDock() {
  const dock = document.querySelector('.dock');
  const btn = dock.querySelector('.dock__toggle');
  const body = dock.querySelector('.dock__body');
  const group = dock.querySelector('[data-dock]');
  const setOpen = (open) => {
    btn.setAttribute('aria-expanded', open);
    body.hidden = !open;
    dock.classList.toggle('is-open', open);
  };
  btn.addEventListener('click', () => setOpen(btn.getAttribute('aria-expanded') !== 'true'));
  dock.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !dock.classList.contains('dock--inline') && !body.hidden) { e.preventDefault(); e.stopPropagation(); setOpen(false); btn.focus(); }
  });
  document.addEventListener('pointerdown', (e) => { if (!dock.contains(e.target) && !dock.classList.contains('dock--inline')) setOpen(false); });
  const home = dock.parentNode, next = dock.nextSibling;
  const navBody = document.querySelector('#sheet-nav .sheet__body');
  const mq = matchMedia('(max-width: 640px)');
  const place = () => {
    if (mq.matches) { navBody.append(dock); dock.classList.add('dock--inline'); body.hidden = false; }
    else { home.insertBefore(dock, next); dock.classList.remove('dock--inline'); setOpen(false); }
  };
  mq.addEventListener('change', place);
  place();

  dock.querySelector('[data-theme-group]').addEventListener('tb:change', (e) => setTheme(e.detail.value));
  group.addEventListener('tb:change', (e) => {
    const v = e.detail.value;
    if (location.hash !== '#train') location.hash = '#train';
    setState(v, T[v] ?? 0);
  });
  // "Sound locked": the header shows Enable sound only when audio needs action.
  const cta = document.querySelector('[data-audio-cta]');
  const lock = dock.querySelector('[data-sound-lock]');
  lock.addEventListener('tb:change', (e) => { cta.hidden = !e.detail.value; });
  cta.addEventListener('click', () => { cta.hidden = true; lock.setAttribute('aria-checked', 'false'); });

  const sync = (name) => { if (group.querySelector(`[data-value="${name}"]`)) setToggle(group, name); };
  onStateChange(({ to }) => queueMicrotask(() => sync(lastFrame()?.overlapDemo && to === 'active' ? 'overlap' : to)));
  return sync;
}
