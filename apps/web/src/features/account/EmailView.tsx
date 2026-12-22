// The page an email link opens. It names the account before signing in, so a link someone else sent
// is easy to spot. The token was taken out of the address before the app rendered (takeToken).
import { useEffect, useState } from 'react';
import { navigate } from '../../app/route';
import { Link } from '../../app/views';
import { Button } from '../../ui/components';
import { opened, takeToken, type Account } from './client';
import './account.css';

type Step = { at: 'checking' | 'dead' | 'offline' | 'wrongBrowser' | 'conflict' } | { at: 'ready'; email: string; google: boolean };
const TEXT = {
  dead: 'This link has expired or was already used.',
  offline: 'Could not reach the server.',
  wrongBrowser: 'Open this link in the browser where you chose Google.',
  conflict: 'That Google account is linked to another account.',
} as const;

export function EmailView({ account, visible }: { account: Account; visible: boolean }) {
  const [token, setToken] = useState(() => opened.token);
  const [step, setStep] = useState<Step>({ at: opened.token ? 'checking' : 'dead' });
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);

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
      setStep(r.status === 200 ? { at: 'ready', email: String(r.data.email), google: r.data.purpose === 'google-confirm' } : { at: r.status === 0 ? 'offline' : 'dead' });
    });
    return () => { live = false; };
  }, [account, token, visible, attempt]);

  const finish = async (google: boolean) => {
    setBusy(true);
    const r = await account.post('/api/auth/email/finish', { token });
    setBusy(false);
    if (r.status === 200) {
      opened.token = null;
      setToken(null);
      setStep({ at: 'dead' });
      await account.refresh();
      navigate('/account');
    } else setStep({ at: r.status === 0 ? 'offline' : r.status === 409 ? 'conflict' : google ? 'wrongBrowser' : 'dead' });
  };

  if (step.at === 'checking') return <p role="status" className="hint">Checking your link...</p>;
  if (step.at === 'ready') {
    return (
      <div className="acct__signin">
        <p className="lede">{step.google ? 'Finish signing in with Google as' : 'Sign in as'} <strong>{step.email}</strong>?</p>
        <div><Button variant="primary" size="lg" aria-disabled={busy} onClick={() => void finish(step.google)}>{busy ? 'Signing in...' : 'Sign in'}</Button></div>
        <p className="hint">Not your email? Close this page.</p>
      </div>
    );
  }
  return (
    <div className="acct__signin">
      <p role="alert" className="lede">{TEXT[step.at]}</p>
      <div>{step.at === 'offline'
        ? <Button variant="primary" onClick={() => { setStep({ at: 'checking' }); setAttempt((n) => n + 1); }}>Try again</Button>
        : <Link to="/account" className="btn btn--primary">Back to sign in</Link>}</div>
    </div>
  );
}
