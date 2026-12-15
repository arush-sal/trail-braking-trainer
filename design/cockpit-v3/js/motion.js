// anime.js choreography. Decoration only: state always comes from the session clock.
// Animates plain objects and writes CSSOM custom properties in onUpdate (never the style attribute).
// Under reduced motion or ?freeze=1 every timeline jumps to its end state.
import { animate, createTimeline, stagger } from '../vendor/anime.esm.min.js';
import { motionOff } from './session.js';

const running = new WeakMap();
const write = (el, o) => { el.style.setProperty('--m-y', `${o.y}px`); el.style.setProperty('--m-a', o.a); if ('s' in o) el.style.setProperty('--m-s', o.s); };
const stop = (el) => { running.get(el)?.pause(); running.delete(el); };

/** Countdown numeral: fade + scale 1.12 -> 1 over 280 ms, outExpo. */
export function popNumeral(el) {
  stop(el);
  const o = { y: 0, a: motionOff ? 1 : 0, s: motionOff ? 1 : 1.12 };
  write(el, o);
  if (motionOff) return;
  running.set(el, animate(o, { a: 1, s: 1, duration: 280, ease: 'outExpo', onUpdate: () => write(el, o) }));
}

/** Debrief card: translateY 16 -> 0 + opacity, 320 ms outQuart; metrics stagger in at 60 ms. No tickers. */
export function debriefIn(card, metrics) {
  const objs = [card, ...metrics].map((el, i) => ({ el, y: i ? 8 : 16, a: 0 }));
  objs.forEach((o) => { stop(o.el); write(o.el, motionOff ? { y: 0, a: 1 } : o); });
  if (motionOff) return;
  const tl = createTimeline();
  tl.add(objs[0], { y: 0, a: 1, duration: 320, ease: 'outQuart', onUpdate: () => write(card, objs[0]) }, 0);
  tl.add(objs.slice(1), {
    y: 0, a: 1, duration: 260, ease: 'outQuart', delay: stagger(60),
    onUpdate: () => objs.slice(1).forEach((o) => write(o.el, o)),
  }, 140);
  running.set(card, tl);
}

/** (v2, unused in v3) Cross-fade: oldEl opacity 1 -> 0 (then removed), newEl 0 -> 1, both 150 ms. */
export function crossFade(oldEl, newEl, duration = 150) {
  stop(newEl);
  if (motionOff) { oldEl.remove(); write(newEl, { y: 0, a: 1 }); return; }
  const o = { y: 0, a: 0 };
  write(newEl, o); write(oldEl, { y: 0, a: 1 });
  running.set(newEl, animate(o, {
    a: 1, duration, ease: 'linear',
    onUpdate: () => { write(newEl, o); write(oldEl, { y: 0, a: 1 - o.a }); },
    onComplete: () => oldEl.remove(),
  }));
}

/** State cross-fade (badge, say block): opacity 0 -> 1 in 150 ms. */
export function fadeIn(el, duration = 150) {
  stop(el);
  const o = { y: 0, a: motionOff ? 1 : 0 };
  write(el, o);
  if (motionOff) return;
  running.set(el, animate(o, { a: 1, duration, ease: 'outQuad', onUpdate: () => write(el, o) }));
}

/** Generic entry reveal for phase-B lists: 6-8 px rise + fade, 240 ms, 40 ms stagger. */
export function revealList(els, { rise = 8, duration = 240, step = 40 } = {}) {
  const objs = [...els].map((el) => ({ el, y: rise, a: 0 }));
  objs.forEach((o) => write(o.el, motionOff ? { y: 0, a: 1 } : o));
  if (motionOff || !objs.length) return;
  animate(objs, { y: 0, a: 1, duration, ease: 'outQuart', delay: stagger(step), onUpdate: () => objs.forEach((o) => write(o.el, o)) });
}
