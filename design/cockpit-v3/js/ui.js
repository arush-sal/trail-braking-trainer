// Component behaviours. setupComponents(root) wires every component found under root (idempotent).
// Components announce value changes with a bubbling 'tb:change' CustomEvent { name, value }, and
// any [data-bind="<name>"] element gets the new value as text (accordion summary sync).

const done = new WeakSet();
const once = (el) => (done.has(el) ? false : (done.add(el), true));

function emit(el, value) {
  const name = el.dataset.name;
  el.dispatchEvent(new CustomEvent('tb:change', { bubbles: true, detail: { name, value } }));
  if (name) document.querySelectorAll(`[data-bind="${name}"]`).forEach((b) => { b.textContent = value; });
}

/** Roving focus + arrow keys over a list of items. */
function rove(items, i, e) {
  const n = items.length;
  const k = e.key;
  let j = null;
  if (k === 'ArrowRight' || k === 'ArrowDown') j = (i + 1) % n;
  else if (k === 'ArrowLeft' || k === 'ArrowUp') j = (i - 1 + n) % n;
  else if (k === 'Home') j = 0;
  else if (k === 'End') j = n - 1;
  if (j === null) return null;
  e.preventDefault();
  return j;
}

// ---------- tabs ----------
function tabs(root) {
  const tabsEls = [...root.querySelectorAll('[role="tab"]')];
  const select = (t, focus) => {
    tabsEls.forEach((x) => {
      const on = x === t;
      x.setAttribute('aria-selected', on);
      x.tabIndex = on ? 0 : -1;
      document.getElementById(x.getAttribute('aria-controls')).hidden = !on;
    });
    if (focus) t.focus();
    emit(t, (t.dataset.value || t.textContent).trim());
  };
  tabsEls.forEach((t, i) => {
    t.addEventListener('click', () => select(t));
    t.addEventListener('keydown', (e) => { const j = rove(tabsEls, i, e); if (j !== null) select(tabsEls[j], true); });
  });
}

// ---------- toggle group (role=radiogroup of role=radio buttons, or aria-pressed buttons) ----------
function toggleGroup(g) {
  const items = [...g.querySelectorAll('.toggle-group__item')];
  const radio = g.getAttribute('role') === 'radiogroup';
  const pick = (it, focus) => {
    if (it.disabled) return;
    if (radio) items.forEach((x) => { x.setAttribute('aria-checked', x === it); x.tabIndex = x === it ? 0 : -1; });
    else it.setAttribute('aria-pressed', it.getAttribute('aria-pressed') !== 'true');
    if (focus) it.focus();
    const v = (it.dataset.value || it.textContent).trim();
    g.dataset.value = v;
    emit(g, v);
  };
  items.forEach((it, i) => {
    it.addEventListener('click', () => pick(it));
    if (radio) it.addEventListener('keydown', (e) => { const j = rove(items, i, e); if (j !== null) pick(items[j], true); });
  });
}
/** Programmatically check a radio toggle-group item by value without emitting. */
export function setToggle(g, value) {
  g.querySelectorAll('.toggle-group__item').forEach((x) => {
    const on = (x.dataset.value || x.textContent).trim() === value;
    x.setAttribute('aria-checked', on); x.tabIndex = on ? 0 : -1;
  });
  g.dataset.value = value;
}

// ---------- select: button trigger + listbox popover ----------
function select(sel) {
  const trig = sel.querySelector('.select__trigger');
  const list = sel.querySelector('[role="listbox"]');
  const opts = [...list.querySelectorAll('[role="option"]')];
  const valueEl = trig.querySelector('.select__value');
  let active = Math.max(0, opts.findIndex((o) => o.getAttribute('aria-selected') === 'true'));
  let typed = '', typedAt = 0;

  const setActive = (i) => {
    active = i;
    opts.forEach((o, j) => o.classList.toggle('is-active', j === i));
    list.setAttribute('aria-activedescendant', opts[i].id);
    opts[i].scrollIntoView({ block: 'nearest' });
  };
  const open = () => {
    list.hidden = false; trig.setAttribute('aria-expanded', 'true');
    setActive(Math.max(0, opts.findIndex((o) => o.getAttribute('aria-selected') === 'true')));
    list.focus();
  };
  const close = (focusTrigger = true) => {
    if (list.hidden) return;
    list.hidden = true; trig.setAttribute('aria-expanded', 'false');
    if (focusTrigger) trig.focus();
  };
  const choose = (i) => {
    opts.forEach((o, j) => o.setAttribute('aria-selected', j === i));
    valueEl.textContent = opts[i].textContent;
    close();
    emit(sel, opts[i].textContent.trim());
  };

  trig.addEventListener('click', () => (list.hidden ? open() : close()));
  trig.addEventListener('keydown', (e) => {
    if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) { e.preventDefault(); open(); }
  });
  list.addEventListener('keydown', (e) => {
    const n = opts.length;
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive(Math.min(n - 1, active + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(Math.max(0, active - 1)); }
    else if (e.key === 'Home') { e.preventDefault(); setActive(0); }
    else if (e.key === 'End') { e.preventDefault(); setActive(n - 1); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(active); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === 'Tab') close(false);
    else if (e.key.length === 1) {
      const now = performance.now();
      typed = (now - typedAt > 700 ? '' : typed) + e.key.toLowerCase(); typedAt = now;
      const j = opts.findIndex((o) => o.textContent.trim().toLowerCase().startsWith(typed));
      if (j >= 0) setActive(j);
    }
  });
  opts.forEach((o, i) => {
    o.addEventListener('click', () => choose(i));
    o.addEventListener('pointermove', () => { if (active !== i) setActive(i); });
  });
  document.addEventListener('pointerdown', (e) => { if (!sel.contains(e.target)) close(false); });
}

// ---------- switch (role=switch; aria-controls reveals/hides the controlled element) ----------
function sw(s) {
  const sync = () => {
    const on = s.getAttribute('aria-checked') === 'true';
    const ctl = s.getAttribute('aria-controls');
    if (ctl) document.getElementById(ctl).hidden = !on;
    const grp = s.dataset.enables && document.getElementById(s.dataset.enables);
    if (grp) { // channel group: inactive -> controls disabled, not hidden
      grp.classList.toggle('is-off', !on);
      grp.querySelectorAll('input, .select__trigger').forEach((c) => { c.disabled = !on; });
    }
  };
  s.addEventListener('click', () => {
    s.setAttribute('aria-checked', s.getAttribute('aria-checked') !== 'true');
    sync();
    emit(s, s.getAttribute('aria-checked') === 'true');
  });
  sync();
}

// ---------- stepper ----------
function stepper(st) {
  const out = st.querySelector('output');
  const min = +st.dataset.min, max = +st.dataset.max, step = +st.dataset.step || 1;
  const dec = st.querySelector('[data-dec]'), inc = st.querySelector('[data-inc]');
  const decimals = (String(step).split('.')[1] || '').length;
  const set = (v) => {
    v = Math.min(max, Math.max(min, v));
    out.textContent = v.toFixed(decimals);
    if (st.getAttribute('aria-disabled') !== 'true') { dec.disabled = v <= min; inc.disabled = v >= max; }
    emit(st, out.textContent);
  };
  dec.addEventListener('click', () => set(+out.textContent - step));
  inc.addEventListener('click', () => set(+out.textContent + step));
}

// ---------- slider: track fill + output mirror ----------
function slider(r) {
  const out = r.id && document.querySelector(`output[for="${r.id}"]`);
  const sync = () => {
    r.style.setProperty('--pct', `${((r.value - r.min) / (r.max - r.min)) * 100}%`);
    if (out) out.textContent = r.value;
  };
  r.addEventListener('input', sync);
  sync();
}

// ---------- sheet (dialog) with focus return ----------
const openers = new WeakMap();
export function openSheet(id, opener = document.activeElement) {
  const d = document.getElementById(id);
  if (!d || d.open) return d;
  openers.set(d, opener);
  d.dispatchEvent(new CustomEvent('tb:sheet-open', { bubbles: true }));
  d.showModal();
  d.classList.add('is-open-anim');
  return d;
}
export function closeSheet(d) { if (d?.open) d.close(); }
function sheet(d) {
  d.addEventListener('close', () => {
    d.classList.remove('is-open-anim');
    d.dispatchEvent(new CustomEvent('tb:sheet-close', { bubbles: true }));
    const o = openers.get(d);
    if (o && document.contains(o) && o.getClientRects().length) o.focus();
  });
  d.addEventListener('click', (e) => { if (e.target === d) d.close(); }); // backdrop
}

// ---------- accordion: summary sync is via [data-bind]; also keep only aria-expanded mirrors for scripts ----------
function accordion(det) {
  const sum = det.querySelector(':scope > summary');
  const sync = () => sum.setAttribute('aria-expanded', det.open);
  det.addEventListener('toggle', sync);
  sync();
}

// ---------- toast (one global toaster) ----------
/**
 * toast(title, { body, tone: 'ok'|'warn'|'err', key, ttl }). One toaster, bottom-right; max 3, newest on top.
 * opts.key replaces a previous toast with the same key (e.g. 'cmd-fail'). ttl 0 = sticky. opts.region is ignored (v2).
 */
export function toast(title, { body = '', tone = 'ok', key = '', ttl = 5000 } = {}) {
  const region = document.querySelector('[data-toaster]');
  if (key) region.querySelectorAll(`[data-key="${key}"]`).forEach((n) => n.remove());
  const li = document.createElement('li');
  li.className = `toast toast--${tone}`;
  if (key) li.dataset.key = key;
  li.innerHTML = '<span class="lamp" aria-hidden="true"></span><span class="toast__title"></span>';
  li.querySelector('.toast__title').textContent = title;
  if (body) { const b = document.createElement('span'); b.className = 'toast__body'; b.textContent = body; li.append(b); }
  region.prepend(li);
  [...region.children].slice(3).forEach((n) => n.remove());
  if (ttl) setTimeout(() => li.remove(), ttl);
  return li;
}

// ---------- popover menu: native [popover]; placed under (or above) its invoker ----------
function popoverMenu(m) {
  m.addEventListener('toggle', (e) => {
    if (e.newState !== 'open') return;
    const inv = document.activeElement?.closest?.(`[popovertarget="${m.id}"]`) || document.querySelector(`[popovertarget="${m.id}"]`);
    const r = inv.getBoundingClientRect();
    const w = m.offsetWidth, h = m.offsetHeight;
    const left = Math.max(8, Math.min(innerWidth - w - 8, r.right - w));
    const top = r.bottom + 8 + h > innerHeight - 8 ? r.top - 8 - h : r.bottom + 8;
    m.style.setProperty('left', `${left}px`); m.style.setProperty('top', `${Math.max(8, top)}px`);
    m.querySelector('button:not([aria-disabled="true"])')?.focus();
  });
  m.addEventListener('click', (e) => { if (e.target.closest('button')) m.hidePopover(); });
}

/** Wire every component under root. Safe to call again on new markup. */
export function setupComponents(root = document) {
  const each = (sel, fn) => root.querySelectorAll(sel).forEach((el) => once(el) && fn(el));
  each('[data-tabs]', tabs);
  each('[data-toggle-group]', toggleGroup);
  each('[data-select]', select);
  each('[role="switch"]', sw);
  each('[data-stepper]', stepper);
  each('input[type="range"].slider', slider);
  each('dialog.sheet', sheet);
  each('details.accordion', accordion);
  each('[data-sheet-open]', (b) => b.addEventListener('click', () => openSheet(b.dataset.sheetOpen, b)));
  each('[data-sheet-close]', (b) => b.addEventListener('click', () => closeSheet(b.closest('dialog'))));
  each('[popover]', popoverMenu);
  each('.tip', (t) => ['mouseleave', 'focusout'].forEach((ev) => t.addEventListener(ev, () => t.classList.remove('is-dismissed'))));
  each('[data-toast]', (b) => b.addEventListener('click', () => toast(b.dataset.toast)));
}
