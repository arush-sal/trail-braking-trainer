// Controller navigation (R-018, R-003): L1/R1 change the top-bar page; the D-pad and any stick not used
// as a training input scroll. Standard-mapping devices only (button 4/5 = L1/R1, 12/13 = D-pad up/down,
// axes 1/3 = stick Y). Fed from the command-button poll in services; never touches the training path.

export type NavPad = { key: string; mapping: string; axes: readonly number[]; buttons: readonly number[] };
export type PadNavOptions = {
  go: (dir: -1 | 1) => void;
  scroll: (dy: number, smooth: boolean) => void;
  viewport: () => number;
  isTrainingInput: (deviceId: string, kind: 'axis' | 'button', index: number) => boolean;
  isCommandButton: (deviceId: string, index: number) => boolean;
  /** Setting on, no running session, nothing modal. Asked only on a press. */
  canNavigate: () => boolean;
  /** Setting on and the user is not typing. */
  canScroll: () => boolean;
  reducedMotion: () => boolean;
  now?: () => number;
};

const PRESS = 0.5;
const DEADZONE = 0.25;
const MAX_PX_S = 1200;
const STEP = 0.15; // of the viewport, per D-pad press (and per reduced-motion stick step)
const REPEAT_DELAY_MS = 400;
const REPEAT_MS = 120;
const NAV_GAP_MS = 250;
const MAX_DT_MS = 50; // a stalled frame never turns into a jump
const NAV: [number, -1 | 1][] = [[4, -1], [5, 1]];
const DPAD = [12, 13, 14, 15];
const DPAD_Y: [number, -1 | 1][] = [[12, -1], [13, 1]];
const STICKS = [{ axes: [0, 1], y: 1 }, { axes: [2, 3], y: 3 }];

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
        const state = (i: number) => {
          const k = `${p.key}\u0000${i}`;
          seen.add(k);
          const down = (p.buttons[i] ?? 0) >= PRESS;
          const was = held.get(k);
          held.set(k, down);
          return { k, press: down && was === false, down };
        };
        const training = (kind: 'axis' | 'button', ix: number[]) => ix.some((i) => o.isTrainingInput(p.key, kind, i));

        for (const [i, dir] of NAV) {
          const s = state(i);
          if (s.press && t - navAt >= NAV_GAP_MS && !o.isTrainingInput(p.key, 'button', i) && !o.isCommandButton(p.key, i) && o.canNavigate()) {
            navAt = t;
            o.go(dir);
          }
        }
        const dpadFree = !training('button', DPAD) && !DPAD.some((i) => o.isCommandButton(p.key, i));
        for (const [i, dir] of DPAD_Y) {
          const s = state(i);
          const due = s.press || (s.down && t >= (repeatAt.get(s.k) ?? Infinity));
          if (!s.down) repeatAt.delete(s.k);
          if (!due || !dpadFree || !o.canScroll()) continue;
          repeatAt.set(s.k, t + (s.press ? REPEAT_DELAY_MS : REPEAT_MS));
          o.scroll(dir * Math.round(STEP * o.viewport()), !o.reducedMotion());
        }
        for (const st of STICKS) {
          const v = p.axes[st.y] ?? 0;
          if (!training('axis', st.axes) && Math.abs(v) > Math.abs(stick)) stick = v;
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

/** Scroll the topmost open sheet's body (a modal locks the page), else the window. */
export function scrollPage(dy: number, smooth: boolean) {
  const bodies = document.querySelectorAll<HTMLElement>('dialog[open] .sheet__body');
  const opts: ScrollToOptions = { top: dy, behavior: smooth ? 'smooth' : 'instant' };
  const el = bodies[bodies.length - 1];
  if (el) el.scrollBy(opts); else window.scrollBy(opts);
}
