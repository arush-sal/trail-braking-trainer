import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MoreMenu, type MenuItem } from './MoreMenu';

afterEach(cleanup);
const items: MenuItem[] = [
  { id: 'start', label: 'Start', kbd: 'G', disabled: true },
  { id: 'resume', label: 'Resume', kbd: 'Space' },
  { id: 'complete', label: 'Complete round', kbd: 'Enter' },
  { id: 'skip', label: 'Skip round', kbd: 'S' },
];
const setup = () => {
  const onSelect = vi.fn();
  render(<MoreMenu items={items} onSelect={onSelect} />);
  return { onSelect, btn: screen.getByRole('button', { name: 'More' }) };
};

describe('MoreMenu', () => {
  it('is a menu button: closed, then opens with focus on the first item', () => {
    const { btn } = setup();
    expect(btn.getAttribute('aria-haspopup')).toBe('menu');
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.click(btn);
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    const menu = screen.getByRole('menu', { name: 'More commands' });
    const its = screen.getAllByRole('menuitem');
    expect(its.map((i) => i.textContent)).toEqual(['StartG', 'ResumeSpace', 'Complete roundEnter', 'Skip roundS']);
    expect(document.activeElement).toBe(its[0]);
    expect(its.map((i) => i.tabIndex)).toEqual([0, -1, -1, -1]); // roving tabindex
    expect(its[0]!.getAttribute('aria-disabled')).toBe('true');
    expect(its[1]!.getAttribute('aria-keyshortcuts')).toBe('Space');
    expect(menu).toBeTruthy();
  });

  it('arrow keys rove (wrapping), Home and End jump', () => {
    const { btn } = setup();
    fireEvent.click(btn);
    const its = screen.getAllByRole('menuitem');
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(its[1]);
    fireEvent.keyDown(document.activeElement!, { key: 'End' });
    expect(document.activeElement).toBe(its[3]);
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(its[0]);
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(its[3]);
    fireEvent.keyDown(document.activeElement!, { key: 'Home' });
    expect(document.activeElement).toBe(its[0]);
    expect(its.map((i) => i.tabIndex)).toEqual([0, -1, -1, -1]);
  });

  it('ArrowUp on the button opens at the last item', () => {
    const { btn } = setup();
    fireEvent.keyDown(btn, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(screen.getAllByRole('menuitem')[3]);
  });

  it('Esc closes, is consumed (never reaches the stop shortcut) and returns focus to the button', () => {
    const { btn } = setup();
    fireEvent.click(btn);
    const ev = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true });
    act(() => { document.activeElement!.dispatchEvent(ev); });
    expect(ev.defaultPrevented).toBe(true);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(btn);
  });

  it('choosing an item runs it, closes and returns focus; a disabled item does nothing', () => {
    const { btn, onSelect } = setup();
    fireEvent.click(btn);
    fireEvent.click(screen.getByRole('menuitem', { name: /Start/ }));
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByRole('menu')).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: /Skip round/ }));
    expect(onSelect).toHaveBeenCalledWith('skip');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(btn);
  });

  it('a click outside closes it', () => {
    const { btn } = setup();
    fireEvent.click(btn);
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('menu')).toBeNull();
  });
});
