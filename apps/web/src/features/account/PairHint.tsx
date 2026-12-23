// On Device right after signing in: the account's one use is a paired phone, so offer it there. App
// keeps the flag in memory only, so a reload drops the hint; Account always has the same button.
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '../../ui/components';
import type { Account, Me } from './client';
import { PairSheet } from './PairSheet';
import './account.css';

/** Leaves the page with the keyboard focus on its heading, if one of its buttons had it. */
function Hint({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    return () => { if (el?.contains(document.activeElement)) document.querySelector<HTMLElement>('.view:not([hidden]) > h1')?.focus(); };
  }, []);
  return <aside ref={ref} className="callout pairhint" aria-label="Pair your phone">{children}</aside>;
}

export function PairHint({ me, account, onClose }: { me: Me; account: Account; onClose: () => void }) {
  const [pairing, setPairing] = useState(false);
  const paired = me.browsers.some((b) => b.current && b.phones.length > 0);
  if (paired && !pairing) return null; // still under the sheet while it says the phone is paired
  return (
    <Hint>
      <div>
        <p className="callout__title">Pair your phone</p>
        <p>Start, pause and follow your training from your phone, without leaving the wheel.</p>
      </div>
      <div className="pairhint__acts">
        <Button variant="primary" onClick={() => setPairing(true)}>Pair a phone</Button>
        <Button variant="ghost" onClick={onClose}>Not now</Button>
      </div>
      <PairSheet open={pairing} onClose={() => setPairing(false)} account={account} onPaired={() => void account.refresh()} />
    </Hint>
  );
}
