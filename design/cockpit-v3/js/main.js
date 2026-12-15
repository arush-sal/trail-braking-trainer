// Boot: theme, router, components, session loop, renderers, keys, dock.
import { setTheme, initDock } from './dock.js';
import { initRouter, onViewChange, currentView } from './router.js';
import { setupComponents, toast, openSheet, closeSheet } from './ui.js';
import * as session from './session.js';
import { createDash, createChart, drillLanes, drillPhases, drawDrillTarget } from './dash.js';
import { initKeys } from './keys.js';

const { config } = session;
if (config.reduce) document.documentElement.classList.add('reduce');
setupComponents(document);

// ---- Train dash + command availability
const trainRoot = document.querySelector('[data-dash="train"]');
const renderTrain = createDash(trainRoot);
let allowKey = '';
session.subscribe((f) => {
  if (currentView() === 'train') renderTrain(f);
  const a = session.allowed();
  const key = JSON.stringify(a);
  if (key === allowKey) return;
  allowKey = key;
  document.querySelectorAll('[data-cmd]').forEach((b) => {
    if (b.matches('[data-d="primary-key"], [data-d="bar-primary"]')) return; // context keys are always valid
    if (a[b.dataset.cmd] === false) b.setAttribute('aria-disabled', 'true'); else b.removeAttribute('aria-disabled');
  });
});

// Transient events only (the stage chip + polite status carry state).
session.onStateChange(({ from, to, round }) => {
  if (from === 'countdown' && to === 'active') toast(`Round ${round} started`);
  else if (to === 'complete' && from !== 'complete') toast('Results are ready', { body: 'Open History to review them.' });
});

// ---- Main mini dash: its own looping demo clock (not the session), with a pause control (WCAG 2.2.2)
const miniRoot = document.querySelector('[data-dash="mini"]');
const renderMini = createDash(miniRoot, { compact: true });
const pauseBtn = miniRoot.querySelector('[data-mini-pause]');
let miniPaused = config.reduce || config.freeze;
let miniT = 2.4, miniLast = performance.now();
const CYCLE = 6.5;
function setMiniPaused(p) {
  miniPaused = p;
  pauseBtn.setAttribute('aria-pressed', p);
  pauseBtn.querySelector('[data-mini-pause-label]').textContent = p ? 'Play animation' : 'Pause animation';
}
setMiniPaused(miniPaused);
pauseBtn.addEventListener('click', () => setMiniPaused(!miniPaused));
session.onTick((now) => {
  const dt = (now - miniLast) / 1000; miniLast = now;
  if (currentView() !== 'main') return;
  if (!miniPaused) miniT = (miniT + Math.min(dt, 0.1)) % CYCLE;
  const st = miniT < 5 ? { state: 'active', round: 3, done: 2 } : { state: 'rest', round: 3, done: 3 };
  renderMini(session.buildFrame(st, miniT < 5 ? miniT : miniT - 5, now));
});

// ---- Static chart: the Guide illustration
document.querySelectorAll('[data-guide-chart]').forEach((svg) => {
  const c = createChart(svg, { lanes: drillLanes(true), phases: drillPhases(true), xTicks: [0, 1, 2, 3, 4, 5], xLabel: 's', padL: 28 });
  drawDrillTarget(c);
});

// ---- Change session sheet (P toggles it on Train)
const sessionSheet = document.getElementById('sheet-session');
const toggleSession = () => {
  if (sessionSheet.open) closeSheet(sessionSheet);
  else if (currentView() === 'train') openSheet('sheet-session');
};
document.querySelector('[data-bench]')?.addEventListener('click', () => toast('Prototype: no benchmark runs here', { body: 'Sample: mean 2.1 us, p95 3.4 us, n=1000.' }));

// ---- Header source chip follows Device (device.js dispatches tb:source { source, label })
document.addEventListener('tb:source', (e) => {
  const { source, label } = e.detail || {};
  document.querySelectorAll('[data-source-chip]').forEach((chip) => {
    const mock = source === 'mock';
    chip.classList.toggle('badge--mock', mock);
    chip.replaceChildren();
    if (!mock) { const l = document.createElement('span'); l.className = 'lamp lamp--steer'; l.setAttribute('aria-hidden', 'true'); chip.append(l); }
    chip.append(mock ? 'MOCK' : (label || 'Gamepad / wheel'));
    if (!mock) { const sfx = document.createElement('span'); sfx.className = 'badge__suffix'; sfx.textContent = 'unverified'; chip.append(sfx); }
  });
});

initKeys({ onPit: toggleSession });
const syncDock = initDock();
const startName = new URLSearchParams(location.search).get('state');
syncDock(startName ? startName.toLowerCase() : session.state());

onViewChange((v) => {
  session.setView(v);
  document.querySelectorAll('dialog[open]').forEach(closeSheet);
  document.querySelectorAll(':popover-open').forEach((p) => p.hidePopover());
});
initRouter();

/** Public surface for other builders (also importable directly from the modules). */
export { session, setupComponents, toast, openSheet, closeSheet, setTheme };
import './history.js';
import './device.js';
