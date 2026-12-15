// Renderers: the generic SVG chart helper (reused by History), the LED strip, and the Train / Main dash.
// Live writes: CSSOM custom properties, SVG attributes and textContent only. Nothing live is tweened.
import { DRILL, target, actual, phaseAt } from './sim.js';
import { popNumeral, debriefIn, fadeIn } from './motion.js';

const NS = 'http://www.w3.org/2000/svg';
export function svgEl(tag, attrs = {}, parent) {
  const el = document.createElementNS(NS, tag);
  for (const k in attrs) el.setAttribute(k, attrs[k]);
  if (parent) parent.append(el);
  return el;
}
const f1 = (v) => (Math.round(v * 10) / 10).toFixed(1);
export const pct = (v) => (v == null ? 'n/a' : `${Math.round(v)}%`);
export const spct = (v) => { if (v == null) return 'n/a'; const r = Math.round(v); return `${r > 0 ? '+' : ''}${r}%`; };

/** Sample f(t) -> number|null over [t0, t1]. Returns [[t, v], ...]; null values become gaps. */
export function sample(f, t0, t1, dt = 0.02) {
  const pts = [];
  for (let t = t0; t < t1 + 1e-9; t += dt) pts.push([t, f(t)]);
  if (pts.length && pts[pts.length - 1][0] < t1) pts.push([t1, f(t1)]);
  return pts;
}

/**
 * Collision avoidance for riding labels. items: [{ y, h }] in px (y = desired centre).
 * Returns the items with y adjusted so no two overlap (gap px), clamped to [lo, hi].
 */
export function placeLabels(items, lo, hi, gap = 4) {
  const s = [...items].sort((a, b) => a.y - b.y);
  for (let i = 0; i < s.length; i++) {
    const min = i ? s[i - 1].y + (s[i - 1].h + s[i].h) / 2 + gap : lo + s[i].h / 2;
    if (s[i].y < min) s[i].y = min;
  }
  for (let i = s.length - 1; i >= 0; i--) {
    const max = i < s.length - 1 ? s[i + 1].y - (s[i + 1].h + s[i].h) / 2 - gap : hi - s[i].h / 2;
    if (s[i].y > max) s[i].y = max;
  }
  return items;
}

/**
 * Generic lane chart on an <svg>. The viewBox tracks the element's pixel size, so text is true px.
 * opts: { duration, lanes: [{ id, min, max, grid: [..], ticks: [..], label, weight, fmt }],
 *         phases: [{ from, to, label }], xTicks: [..], waveform: bool, padL, padR, xLabel }
 * Returns an API: x(t), y(lane, v), line(id, lane, cls), setLine(id, pts), band(id, lane, lo, hi),
 * playhead(t|null), gap(id, lane?, t0, t1), labels([{ id, lane, t, v, text, cls }]), wave(fnPast, fnFuture, tNow),
 * phaseActive(i), onLayout(fn), layout().
 */
export function createChart(svg, opts) {
  const o = { t0: 0, duration: 5, phases: [], xTicks: [0, 1, 2, 3, 4, 5], waveform: false, padL: 34, padR: 10, ...opts };
  svg.classList.add('chart');
  const keep = [...svg.querySelectorAll('title, desc')];
  svg.replaceChildren(...keep);
  const gStatic = svgEl('g', { class: 'c-static' }, svg);
  const gBands = svgEl('g', { class: 'c-bands' }, svg);
  const gFuture = svgEl('g', { class: 'c-future' }, svg);
  const gLines = svgEl('g', { class: 'c-lines' }, svg);
  const gWave = svgEl('g', { class: 'c-wave' }, svg);
  const gTop = svgEl('g', { class: 'c-top' }, svg);
  const L = {}; // lane geometry
  const lines = new Map(), bands = new Map(), gaps = new Map(), layoutFns = new Set();
  let W = 0, H = 0, plotT = 0, plotB = 0, waveY = 0, waveH = 0, phaseLabels = [], lastPlay = null, lastTag = '', lastLabels = [], lastWave = null;
  const head = { line: null, knob: null, tag: null, rect: null, text: null };
  const labelEls = new Map();
  let bars = [];
  const NB = 56;

  const x = (t) => o.padL + ((t - o.t0) / o.duration) * (W - o.padL - o.padR);
  const tEnd = () => o.t0 + o.duration;
  const inDom = (t) => t >= o.t0 - 1e-9 && t <= tEnd() + 1e-9; // zoomed domain (History)
  const y = (lane, v) => { const l = L[lane]; return l.top + (1 - (v - l.min) / (l.max - l.min)) * l.h; };
  const pathD = (lane, pts) => {
    let d = '', pen = false;
    for (const [t, v] of pts) {
      if (v == null || !inDom(t)) { pen = false; continue; }
      d += `${pen ? 'L' : 'M'}${x(t).toFixed(1)} ${y(lane, v).toFixed(1)}`;
      pen = true;
    }
    return d || 'M0 0';
  };

  function layout() {
    const r = svg.getBoundingClientRect();
    if (!r.width || !r.height) return; // hidden view: the ResizeObserver lays out when shown
    W = Math.max(120, Math.round(r.width)); H = Math.max(80, Math.round(r.height));
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    const top = o.phases.length ? 20 : 6;
    const axis = o.axis ?? 18;
    waveH = o.waveform ? Math.min(40, Math.max(24, H * 0.12)) : 0;
    const waveGap = o.waveform ? 10 : 0;
    const laneGap = 10;
    const avail = H - top - axis - waveH - waveGap - laneGap * (o.lanes.length - 1);
    const tw = o.lanes.reduce((s, l) => s + (l.weight || 1), 0);
    let cur = top;
    o.lanes.forEach((l) => { const h = (avail * (l.weight || 1)) / tw; L[l.id] = { ...l, top: cur, h }; cur += h + laneGap; });
    plotT = top; plotB = cur - laneGap;
    waveY = plotB + axis + waveGap + waveH / 2;
    drawStatic();
    lines.forEach((ln) => ln.pts && ln.el.setAttribute('d', pathD(ln.lane, ln.pts)));
    bands.forEach((b) => drawBand(b));
    gaps.forEach((g) => g.t0 != null && drawGap(g));
    if (o.waveform) buildWave();
    layoutFns.forEach((fn) => fn());
    if (lastPlay !== null) playhead(lastPlay);
    if (lastLabels.length) labels(lastLabels);
    if (lastWave) wave(...lastWave);
  }

  function drawStatic() {
    gStatic.replaceChildren(); gTop.replaceChildren(); gFuture.replaceChildren(); labelEls.clear();
    const x0 = x(o.t0), x1 = x(tEnd());
    o.lanes.forEach((l) => {
      const g = L[l.id];
      svgEl('rect', { class: 'c-plot', x: x0, y: g.top, width: x1 - x0, height: g.h, rx: 4 }, gStatic);
      (l.grid || []).forEach((v) => svgEl('line', { class: v === 0 && l.min < 0 ? 'c-grid c-grid--zero' : 'c-grid', x1: x0, x2: x1, y1: y(l.id, v), y2: y(l.id, v) }, gStatic));
      (l.ticks || []).forEach((v) => { const t = svgEl('text', { class: 'c-tick', x: x0 - 6, y: y(l.id, v) + 4, 'text-anchor': 'end' }, gStatic); t.textContent = l.fmt ? l.fmt(v) : v; });
      if (l.label) { const t = svgEl('text', { class: 'c-lane', x: x0 + 8, y: g.top + 15 }, gStatic); t.textContent = l.label; }
      g.future = svgEl('rect', { class: 'c-futurefill', x: x1, y: g.top, width: 0, height: g.h }, gFuture);
    });
    o.xTicks.forEach((t) => { const tx = svgEl('text', { class: 'c-tick', x: x(t), y: plotB + 14, 'text-anchor': t === o.t0 ? 'start' : t === tEnd() ? 'end' : 'middle' }, gStatic); tx.textContent = t === tEnd() && o.xLabel ? `${t} ${o.xLabel}` : t; });
    phaseLabels = o.phases.map((p, i) => {
      const a = Math.max(p.from, o.t0), b = Math.min(p.to, tEnd());
      if (p.from > o.t0 && p.from < tEnd()) svgEl('line', { class: 'c-phase', x1: x(p.from), x2: x(p.from), y1: plotT - 6, y2: plotB }, gStatic);
      const t = svgEl('text', { class: 'c-phase-label', x: (x(a) + x(b)) / 2, y: 12, 'text-anchor': 'middle' }, gStatic);
      t.textContent = b <= a ? '' : p.short && x(b) - x(a) < p.label.length * 7 + 12 ? p.short : p.label;
      return t;
    });
    if (o.waveform) svgEl('line', { class: 'c-wave-axis', x1: x0, x2: x1, y1: waveY, y2: waveY }, gStatic);
    head.line = head.knob = head.tag = null;
  }

  function drawBand(b) {
    const pts = b.pts.filter(([t]) => inDom(t));
    const up = pts.map(([t, v]) => `${x(t).toFixed(1)},${y(b.lane, Math.min(L[b.lane].max, v + b.tol)).toFixed(1)}`);
    const dn = pts.slice().reverse().map(([t, v]) => `${x(t).toFixed(1)},${y(b.lane, Math.max(L[b.lane].min, v - b.tol)).toFixed(1)}`);
    b.el.setAttribute('points', up.concat(dn).join(' '));
  }
  function drawGap(g) {
    const l = L[g.lane] || { top: plotT, h: plotB - plotT };
    const lane = g.lane ? l : { top: plotT, h: plotB - plotT };
    const g0 = Math.max(g.t0, o.t0), g1 = Math.min(g.t1, tEnd());
    g.el.setAttribute('x', x(g0)); g.el.setAttribute('width', Math.max(0, x(g1) - x(g0)));
    g.el.setAttribute('y', lane.top); g.el.setAttribute('height', lane.h);
  }

  function line(id, lane, cls) { const el = svgEl('path', { class: cls }, gLines); lines.set(id, { el, lane, pts: null }); return el; }
  function setLine(id, pts) { const ln = lines.get(id); ln.pts = pts; ln.el.setAttribute('d', pts && W ? pathD(ln.lane, pts) : 'M0 0'); } // drawn on layout when hidden
  function band(id, lane, pts, tol) { const el = svgEl('polygon', { class: 'c-band' }, gBands); const b = { el, lane, pts, tol }; bands.set(id, b); if (W) drawBand(b); return el; }
  /** Shade a no-data gap [t0, t1] (null hides it). */
  function gap(id, t0, t1, lane = null) {
    let g = gaps.get(id);
    if (!g) { g = { el: svgEl('rect', { class: 'c-gap' }, gBands), lane }; gaps.set(id, g); }
    if (t0 == null) { g.t0 = null; g.el.setAttribute('width', 0); return; }
    Object.assign(g, { t0, t1 }); if (W) drawGap(g);
  }

  /** Playhead at t (null hides it). label: optional text riding the playhead under the plot (e.g. elapsed "2.4 s"). */
  function playhead(t, label = lastTag) {
    lastPlay = t; lastTag = label;
    if (!W) return;
    if (!head.line) {
      head.line = svgEl('line', { class: 'c-playhead' }, gTop);
      head.knob = svgEl('path', { class: 'c-playhead-knob' }, gTop);
      head.tag = svgEl('g', { class: 'c-playhead-label' }, gTop);
      head.rect = svgEl('rect', { rx: 4, height: 20 }, head.tag);
      head.text = svgEl('text', { 'text-anchor': 'middle' }, head.tag);
    }
    const hidden = t == null;
    head.line.classList.toggle('is-hidden', hidden); head.knob.classList.toggle('is-hidden', hidden);
    head.tag.classList.toggle('is-hidden', hidden || !label);
    if (hidden) { Object.values(L).forEach((l) => l.future?.setAttribute('width', 0)); return; }
    if (label) {
      const w = 14 + label.length * 7.2, cx = Math.max(o.padL + w / 2, Math.min(W - w / 2, x(t)));
      if (head.text.textContent !== label) head.text.textContent = label;
      head.rect.setAttribute('x', (cx - w / 2).toFixed(1)); head.rect.setAttribute('width', w.toFixed(1)); head.rect.setAttribute('y', (plotB + 2).toFixed(1));
      head.text.setAttribute('x', cx.toFixed(1)); head.text.setAttribute('y', (plotB + 16.5).toFixed(1));
    }
    const px = x(t).toFixed(1);
    const bottom = o.waveform ? waveY + waveH / 2 : plotB;
    head.line.setAttribute('x1', px); head.line.setAttribute('x2', px);
    head.line.setAttribute('y1', plotT - 4); head.line.setAttribute('y2', bottom);
    head.knob.setAttribute('d', `M${px} ${plotT} l-5 -7 h10 z`);
    Object.values(L).forEach((l) => { l.future?.setAttribute('x', px); l.future?.setAttribute('width', Math.max(0, x(o.duration) - px)); });
  }

  /** Riding labels at the end of each trace, with collision avoidance per lane. */
  function labels(items) {
    lastLabels = items;
    if (!W) return;
    const seen = new Set();
    const byLane = {};
    items.forEach((it) => {
      if (it.v == null) return;
      (byLane[it.lane] ||= []).push({ ...it, y: y(it.lane, it.v), h: 20 });
    });
    for (const lane in byLane) {
      const l = L[lane];
      placeLabels(byLane[lane], l.top + 2, l.top + l.h - 2, 3);
      byLane[lane].forEach((it) => {
        seen.add(it.id);
        let e = labelEls.get(it.id);
        if (!e) {
          const g = svgEl('g', { class: `c-label ${it.cls || ''}` }, gTop);
          e = { g, dot: svgEl('circle', { r: 4, class: 'c-dot' }, g), rect: svgEl('rect', { rx: 4, height: 20 }, g), text: svgEl('text', {}, g), str: '' };
          labelEls.set(it.id, e);
        }
        e.g.classList.remove('is-hidden');
        if (e.str !== it.text) { e.text.textContent = it.text; e.str = it.text; }
        const w = 12 + it.text.length * 7.4;
        const px = x(it.t), py = y(lane, it.v);
        let lx = px + 10;
        if (lx + w > W - 2) lx = px - 10 - w;
        e.dot.setAttribute('cx', px.toFixed(1)); e.dot.setAttribute('cy', py.toFixed(1));
        e.rect.setAttribute('x', lx.toFixed(1)); e.rect.setAttribute('y', (it.y - 10).toFixed(1)); e.rect.setAttribute('width', w.toFixed(1));
        e.text.setAttribute('x', (lx + 6).toFixed(1)); e.text.setAttribute('y', (it.y + 5).toFixed(1));
      });
    }
    labelEls.forEach((e, id) => { if (!seen.has(id)) e.g.classList.add('is-hidden'); });
  }

  function buildWave() {
    gWave.replaceChildren();
    const bw = ((x(o.duration) - x(0)) / NB) * 0.62;
    bars = Array.from({ length: NB }, (_, i) => {
      const t = ((i + 0.5) / NB) * o.duration;
      return { t, el: svgEl('rect', { x: (x(t) - bw / 2).toFixed(1), width: bw.toFixed(1), rx: 1.5 }, gWave), k: '' };
    });
  }
  /** Waveform strip: solid mirrored bars for fnPast(t) up to tNow, outlined bars for fnFuture(t) after. */
  function wave(fnPast, fnFuture, tNow) {
    lastWave = [fnPast, fnFuture, tNow];
    bars.forEach((b) => {
      const past = tNow != null && b.t <= tNow;
      const v = past ? fnPast(b.t) : fnFuture(b.t);
      const cls = v == null ? 'wf-gap' : past ? 'wf-past' : 'wf-future';
      const h = v == null ? 2 : Math.max(2, (v / 100) * waveH);
      const k = `${cls}${h.toFixed(1)}`;
      if (k === b.k) return;
      b.k = k;
      b.el.setAttribute('class', cls);
      b.el.setAttribute('y', (waveY - h / 2).toFixed(1));
      b.el.setAttribute('height', h.toFixed(1));
    });
  }

  function phaseActive(i) { phaseLabels.forEach((t, j) => t.classList.toggle('is-current', j === i)); }

  new ResizeObserver(() => layout()).observe(svg);
  layout();
  /** Zoom/pan (History): show [t0, t0 + duration]; more = { xTicks, xLabel, phases }. */
  function setDomain(t0, duration, more = {}) { Object.assign(o, { t0, duration }, more); layout(); }

  return { x, y, setDomain, line, setLine, band, gap, playhead, labels, wave, phaseActive, layout, onLayout: (fn) => layoutFns.add(fn), get width() { return W; }, get height() { return H; } };
}

/** Standard lanes for the B+S drill (Train, Main, preview, History). compact = fewer ticks. */
export function drillLanes(compact = false) {
  return [
    { id: 'b', min: 0, max: 100, grid: [0, 25, 50, 75, 100], ticks: compact ? [0, 50, 100] : [0, 25, 50, 75, 100], label: 'Brake %', weight: 3 },
    { id: 's', min: -100, max: 100, grid: [-50, 0, 50], ticks: [-50, 0, 50], label: compact ? 'Steering %' : 'Steering % (provisional)', weight: 2, fmt: (v) => (v > 0 ? `+${v}` : v) },
  ];
}
export const drillPhases = (short = false) => DRILL.phases.map((p, i) => ({ from: p.from, to: p.to, label: short ? `P${i + 1}` : `Phase ${i + 1}: ${p.label}`, short: `P${i + 1}` }));

/** Draw the drill's desired traces + tolerance bands on a chart (dashed target lines). */
export function drawDrillTarget(chart, { bands = true } = {}) {
  const pts = sample(target, 0, DRILL.duration, 0.05);
  if (bands) {
    chart.band('tb', 'b', pts.map(([t, v]) => [t, v.brake]), DRILL.tolerance);
    chart.band('ts', 's', pts.map(([t, v]) => [t, v.steer]), DRILL.tolerance);
  }
  chart.line('db', 'b', 'c-target c-b'); chart.setLine('db', pts.map(([t, v]) => [t, v.brake]));
  chart.line('ds', 's', 'c-target c-s'); chart.setLine('ds', pts.map(([t, v]) => [t, v.steer]));
}

// ---------- LED strip ----------
const NLED = 15;
const zone = (i) => { const d = Math.abs(i - 7); return d <= 3 ? 'g' : d <= 5 ? 'a' : 'r'; };
/** Build 15 LEDs in a container (idempotent). */
export function buildLeds(box) {
  if (box.children.length === NLED) return [...box.children];
  box.replaceChildren();
  return Array.from({ length: NLED }, (_, i) => { const s = document.createElement('span'); s.className = 'led'; s.dataset.z = zone(i); box.append(s); return s; });
}
/** Deviation strip states for a frame: '', 'g' | 'a' | 'r' (lit), 'dead' (grey). The countdown lights live in the stage chip. */
export function ledStates(f) {
  const out = Array(NLED).fill('');
  if (f.lost) return out.fill('dead');
  if (f.state === 'active' && f.e < 0.12 && !f.overlapDemo) return out; // 120 ms of dark after the lights go out
  if (f.deviation != null) {
    const idx = Math.max(-7, Math.min(7, Math.round(f.deviation / 2.5)));
    for (let i = Math.min(0, idx) - 1; i <= Math.max(0, idx) + 1; i++) { const j = i + 7; if (j >= 0 && j < NLED) out[j] = zone(j); }
  }
  if (f.overlap) [0, 1, 2, 12, 13, 14].forEach((j) => { out[j] = 'r'; });
  return out;
}
function setLeds(leds, states) {
  leds.forEach((l, i) => { const v = states[i]; if (l.dataset.l !== v) { if (v) l.dataset.l = v; else delete l.dataset.l; } });
}

// ---------- dash renderer (Train hero + chart + inputs; the Main mini reuses it) ----------
const STAGE = {
  prepare: ['Get ready', ''], countdown: ['Countdown', ''], active: ['Practising', ''], rest: ['Rest', ''],
  paused: ['Paused', '#i-pause'], source_lost: ['Input lost', '#i-warn'], complete: ['Session complete', '#i-check'], aborted: ['Stopped', '#i-stop'],
};
const PRIMARY = {
  idle: ['start', 'Start', 'G'], complete: ['start', 'Start', 'G'], aborted: ['start', 'Start', 'G'],
  paused: ['resume', 'Resume', 'Space'], source_lost: ['resume', 'Resume', 'Space'],
};
const GET_READY = ['Get ready: ', 'hold the brake at 60%'];

/** Instruction [plain, highlighted, tail] + Next text for a frame. */
function say(f) {
  const ph = DRILL.phases[f.phase];
  switch (f.state) {
    case 'idle': return [['Press ', 'Start'], " when you're ready", 'hold the brake at 60%'];
    case 'prepare': case 'countdown': return [GET_READY, '', DRILL.phases[0].next];
    case 'rest': return [[`Round ${f.round} `, 'done'], '', `round ${f.round + 1}, hold the brake at 60%`];
    case 'paused': return [['Press Space to ', 'resume'], '', `round ${f.round} continues where it stopped`];
    case 'source_lost': return [['Reconnect, then press ', 'Space'], '', `round ${f.round} continues where it stopped`];
    case 'complete': return [[`All ${f.done} rounds `, 'done'], '', 'review each round.'];
    case 'aborted': return [['Press ', 'Start'], ' for a new session', `round ${f.round} was not scored`];
    default: return [ph.say, '', ph.next];
  }
}

/**
 * Create a dash renderer over a root holding [data-d] hooks (Train or the Main mini).
 * Returns render(frame). Missing hooks are skipped, so smaller layouts reuse it.
 */
export function createDash(root, { compact = false } = {}) {
  const q = (k) => [...root.querySelectorAll(`[data-d="${k}"]`)];
  const one = (k) => root.querySelector(`[data-d="${k}"]`);
  const cache = new Map();
  const txt = (k, v) => { if (cache.get(k) === v) return; cache.set(k, v); q(k).forEach((el) => { el.textContent = v; }); };
  const attr = (el, k, v) => { if (el && el.getAttribute(k) !== v) el.setAttribute(k, v); };
  const prop = (el, k, v) => { if (el) el.style.setProperty(k, v); };

  const leds = q('leds').map(buildLeds);
  const chartSvg = one('chart');
  const lanes = drillLanes(compact);
  if (!compact) lanes[1].label = 'Steering %';
  const chart = chartSvg && createChart(chartSvg, {
    lanes, phases: drillPhases(compact), padL: compact ? 26 : 34, axis: compact ? 18 : 26,
    xTicks: compact ? [0, 5] : [0, 1, 2, 3, 4, 5], xLabel: 's',
  });
  if (chart) {
    drawDrillTarget(chart);
    chart.line('ab', 'b', 'c-actual c-b');
    chart.line('as', 's', 'c-actual c-s');
    chart.line('at', 'b', 'c-actual c-t');
    const tip = one('lane-tip');
    if (tip) chart.onLayout(() => { // "provisional" disclosure rides right after the steering lane label
      const lbl = chartSvg.querySelectorAll('.c-lane')[1];
      const w = lbl ? lbl.getComputedTextLength() : 66;
      prop(tip, '--x', `${(34 + 8 + w + 6).toFixed(0)}px`);
      prop(tip, '--y', `${(chart.y('s', 100) + 1).toFixed(0)}px`);
    });
  }
  const gB = root.querySelector('[data-gauge="brake"]');
  const gT = root.querySelector('[data-gauge="throttle"]');
  const needles = q('needle'), sTargets = q('steer-target'), sArcs = q('steer-arc');
  const stage = one('stage'), stageIcon = one('stage-icon'), count = one('count');
  const groups = stage ? [...stage.querySelectorAll('.stage__group')] : [];
  const debrief = one('debrief'), metrics = q('metric');
  const sayEl = root.querySelector('.hero__say');
  const primaryKey = one('primary-key');
  const announce = one('announce'), liveSr = one('live-sr'), alertEl = one('alert'), summary = one('chart-summary');
  const valuesBody = one('values'), valuesHead = one('values-head');
  const waveSvg = one('wave');
  const wave = waveSvg && buildWave(waveSvg);
  let prev = { state: null, stageKey: null, countdownN: null, lit: -1 };
  let lastSr = 0, lastSum = 0, lastVals = '';

  function setRich(k, [a, b], tail = '') {
    const key = `${a}|${b}|${tail}`;
    if (cache.get(k) === key) return;
    cache.set(k, key);
    q(k).forEach((el) => {
      const em = document.createElement('em'); em.textContent = b;
      el.replaceChildren(document.createTextNode(a), em, document.createTextNode(tail));
    });
  }

  return function render(f) {
    const st = f.state;
    const out = st === 'active' && f.e < 0.12 && !f.overlapDemo && (prev.state === 'countdown' || (prev.state === 'active' && prev.stageKey === 'countdown'));
    const stageKey = out ? 'countdown' : st;
    const [stageName, icon] = STAGE[st] || ['', ''];
    const stageText = st === 'rest' ? `Rest ${f.restLeft} s` : stageName;

    // --- state-level (only on change)
    if (st !== prev.state) {
      root.dataset.state = st;
      root.dataset.say = st === 'rest' ? 'debrief' : 'instr';
      if (stage) stage.hidden = st === 'idle';
      if (stageIcon && icon) stageIcon.setAttribute('href', icon);
      if (st === 'rest' && debrief) debriefIn(debrief, metrics);
      else if (sayEl && prev.state) fadeIn(sayEl);
      if (alertEl) alertEl.textContent = st === 'source_lost' ? 'No input for 250 ms. Check the connection.' : '';
      const [cmd, label, kbd] = PRIMARY[st] || ['pause', 'Pause', 'Space'];
      if (primaryKey) { primaryKey.dataset.cmd = cmd; primaryKey.setAttribute('aria-keyshortcuts', kbd === 'G' ? 'G' : 'Space'); }
      txt('primary-label', label); txt('primary-kbd', kbd);
      if (!compact) {
        txt('bar-label', label);
        const bar = document.querySelector('[data-d="bar-primary"]'); if (bar) bar.dataset.cmd = cmd;
      }
      if (announce) announce.textContent = st === 'idle' ? '' : st === 'countdown' ? `Countdown, ${f.countdownN}` : st === 'rest' ? `Round ${f.round} done. Rest ${f.restLeft} seconds.` : `${stageName}${f.inRound || st === 'prepare' ? `, round ${f.round} of ${f.rounds}` : ''}.`;
      prev.countdownN = null; prev.lit = -1;
    }
    if (stage && stageKey !== prev.stageKey) {
      stage.dataset.stage = stageKey;
      if (prev.stageKey && !out) fadeIn(stage, 150);
      prev.stageKey = stageKey;
    }
    if (stage) stage.classList.toggle('is-out', out);
    txt('stage-text', stageText);
    txt('stage-sr', st === 'countdown' ? `Countdown, ${f.countdownN}` : stageText);
    if (st === 'countdown') {
      const lit = Math.min(3, Math.floor(f.e) + 1);
      if (lit !== prev.lit) { groups.forEach((g, i) => { g.classList.toggle('is-lit', i < lit); if (i === lit - 1) popNumeral(g); }); prev.lit = lit; }
      if (f.countdownN !== prev.countdownN) {
        prev.countdownN = f.countdownN; txt('count', String(f.countdownN)); if (count) popNumeral(count);
        if (announce && cache.get('ann-n') !== f.countdownN) { cache.set('ann-n', f.countdownN); announce.textContent = `Countdown, ${f.countdownN}`; }
      }
    }
    root.dataset.overlap = f.overlap ? '1' : '0';
    if (alertEl && st !== 'source_lost') alertEl.textContent = f.overlap ? 'Brake and throttle both pressed. Lift off the throttle.' : '';

    // --- round, instruction, next
    txt('round', String(f.round)); txt('rounds', String(f.rounds));
    const [m, tail, nx] = say(f);
    setRich('instruction', m, tail);
    txt('next', nx);

    // --- deviation readout (the only live number in the chart header)
    let dev, devState = '', mode = 'none';
    const P = f.primary === 'steer' ? 'Steering' : 'Brake';
    if (f.lost) { dev = 'n/a'; devState = 'no input'; mode = 'out'; }
    else if (f.deviation != null) {
      const d = Math.round(f.deviation);
      dev = `${d > 0 ? '+' : ''}${d} pp`;
      const inTol = Math.abs(f.deviation) <= f.tolerance;
      devState = inTol ? 'in tolerance' : 'off target'; mode = inTol ? 'in' : 'out';
    } else dev = '';
    if (root.dataset.dev !== mode) root.dataset.dev = mode;
    txt('dev', dev); txt('dev-state', devState); txt('dev-label', `${P} vs target`);

    // --- instruments
    const inp = f.input;
    const tgOn = f.inRound && !f.lost;
    prop(gB, '--v', ((inp.brake ?? 0) / 100).toFixed(3));
    prop(gB, '--target', tgOn ? (f.target.brake / 100).toFixed(3) : st === 'countdown' ? '0.6' : '-1');
    prop(gT, '--v', ((inp.throttle ?? 0) / 100).toFixed(3));
    const deg = ((inp.steer ?? 0) / 100) * 120;
    needles.forEach((n) => attr(n, 'transform', `rotate(${deg.toFixed(1)} 32 32)`));
    sTargets.forEach((n) => { attr(n, 'transform', `rotate(${((f.target.steer / 100) * 120).toFixed(1)} 32 32)`); n.classList.toggle('is-hidden', !tgOn); });
    sArcs.forEach((a) => attr(a, 'd', arc(0, inp.steer == null ? 0 : deg)));
    txt('v-brake', pct(inp.brake)); txt('v-steer', spct(inp.steer)); txt('v-throttle', pct(inp.throttle));

    // --- LEDs
    const ls = ledStates(f);
    leds.forEach((l) => setLeds(l, ls));

    // --- chart
    const act = (t) => actual(t, f.seed, { overlap: f.overlapDemo });
    if (chart) {
      if (f.showTrace) {
        const pts = sample(act, 0, Math.max(0, f.traceT), 0.02);
        chart.setLine('ab', pts.map(([t, v]) => [t, v.brake]));
        chart.setLine('as', pts.map(([t, v]) => [t, v.steer]));
        chart.setLine('at', f.overlapDemo ? pts.map(([t, v]) => [t, v.throttle > 0.5 ? v.throttle : null]) : null);
        const end = act(f.traceT);
        const tgEnd = target(f.traceT), tb = Math.round(tgEnd.brake), ts = Math.round(tgEnd.steer);
        const items = [
          { id: 'b', lane: 'b', t: f.traceT, v: end.brake, text: compact ? `B ${Math.round(end.brake)}` : `B ${tb} / ${Math.round(end.brake)}`, cls: 'c-label--b' },
          { id: 's', lane: 's', t: f.traceT, v: end.steer, text: compact ? `S ${spct(end.steer).replace('%', '')}` : `S ${ts > 0 ? '+' : ''}${ts} / ${spct(end.steer).replace('%', '')}`, cls: 'c-label--s' },
        ];
        if (f.overlapDemo && end.throttle > 0.5) items.push({ id: 't', lane: 'b', t: f.traceT, v: end.throttle, text: `T ${Math.round(end.throttle)}`, cls: 'c-label--t' });
        chart.labels(st === 'rest' || st === 'complete' ? [] : items);
      } else {
        chart.setLine('ab', null); chart.setLine('as', null); chart.setLine('at', null); chart.labels([]);
      }
      chart.gap('lost', f.lost ? f.traceT : null, f.drillT);
      const showHead = f.inRound || ['countdown', 'idle', 'prepare'].includes(st);
      chart.playhead(showHead ? f.drillT : null, compact ? '' : `${f1(f.drillT)} s`);
      chart.phaseActive(f.inRound ? f.phase : -1);
    }
    if (wave) wave((t) => (f.lost && t > f.traceT ? null : act(t).brake), (t) => target(t).brake, f.showTrace ? f.traceT : null);

    // --- assistive mirrors: stage changes via [data-d=announce]; values at most every 2 s, only when the text changes
    const vals = `${P} ${dev}${devState ? `, ${devState}` : ''}. Brake ${pct(inp.brake)}, steering ${spct(inp.steer)}.`;
    if (liveSr && st === prev.state && f.inRound && f.now - lastSr >= 2000 && vals !== lastVals) { liveSr.textContent = vals; lastVals = vals; lastSr = f.now; }
    if (st !== prev.state) lastSr = f.now;
    if (f.now - lastSum > 2000 || st !== prev.state) {
      lastSum = f.now;
      if (summary) summary.textContent = `Round ${f.round} of ${f.rounds}, ${f1(f.drillT)} s of ${f1(f.duration)} s. ${vals}`;
      if (valuesBody) fillValues(valuesHead, valuesBody, f);
    }
    prev.state = st;
  };
}

/** Waveform strip (Chart details): solid bars for the brake so far, outlined bars for the target to come. */
function buildWave(svg) {
  const NB = 56, W = 560, H = 40;
  const bars = Array.from({ length: NB }, (_, i) => ({ t: ((i + 0.5) / NB) * DRILL.duration, el: svgEl('rect', { x: (i * 10 + 2).toFixed(1), width: 6, rx: 1.5 }, svg), k: '' }));
  return (fnPast, fnFuture, tNow) => bars.forEach((b) => {
    const past = tNow != null && b.t <= tNow;
    const v = past ? fnPast(b.t) : fnFuture(b.t);
    const cls = v == null ? 'wf-gap' : past ? 'wf-past' : 'wf-future';
    const h = v == null ? 2 : Math.max(2, (v / 100) * (H - 2));
    const k = `${cls}${h.toFixed(1)}`;
    if (k === b.k) return;
    b.k = k;
    b.el.setAttribute('class', cls); b.el.setAttribute('y', ((H - h) / 2).toFixed(1)); b.el.setAttribute('height', h.toFixed(1));
  });
}

/** SVG arc path on the dial (centre 32,32, r 26) from angle a0 to a1 in degrees (0 = top). */
export function arc(a0, a1, r = 26, cx = 32, cy = 32) {
  const p = (a) => { const rad = (a * Math.PI) / 180; return `${(cx + r * Math.sin(rad)).toFixed(2)} ${(cy - r * Math.cos(rad)).toFixed(2)}`; };
  if (Math.abs(a1 - a0) < 0.5) return `M${p(a0)}`;
  const [s, e] = a1 > a0 ? [a0, a1] : [a1, a0];
  return `M${p(s)} A${r} ${r} 0 ${e - s > 180 ? 1 : 0} 1 ${p(e)}`;
}

/** Values table, transposed (one column per 0.5 s) so it stays short. */
function fillValues(thead, tbody, f) {
  const ts = [];
  for (let t = 0; t <= f.duration + 1e-9; t += 0.5) ts.push(t);
  const rows = [['B target'], ['B you'], ['S target'], ['S you']];
  ts.forEach((t) => {
    const tg = target(t);
    const a = f.showTrace && t <= f.traceT + 1e-9 ? actual(t, f.seed, { overlap: f.overlapDemo }) : null;
    rows[0].push(pct(tg.brake)); rows[1].push(a ? pct(a.brake) : '-'); rows[2].push(spct(tg.steer)); rows[3].push(a ? spct(a.steer) : '-');
  });
  const cell = (tag, text, cls, scope) => { const c = document.createElement(tag); c.textContent = text; if (cls) c.className = cls; if (scope) c.scope = scope; return c; };
  if (thead && !thead.children.length) {
    const tr = document.createElement('tr');
    tr.append(cell('th', 'Time (s)', '', 'col'), ...ts.map((t) => cell('th', f1(t), 'r', 'col')));
    thead.append(tr);
  }
  tbody.replaceChildren(...rows.map(([h, ...vs]) => { const tr = document.createElement('tr'); tr.append(cell('th', h, '', 'row'), ...vs.map((v) => cell('td', v, 'r'))); return tr; }));
}
