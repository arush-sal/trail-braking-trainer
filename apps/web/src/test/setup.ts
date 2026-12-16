// jsdom has no modal <dialog> behaviour. Minimal stand-ins so components using the native
// element can be tested: open/close toggle the attribute, showModal focuses the first control and close fires 'close', as browsers do.
if (typeof HTMLDialogElement !== 'undefined' && !HTMLDialogElement.prototype.showModal) {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
    this.querySelector<HTMLElement>('button, [href], input, select, textarea, [tabindex]')?.focus(); // dialog focusing steps
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    if (!this.hasAttribute('open')) return;
    this.removeAttribute('open');
    this.dispatchEvent(new Event('close'));
  };
}

// Saved device setup (tbt.setup.v1) must not leak between tests.
import { afterEach } from 'vitest';
afterEach(() => { try { localStorage.clear(); } catch { /* no storage */ } });
