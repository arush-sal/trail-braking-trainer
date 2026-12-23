// On Device right after signing in: the account's one use is a paired phone, so offer it there. App
// keeps the flag in memory only, so a reload drops the hint; Account always has the same button.
import { useState } from 'react';
import { Button } from '../../ui/components';
import type { Account, Me } from './client';
import { PairSheet } from './PairSheet';
import './account.css';

export function PairHint({ me, account, onClose }: { me: Me; account: Account; onClose: () => void }) {
  const [pairing, setPairing] = useState(false);
  const paired = me.browsers.some((b) => b.current && b.phones.length > 0);
  if (paired && !pairing) return null; // still under the sheet while it says the phone is paired
  const dismiss = () => {
    document.querySelector<HTMLElement>('.view:not([hidden]) > h1')?.focus(); // the button is about to go
    onClose();
  };
  return (
    <aside className="callout pairhint" aria-label="Pair your phone">
      <div>
        <p className="callout__title">Pair your phone</p>
        <p>Start, pause and follow your training from your phone, without leaving the wheel.</p>
      </div>
      <div className="pairhint__acts">
        <Button variant="primary" onClick={() => setPairing(true)}>Pair a phone</Button>
        <Button variant="ghost" onClick={dismiss}>Not now</Button>
      </div>
      <PairSheet open={pairing} onClose={() => setPairing(false)} account={account} onPaired={() => void account.refresh()} />
    </aside>
  );
}
