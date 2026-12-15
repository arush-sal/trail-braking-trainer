// Session shortcuts: G start, Space pause/resume, Enter complete round, S skip, Esc stop, P change session.
// Ignored in form fields and contenteditable; Space/Enter keep their native meaning on focused controls.
import { command } from './session.js';
import { toast } from './ui.js';

const KEYS = { g: 'start', ' ': 'toggle', Enter: 'complete', s: 'skip', Escape: 'stop' };
const FIELD = 'input, select, textarea, [contenteditable=""], [contenteditable="true"], [role="listbox"]';
const NATIVE = 'button, a[href], summary, [role="button"], [role="tab"], [role="radio"], [role="switch"], [role="option"], [role="checkbox"]';

let failTimer = 0;
/** Show (or clear with '') the 6 s inline note under the Train hero buttons. */
function failNote(text) {
  clearTimeout(failTimer);
  document.querySelectorAll('[data-d="cmd-fail"]').forEach((n) => { n.textContent = text; });
  if (text) failTimer = setTimeout(() => failNote(''), 6000);
}

/**
 * Run a session command. Success is quiet (the stage chip and the polite status announce state changes);
 * only a real failure speaks up: a toast plus a 6 s inline note under the hero buttons.
 */
export function run(cmd) {
  const r = command(cmd);
  if (r.ok) {
    document.querySelectorAll('[data-key="cmd-fail"]').forEach((n) => n.remove());
    failNote('');
  } else {
    toast('Last command failed', { body: r.message, tone: 'err', key: 'cmd-fail', ttl: 6000 });
    failNote(`Last command failed: ${r.message}`);
  }
  return r;
}

function flash(cmd) {
  const real = cmd === 'toggle' ? ['pause', 'resume'] : [cmd];
  document.querySelectorAll('[data-cmd]').forEach((k) => {
    if (!real.includes(k.dataset.cmd) || k.getAttribute('aria-disabled') === 'true') return;
    k.classList.add('is-pressed');
    setTimeout(() => k.classList.remove('is-pressed'), 140);
  });
}

/** onPit(): toggle the pit menu. */
export function initKeys({ onPit } = {}) {
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-cmd]');
    if (b) run(b.dataset.cmd);
  });
  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    const t = e.target;
    if (t.closest?.(FIELD)) return;
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if ((k === ' ' || k === 'Enter') && t.closest?.(NATIVE)) return;
    if (k === 'p') { if (document.querySelector('dialog[open]:not(#sheet-session)')) return; e.preventDefault(); onPit?.(); return; }
    // An open tooltip is dismissed by Esc first (WCAG 1.4.13), without stopping the session.
    const tip = k === 'Escape' && document.querySelector('.tip:is(:hover, :focus-within):not(.is-dismissed)');
    if (tip) { e.preventDefault(); tip.classList.add('is-dismissed'); return; }
    // An open sheet or popover owns the keyboard: Esc closes it (never stops the session), other shortcuts wait.
    if (document.querySelector('dialog[open], :popover-open')) return;
    const cmd = KEYS[k];
    if (!cmd) return;
    e.preventDefault();
    flash(cmd);
    run(cmd);
  });
}
