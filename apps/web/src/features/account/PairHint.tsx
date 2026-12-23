// On Device right after signing in: the account's one use is a paired phone, so offer it there, unless the
// account already has one. A phone's own browser is not what a phone pairs with, so it offers the app.
// App keeps the flag in memory only, so a reload drops the hint; Account always has the pairing button.
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { thisDevice, type Device } from '../../phone/touch';
import { Button } from '../../ui/components';
import type { Account, Me } from './client';
import { GetApp } from './pages';
import { PairSheet } from './PairSheet';
import './account.css';

/** Leaves the page with the keyboard focus on its heading, if one of its buttons had it. */
function Hint({ title, onClose, action, children }: { title: string; onClose: () => void; action: ReactNode; children?: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    return () => { if (el?.contains(document.activeElement)) document.querySelector<HTMLElement>('.view:not([hidden]) > h1')?.focus(); };
  }, []);
  return (
    <aside ref={ref} className="callout pairhint" aria-label={title}>
      <div>
        <p className="callout__title">{title}</p>
        <p>Start, pause and follow your training from your phone, without leaving the wheel.</p>
      </div>
      <div className="pairhint__acts">
        {action}
        <Button variant="ghost" onClick={onClose}>Not now</Button>
      </div>
      {children}
    </aside>
  );
}

export function PairHint({ me, account, onClose, device = thisDevice() }: { me: Me; account: Account; onClose: () => void; device?: Device }) {
  const [pairing, setPairing] = useState(false);
  if (device === 'android') return <Hint title="Android app" onClose={onClose} action={<GetApp />} />;
  const paired = me.browsers.some((b) => b.phones.length > 0);
  if (device === 'touch' || (paired && !pairing)) return null; // still under the sheet while it says the phone is paired
  return (
    <Hint title="Pair your phone" onClose={onClose} action={<Button variant="primary" onClick={() => setPairing(true)}>Pair a phone</Button>}>
      <PairSheet open={pairing} onClose={() => setPairing(false)} account={account} onPaired={() => void account.refresh()} />
    </Hint>
  );
}
