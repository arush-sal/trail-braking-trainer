import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBindings, DEFAULT_KEYS } from './bindings';

const key = (code: string, extra: Record<string, unknown> = {}) => ({ code, repeat: false, ctrlKey: false, altKey: false, metaKey: false, target: null, preventDefault: vi.fn(), ...extra });
const pad = (k: string, pressed: number[] = [], n = 8) => ({ key: k, buttons: Array.from({ length: n }, (_, i) => (pressed.includes(i) ? 1 : 0)) });

function setup(over: { allowed?: (c: string) => boolean; training?: (d: string, k: string, i: number) => boolean } = {}) {
  const dispatch = vi.fn<(c: string, s: string) => { ok: true }>(() => ({ ok: true }));
  const b = createBindings({
    dispatch, allowed: (over.allowed ?? (() => true)) as never,
    isTrainingInput: over.training ?? (() => false),
  });
  return { b, dispatch };
}

describe('keyboard', () => {
  it('has documented defaults', () => {
    expect(DEFAULT_KEYS).toEqual({ Space: 'togglePause', KeyG: 'start', Enter: 'complete', KeyS: 'skip', KeyR: 'retry', Escape: 'stop' });
  });
  it('dispatches mapped keys with source keyboard and prevents default', () => {
    const { b, dispatch } = setup();
    const e = key('Enter');
    expect(b.handleKey(e)).toBe(true);
    expect(dispatch).toHaveBeenCalledWith('complete', 'keyboard');
    expect(e.preventDefault).toHaveBeenCalled();
  });
  it('skip key dispatches skip', () => {
    const { b, dispatch } = setup();
    b.handleKey(key('KeyS'));
    expect(dispatch).toHaveBeenCalledWith('skip', 'keyboard');
  });
  it('R retries the round (free by default, not reserved)', () => {
    const { b, dispatch } = setup();
    expect(b.handleKey(key('KeyR'))).toBe(true);
    expect(dispatch).toHaveBeenCalledWith('retry', 'keyboard');
    expect(b.bindKey('KeyR', 'retry')).toEqual({ ok: true });
    expect(b.handleKey(key('KeyR', { ctrlKey: true }))).toBe(false); // Ctrl+R stays the browser's reload
  });
  it('togglePause resolves to pause or resume from state', () => {
    let paused = false;
    const { b, dispatch } = setup({ allowed: (c) => (c === 'pause' ? !paused : c === 'resume' ? paused : false) });
    b.handleKey(key('Space'));
    paused = true;
    b.handleKey(key('Space'));
    expect(dispatch.mock.calls.map((c) => c[0])).toEqual(['pause', 'resume']);
  });
  it('ignores repeats, modifier combos, editable targets and unmapped keys', () => {
    const { b, dispatch } = setup();
    expect(b.handleKey(key('Enter', { repeat: true }))).toBe(false);
    expect(b.handleKey(key('Enter', { ctrlKey: true }))).toBe(false);
    expect(b.handleKey(key('Enter', { target: { tagName: 'INPUT' } }))).toBe(false);
    expect(b.handleKey(key('Enter', { target: { tagName: 'DIV', isContentEditable: true } }))).toBe(false);
    expect(b.handleKey(key('KeyZ'))).toBe(false);
    expect(dispatch).not.toHaveBeenCalled();
  });
  it('leaves Enter/Space to a focused link, button or summary (native activation); letter keys still fire', () => {
    const { b } = setup();
    for (const tagName of ['A', 'BUTTON', 'SUMMARY']) {
      expect(b.handleKey(key('Enter', { target: { tagName } })), tagName).toBe(false);
      expect(b.handleKey(key('Space', { target: { tagName } })), tagName).toBe(false);
    }
    expect(b.handleKey(key('KeyG', { target: { tagName: 'BUTTON' } }))).toBe(true);
    expect(b.handleKey(key('Enter', { target: { tagName: 'DIV' } }))).toBe(true);
  });

  it('refuses duplicate key bindings and reserved keys', () => {
    const { b } = setup();
    expect(b.bindKey('Enter', 'skip')).toEqual({ ok: false, reason: 'conflict', with: 'complete' });
    expect(b.bindKey('Enter', 'complete')).toEqual({ ok: true });
    expect(b.bindKey('F5', 'skip')).toEqual({ ok: false, reason: 'reserved' });
    expect(b.bindKey('Tab', 'skip')).toEqual({ ok: false, reason: 'reserved' });
    expect(b.bindKey('ShiftLeft', 'skip')).toEqual({ ok: false, reason: 'reserved' });
    expect(b.bindKey('Enter', 'skip', { replace: true })).toEqual({ ok: true });
    expect(b.list().keys.find((k) => k.code === 'Enter')?.action).toBe('skip');
  });
  it('learn mode captures the next key, reports conflicts, and does not dispatch', () => {
    const { b, dispatch } = setup();
    b.learn('pause', 'keyboard');
    expect(b.state().learning).toEqual({ action: 'pause', kind: 'keyboard' });
    b.handleKey(key('KeyK'));
    expect(b.state().learning).toBeNull();
    expect(b.list().keys).toContainEqual({ code: 'KeyK', action: 'pause' });
    b.learn('resume', 'keyboard');
    b.handleKey(key('Enter')); // already complete
    expect(b.state().message).toMatch(/already/i);
    expect(b.state().learning).toBeNull();
    expect(dispatch).not.toHaveBeenCalled();
  });
  it('attach listens on the injected target and detaches', () => {
    const { b, dispatch } = setup();
    const t = new EventTarget();
    const off = b.attach(t);
    t.dispatchEvent(new KeyboardEvent('keydown', { code: 'Enter' }));
    off();
    t.dispatchEvent(new KeyboardEvent('keydown', { code: 'Enter' }));
    expect(dispatch).toHaveBeenCalledTimes(1);
  });
});

describe('gamepad buttons', () => {
  it('fires once per press (edge), not while held', () => {
    const { b, dispatch } = setup();
    b.bindButton('dev#0', 2, 'skip');
    b.pollButtons([pad('dev#0')]);
    b.pollButtons([pad('dev#0', [2])]);
    b.pollButtons([pad('dev#0', [2])]);
    b.pollButtons([pad('dev#0')]);
    b.pollButtons([pad('dev#0', [2])]);
    expect(dispatch.mock.calls).toEqual([['skip', 'button'], ['skip', 'button']]);
  });
  it('a button already held when first seen does not fire', () => {
    const { b, dispatch } = setup();
    b.bindButton('dev#0', 2, 'skip');
    b.pollButtons([pad('dev#0', [2])]);
    expect(dispatch).not.toHaveBeenCalled();
  });
  it('analog trigger fires when crossing the press threshold', () => {
    const { b, dispatch } = setup();
    b.bindButton('dev#0', 0, 'stop');
    b.pollButtons([{ key: 'dev#0', buttons: [0.1] }]);
    b.pollButtons([{ key: 'dev#0', buttons: [0.9] }]);
    expect(dispatch).toHaveBeenCalledTimes(1);
  });
  it('binds per device: same index on another device does not fire', () => {
    const { b, dispatch } = setup();
    b.bindButton('a#0', 1, 'complete');
    b.pollButtons([pad('b#0'), pad('a#0')]);
    b.pollButtons([pad('b#0', [1]), pad('a#0')]);
    expect(dispatch).not.toHaveBeenCalled();
    b.pollButtons([pad('b#0', [1]), pad('a#0', [1])]);
    expect(dispatch).toHaveBeenCalledWith('complete', 'button');
  });
  it('refuses duplicate button bindings', () => {
    const { b } = setup();
    expect(b.bindButton('a#0', 1, 'complete')).toEqual({ ok: true });
    expect(b.bindButton('a#0', 1, 'skip')).toEqual({ ok: false, reason: 'conflict', with: 'complete' });
    expect(b.bindButton('a#0', 1, 'skip', { replace: true })).toEqual({ ok: true });
  });
  it('refuses buttons used as training inputs, at bind time and at fire time', () => {
    let training = true;
    const { b, dispatch } = setup({ training: (d, k, i) => training && d === 'a#0' && k === 'button' && i === 5 });
    expect(b.bindButton('a#0', 5, 'stop')).toEqual({ ok: false, reason: 'training-input' });
    training = false;
    b.bindButton('a#0', 5, 'stop');
    training = true;
    b.pollButtons([pad('a#0')]);
    b.pollButtons([pad('a#0', [5])]);
    expect(dispatch).not.toHaveBeenCalled();
  });
  it('learn mode binds the first pressed button from any device', () => {
    const { b, dispatch } = setup();
    b.learn('start', 'gamepad');
    b.pollButtons([pad('a#0'), pad('b#0')]);
    expect(b.state().learning).not.toBeNull();
    b.pollButtons([pad('a#0'), pad('b#0', [3])]);
    expect(b.state().learning).toBeNull();
    expect(b.list().buttons).toEqual([{ deviceId: 'b#0', index: 3, action: 'start' }]);
    expect(dispatch).not.toHaveBeenCalled();
  });
  it('learn mode ignores a button held when learning began', () => {
    const { b } = setup();
    b.pollButtons([pad('a#0', [4])]);
    b.learn('start', 'gamepad');
    b.pollButtons([pad('a#0', [4])]);
    expect(b.state().learning).not.toBeNull();
  });
  it('learn mode refuses training-input buttons and conflicts with a message', () => {
    const { b } = setup({ training: (_d, _k, i) => i === 6 });
    b.pollButtons([pad('a#0')]);
    b.learn('start', 'gamepad');
    b.pollButtons([pad('a#0', [6])]);
    expect(b.state().message).toMatch(/training input/i);
    expect(b.state().learning).toBeNull();
    expect(b.list().buttons).toEqual([]);
  });
  it('axis motion never fires anything (only buttons are read)', () => {
    const { b, dispatch } = setup();
    b.bindButton('a#0', 0, 'stop');
    b.pollButtons([{ key: 'a#0', buttons: [0], axes: [0] } as never]);
    b.pollButtons([{ key: 'a#0', buttons: [0], axes: [1] } as never]);
    expect(dispatch).not.toHaveBeenCalled();
  });
  it('cancelLearn and subscribe', () => {
    const { b } = setup();
    const cb = vi.fn();
    const off = b.subscribe(cb);
    b.learn('stop', 'gamepad');
    b.cancelLearn();
    expect(b.state().learning).toBeNull();
    expect(cb).toHaveBeenCalled();
    off();
  });
});

describe('overlay and shortcut policy', () => {
  const inside = (html: string, sel: string) => {
    document.body.innerHTML = html;
    return document.querySelector(sel)!;
  };
  it('ignores events another handler already consumed (defaultPrevented)', () => {
    const { b, dispatch } = setup();
    expect(b.handleKey(key('Escape', { defaultPrevented: true }))).toBe(false);
    expect(dispatch).not.toHaveBeenCalled();
  });
  it.each([
    ['an open dialog', '<dialog open><button id="t">x</button></dialog>'],
    ['a popover', '<div popover><button id="t">x</button></div>'],
    ['a menu', '<div role="menu"><button id="t" role="menuitem">x</button></div>'],
  ])('ignores shortcuts while focus is inside %s (Esc closes the overlay only)', (_, html) => {
    const { b, dispatch } = setup();
    const t = inside(html, '#t');
    const e = key('Escape', { target: t });
    expect(b.handleKey(e)).toBe(false);
    expect(e.preventDefault).not.toHaveBeenCalled();
    expect(b.handleKey(key('KeyG', { target: t }))).toBe(false);
    expect(dispatch).not.toHaveBeenCalled();
    document.body.innerHTML = '';
  });
  it('a closed dialog does not block shortcuts', () => {
    const { b, dispatch } = setup();
    const t = inside('<dialog><span id="t"></span></dialog>', '#t');
    expect(b.handleKey(key('Escape', { target: t }))).toBe(true);
    expect(dispatch).toHaveBeenCalledWith('stop', 'keyboard');
    document.body.innerHTML = '';
  });
  it('attached to window: one Esc in an open dialog dismisses only, it never stops the session', () => {
    const { b, dispatch } = setup();
    const off = b.attach(window);
    const t = inside('<dialog open><button id="t">x</button></dialog>', '#t') as HTMLElement;
    t.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', key: 'Escape', bubbles: true, cancelable: true }));
    expect(dispatch).not.toHaveBeenCalled();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', key: 'Escape', bubbles: true, cancelable: true }));
    expect(dispatch).toHaveBeenCalledWith('stop', 'keyboard');
    off();
    document.body.innerHTML = '';
  });
});

describe('learn mode and overlays', () => {
  const html = (h: string) => { document.body.innerHTML = h; };
  const el = (sel: string) => document.querySelector(sel) as HTMLElement;
  afterEach(() => { document.body.innerHTML = ''; });

  it('Esc cancels a pending keyboard learn, is never learned, and does not stop the session', () => {
    const { b, dispatch } = setup();
    b.learn('pause', 'keyboard');
    const e = key('Escape');
    expect(b.handleKey(e)).toBe(true);
    expect(e.preventDefault).toHaveBeenCalled(); // one Esc does one thing: it must not also close a sheet
    expect(b.state().learning).toBeNull();
    expect(b.state().message).toMatch(/cancelled/i);
    expect(b.list().keys.find((k) => k.code === 'Escape')?.action).toBe('stop');
    expect(dispatch).not.toHaveBeenCalled();
  });
  it('Escape cannot be bound by bindKey either', () => {
    const { b } = setup();
    expect(b.bindKey('Escape', 'pause', { replace: true })).toEqual({ ok: false, reason: 'reserved' });
  });
  it('a learn started on the page does not capture keys typed inside an open overlay', () => {
    const { b } = setup();
    html('<button id="learn">Learn</button><dialog open><button id="in">x</button></dialog>');
    el('#learn').focus();
    b.learn('pause', 'keyboard');
    expect(b.handleKey(key('KeyK', { target: el('#in') }))).toBe(false);
    expect(b.state().learning).not.toBeNull();
    expect(b.list().keys.find((k) => k.code === 'KeyK')).toBeUndefined();
  });
  it('a learn started inside an overlay captures keys from that same overlay only', () => {
    const { b } = setup();
    html('<dialog open id="a"><button id="learn">Learn</button><span id="in"></span></dialog><div role="menu"><span id="other"></span></div>');
    el('#learn').focus();
    b.learn('pause', 'keyboard');
    expect(b.handleKey(key('KeyK', { target: el('#other') }))).toBe(false);
    expect(b.state().learning).not.toBeNull();
    expect(b.handleKey(key('KeyK', { target: el('#in') }))).toBe(true);
    expect(b.list().keys.find((k) => k.code === 'KeyK')?.action).toBe('pause');
  });
  it('a learn started inside an overlay does not capture page keys', () => {
    const { b } = setup();
    html('<dialog open><button id="learn">Learn</button></dialog><span id="page"></span>');
    el('#learn').focus();
    b.learn('pause', 'keyboard');
    expect(b.handleKey(key('KeyK', { target: el('#page') }))).toBe(false);
    expect(b.state().learning).not.toBeNull();
  });
  it('Space/Enter still activate a focused button or link during learn', () => {
    const { b } = setup();
    html('<button id="cancel">Cancel</button>');
    b.learn('pause', 'keyboard');
    for (const code of ['Space', 'Enter']) {
      const e = key(code, { target: el('#cancel') });
      expect(b.handleKey(e)).toBe(false);
      expect(e.preventDefault).not.toHaveBeenCalled();
    }
    expect(b.state().learning).not.toBeNull();
    expect(b.handleKey(key('Space'))).toBe(true); // from the page (no focused control) Space is learnable
    expect(b.state().learning).toBeNull();
    expect(b.state().message).toMatch(/Space is already bound/); // captured (as a conflict), not activated
  });
  it('a defaultPrevented event is never captured by learn', () => {
    const { b } = setup();
    b.learn('pause', 'keyboard');
    expect(b.handleKey(key('KeyK', { defaultPrevented: true }))).toBe(false);
    expect(b.state().learning).not.toBeNull();
  });
});

describe('P: Change session (allowed in overlays, never learnable)', () => {
  const withSession = () => {
    const onChangeSession = vi.fn();
    const b = createBindings({ dispatch: vi.fn(() => ({ ok: true as const })), allowed: () => true, isTrainingInput: () => false, onChangeSession });
    return { b, onChangeSession };
  };
  it('P is not a default command key and cannot be learned (reserved, like Esc)', () => {
    const { b } = withSession();
    expect(Object.keys(DEFAULT_KEYS)).not.toContain('KeyP');
    expect(b.bindKey('KeyP', 'skip')).toEqual({ ok: false, reason: 'reserved' });
  });
  it('P asks for the Change session sheet, also from inside an open dialog; consumed', () => {
    const { b, onChangeSession } = withSession();
    const e = key('KeyP');
    expect(b.handleKey(e)).toBe(true);
    expect(e.preventDefault).toHaveBeenCalled();
    document.body.innerHTML = '<dialog open><button id="t">x</button></dialog>';
    expect(b.handleKey(key('KeyP', { target: document.getElementById('t') }))).toBe(true);
    expect(onChangeSession).toHaveBeenCalledTimes(2);
    document.body.innerHTML = '';
  });
  it('ignored while typing, with modifiers, on repeat, or during a keyboard learn', () => {
    const { b, onChangeSession } = withSession();
    document.body.innerHTML = '<input id="i">';
    b.handleKey(key('KeyP', { target: document.getElementById('i') }));
    b.handleKey(key('KeyP', { ctrlKey: true }));
    b.handleKey(key('KeyP', { repeat: true }));
    b.learn('skip', 'keyboard');
    expect(b.handleKey(key('KeyP'))).toBe(true); // captured by the learn, refused as reserved
    expect(b.state().message).toMatch(/reserved|cannot|not/i);
    expect(onChangeSession).not.toHaveBeenCalled();
    document.body.innerHTML = '';
  });
});

describe('restore and reset (saved setup)', () => {
  it('restore replaces keys and buttons; reset returns to the defaults', () => {
    const { b } = setup();
    const seen = vi.fn();
    b.subscribe(seen);
    b.restore({ keys: [{ code: 'KeyK', action: 'start' }], buttons: [{ deviceId: 'w#0', index: 3, action: 'skip' }] });
    expect(b.list()).toEqual({ keys: [{ code: 'KeyK', action: 'start' }], buttons: [{ deviceId: 'w#0', index: 3, action: 'skip' }] });
    expect(seen).toHaveBeenCalled();
    b.reset();
    expect(Object.fromEntries(b.list().keys.map((k) => [k.code, k.action]))).toEqual(DEFAULT_KEYS);
    expect(b.list().buttons).toEqual([]);
  });
  it('restore skips reserved keys', () => {
    const { b } = setup();
    b.restore({ keys: [{ code: 'KeyP', action: 'start' }, { code: 'KeyK', action: 'stop' }], buttons: [] });
    expect(b.list().keys).toEqual([{ code: 'KeyK', action: 'stop' }]);
  });
});
