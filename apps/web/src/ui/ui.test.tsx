import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { Badge, Button, Disclosure, NumberStepper, SegmentedControl, Sheet, Slider, Stepper, Switch } from './components';
import { Toaster, clearToasts, toast } from './toast';

afterEach(() => {
  cleanup();
  act(() => clearToasts());
  vi.useRealTimers();
});

describe('Button', () => {
  it('maps variants and sizes to classes; keycaps show their key chip', () => {
    render(<><Button variant="primary" size="lg">Go</Button><Button keycap="signal" kbd="Space">Pause</Button></>);
    expect(screen.getByRole('button', { name: 'Go' }).className).toBe('btn btn--primary btn--lg');
    const k = screen.getByRole('button', { name: /Pause/ });
    expect(k.className).toBe('keycap keycap--signal');
    expect(k.querySelector('kbd')?.textContent).toBe('Space');
    expect(k.getAttribute('type')).toBe('button');
  });
  it('aria-disabled stays focusable but rejects activation', () => {
    const onClick = vi.fn();
    render(<Button keycap="danger" aria-disabled onClick={onClick}>Stop</Button>);
    const b = screen.getByRole('button', { name: 'Stop' });
    expect(b.getAttribute('aria-disabled')).toBe('true');
    expect(b.hasAttribute('disabled')).toBe(false);
    b.focus();
    expect(document.activeElement).toBe(b);
    fireEvent.click(b);
    expect(onClick).not.toHaveBeenCalled();
  });
});

describe('Badge', () => {
  it('renders a tone', () => {
    render(<Badge tone="warn">Paused</Badge>);
    expect(screen.getByText('Paused').className).toBe('badge badge--warn');
  });
});

describe('Switch', () => {
  it('is a button with role switch that toggles aria-checked', () => {
    function S() {
      const [on, set] = useState(false);
      return <Switch label="Invert" checked={on} onChange={set} />;
    }
    render(<S />);
    const s = screen.getByRole('switch', { name: 'Invert' });
    expect(s.tagName).toBe('BUTTON');
    expect(s.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(s);
    expect(s.getAttribute('aria-checked')).toBe('true');
  });
});

describe('Slider', () => {
  it('is a native range with a label and reports numbers', () => {
    const onChange = vi.fn();
    render(<Slider label="Volume" value={50} min={0} max={100} onChange={onChange} />);
    const r = screen.getByRole('slider', { name: 'Volume' }) as HTMLInputElement;
    expect(r.type).toBe('range');
    expect(r.style.getPropertyValue('--pct')).toBe('50%');
    fireEvent.change(r, { target: { value: '70' } });
    expect(onChange).toHaveBeenCalledWith(70);
  });
});

describe('Stepper', () => {
  it('steps within bounds and disables the end buttons', () => {
    const onChange = vi.fn();
    render(<Stepper label="Rounds" value={1} min={1} max={3} onChange={onChange} />);
    expect((screen.getByRole('button', { name: 'Decrease Rounds' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Increase Rounds' }));
    expect(onChange).toHaveBeenCalledWith(2);
    expect(screen.getByRole('group', { name: 'Rounds' }).textContent).toContain('1');
  });
});

describe('NumberStepper', () => {
  it('is a labelled number input with step buttons, clamped to its bounds', () => {
    const onChange = vi.fn();
    const { rerender } = render(<NumberStepper label="Rest (s)" value={5} min={0} max={6} step={0.5} onChange={onChange} />);
    const input = screen.getByLabelText('Rest (s)') as HTMLInputElement;
    expect(input.type).toBe('number');
    expect(input.value).toBe('5');
    fireEvent.click(screen.getByRole('button', { name: 'Increase Rest (s)' }));
    expect(onChange).toHaveBeenLastCalledWith(5.5);
    fireEvent.change(input, { target: { value: '9' } });
    expect(onChange).toHaveBeenLastCalledWith(6);
    fireEvent.change(input, { target: { value: '' } }); // a blank draft is allowed while typing
    expect(onChange).toHaveBeenCalledTimes(2);
    rerender(<NumberStepper label="Rest (s)" value={0} min={0} max={6} step={0.5} onChange={onChange} />);
    expect((screen.getByRole('button', { name: 'Decrease Rest (s)' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('Disclosure', () => {
  it('is a native details with a summary', () => {
    render(<Disclosure summary="Full note"><p>Body</p></Disclosure>);
    const s = screen.getByText('Full note').closest('summary')!;
    expect(s.parentElement!.tagName).toBe('DETAILS');
    expect(s.parentElement!.className).toBe('disclose');
  });
});

describe('SegmentedControl', () => {
  it('is a radio group', () => {
    const onChange = vi.fn();
    render(<SegmentedControl legend="Mode" name="m" value="a" options={[{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }]} onChange={onChange} />);
    expect(screen.getByRole('group', { name: 'Mode' })).toBeTruthy();
    expect((screen.getByRole('radio', { name: 'A' }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: 'B' }));
    expect(onChange).toHaveBeenCalledWith('b');
  });
});

describe('Sheet', () => {
  function Host() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>Open</button>
        <Sheet title="Menu" open={open} onClose={() => setOpen(false)}><p>Inside</p></Sheet>
      </>
    );
  }
  it('is a named native dialog; opens modal, locks page scroll by class, closes and restores focus to the opener', () => {
    render(<Host />);
    const opener = screen.getByRole('button', { name: 'Open' });
    opener.focus();
    fireEvent.click(opener);
    const d = screen.getByRole('dialog', { name: 'Menu' }) as HTMLDialogElement;
    expect(d.tagName).toBe('DIALOG');
    expect(d.open).toBe(true);
    expect(document.documentElement.classList.contains('is-scroll-locked')).toBe(true);
    expect(d.contains(document.activeElement)).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(d.open).toBe(false);
    expect(document.documentElement.classList.contains('is-scroll-locked')).toBe(false);
    expect(document.activeElement).toBe(opener);
  });
  it('Esc (the dialog cancel/close) syncs state and restores focus', () => {
    render(<Host />);
    const opener = screen.getByRole('button', { name: 'Open' });
    opener.focus();
    fireEvent.click(opener);
    const d = screen.getByRole('dialog', { name: 'Menu' }) as HTMLDialogElement;
    act(() => d.close()); // what the browser does on Esc
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
});

describe('Sheet lock and focus fallback', () => {
  function Two() {
    const [a, setA] = useState(true);
    const [b, setB] = useState(true);
    return (
      <>
        <button type="button" onClick={() => setA(false)}>Close A</button>
        <button type="button" onClick={() => setB(false)}>Close B</button>
        <Sheet title="A" open={a} onClose={() => setA(false)}><p>a</p></Sheet>
        <Sheet title="B" open={b} onClose={() => setB(false)}><p>b</p></Sheet>
      </>
    );
  }
  it('the scroll lock is reference-counted across overlapping sheets', () => {
    render(<Two />);
    const locked = () => document.documentElement.classList.contains('is-scroll-locked');
    expect(locked()).toBe(true);
    fireEvent.click(screen.getByText('Close A'));
    expect(locked()).toBe(true); // B is still open
    fireEvent.click(screen.getByText('Close B'));
    expect(locked()).toBe(false);
  });
  it('if the opener is gone, focus goes to the visible view heading', () => {
    function Host() {
      const [open, setOpen] = useState(false);
      const [opener, setOpener] = useState(true);
      return (
        <>
          <section className="view" hidden><h1 tabIndex={-1}>Hidden</h1></section>
          <section className="view"><h1 tabIndex={-1}>Shown</h1></section>
          {opener && <button type="button" onClick={() => setOpen(true)}>Open</button>}
          <Sheet title="S" open={open} onClose={() => setOpen(false)}>
            <button type="button" onClick={() => setOpener(false)}>Remove opener</button>
          </Sheet>
        </>
      );
    }
    render(<Host />);
    const o = screen.getByRole('button', { name: 'Open' });
    o.focus();
    fireEvent.click(o);
    fireEvent.click(screen.getByRole('button', { name: 'Remove opener' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Shown' }));
  });
});

describe('Toaster', () => {
  it('is one list; keeps at most 3 and each leaves after 5 s', () => {
    vi.useFakeTimers();
    render(<Toaster />);
    const list = screen.getByRole('list', { name: 'Messages' });
    expect(list.tagName).toBe('OL');
    act(() => { for (const t of ['a', 'b', 'c', 'd']) toast({ title: t }); });
    expect(screen.getAllByRole('listitem').map((l) => l.textContent)).toEqual(['b', 'c', 'd']);
    act(() => { vi.advanceTimersByTime(4999); });
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
    act(() => { vi.advanceTimersByTime(1); });
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
  });
  it('polite toasts are status messages; error toasts are assertive alerts', () => {
    render(<Toaster />);
    act(() => { toast({ title: 'Saved' }); toast({ title: 'Last command failed', tone: 'err' }); });
    expect(screen.getByRole('status').textContent).toBe('Saved');
    expect(screen.getByRole('alert').textContent).toBe('Last command failed');
  });
});
