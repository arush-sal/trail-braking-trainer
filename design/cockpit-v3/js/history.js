// History "Debrief": round list, round traces with zoom/pan, compare overlay, metric tiles, suggestions.
// The static tables in index.html are generated from LAPS (keep them in sync when the numbers change).
// Writes: SVG attributes, classes, textContent and the hidden attribute only (CSP: no style attributes).
import { createChart, drillLanes, drillPhases, drawDrillTarget, sample } from './dash.js';
import { target, clamp } from './sim.js';
import { onViewChange } from './router.js';
import { revealList } from './motion.js';
import { toast } from './ui.js';

// DATA-START (illustrative sample session; every scored round is >= 0.96 within tolerance on B and S)
export const LAPS = [
  { id: 'r1-1', r: 1, a: 1, out: 'completed', bias: 5.6, sbias: 4.8, amp: 0.6, start: 160, end: -60, maeB: 5.8, maeS: 5.6, p95B: 7.8, tolB: 0.96, tolS: 0.96, endB: 4.1, bound: 7.2, boundS: 7.4, coord: 0.21, rev: 3, jit: 1.3, spike: 4.4, mid: 140 },
  { id: 'r2-1', r: 2, a: 1, out: 'completed', bias: 4.4, sbias: 3.6, amp: 0.8, start: 120, end: -90, maeB: 4.9, maeS: 4.8, p95B: 7.4, tolB: 0.96, tolS: 0.96, endB: 3.0, bound: 6.6, boundS: 6.8, coord: 0.17, rev: 3, jit: 1.1, spike: 4.0, mid: 128 },
  { id: 'r3-1', r: 3, a: 1, out: 'completed', bias: -1.2, sbias: 1.6, amp: 2.0, start: 84, end: -120, maeB: 2.6, maeS: 3.9, p95B: 6.1, tolB: 0.97, tolS: 0.97, endB: 1.4, bound: 4.2, boundS: 4.4, coord: 0.08, rev: 1, jit: 0.6, spike: 2.3, mid: 95, gap: [2.62, 2.78] },
  { id: 'r4-1', r: 4, a: 1, out: 'completed', bias: 1.8, sbias: 2.2, amp: 1.6, start: 90, end: -95, maeB: 3.0, maeS: 4.0, p95B: 6.6, tolB: 0.97, tolS: 0.97, endB: 1.9, bound: 4.6, boundS: 4.7, coord: 0.11, rev: 2, jit: 0.7, spike: 2.9, mid: 110 },
  { id: 'r5-1', r: 5, a: 1, out: 'source-lost', bias: 1.4, sbias: 1.8, amp: 1.5, start: 96, end: -100, lost: 2.6 },
  { id: 'r5-2', r: 5, a: 2, out: 'completed', bias: 1.5, sbias: 1.9, amp: 1.5, start: 88, end: -100, maeB: 2.8, maeS: 3.7, p95B: 6.4, tolB: 0.97, tolS: 0.97, endB: 1.6, bound: 4.4, boundS: 4.5, coord: 0.10, lowCov: true, rev: 1, jit: 0.6, spike: 2.6, mid: 104 },
  { id: 'r6-1', r: 6, a: 1, out: 'completed', bias: 1.2, sbias: 1.4, amp: 1.4, start: 70, end: -80, maeB: 2.4, maeS: 3.5, p95B: 5.6, tolB: 0.98, tolS: 0.98, endB: 1.2, bound: 3.9, boundS: 4.1, coord: 0.07, rev: 1, jit: 0.5, spike: 2.1, mid: 90 },
  { id: 'r7-1', r: 7, a: 1, out: 'completed', bias: 0.9, sbias: 1.2, amp: 1.3, start: 60, end: -70, maeB: 2.2, maeS: 3.3, p95B: 5.1, tolB: 0.98, tolS: 0.98, endB: 1.0, bound: 3.5, boundS: 3.8, coord: 0.06, rev: 1, jit: 0.5, spike: 1.9, mid: 84 },
  { id: 'r8-1', r: 8, a: 1, out: 'completed', bias: 0.6, sbias: 0.9, amp: 1.2, start: 55, end: -60, maeB: 2.0, maeS: 3.1, p95B: 4.6, tolB: 0.99, tolS: 0.98, endB: 0.9, bound: 3.2, boundS: 3.5, coord: 0.05, rev: 0, jit: 0.4, spike: 1.7, mid: 78 },
];
// DATA-END

const root = document.querySelector('[data-history]');
const TOL = 8;
const byId = Object.fromEntries(LAPS.map((l) => [l.id, l]));
const name = (l) => `R${l.r}.${l.a}`;
const sgn = (v) => (v > 0 ? `+${v}` : `${v}`);
const f1 = (v) => (v == null ? 'n/a' : v.toFixed(1));
const noise = (t, s) => 0.55 * Math.sin(2.1 * t + s) + 0.35 * Math.sin(5.3 * t + 1.7 * s) + 0.2 * Math.sin(11.9 * t + 0.4 * s);

/** Recorded input of a lap at time t (s): the drill shape, time-warped by its start/end delay, plus bias and noise. */
function trace(L, t, raw) {
  if (L.lost != null && t > L.lost) return null;
  if (L.gap && t > L.gap[0] && t < L.gap[1]) return null;
  const s = L.r * 1.618 + L.a;
  const a = 1.5 + L.start / 1000, b = 3.5 + L.end / 1000;
  const u = clamp((t - a) / (b - a), 0, 1);
  let brake = t < a ? 60 * Math.min(1, t / 0.12) + L.bias : t < b ? 60 * (1 - u) ** 2 + L.bias * (1 - u) : 0;
  brake += L.amp * noise(t, s) * (brake > 1 ? 1 : 0.15);
  let steer = (50 + L.sbias) * u + L.amp * noise(t * 0.8, s + 4.2);
  if (raw) { brake += 0.8 * Math.sin(41 * t + s) * (brake > 1 ? 1 : 0.2); steer += 0.7 * Math.sin(37 * t + 2 * s); }
  return { brake: clamp(brake, 0, 100), steer: clamp(steer, -100, 100) };
}
const series = (L, key, raw, map = (t) => t) => sample((t) => trace(L, t, raw)?.[key] ?? null, 0, 5).map(([t, v]) => [map(t), v]);
const lastValid = (pts) => { for (let i = pts.length - 1; i >= 0; i--) if (pts[i][1] != null) return pts[i]; return null; };

if (root) init();

function init() {
  const $ = (s) => root.querySelector(s);
  const $$ = (s) => [...root.querySelectorAll(s)];
  let lap = byId['r3-1'];
  let raw = true;

  // ---------------- round chart ----------------
  const svg = $('[data-h="chart"]');
  const chart = createChart(svg, { lanes: drillLanes(), phases: drillPhases(), xTicks: [0, 1, 2, 3, 4, 5], xLabel: 's' });
  drawDrillTarget(chart);
  chart.line('ab', 'b', 'c-actual c-b');
  chart.line('as', 's', 'c-actual c-s');

  const ZOOMS = [1, 2, 4];
  let zi = 0, t0 = 0;
  const span = () => 5 / ZOOMS[zi];
  function ticks() {
    const sp = span(), step = sp >= 5 ? 1 : sp >= 2.5 ? 0.5 : 0.25, out = [];
    for (let t = Math.ceil(t0 / step - 1e-9) * step; t <= t0 + sp + 1e-9; t += step) out.push(Math.round(t * 1000) / 1000);
    return out;
  }
  function drawTrace() {
    const b = series(lap, 'brake', raw), s = series(lap, 'steer', raw);
    chart.setLine('ab', b); chart.setLine('as', s);
    if (lap.gap) chart.gap('g', ...lap.gap); else if (lap.lost != null) chart.gap('g', lap.lost, 5); else chart.gap('g', null);
    const end = t0 + span();
    const clip = (pts) => lastValid(pts.filter(([t]) => t <= end + 1e-9));
    const lb = clip(b), ls = clip(s);
    chart.labels([
      lb && { id: 'b', lane: 'b', t: lb[0], v: lb[1], text: `B ${Math.round(lb[1])}`, cls: 'c-label--b' },
      ls && { id: 's', lane: 's', t: ls[0], v: ls[1], text: `S ${sgn(Math.round(ls[1]))}`, cls: 'c-label--s' },
    ].filter(Boolean));
  }
  function setZoom(nextZi, nextT0) {
    zi = clamp(nextZi, 0, ZOOMS.length - 1);
    t0 = clamp(Math.round(nextT0 / (span() / 4)) * (span() / 4), 0, 5 - span());
    chart.setDomain(t0, span(), { xTicks: ticks() });
    drawTrace();
    $('[data-h="zoom"]').textContent = `${ZOOMS[zi]}x`;
    $$('[data-zoom]').forEach((k) => {
      const op = k.dataset.zoom;
      const off = (op === 'in' && zi === ZOOMS.length - 1) || (op === 'out' && zi === 0) || (op === 'left' && t0 <= 0) || (op === 'right' && t0 >= 5 - span() - 1e-9) || (op === 'reset' && zi === 0);
      if (off) k.setAttribute('aria-disabled', 'true'); else k.removeAttribute('aria-disabled');
    });
    summary();
  }
  const f2 = (v) => String(Math.round(v * 100) / 100);
  const zoomOps = {
    in: () => setZoom(zi + 1, t0 + span() / 4),
    out: () => setZoom(zi - 1, t0 - span() / 2),
    left: () => setZoom(zi, t0 - span() / 4),
    right: () => setZoom(zi, t0 + span() / 4),
    reset: () => setZoom(0, 0),
  };
  $$('[data-zoom]').forEach((k) => k.addEventListener('click', () => { if (k.getAttribute('aria-disabled') !== 'true') zoomOps[k.dataset.zoom](); }));
  const KEYMAP = { '+': 'in', '=': 'in', '-': 'out', _: 'out', ArrowLeft: 'left', ArrowRight: 'right', 0: 'reset' };
  $('[data-h="plot"]').addEventListener('keydown', (e) => {
    const op = KEYMAP[e.key];
    if (!op || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    zoomOps[op]();
    const k = $(`[data-zoom="${op}"]`);
    k.classList.add('is-pressed'); setTimeout(() => k.classList.remove('is-pressed'), 140);
  });

  // filtered / raw
  $('[data-h="filter"]').addEventListener('tb:change', (e) => {
    raw = !e.detail.value;
    $('[data-h="filter-status"]').textContent = raw ? 'Showing raw input' : 'Showing filtered trace';
    drawTrace(); fillTable(); summary();
  });

  function fillTable() {
    const rows = [];
    for (let i = 0; i <= 10; i++) {
      const t = i / 2, tg = target(t), v = trace(lap, Math.min(t, 4.999), raw);
      rows.push(`<tr><th scope="row" class="num">${t.toFixed(1)}</th><td class="r">${Math.round(tg.brake)}</td><td class="r">${v ? Math.round(v.brake) : 'n/a'}</td><td class="r">${sgn(Math.round(tg.steer))}</td><td class="r">${v ? sgn(Math.round(v.steer)) : 'n/a'}</td><td class="r">n/a</td></tr>`);
    }
    $('[data-h="table-body"]').innerHTML = rows.join('');
    $('[data-h="table-cap"]').textContent = `${name(lap)} every 0.5 s, ${raw ? 'raw' : 'filtered'}. n/a: no valid sample.`;
  }

  function summary() {
    const lost = lap.out === 'source-lost';
    const parts = [`${name(lap)}, ${lost ? `source lost at ${lap.lost} s, not scored` : 'completed'}.`];
    if (!lost) {
      parts.push(`Brake holds near 60% for 1.5 s, then releases from ${(1.5 + lap.start / 1000).toFixed(2)} s to ${(3.5 + lap.end / 1000).toFixed(2)} s (start ${sgn(lap.start)} ms, end ${sgn(lap.end)} ms). Mean absolute error ${f1(lap.maeB)} pp, ${Math.round(lap.tolB * 100)}% of samples within plus or minus ${TOL} pp.`);
      parts.push(`Steering builds to about +50% by 3.5 s; mean absolute error ${f1(lap.maeS)} pp, ${Math.round(lap.tolS * 100)}% within tolerance.`);
    } else parts.push('The brake hold and the start of the release were recorded; nothing after the source was lost.');
    if (lap.gap) parts.push(`No valid sample from ${lap.gap[0]} to ${lap.gap[1]} s.`);
    parts.push(`Throttle: no data. Showing ${f2(t0)} to ${f2(t0 + span())} s at zoom ${ZOOMS[zi]}x, ${raw ? 'raw input' : 'filtered trace'}.`);
    $('[data-h="summary"]').textContent = parts.join(' ');
  }

  // ---------------- round selection (the list is the round chooser) ----------------
  const when = (v) => (v > 0 ? 'late' : v < 0 ? 'early' : 'on time');
  function choose(id) {
    lap = byId[id];
    $$('.lap').forEach((b) => { if (b.dataset.lap === id) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current'); });
    $$('[data-col]').forEach((c) => c.classList.toggle('is-sel', c.dataset.col === id));
    const lost = lap.out === 'source-lost';
    $('[data-h="round-name"]').textContent = name(lap);
    $('[data-h="round-out"]').className = `lap__out lap__out--${lost ? 'lost' : 'ok'}`;
    $('[data-h="round-out-t"]').textContent = lost ? `source lost at ${lap.lost} s` : 'completed';
    $$('[data-tile]').forEach((tile) => {
      const k = tile.dataset.tile, v = lost ? null : lap[k]; // an unscored attempt has no measures
      const out = v == null ? 'n/a' : k.startsWith('mae') ? f1(v) : k.startsWith('tol') ? v.toFixed(2) : sgn(v);
      tile.querySelector('[data-v]').textContent = out;
      tile.classList.toggle('is-na', v == null);
      const sub = tile.querySelector('[data-sub]');
      if (k === 'maeB') sub.textContent = v == null ? 'not scored' : 'lower is better';
      else if (k === 'tolB') sub.textContent = v == null ? 'not scored' : `steering ${lap.tolS.toFixed(2)}`;
      else if (k === 'start' || k === 'end') sub.textContent = v == null ? 'not scored' : when(v);
    });
    $('[data-h="tiles-note"]').hidden = !lost;
    drawTrace(); fillTable(); summary();
  }
  $$('.lap').forEach((b) => b.addEventListener('click', () => { choose(b.dataset.lap); drawCompare(); }));

  // ---------------- compare rounds (inside More detail) ----------------
  const cmpSvgs = { b: $('[data-cmp="b"]'), s: $('[data-cmp="s"]') };
  const laneDefs = drillLanes();
  const cmp = {};
  let ch = 'b', norm = false;
  for (const c of ['b', 's']) {
    const lane = { ...laneDefs.find((l) => l.id === c), weight: 1 };
    cmp[c] = createChart(cmpSvgs[c], { lanes: [lane], phases: drillPhases(true), xTicks: [0, 1, 2, 3, 4, 5], xLabel: 's' });
    const pts = sample(target, 0, 5, 0.05).map(([t, v]) => [t, c === 'b' ? v.brake : v.steer]);
    cmp[c].line('d', c, `c-target c-${c} cmp-target`);
    cmp[c].setLine('d', pts);
    cmp[c].pts = pts;
    LAPS.forEach((L) => cmp[c].line(L.id, c, `c-actual c-${c} cmp-line`));
  }
  function drawCompare() {
    const checked = $$('[data-cmp-round]').filter((x) => x.checked).map((x) => x.value);
    const c = cmp[ch], key = ch === 'b' ? 'brake' : 'steer', map = norm ? (t) => t * 20 : (t) => t;
    cmpSvgs.b.toggleAttribute('hidden', ch !== 'b'); cmpSvgs.s.toggleAttribute('hidden', ch !== 's'); // SVG has no .hidden property
    c.setDomain(0, norm ? 100 : 5, norm
      ? { xTicks: [0, 25, 50, 75, 100], xLabel: '%', phases: drillPhases(true).map((p) => ({ ...p, from: p.from * 20, to: p.to * 20 })) }
      : { xTicks: [0, 1, 2, 3, 4, 5], xLabel: 's', phases: drillPhases(true) });
    c.setLine('d', c.pts.map(([t, v]) => [map(t), v]));
    const labels = [];
    LAPS.forEach((L) => {
      const on = checked.includes(L.id);
      const pts = on ? series(L, key, false, map) : null;
      c.setLine(L.id, pts);
      const path = cmpSvgs[ch].querySelectorAll('.cmp-line')[LAPS.indexOf(L)];
      path.classList.toggle('is-sel', L.id === lap.id);
      const end = pts && lastValid(pts);
      if (end) labels.push({ id: L.id, lane: ch, t: end[0], v: end[1], text: name(L), cls: `c-label--${ch}` });
    });
    c.labels(labels);
    $('[data-h="cmp-sum"]').textContent = `${ch === 'b' ? 'Brake' : 'Steering'} overlay of ${checked.length ? checked.map((id) => name(byId[id])).join(', ') : 'no rounds'}, by ${norm ? 'normalized progress' : 'time'}.`;
  }
  root.addEventListener('tb:change', (e) => {
    if (e.detail.name === 'cmp-ch') { ch = /steer/i.test(e.detail.value) ? 's' : 'b'; drawCompare(); }
    else if (e.detail.name === 'cmp-x') { norm = /normal/i.test(e.detail.value); drawCompare(); }
  });
  $$('[data-cmp-round]').forEach((x) => x.addEventListener('change', drawCompare));

  // ---------------- suggestion: apply + confirm ----------------
  const apply = $('[data-h="apply"]'), confirm = $('[data-h="confirm"]');
  const setConfirm = (open) => { confirm.hidden = !open; apply.setAttribute('aria-expanded', open); };
  apply.addEventListener('click', () => {
    if (apply.getAttribute('aria-disabled') === 'true') return;
    setConfirm(true); confirm.querySelector('[data-h="confirm-yes"]').focus();
  });
  confirm.querySelector('[data-h="confirm-yes"]').addEventListener('click', () => {
    setConfirm(false);
    apply.setAttribute('aria-disabled', 'true');
    apply.querySelector('[data-h="apply-label"]').textContent = 'Confirmed (prototype)';
    $('[data-h="apply-status"]').textContent = 'In the app, the next session would use advanced. This prototype does not change Train.';
    toast('Prototype: not applied', { body: 'In the app, the next session would use advanced. This prototype does not change Train.' });
    apply.focus();
  });
  if (new URLSearchParams(location.search).get('confirm') === '1') setConfirm(true); // review screenshots
  const cancel = () => { setConfirm(false); apply.focus(); };
  confirm.querySelector('[data-h="confirm-no"]').addEventListener('click', cancel);
  confirm.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(); } });

  choose(lap.id);
  setZoom(0, 0);
  drawCompare();

  // ---------------- entry reveal (240 ms, 40 ms stagger; none under reduced motion) ----------------
  onViewChange((v, prev) => { if (v === 'history' && prev !== 'history') revealList($$('[data-reveal]')); });
}
