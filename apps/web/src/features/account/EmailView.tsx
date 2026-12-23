// The page an email link opens. It names the account before signing in, so a link someone else sent
// is easy to spot. The token was taken out of the address before the app rendered (takeToken).
import { useEffect, useRef, useState } from 'react';
import { navigate } from '../../app/route';
import { Link } from '../../app/views';
import { Button } from '../../ui/components';
import { opened, takeToken, type Account } from './client';
import './account.css';

type Step = { at: 'checking' | 'dead' | 'retry' } | { at: 'ready'; email: string };
const TEXT = {
  dead: 'This link has expired or was already used.',
  retry: 'Could not reach the server. Try again.',
} as const;

const retryable = (status: number) => status === 0 || status === 429 || status >= 500;

export function EmailView({ account, visible, onSignedIn }: { account: Account; visible: boolean; onSignedIn: () => void }) {
  const [token, setToken] = useState(() => opened.token);
  const [step, setStep] = useState<Step>({ at: opened.token ? 'checking' : 'dead' });
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const now = useRef({ token, visible }); // what is on screen when a slow reply arrives
  useEffect(() => { now.current = { token, visible }; });

  // A second link pasted into the same tab changes only the fragment, without a page load.
  useEffect(() => {
    const onHash = () => { const t = takeToken(); if (t) { setStep({ at: 'checking' }); setToken(t); } };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    if (!visible || !token) return;
    let live = true;
    void account.post('/api/auth/email/peek', { token }).then((r) => {
      if (!live) return;
      setStep(r.status === 200 ? { at: 'ready', email: String(r.data.email) } : { at: retryable(r.status) ? 'retry' : 'dead' });
    });
    return () => { live = false; };
  }, [account, token, visible, attempt]);

  const finish = async () => {
    const used = token;
    setBusy(true);
    const r = await account.post('/api/auth/email/finish', { token });
    setBusy(false);
    const current = () => now.current.token === used; // false once another link was opened in this tab
    if (r.status !== 200) {
      if (current()) setStep({ at: retryable(r.status) ? 'retry' : 'dead' });
      return;
    }
    await account.refresh();
    if (!current()) return;
    const leave = now.current.visible; // moved on, perhaps to a training session: stay there
    opened.token = null;
    setToken(null);
    setStep({ at: 'dead' });
    onSignedIn();
    if (leave) navigate('/device');
  };

  if (step.at === 'checking') return <p role="status" className="hint">Checking your link...</p>;
  if (step.at === 'ready') {
    return (
      <div className="acct__signin">
        <p className="lede">Sign in as <strong>{step.email}</strong>?</p>
        <div><Button variant="primary" size="lg" aria-disabled={busy} onClick={() => void finish()}>{busy ? 'Signing in...' : 'Continue signing in'}</Button></div>
        <p className="hint">Not your email? Close this page.</p>
      </div>
    );
  }
  return (
    <div className="acct__signin">
      <p role="alert" className="lede">{TEXT[step.at]}</p>
      <div>{step.at === 'retry'
        ? <Button variant="primary" onClick={() => { setStep({ at: 'checking' }); setAttempt((n) => n + 1); }}>Try again</Button>
        : <Link to="/account" className="btn btn--primary">Back to sign in</Link>}</div>
    </div>
  );
}
