// Controller navigation (R-018, R-003): L1/R1 change the top-bar page; the D-pad and any stick not used
// as a training input scroll (vertical) and move focus between controls (horizontal); A presses the
// focused control, B closes the top sheet. Standard-mapping devices only (A/B = 0/1, L1/R1 = 4/5,
// D-pad = 12-15, sticks = axes 0/1 and 2/3). Fed from the command-button poll in services; never
// touches the training path.
import { editable } from './bindings';

export type NavPad = { key: string; mapping: string; axes: readonly number[]; buttons: readonly number[] };
export type PadNavOptions = {
  go: (dir: -1 | 1) => void;
  scroll: (dy: number, smooth: boolean) => void;
  focus: (dir: -1 | 1) => void;
  press: () => void;
  back: () => void;
  viewport: () => number;
  isTrainingInput: (deviceId: string, kind: 'axis' | 'button', index: number) => boolean;
  isCommandButton: (deviceId: string, index: number) => boolean;
  /** Setting on, no running session, nothing modal. Asked only on a press. */
  canNavigate: () => boolean;
  /** Setting on and the user is not typing. */
  canScroll: () => boolean;
  /** Focus moves and A: setting on, and no running session unless a sheet is open. */
  canAct: () => boolean;
  /** B: as canAct, but also while a key is being learned (B cancels it, like Esc). */
  canBack: () => boolean;
  reducedMotion: () => boolean;
  now?: () => number;
};

const PRESS = 0.5;
const DEADZONE = 0.25;
const STICK_PRESS = 0.5; // stick X past this is a left/right "press"
const MAX_PX_S = 1200;
const STEP = 0.15; // of the viewport, per D-pad press (and per reduced-motion stick step)
const REPEAT_DELAY_MS = 400;
const REPEAT_MS = 120;
const NAV_GAP_MS = 250;
const MAX_DT_MS = 50; // a stalled frame never turns into a jump
const A = 0, B = 1;
/** A, B and the D-pad: inside an open sheet these belong to navigation, not to command bindings. */
export const SHEET_BUTTONS = [A, B, 12, 13, 14, 15];
export const B_BUTTON = B;
const NAV: [number, -1 | 1][] = [[4, -1], [5, 1]];
const DPAD = [12, 13, 14, 15];
const DPAD_Y: [number, -1 | 1][] = [[12, -1], [13, 1]];
const DPAD_X: [number, -1 | 1][] = [[14, -1], [15, 1]];
const STICKS = [{ axes: [0, 1], x: 0, y: 1 }, { axes: [2, 3], x: 2, y: 3 }];

export function createPadNav(o: PadNavOptions) {
  const now = o.now ?? (() => performance.now());
  const held = new Map<string, boolean>();
  const repeatAt = new Map<string, number>();
  let last: number | null = null;
  let navAt = -Infinity;
  let acc = 0; // reduced motion: stick travel not yet scrolled

  return {
    poll(pads: readonly NavPad[]) {
      const t = now();
      const dt = last === null ? 0 : Math.min(t - last, MAX_DT_MS);
      last = t;
      const seen = new Set<string>();
      let stick = 0;
      for (const p of pads) {
        if (p.mapping !== 'standard') continue;
        // Rising edge of a button (or a virtual stick button); first sight is never a press.
        const edge = (id: string, down: boolean) => {
          const k = `${p.key}\u0000${id}`;
          seen.add(k);
          const was = held.get(k);
          held.set(k, down);
          return { k, press: down && was === false, down };
        };
        const button = (i: number) => edge(String(i), (p.buttons[i] ?? 0) >= PRESS);
        // Press, then auto-repeat while held.
        const due = ({ k, press, down }: ReturnType<typeof edge>) => {
          if (!down) { repeatAt.delete(k); return false; }
          if (press) { repeatAt.set(k, t + REPEAT_DELAY_MS); return true; }
          const at = repeatAt.get(k);
          if (at === undefined || t < at) return false;
          repeatAt.set(k, t + REPEAT_MS);
          return true;
        };
        const usable = (i: number) => !o.isTrainingInput(p.key, 'button', i) && !o.isCommandButton(p.key, i);
        const training = (kind: 'axis' | 'button', ix: number[]) => ix.some((i) => o.isTrainingInput(p.key, kind, i));

        for (const [i, dir] of NAV) {
          if (button(i).press && t - navAt >= NAV_GAP_MS && usable(i) && o.canNavigate()) {
            navAt = t;
            o.go(dir);
          }
        }
        if (button(A).press && usable(A) && o.canAct()) o.press();
        if (button(B).press && usable(B) && o.canBack()) o.back();

        const dpadFree = !training('button', DPAD) && DPAD.every(usable);
        for (const [i, dir] of DPAD_Y) {
          if (due(button(i)) && dpadFree && o.canScroll()) o.scroll(dir * Math.round(STEP * o.viewport()), !o.reducedMotion());
        }
        for (const [i, dir] of DPAD_X) if (due(button(i)) && dpadFree && o.canAct()) o.focus(dir);
        for (const st of STICKS) {
          const free = !training('axis', st.axes);
          const x = p.axes[st.x] ?? 0;
          for (const dir of [-1, 1] as const) if (due(edge(`x${st.x}${dir}`, x * dir >= STICK_PRESS)) && free && o.canAct()) o.focus(dir);
          const v = p.axes[st.y] ?? 0;
          if (free && Math.abs(v) > Math.abs(stick)) stick = v;
        }
      }
      for (const k of [...held.keys()]) if (!seen.has(k)) { held.delete(k); repeatAt.delete(k); }

      const mag = Math.abs(stick);
      if (mag <= DEADZONE || !o.canScroll()) { acc = 0; return; }
      const px = (Math.sign(stick) * (mag - DEADZONE) / (1 - DEADZONE)) * MAX_PX_S * (dt / 1000);
      if (!o.reducedMotion()) { if (px) o.scroll(px, false); return; }
      acc += px;
      const step = Math.round(STEP * o.viewport());
      while (Math.abs(acc) >= step) {
        o.scroll(Math.sign(acc) * step, false);
        acc -= Math.sign(acc) * step;
      }
    },
  };
}

const topDialog = () => [...document.querySelectorAll<HTMLDialogElement>('dialog[open]')].at(-1) ?? null;
/** The top open sheet, else the visible view. */
const scope = () => topDialog() ?? document.querySelector<HTMLElement>('main > .view:not([hidden])');
const FOCUSABLE = 'a[href], button, input:not([type="hidden"]), select, textarea, summary, [tabindex]:not([tabindex="-1"])';
const shown = (el: HTMLElement) => {
  if ((el as { disabled?: boolean }).disabled || el.getAttribute('aria-disabled') === 'true' || el.closest('[hidden], [inert]')) return false;
  // Inside a closed <details> only its own summary renders.
  for (let d = el.closest('details'); d; d = d.parentElement?.closest('details') ?? null) {
    if (!d.open && !(el.tagName === 'SUMMARY' && el.parentElement === d)) return false;
  }
  return typeof el.checkVisibility === 'function' ? el.checkVisibility() : true;
};

/** Roving Tab / Shift+Tab inside the top sheet or the visible view; stops at the edges. */
export function moveFocus(dir: -1 | 1, smooth: boolean) {
  const root = scope();
  if (!root) return;
  const list = [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(shown);
  const cur = document.activeElement;
  const inside = cur instanceof Node && root.contains(cur) && cur !== root;
  const after = (el: HTMLElement) => !!(cur!.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
  const next = !inside ? (dir > 0 ? list[0] : list.at(-1))
    : dir > 0 ? list.find((el) => el !== cur && after(el)) : list.filter((el) => el !== cur && !after(el)).at(-1);
  if (!next) return;
  next.focus({ preventScroll: true, focusVisible: true } as FocusOptions);
  next.scrollIntoView({ block: 'nearest', behavior: smooth ? 'smooth' : 'instant' });
}

/** A: press the focused control. A select steps to its next enabled option (a picker needs a user gesture). */
export function pressFocused() {
  const el = document.activeElement as HTMLElement | null;
  const root = scope();
  if (!el || !root?.contains(el) || el === root) return;
  if (el instanceof HTMLSelectElement) {
    const n = el.options.length;
    for (let k = 1; k <= n; k++) {
      const i = (el.selectedIndex + k) % n;
      if (!el.options[i]!.disabled) {
        if (i === el.selectedIndex) return;
        el.selectedIndex = i;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return;
      }
    }
    return;
  }
  const type = (el as HTMLInputElement).type;
  if (editable(el) && type !== 'checkbox' && type !== 'radio') return; // typing fields: focus is the action
  el.click();
}

/** B: close the top open sheet, as its Close button and Esc do (one at a time). Never a session command. */
export function closeTop() {
  topDialog()?.close();
}

/** Scroll the topmost open sheet's body (a modal locks the page), else the window. */
export function scrollPage(dy: number, smooth: boolean) {
  const bodies = document.querySelectorAll<HTMLElement>('dialog[open] .sheet__body');
  const opts: ScrollToOptions = { top: dy, behavior: smooth ? 'smooth' : 'instant' };
  const el = bodies[bodies.length - 1];
  if (el) el.scrollBy(opts); else window.scrollBy(opts);
}
