// Touch-first devices (phones, tablets): primary pointer coarse and no hover (R-039). A touchscreen
// laptop is not one: its primary pointer (trackpad/mouse) is fine and hovers. Phones get the full
// site (owner decision, 2026-12-22); this only decides whether to show the desktop hint.
export const TOUCH_FIRST_QUERY = '(hover: none) and (pointer: coarse)';

export function isTouchFirst(
  mm: ((q: string) => { matches: boolean }) | undefined = typeof matchMedia === 'function' ? matchMedia : undefined,
): boolean {
  return mm ? mm(TOUCH_FIRST_QUERY).matches : false;
}

/** Where this page runs: on an Android phone or tablet, on another touch device, or on a computer. */
export type Device = 'computer' | 'android' | 'touch';
/** Asking for the desktop site, Chrome on Android says Linux instead. */
export const thisDevice = (touch = isTouchFirst(), ua = navigator.userAgent): Device => (!touch ? 'computer' : /Android|Linux/.test(ua) ? 'android' : 'touch');
