// Pair a phone with this browser (R-042): QR code, then the phone's name and a number to compare,
// then Allow. Nothing pairs without Allow: a QR shown on a stream can be scanned by anyone.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { encode } from 'uqr';
import { Button, Sheet } from '../../ui/components';
import type { AccountApi } from './client';

const POLL_MS = 1000;
type Code = { codeId: string; code: string; expiresAt: number };
type Step =
  | { at: 'starting' | 'expired' | 'denied' | 'failed' }
  | { at: 'code'; code: Code }
  | { at: 'claimed'; codeId: string; name: string; confirm: string }
  | { at: 'paired'; name: string };

function Qr({ text }: { text: string }) {
  const { data, size } = encode(text, { border: 3 });
  const d = data.flatMap((row, y) => row.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : ''))).join('');
  return <svg className="qr" viewBox={`0 0 ${size} ${size}`} role="img" aria-label="Pairing QR code" shapeRendering="crispEdges"><path d={d} /></svg>;
}

/** Seconds left, ticking on its own so the sheet around it stays still. */
function Countdown({ until }: { until: number }) {
  const left = () => Math.max(0, Math.ceil((until - Date.now()) / 1000));
  const [s, setS] = useState(left);
  useEffect(() => { const t = setInterval(() => setS(left()), 1000); return () => clearInterval(t); });
  return <p className="hint tnum">{`${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} left`}</p>;
}

/** Takes focus once, when a phone appears, so the question is read out. */
function Question({ name, confirm, children }: { name: string; confirm: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return <div ref={ref} className="pair" role="group" tabIndex={-1} aria-label={`Allow ${name}? Compare the number ${confirm.split('').join(' ')}.`}>{children}</div>;
}

function Pairing({ account, onPaired, onClose }: { account: AccountApi; onPaired: () => void; onClose: () => void }) {
  const [step, setStep] = useState<Step>({ at: 'starting' });
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const settled = useRef(false); // Allow or Deny is final: no more polling, one onPaired
  const paired = useRef(onPaired);
  useEffect(() => { paired.current = onPaired; });
  const settle = useRef((next: Step) => {
    if (settled.current) return;
    settled.current = true;
    setStep(next);
    if (next.at === 'paired') paired.current();
  });

  useEffect(() => {
    let live = true;
    settled.current = false;
    const done = settle.current;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async (codeId: string) => {
      if (settled.current) return;
      const r = await account.getJson(`/api/pair/poll?codeId=${encodeURIComponent(codeId)}`);
      // A reply already on its way when Allow was pressed must not undo the result.
      if (!live || settled.current) return;
      if (r.data.state === 'claimed') setStep({ at: 'claimed', codeId, name: String(r.data.deviceName), confirm: String(r.data.confirm) });
      // Also the answer when our own Allow or Deny got through but its reply was lost.
      if (r.data.state === 'approved') return done({ at: 'paired', name: String(r.data.deviceName) });
      if (r.data.state === 'denied') return done({ at: 'denied' });
      if (r.data.state === 'expired' || r.status === 404) return done({ at: 'expired' });
      if (r.status === 401) return done({ at: 'failed' });
      timer = setTimeout(() => void poll(codeId), POLL_MS);
    };
    // After a tick: a mount undone at once (StrictMode) must not start a second code.
    timer = setTimeout(() => void account.post('/api/pair/start').then((r) => {
      if (!live) return;
      if (r.status !== 200) return setStep({ at: 'failed' });
      const code = r.data as unknown as Code;
      setStep({ at: 'code', code });
      timer = setTimeout(() => void poll(code.codeId), POLL_MS);
    }), 0);
    return () => { live = false; clearTimeout(timer); };
  }, [account, attempt]);

  const again = () => { setError(''); setStep({ at: 'starting' }); setAttempt((n) => n + 1); };
  const decide = async (allow: boolean, s: { codeId: string; name: string }) => {
    if (busy) return;
    setBusy(true);
    setError('');
    const r = await account.post(`/api/pair/${allow ? 'approve' : 'deny'}`, { codeId: s.codeId });
    setBusy(false);
    if (r.status === 204) settle.current(allow ? { at: 'paired', name: s.name } : { at: 'denied' });
    else if (r.status !== 404) setError("That didn't go through. Try again."); // 404: the next poll knows why
  };

  if (step.at === 'starting') return <p role="status" className="hint">Getting a code...</p>;
  if (step.at === 'code') {
    return (
      <div className="pair">
        <p>Scan this with the Trail Braking Trainer app.</p>
        <Qr text={`${location.origin}/pair#c=${step.code.code}`} />
        <Countdown until={step.code.expiresAt} />
        <p className="hint">No app yet? Scan it with your phone's camera to get it (Android, beta).</p>
      </div>
    );
  }
  if (step.at === 'claimed') {
    return (
      <Question name={step.name} confirm={step.confirm}>
        <p className="pair__name">{step.name}</p>
        <p>Does your phone show this number?</p>
        <p className="pair__pin tnum">{step.confirm}</p>
        <div className="acct__row">
          <Button variant="primary" size="lg" aria-disabled={busy} onClick={() => void decide(true, step)}>Allow</Button>
          <Button variant="outline" size="lg" aria-disabled={busy} onClick={() => void decide(false, step)}>Don't allow</Button>
        </div>
        <p role="alert" className="acct__err">{error}</p>
      </Question>
    );
  }
  if (step.at === 'paired') {
    return (
      <div className="pair">
        <p role="status" className="acct__ok">{step.name} is paired.</p>
        <Button variant="primary" onClick={onClose}>Done</Button>
      </div>
    );
  }
  return (
    <div className="pair">
      {step.at === 'failed'
        ? <p role="alert" className="acct__err">Could not get a code. Check your connection.</p>
        : <p role="status">{step.at === 'denied' ? 'Phone not allowed.' : 'That code ran out.'}</p>}
      <Button variant="primary" onClick={again}>New code</Button>
    </div>
  );
}

export function PairSheet({ open, onClose, account, onPaired }: { open: boolean; onClose: () => void; account: AccountApi; onPaired: () => void }) {
  return <Sheet title="Pair a phone" open={open} onClose={onClose}><Pairing account={account} onPaired={onPaired} onClose={onClose} /></Sheet>;
}
