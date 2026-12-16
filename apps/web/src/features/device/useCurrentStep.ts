import { useEffect, useState } from 'react';

/** The id of the most visible section (IntersectionObserver); the first until one is seen, kept while none is. */
export function useCurrentStep(ids: readonly string[]) {
  const [cur, setCur] = useState(ids[0]!);
  const key = ids.join(' ');
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    const ratio = new Map<string, number>();
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) ratio.set(e.target.id, e.intersectionRatio);
      let best: string | null = null;
      let r = 0;
      for (const [id, v] of ratio) if (v > r) { r = v; best = id; }
      if (best) setCur(best);
    }, { threshold: [0, 0.25, 0.5, 0.75, 1], rootMargin: '-80px 0px -30% 0px' });
    for (const id of key.split(' ')) { const el = document.getElementById(id); if (el) io.observe(el); }
    return () => io.disconnect();
  }, [key]);
  return cur;
}
