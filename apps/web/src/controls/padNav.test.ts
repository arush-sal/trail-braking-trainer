import { afterEach, describe, expect, it, vi } from 'vitest';
import { closeTop, createPadNav, moveFocus, pressFocused, scrollPage, type NavPad, type PadNavOptions } from './padNav';

type Pad = NavPad & { axes: number[]; buttons: number[] };
const pad = (o: Partial<NavPad> = {}): Pad => ({ key: 'P#0', mapping: 'standard', axes: [0, 0, 0, 0], buttons: Array<number>(17).fill(0), ...o } as Pad);

function setup(o: Partial<PadNavOptions> = {}) {
  let t = 0;
  const go = vi.fn();
  const scroll = vi.fn();
  const focus = vi.fn();
  const press = vi.fn();
  const back = vi.fn();
  const nav = createPadNav({
    go, scroll, focus, press, back, canAct: () => true, canBack: () => true, viewport: () => 1000, isTrainingInput: () => false, isCommandButton: () => false,
    canNavigate: () => true, canScroll: () => true, reducedMotion: () => false, now: () => t, ...o,
  });
  const p = pad();
  const at = (ms: number, x: NavPad = p) => { t = ms; nav.poll([x]); };
  return { go, scroll, focus, press, back, p, at };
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

describe('focus moves, A and B', () => {
  it('D-pad left/right and a free stick X move focus once per press, repeating while held', () => {
    const s = setup();
    s.at(0);
    s.p.buttons[15] = 1; s.at(16); s.at(200); s.at(420); s.at(560);
    expect(s.focus.mock.calls).toEqual([[1], [1], [1]]);
    s.p.buttons[15] = 0; s.p.buttons[14] = 1; s.at(600);
    expect(s.focus).toHaveBeenLastCalledWith(-1);
    s.p.buttons[14] = 0; s.p.axes[2] = -0.9; s.at(1000);
    expect(s.focus).toHaveBeenLastCalledWith(-1);
    expect(s.focus).toHaveBeenCalledTimes(5);
    expect(s.scroll).not.toHaveBeenCalled(); // horizontal never scrolls
  });

  it('a stick used by steering never moves focus; nor does a D-pad that is a training input', () => {
    const s = setup({ isTrainingInput: (_d, k, i) => (k === 'axis' && i === 0) || (k === 'button' && i === 12) });
    s.at(0); s.p.axes[0] = 1; s.at(16); s.p.buttons[15] = 1; s.at(32);
    expect(s.focus).not.toHaveBeenCalled();
  });

  it('A presses and B goes back, once per press; never a training input or command button', () => {
    const s = setup();
    s.at(0); s.p.buttons[0] = 1; s.at(16); s.at(600); s.p.buttons[1] = 1; s.at(632);
    expect([s.press.mock.calls.length, s.back.mock.calls.length]).toEqual([1, 1]);
    const x = setup({ isTrainingInput: (_d, k, i) => k === 'button' && i === 0, isCommandButton: (_d, i) => i === 1 });
    x.at(0); x.p.buttons[0] = 1; x.p.buttons[1] = 1; x.at(16);
    expect([x.press.mock.calls.length, x.back.mock.calls.length]).toEqual([0, 0]);
  });

  it('B follows canBack alone (it may cancel a key learn while A and focus moves are blocked)', () => {
    const s = setup({ canAct: () => false });
    s.at(0); s.p.buttons[0] = 1; s.p.buttons[1] = 1; s.p.buttons[15] = 1; s.at(16);
    expect([s.press, s.back, s.focus].map((f) => f.mock.calls.length)).toEqual([0, 1, 0]);
  });

  it('nothing while acting is not allowed (a running session with no sheet open)', () => {
    const s = setup({ canAct: () => false, canBack: () => false });
    s.at(0); s.p.buttons[0] = 1; s.p.buttons[1] = 1; s.p.buttons[15] = 1; s.at(16);
    expect([s.press, s.back, s.focus].map((f) => f.mock.calls.length)).toEqual([0, 0, 0]);
  });
});

describe('DOM: moveFocus, pressFocused, closeTop', () => {
  afterEach(() => { document.body.innerHTML = ''; });
  const page = () => {
    document.body.innerHTML = `<nav><a href="/x" id="nav">Nav</a></nav>
      <main><section class="view" hidden><button id="hid">H</button></section>
      <section class="view"><h1 tabindex="-1" id="h">Title</h1><button id="a">A</button><button id="dis" disabled>D</button>
      <details><summary id="sum">More</summary><button id="inside">I</button></details>
      <a href="/y" id="link">Link</a><button role="switch" aria-checked="false" id="sw">S</button>
      <select id="sel"><option>one</option><option disabled>two</option><option>three</option></select></section></main>`;
    Element.prototype.scrollIntoView = vi.fn();
  };
  const id = () => document.activeElement?.id;

  it('moves through the active view in DOM order, skipping hidden, disabled and closed-details content; stops at the edges', () => {
    page();
    document.getElementById('h')!.focus();
    const seen: (string | undefined)[] = [];
    for (let i = 0; i < 7; i++) { moveFocus(1, false); seen.push(id()); }
    expect(seen).toEqual(['a', 'sum', 'link', 'sw', 'sel', 'sel', 'sel']);
    (document.querySelector('details') as HTMLDetailsElement).open = true;
    moveFocus(-1, false); moveFocus(-1, false); moveFocus(-1, false);
    expect(id()).toBe('inside');
    for (let i = 0; i < 5; i++) moveFocus(-1, true);
    expect(id()).toBe('a'); // first control: no wrap
    expect(Element.prototype.scrollIntoView).toHaveBeenLastCalledWith({ block: 'nearest', behavior: 'smooth' });
  });

  it('skips aria-disabled controls and anything inside [inert] or [hidden]', () => {
    document.body.innerHTML = `<main><section class="view"><button id="a">A</button><button aria-disabled="true">x</button>
      <div inert><button>y</button></div><div hidden><button>z</button></div><button id="b">B</button></section></main>`;
    Element.prototype.scrollIntoView = vi.fn();
    document.getElementById('a')!.focus();
    moveFocus(1, false);
    expect(document.activeElement?.id).toBe('b');
  });

  it('inside an open sheet, only the top sheet', () => {
    page();
    document.body.insertAdjacentHTML('beforeend', '<dialog open><button id="s1">1</button></dialog><dialog open><button id="t1">1</button><button id="t2">2</button></dialog>');
    moveFocus(1, false); expect(id()).toBe('t1');
    moveFocus(1, false); moveFocus(1, false); expect(id()).toBe('t2');
  });

  it('A: clicks buttons, links and switches; steps a select through enabled options', () => {
    page();
    const clicks: string[] = [];
    document.addEventListener('click', (e) => { e.preventDefault(); clicks.push((e.target as HTMLElement).id); });
    for (const x of ['a', 'link', 'sw']) { document.getElementById(x)!.focus(); pressFocused(); }
    expect(clicks).toEqual(['a', 'link', 'sw']);
    const sel = document.getElementById('sel') as HTMLSelectElement;
    const changed = vi.fn();
    sel.addEventListener('change', changed);
    sel.focus(); pressFocused();
    expect([sel.selectedIndex, changed.mock.calls.length]).toEqual([2, 1]); // 'two' is disabled
    pressFocused();
    expect(sel.selectedIndex).toBe(0); // wraps round the options
  });

  it('B: closes only the top open dialog; nothing when none is open', () => {
    document.body.innerHTML = '<dialog open id="d1"></dialog><dialog open id="d2"></dialog>';
    closeTop();
    expect([...document.querySelectorAll('dialog[open]')].map((d) => d.id)).toEqual(['d1']);
    closeTop(); closeTop();
    expect(document.querySelectorAll('dialog[open]')).toHaveLength(0);
  });
});
