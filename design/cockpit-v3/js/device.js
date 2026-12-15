// Device view "Set up your rig" (cockpit v3). Live values: CSSOM custom properties, SVG attributes, textContent.
// Every reading here is simulated (the header carries the global "Simulated" chip).
import { subscribe, liveViews, kick, config } from './session.js';
import { onViewChange, currentView } from './router.js';
import { toast } from './ui.js';
import { pct, spct, arc } from './dash.js';
import { target } from './sim.js';
import { run } from './keys.js';

const root = document.querySelector('.view[data-view="device"]');
liveViews.add('device');
const $ = (s, el = root) => el.querySelector(s);
const $$ = (s, el = root) => [...el.querySelectorAll(s)];
const dv = (k) => $(`[data-dv="${k}"]`);
const setText = (el, v) => { if (el && el.textContent !== v) el.textContent = v; };
const prop = (el, k, v) => el?.style.setProperty(k, v);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const NAME = { brake: 'Brake', steer: 'Steering', throttle: 'Throttle' };
const GUIDE = { brake: 'Press fully, then release.', steer: 'Turn lock to lock.', throttle: 'Press fully, then release.' };

// ---------- model ----------
const S = {
  source: 'gamepad',
  mock: { on: false, follow: false, offset: 0, noise: 0.02, overlapUntil: 0 },
  gt7: { connected: false, frames: 0 },
  soundTested: false,
  ch: {
    brake: { invert: true, dz: 0.02, cal: true, range: [-1, 1], capture: null },
    steer: { invert: false, dz: 0, cal: true, range: [-1, 1], capture: null },
    throttle: { invert: true, dz: 0, cal: false, range: [-1, 1], capture: null },
  },
};

// ---------- simulated input: an 8 s "rig check" loop (brake press, wheel sway, throttle press) ----------
const T0 = 1.015; // frozen snapshot: brake 46%, steering +22%, throttle 0%
function rigCheck(now) {
  const t = config.freeze ? T0 : (now / 1000) % 8;
  return {
    brake: t < 4 ? 90 * Math.sin((Math.PI * t) / 4) ** 2 : 0,
    throttle: t >= 4 ? 85 * Math.sin((Math.PI * (t - 4)) / 4) ** 2 : 0,
    steer: 31 * Math.sin((2 * Math.PI * t) / 8),
  };
}
const NONE = { brake: null, steer: null, throttle: null };
function mockInput(f, now) {
  const m = S.mock;
  if (!m.on) return NONE;
  const t = now / 1000;
  let v = m.follow && f.inRound ? { ...target(f.drillT), throttle: 0 } : { brake: 50 + 45 * Math.sin(t * 1.3), steer: 60 * Math.sin(t * 0.7), throttle: 0 };
  const n = () => (Math.random() * 2 - 1) * m.noise * 100;
  v = { brake: clamp(v.brake + m.offset * 100 + n(), 0, 100), steer: clamp(v.steer + n(), -100, 100), throttle: clamp(v.throttle + n() / 2, 0, 100) };
  if (now < m.overlapUntil) v.throttle = 18;
  return v;
}
function readInput(f, now) {
  if (f.lost) return NONE;
  if (S.source === 'mock') return mockInput(f, now);
  const v = f.inRound ? { ...f.input } : rigCheck(now);
  if (S.source === 'gt7') return S.gt7.connected ? { brake: v.brake, steer: null, throttle: v.throttle } : NONE;
  return v;
}
/** Raw axis (-1..1) as the hardware reports it. The sample pedals are inverted: rest +1, pressed -1. */
const toRaw = (k, v) => (k === 'steer' ? v / 100 : 1 - (2 * v) / 100);
/** Normalised value. Invert off on an inverted pedal mirrors the gauge (rises on release). */
function normalise(k, v) {
  if (v == null) return null;
  const c = S.ch[k];
  if (k === 'steer') { const s = c.invert ? -v : v; return Math.abs(s) < c.dz * 100 ? 0 : s; }
  const n = c.invert ? v : 100 - v;
  return n < c.dz * 100 ? 0 : n;
}

// ---------- channel cards ----------
const cards = {};
$$('.chcard').forEach((el) => {
  const k = el.dataset.ch;
  const q = (s) => el.querySelector(`[data-ch-d="${s}"]`);
  cards[k] = { el, v: q('v'), gauge: q('gauge'), needle: q('needle'), arc: q('arc'), rbar: q('rbar'), guide: q('guide'), sr: q('sr'), badge: q('badge'), badgeT: q('badge-t'), capBtn: el.querySelector('[data-ch-act="capture"]'), cancel: el.querySelector('[data-ch-act="cancel"]') };
});
const lastRaw = {};
function syncCard(k) {
  const c = S.ch[k], card = cards[k], cap = !!c.capture;
  card.el.classList.toggle('is-capturing', cap);
  card.el.classList.toggle('is-uncal', !c.cal);
  card.badge.className = `badge ${cap ? 'badge--signal' : c.cal ? 'badge--ok' : 'badge--warn'}`;
  setText(card.badgeT, cap ? 'capturing' : c.cal ? 'calibrated' : 'uncalibrated');
  setText(card.capBtn, cap ? 'Stop' : 'Calibrate range');
  card.capBtn.className = `btn ${cap ? 'btn--primary' : 'btn--outline'} chcard__cal`;
  card.cancel.hidden = !cap;
  prop(card.rbar, '--lo', (c.range[0] + 1) / 2); prop(card.rbar, '--hi', (c.range[1] + 1) / 2);
  syncSteps();
}
function renderCard(k, v, raw) {
  const card = cards[k], c = S.ch[k];
  card.el.classList.toggle('is-na', v == null);
  setText(card.v, k === 'steer' ? spct(v) : pct(v));
  if (card.gauge) prop(card.gauge, '--v', v == null ? 0 : clamp(v / 100, 0, 1));
  if (card.needle) {
    const deg = v == null ? 0 : clamp(v, -100, 100) * 1.2;
    card.needle.setAttribute('transform', `rotate(${deg.toFixed(1)} 32 32)`);
    card.arc.setAttribute('d', arc(0, deg));
  }
  if (raw == null) return;
  prop(card.rbar, '--x', ((raw + 1) / 2).toFixed(4));
  if (c.capture) {
    c.capture = { lo: Math.min(c.capture.lo, raw), hi: Math.max(c.capture.hi, raw) };
    prop(card.rbar, '--clo', (c.capture.lo + 1) / 2); prop(card.rbar, '--chi', (c.capture.hi + 1) / 2);
  }
}
const rangeText = (k) => `range ${S.ch[k].range[0].toFixed(2)} to ${S.ch[k].range[1].toFixed(2)}`;
$$('.chcard').forEach((el) => {
  const k = el.dataset.ch;
  el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-ch-act]');
    if (!b) return;
    const c = S.ch[k], card = cards[k];
    switch (b.dataset.chAct) {
      case 'capture':
        if (c.capture) {
          c.range = [c.capture.lo, c.capture.hi]; c.cal = true; c.capture = null;
          setText(card.sr, `${NAME[k]} calibrated, ${rangeText(k)}.`);
          toast(`${NAME[k]} calibrated`, { body: `${rangeText(k)} (simulated).` });
        } else {
          const r0 = lastRaw[k] ?? (k === 'steer' ? 0 : 1);
          c.capture = { lo: r0, hi: r0 };
          setText(card.sr, `Capturing ${NAME[k].toLowerCase()} range. ${GUIDE[k]} Then Stop.`);
        }
        syncCard(k);
        break;
      case 'cancel':
        c.capture = null;
        setText(card.sr, `${NAME[k]} capture cancelled.`);
        syncCard(k);
        card.capBtn.focus();
        break;
      case 'center':
        toast('Center set (simulated)', { body: 'Straight ahead reads 0%.' });
        break;
      case 'detect':
        b.classList.add('is-busy');
        setText(card.guide, `Move the ${NAME[k].toLowerCase()} now...`);
        setTimeout(() => {
          b.classList.remove('is-busy');
          setText(card.guide, k === 'steer' ? 'Found: G923, axis 0.' : `Found: Fanatec pedals, axis ${k === 'brake' ? 1 : 2}.`);
          setTimeout(() => setText(card.guide, GUIDE[k]), 3000);
        }, config.freeze ? 0 : 1600);
        break;
    }
  });
  el.querySelector('[data-ch-act="invert"]').addEventListener('tb:change', (e) => { S.ch[k].invert = e.detail.value; });
  el.querySelector('[data-ch-act="dz"]').addEventListener('input', (e) => { S.ch[k].dz = +e.target.value; });
});

// ---------- live render ----------
const nm = { brake: dv('n-brake'), steer: dv('n-steer'), throttle: dv('n-throttle') };
subscribe((f) => {
  if (currentView() !== 'device') return;
  const phys = readInput(f, f.now);
  for (const k of ['brake', 'steer', 'throttle']) {
    const n = normalise(k, phys[k]);
    const raw = phys[k] == null ? null : toRaw(k, phys[k]);
    if (raw != null) lastRaw[k] = raw;
    renderCard(k, n, raw);
    setText(nm[k], k === 'steer' ? spct(n) : pct(n));
  }
  if (S.source === 'gt7') {
    setText(dv('gt7-b'), pct(phys.brake)); setText(dv('gt7-t'), pct(phys.throttle));
    if (S.gt7.connected) setText(dv('gt7-counters'), `frames ${++S.gt7.frames}, gaps 0, dups 0, out-of-order 0, reconnects 0`);
  }
});

// ---------- progress stepper: highlight the section in view; check only when done ----------
const stepLinks = $$('.dstep');
function syncSteps() {
  const done = {
    1: S.source === 'gamepad' || (S.source === 'mock' && S.mock.on) || (S.source === 'gt7' && S.gt7.connected),
    2: Object.values(S.ch).every((c) => c.cal && !c.capture),
    3: S.soundTested,
  };
  stepLinks.forEach((a) => {
    a.classList.toggle('is-done', done[a.dataset.step]);
    setText(a.querySelector('[data-step-sr]'), done[a.dataset.step] ? ', done' : '');
  });
}
const inView = new Map();
const io = new IntersectionObserver((ents) => {
  ents.forEach((e) => inView.set(e.target.id, e.intersectionRatio));
  let best = null, r = 0;
  inView.forEach((v, id) => { if (v > r) { r = v; best = id; } });
  stepLinks.forEach((a) => { if (a.getAttribute('href') === `#${best}`) a.setAttribute('aria-current', 'step'); else a.removeAttribute('aria-current'); });
}, { threshold: [0, 0.25, 0.5, 0.75, 1], rootMargin: '-80px 0px -30% 0px' });
['dv-s1', 'dv-s2', 'dv-s3'].forEach((id) => io.observe(document.getElementById(id)));
// in-page step links scroll without changing the route hash
stepLinks.forEach((a) => a.addEventListener('click', (e) => {
  e.preventDefault();
  const t = document.getElementById(a.getAttribute('href').slice(1));
  t.scrollIntoView({ behavior: config.reduce ? 'auto' : 'smooth', block: 'start' });
  t.querySelector('h2')?.setAttribute('tabindex', '-1');
  t.querySelector('h2')?.focus({ preventScroll: true });
}));

// ---------- 1 Pick input ----------
const SRC_NAME = { gamepad: 'Gamepad / wheel', gt7: 'GT7 collector', mock: 'Mock input' };
$('[data-name="dv-source"]').addEventListener('tb:change', (e) => {
  S.source = e.detail.value;
  $$('[data-srcpanel]').forEach((p) => { p.hidden = p.dataset.srcpanel !== S.source; });
  setText(dv('src-what'), SRC_NAME[S.source]);
  syncSrcSum();
  document.dispatchEvent(new CustomEvent('tb:source', { detail: { source: S.source, label: SRC_NAME[S.source] } })); // header chip (shell) may listen
  syncSteps();
});
// compact summary of the selected source; Change input reveals the cards, a click on a card collapses them again
const srcCards = $('#dv-srccards'), srcChange = dv('src-change');
function syncSrcSum() {
  setText(dv('srcsum-name'), SRC_NAME[S.source]);
  setText(dv('srcsum-status'), $(`[data-src-status="${S.source}"]`).textContent);
}
function showCards(open) {
  srcCards.hidden = !open;
  srcChange.setAttribute('aria-expanded', open);
  setText(srcChange, open ? 'Done' : 'Change input');
}
srcChange.addEventListener('click', () => {
  const open = srcCards.hidden;
  showCards(open);
  if (open) srcCards.querySelector('[aria-checked="true"]').focus();
});
srcCards.addEventListener('click', (e) => { if (e.target.closest('.srccard')) { showCards(false); srcChange.focus(); } });
dv('mock-start').addEventListener('click', (e) => {
  S.mock.on = !S.mock.on;
  e.currentTarget.setAttribute('aria-pressed', S.mock.on);
  e.currentTarget.textContent = S.mock.on ? 'Stop input' : 'Start input';
  setText($('[data-src-status="mock"]'), S.mock.on ? 'Running' : 'Stopped');
  syncSrcSum();
  syncSteps();
});
dv('mock-follow').addEventListener('change', (e) => { S.mock.follow = e.target.checked; });
dv('mock-offset').addEventListener('input', (e) => { S.mock.offset = clamp(+e.target.value || 0, -0.5, 0.5); });
dv('mock-noise').addEventListener('input', (e) => { S.mock.noise = clamp(+e.target.value || 0, 0, 0.2); });
dv('mock-overlap').addEventListener('click', () => {
  if (!S.mock.on) { toast('Start input first', { tone: 'warn' }); return; }
  S.mock.overlapUntil = performance.now() + 1500;
  toast('Overlap injected', { tone: 'warn', body: 'Throttle 18% for 1.5 s.' });
});
function gt7(connected) {
  S.gt7.connected = connected; S.gt7.frames = 0;
  setText(dv('gt7-status'), connected ? 'streaming (simulated)' : 'idle');
  dv('gt7-status').className = connected ? 'badge badge--ok' : 'badge';
  dv('gt7-connect').disabled = connected; dv('gt7-disconnect').disabled = !connected;
  syncSteps();
}
dv('gt7-connect').addEventListener('click', () => gt7(true));
dv('gt7-disconnect').addEventListener('click', () => gt7(false));
dv('g923-source').addEventListener('click', () => toast('Public driver notes', { body: 'External link, not loaded in this prototype.' }));
dv('apply-g923').addEventListener('click', () => {
  ['brake', 'throttle'].forEach((k) => { S.ch[k].invert = true; $(`#dv-${k[0]}-inv`).setAttribute('aria-checked', 'true'); });
  toast('Invert on for both pedals', { body: 'Check the gauges.' });
});

// ---------- 3 Check sound ----------
dv('enable-sound').addEventListener('click', () => toast('Sound is already on.'));
dv('test-tone').addEventListener('click', () => {
  S.soundTested = true; syncSteps();
  toast('Test tone', { body: 'Prototype: no sound is played.' });
});
$$('[data-alert]').forEach((b) => b.addEventListener('click', () => toast(`Alert: ${b.dataset.alert}`, { body: 'Prototype: not played.' })));

// ---------- Keys sheet: learn / clear; learned keys drive the shared session ----------
const KEYNAME = { ' ': 'Space', Escape: 'Escape', Enter: 'Enter' };
const SHORT = { start: 'start', toggle: 'pause/resume', pause: 'pause', resume: 'resume', complete: 'complete', skip: 'skip', stop: 'stop' };
const KEYSHORT = { Escape: 'Esc' };
let learning = null, padTimer = 0;
const bindSr = dv('bind-sr');
const binds = () => $$('.bind');
const keyOf = (li) => (li.classList.contains('is-unbound') ? '' : li.querySelector('[data-bk="key"]').textContent);
function syncKeysSum() {
  const parts = binds().filter((li) => keyOf(li) && !li.classList.contains('is-learning')).map((li) => `${KEYSHORT[keyOf(li)] || keyOf(li)} ${SHORT[li.dataset.bcmd]}`);
  setText(dv('keys-sum'), parts.length ? `${parts.join(', ')}.` : 'No keys set.');
}
function setKey(li, key) {
  const kbd = li.querySelector('[data-bk="key"]'), x = li.querySelector('[data-bk="clear"]');
  li.classList.toggle('is-unbound', !key);
  kbd.textContent = key || 'unbound';
  x.hidden = !key;
  if (key) x.setAttribute('aria-label', `Clear key ${key}`);
  syncKeysSum();
}
function stopLearning(msg) {
  if (!learning) return;
  learning.classList.remove('is-learning');
  setKey(learning, learning.dataset.prev);
  learning.querySelector('[data-bk="learn"]').textContent = 'Learn key';
  learning = null;
  if (msg) setText(bindSr, msg);
}
const padNone = (li) => { const c = li.querySelector('[data-bk="pad"]'); c.className = 'padchip padchip--none'; c.textContent = 'none'; };
$('.binds').addEventListener('click', (e) => {
  const b = e.target.closest('[data-bk]'); if (!b) return;
  const li = b.closest('.bind'), name = li.querySelector('.bind__name').textContent;
  switch (b.dataset.bk) {
    case 'clear': setKey(li, ''); setText(bindSr, `${name}: key cleared`); li.querySelector('[data-bk="learn"]').focus(); break;
    case 'learn': {
      if (learning === li) { stopLearning(`${name}: cancelled`); return; }
      stopLearning();
      learning = li;
      li.dataset.prev = keyOf(li);
      li.classList.add('is-learning'); li.classList.remove('is-unbound');
      li.querySelector('[data-bk="key"]').textContent = 'Press a key';
      b.textContent = 'Cancel';
      setText(bindSr, `${name}: press a key, Escape cancels`);
      break;
    }
    case 'pad-clear': padNone(li); setText(bindSr, `${name}: button cleared`); li.querySelector('[data-bk="pad-learn"]').focus(); break;
    case 'pad-learn': {
      const chip = li.querySelector('[data-bk="pad"]');
      clearTimeout(padTimer);
      chip.className = 'padchip padchip--wait'; chip.textContent = 'Press a wheel button...';
      padTimer = setTimeout(() => { padNone(li); toast('No button press seen', { tone: 'warn', body: 'Prototype: no gamepad is read.' }); }, 2500);
      break;
    }
  }
});
// learning: capture the next key (before Esc can close the sheet or reach keys.js)
window.addEventListener('keydown', (e) => {
  if (!learning || ['Shift', 'Control', 'Alt', 'Meta', 'Tab'].includes(e.key)) return;
  e.preventDefault(); e.stopImmediatePropagation();
  const name = learning.querySelector('.bind__name').textContent;
  if (e.key === 'Escape') { stopLearning(`${name}: cancelled`); return; }
  const key = KEYNAME[e.key] || (e.key.length === 1 ? e.key.toUpperCase() : e.key);
  const li = learning;
  binds().forEach((o) => { if (o !== li && keyOf(o) === key) setKey(o, ''); });
  li.dataset.prev = key;
  stopLearning(`${name} bound to ${key}`);
  toast(`${name}: ${key}`, { body: 'Works in this tab.' });
}, true);
// Learned bindings are live: keys.js handles unchanged defaults; this runs a rebound command or swallows
// a default key whose command was rebound or cleared. Same field rules as keys.js.
const DEFAULT_KEYS = { G: 'start', Space: 'toggle', Enter: 'complete', S: 'skip', Escape: 'stop' };
const FIELD = 'input, select, textarea, [contenteditable=""], [contenteditable="true"], [role="listbox"]';
const NATIVE = 'button, a[href], summary, [role="button"], [role="tab"], [role="radio"], [role="switch"], [role="option"], [role="checkbox"]';
window.addEventListener('keydown', (e) => {
  if (learning || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
  const t = e.target;
  if (t.closest?.(FIELD) || document.querySelector('dialog[open], [popover]:popover-open')) return;
  const key = KEYNAME[e.key] || (e.key.length === 1 ? e.key.toUpperCase() : e.key);
  if ((key === 'Space' || key === 'Enter') && t.closest?.(NATIVE)) return;
  const cmd = binds().find((o) => keyOf(o) === key)?.dataset.bcmd;
  if (cmd === DEFAULT_KEYS[key]) return;
  if (!cmd && !DEFAULT_KEYS[key]) return;
  e.preventDefault(); e.stopImmediatePropagation();
  if (cmd) run(cmd);
}, true);
$('#sheet-dv-keys').addEventListener('close', () => stopLearning());

// ---------- Voice sheet ----------
const ack = dv('voice-ack'), enable = dv('voice-enable');
let voiceOn = false;
ack.addEventListener('change', () => { enable.disabled = !ack.checked && !voiceOn; });
enable.addEventListener('click', () => {
  voiceOn = !voiceOn;
  enable.textContent = voiceOn ? 'Turn off voice commands' : 'Enable voice commands';
  dv('mic').classList.toggle('is-on', voiceOn);
  const s = voiceOn ? 'Voice commands on (prototype: not listening).' : 'Voice commands off.';
  setText(dv('mic-t'), s); setText(dv('voice-sum'), s);
  enable.disabled = !ack.checked && !voiceOn;
});
dv('voice-check').addEventListener('click', () => toast('On-device speech not found', { tone: 'warn', body: 'Recognition would use a remote service.' }));

// ---------- Speech sheet ----------
const SPK = [['dv-spk-ex', 'instructions'], ['dv-spk-cd', 'countdown'], ['dv-spk-rs', 'round summaries'], ['dv-spk-ss', 'session summary']];
function syncSpeech() {
  const on = SPK.filter(([id]) => $(`#${id}`).getAttribute('aria-checked') === 'true').map(([, n]) => n);
  const rate = (+$('#dv-rate').value).toFixed(1);
  const list = on.length > 1 ? `${on.slice(0, -1).join(', ')} and ${on[on.length - 1]}` : on[0];
  setText(dv('speech-sum'), on.length ? `Spoken ${list} on${rate !== '1.0' ? `, rate ${rate}` : ''}.` : 'Only alerts are spoken.');
}
$('#sheet-dv-speech').addEventListener('tb:change', syncSpeech);
$('#dv-rate').addEventListener('input', syncSpeech);
dv('test-voice').addEventListener('click', () => toast('Test voice', { body: 'Prototype: speech is not played.' }));

// slider outputs at their step's precision (ui.js mirrors the raw value)
setTimeout(() => $$('input.slider').forEach((r) => {
  const out = $(`output[for="${r.id}"]`), d = (r.step.split('.')[1] || '').length;
  const fmt = () => { if (out) out.textContent = (+r.value).toFixed(d); };
  r.addEventListener('input', fmt); fmt();
}));

// ---------- Diagnostics sheet ----------
$$('[data-axis]').forEach((el) => prop(el, '--a', el.dataset.axis));
dv('copy-diag').addEventListener('click', async () => {
  const text = [...$('#sheet-dv-diag .sheet__body').querySelectorAll('h3, p, li, div > dt, dd')].map((n) => n.textContent.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
  try { await navigator.clipboard.writeText(text); toast('Diagnostics copied'); }
  catch { toast('Copy failed', { tone: 'err', body: 'Clipboard unavailable here.' }); }
});

Object.keys(cards).forEach(syncCard);
syncKeysSum(); syncSpeech();
onViewChange((v) => { if (v === 'device') kick(); });
