// Screen reader voice mode: each spoken line goes to a visually hidden aria-live region instead of
// audio (polite; critical lines assertive). Created on first use. Each line is a new child node so
// a repeated line ("Paused." twice) is announced again; only the last few are kept.
const KEEP = 3;

export function createLiveRegion(doc: Document = document) {
  const regions: Partial<Record<'polite' | 'assertive', HTMLElement>> = {};
  const region = (kind: 'polite' | 'assertive') => {
    let r = regions[kind];
    if (!r) {
      r = doc.createElement('div');
      r.className = 'sr-only';
      r.setAttribute('aria-live', kind);
      r.dataset.testid = `speech-live-${kind}`;
      doc.body.append(r);
      regions[kind] = r;
    }
    return r;
  };
  return (text: string, critical: boolean) => {
    const r = region(critical ? 'assertive' : 'polite');
    const p = doc.createElement('p');
    p.textContent = text;
    r.append(p);
    while (r.childElementCount > KEEP) r.firstElementChild!.remove();
  };
}
