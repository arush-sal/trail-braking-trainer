import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { useCurrentStep } from './useCurrentStep';

type Entry = { target: Element; intersectionRatio: number };
let observers: { cb: (e: Entry[]) => void; els: Element[]; off: boolean }[] = [];
class FakeIO {
  rec: { cb: (e: Entry[]) => void; els: Element[]; off: boolean };
  constructor(cb: (e: Entry[]) => void) { this.rec = { cb, els: [], off: false }; observers.push(this.rec); }
  observe(el: Element) { this.rec.els.push(el); }
  disconnect() { this.rec.off = true; }
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); observers = []; });

function Probe() {
  const cur = useCurrentStep(['s1', 's2', 's3']);
  return <><p data-testid="cur">{cur}</p>{['s1', 's2', 's3'].map((id) => <section key={id} id={id} />)}</>;
}

it('starts on the first step and follows the most visible section', () => {
  vi.stubGlobal('IntersectionObserver', FakeIO);
  const { unmount } = render(<Probe />);
  expect(screen.getByTestId('cur').textContent).toBe('s1');
  const io = observers[0]!;
  expect(io.els.map((e) => e.id)).toEqual(['s1', 's2', 's3']);
  const el = (id: string) => document.getElementById(id)!;
  act(() => io.cb([{ target: el('s1'), intersectionRatio: 0.2 }, { target: el('s2'), intersectionRatio: 0.7 }]));
  expect(screen.getByTestId('cur').textContent).toBe('s2');
  act(() => io.cb([{ target: el('s2'), intersectionRatio: 0.1 }, { target: el('s3'), intersectionRatio: 0.5 }]));
  expect(screen.getByTestId('cur').textContent).toBe('s3');
  act(() => io.cb([{ target: el('s1'), intersectionRatio: 0 }, { target: el('s2'), intersectionRatio: 0 }, { target: el('s3'), intersectionRatio: 0 }]));
  expect(screen.getByTestId('cur').textContent).toBe('s3'); // nothing visible (view hidden): keep the last one
  unmount();
  expect(io.off).toBe(true);
});

it('without IntersectionObserver stays on the first step', () => {
  vi.stubGlobal('IntersectionObserver', undefined);
  render(<Probe />);
  expect(screen.getByTestId('cur').textContent).toBe('s1');
});
