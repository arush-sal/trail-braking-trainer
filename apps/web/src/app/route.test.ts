import { afterEach, describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { NAV_ROUTES, navigate, toPath, usePath, useSearch } from './route';

afterEach(() => history.replaceState(null, '', '/'));

describe('toPath', () => {
  it('maps known paths, tolerates a trailing slash, and sends unknown paths to Main', () => {
    expect(toPath('/')).toBe('/');
    expect(toPath('/device')).toBe('/device');
    expect(toPath('/train/')).toBe('/train');
    expect(toPath('/history')).toBe('/history');
    expect(toPath('/guide')).toBe('/guide');
    expect(toPath('/feedback')).toBe('/feedback');
    expect(toPath('/nope')).toBe('/');
    expect(toPath('/device/extra')).toBe('/');
  });

  it('strips a configured base', () => {
    expect(toPath('/app/guide', '/app/')).toBe('/guide');
    expect(toPath('/app/', '/app/')).toBe('/');
    expect(toPath('/app', '/app/')).toBe('/');
    expect(toPath('/guide', '/app/')).toBe('/');
  });
});

describe('navigate', () => {
  it('does not push a duplicate history entry for the current view', () => {
    navigate('/train');
    const n = history.length;
    navigate('/train');
    expect(history.length).toBe(n);
    navigate('/guide');
    expect(history.length).toBe(n + 1);
  });
});

describe('usePath', () => {
  it('follows navigate() (pushState) and back/forward (popstate)', () => {
    const { result } = renderHook(() => usePath());
    expect(result.current).toBe('/');
    act(() => navigate('/train'));
    expect(result.current).toBe('/train');
    expect(location.pathname).toBe('/train');
    act(() => {
      history.replaceState(null, '', '/history');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(result.current).toBe('/history');
  });
});

describe('feedback route', () => {
  it('is not in the header nav, which keeps its five views in order', () => {
    expect(NAV_ROUTES.map((r) => r.path)).toEqual(['/', '/device', '/train', '/history', '/guide']);
  });

  it('navigate carries a search string, and useSearch follows it', () => {
    const { result } = renderHook(() => useSearch());
    act(() => navigate('/feedback', '?kind=hardware'));
    expect(location.pathname).toBe('/feedback');
    expect(result.current).toBe('?kind=hardware');
    act(() => navigate('/feedback'));
    expect(result.current).toBe('');
  });
});
