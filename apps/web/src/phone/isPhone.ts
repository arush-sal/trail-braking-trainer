// Phone mode (R-039): touch-first devices get a light shell (Main + Feedback) that never loads the
// training app or its 4.9 MB core. Decided once, before anything mounts. A desktop window snapped
// narrow keeps the full site (width is not the test). No storage: "Show the full site" reloads with ?full.
export const PHONE_QUERY = '(hover: none) and (pointer: coarse)';

export function isPhone(
  mm: ((q: string) => { matches: boolean }) | undefined = typeof matchMedia === 'function' ? matchMedia : undefined,
  search: string = location.search,
): boolean {
  if (!mm || new URLSearchParams(search).has('full')) return false;
  return mm(PHONE_QUERY).matches;
}
