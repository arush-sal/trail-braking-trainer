import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPadNav, scrollPage, type NavPad, type PadNavOptions } from './padNav';

type Pad = NavPad & { axes: number[]; buttons: number[] };
const pad = (o: Partial<NavPad> = {}): Pad => ({ key: 'P#0', mapping: 'standard', axes: [0, 0, 0, 0], buttons: Array<number>(17).fill(0), ...o } as Pad);

function setup(o: Partial<PadNavOptions> = {}) {
  let t = 0;
  const go = vi.fn();
  const scroll = vi.fn();
  const nav = createPadNav({
    go, scroll, viewport: () => 1000, isTrainingInput: () => false, isCommandButton: () => false,
    canNavigate: () => true, canScroll: () => true, reducedMotion: () => false, now: () => t, ...o,
  });
  const p = pad();
  const at = (ms: number, x: NavPad = p) => { t = ms; nav.poll([x]); };
  return { go, scroll, p, at };
}

describe('L1/R1 page navigation', () => {
  it('fires once per press (rising edge): L1 previous, R1 next; a held button does not repeat', () => {
    const s = setup();
    s.at(0);
    s.p.buttons[5] = 1; s.at(16); s.at(32); s.at(1000);
    s.p.buttons[5] = 0; s.at(1016);
    s.p.buttons[4] = 1; s.at(1300);
    expect(s.go.mock.calls).toEqual([[1], [-1]]);
  });

  it('a button already held when first seen is not a press, and chatter inside 250 ms is debounced', () => {
    const s = setup();
    s.p.buttons[5] = 1; s.at(0);
    expect(s.go).not.toHaveBeenCalled();
    s.p.buttons[5] = 0; s.at(16);
    s.p.buttons[5] = 1; s.at(32);
    s.p.buttons[5] = 0; s.at(48);
    s.p.buttons[5] = 1; s.at(64);
    expect(s.go).toHaveBeenCalledTimes(1);
  });

  it('only standard-mapping devices', () => {
    const s = setup();
    const w = pad({ mapping: '' });
    s.at(0, w);
    w.buttons[5] = 1; s.at(300, w);
    expect(s.go).not.toHaveBeenCalled();
  });

  it('never acts on a training input or a command button', () => {
    const train = setup({ isTrainingInput: (_d, k, i) => k === 'button' && i === 5 });
    train.at(0); train.p.buttons[5] = 1; train.at(300);
    const cmd = setup({ isCommandButton: (_d, i) => i === 4 });
    cmd.at(0); cmd.p.buttons[4] = 1; cmd.at(300);
    expect([train.go.mock.calls, cmd.go.mock.calls]).toEqual([[], []]);
  });

  it('does nothing while navigation is not allowed (a running session); the edge is still consumed', () => {
    let ok = false;
    const s = setup({ canNavigate: () => ok });
    s.at(0); s.p.buttons[5] = 1; s.at(300);
    ok = true; s.at(600); // still held: no new press
    expect(s.go).not.toHaveBeenCalled();
  });
});

describe('scrolling', () => {
  it('stick: vertical only, 0.25 deadzone, about 1200 px/s at full deflection', () => {
    const s = setup();
    s.p.axes[0] = 1; s.p.axes[1] = 0.2; s.at(0); s.at(16);
    expect(s.scroll).not.toHaveBeenCalled(); // X ignored, Y inside the deadzone
    s.p.axes[1] = 1; s.at(32);
    expect(s.scroll).toHaveBeenLastCalledWith(expect.closeTo(1200 * 0.016, 3), false);
    s.p.axes[1] = -0.625; s.at(48); // half way between deadzone and full
    expect(s.scroll).toHaveBeenLastCalledWith(expect.closeTo(-600 * 0.016, 3), false);
  });

  it('a stick mapped to steering is excluded and the D-pad scrolls 15% of the viewport per press, repeating while held', () => {
    const s = setup({ isTrainingInput: (_d, k, i) => k === 'axis' && i === 0 });
    s.p.axes[1] = 1; s.p.axes[3] = 0; s.at(0); s.at(16);
    expect(s.scroll).not.toHaveBeenCalled(); // left stick belongs to steering
    s.p.axes[1] = 0;
    s.p.buttons[13] = 1; s.at(32);
    expect(s.scroll.mock.calls).toEqual([[150, true]]);
    s.at(200); expect(s.scroll).toHaveBeenCalledTimes(1); // repeat delay
    s.at(440); s.at(500); s.at(560);
    expect(s.scroll.mock.calls.map((c) => c[0])).toEqual([150, 150, 150]);
    s.p.buttons[13] = 0; s.at(600); s.p.buttons[12] = 1; s.at(620);
    expect(s.scroll).toHaveBeenLastCalledWith(-150, true);
  });

  it('nothing mapped: both sticks and the D-pad scroll; brake on axis 1 excludes the left stick', () => {
    const s = setup();
    s.p.axes[3] = 1; s.at(0); s.at(16);
    expect(s.scroll).toHaveBeenCalledTimes(1); // right stick
    const b = setup({ isTrainingInput: (_d, k, i) => k === 'axis' && i === 1 });
    b.p.axes[1] = 1; b.at(0); b.at(16);
    expect(b.scroll).not.toHaveBeenCalled();
    b.p.axes[3] = -1; b.at(32);
    expect(b.scroll).toHaveBeenCalledWith(expect.closeTo(-1200 * 0.016, 3), false);
  });

  it('a D-pad mapped as a training input does not scroll', () => {
    const s = setup({ isTrainingInput: (_d, k, i) => k === 'button' && i === 14 });
    s.at(0); s.p.buttons[13] = 1; s.at(16);
    expect(s.scroll).not.toHaveBeenCalled();
  });

  it('reduced motion: the stick scrolls in whole steps, the D-pad without smoothing', () => {
    const s = setup({ reducedMotion: () => true });
    s.p.axes[1] = 1; s.at(0);
    for (let t = 16; t <= 160; t += 16) s.at(t); // 144 ms at 1200 px/s = 172 px
    expect(s.scroll.mock.calls).toEqual([[150, false]]);
    s.p.axes[1] = 0; s.at(176); s.p.buttons[12] = 1; s.at(192);
    expect(s.scroll).toHaveBeenLastCalledWith(-150, false);
  });

  it('no scrolling while scrolling is not allowed (typing, or the setting is off)', () => {
    const s = setup({ canScroll: () => false });
    s.p.axes[1] = 1; s.at(0); s.at(16); s.p.buttons[13] = 1; s.at(32);
    expect(s.scroll).not.toHaveBeenCalled();
  });
});

describe('scrollPage', () => {
  afterEach(() => { document.body.innerHTML = ''; vi.restoreAllMocks(); });

  it('scrolls the topmost open sheet body, else the window', () => {
    const win = vi.fn();
    vi.stubGlobal('scrollBy', win);
    const el = vi.fn();
    HTMLElement.prototype.scrollBy = el as never;
    scrollPage(100, false);
    expect(win).toHaveBeenCalledWith({ top: 100, behavior: 'instant' });
    document.body.innerHTML = '<dialog open><div class="sheet__body"></div></dialog><dialog open><div class="sheet__body" id="top"></div></dialog>';
    scrollPage(-50, true);
    expect(el).toHaveBeenCalledWith({ top: -50, behavior: 'smooth' });
    expect(el.mock.contexts[0]).toBe(document.getElementById('top'));
    vi.unstubAllGlobals();
  });
});
