// Account page (R-040, R-041): sign in, or your phones, browsers and passkeys. One focal action per
// state: the sign-in buttons, then Pair a phone.
import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from '../../app/views';
import { Badge, Button, Disclosure } from '../../ui/components';
import { toast } from '../../ui/toast';
import { useAccount, type Account, type BrowserRow, type Me, type Reply } from './client';
import { addPasskey, passkeysSupported, signInWithPasskey, type PasskeyResult } from './passkey';
import { PairSheet } from './PairSheet';
import './account.css';

const OFFLINE = 'Could not reach the server. Try again.';
const day = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

function EmailForm({ account }: { account: Account }) {
  const id = useId();
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [sentTo, setSentTo] = useState('');
  const [error, setError] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    const r = await account.post('/api/auth/email/start', { email });
    setBusy(false);
    if (r.status === 202) setSentTo(email.trim());
    else setError(r.status === 400 ? 'Check the email address.' : r.status === 429 ? 'Too many tries. Wait a minute.' : 'Could not send the email. Try again.');
  };
  if (sentTo) {
    return (
      <div className="acct__sent">
        <p role="status"><strong>Check your email.</strong> We sent a link to {sentTo}. It works for 15 minutes.</p>
        <Button variant="link" onClick={() => setSentTo('')}>Use another address</Button>
      </div>
    );
  }
  return (
    <form className="acct__email" onSubmit={(e) => void submit(e)} noValidate>
      <div className="field">
        <label className="label" htmlFor={id}>Email</label>
        <input id={id} className="input" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} aria-describedby={`${id}-err`} />
      </div>
      <Button type="submit" size="lg" aria-disabled={busy}>{busy ? 'Sending...' : 'Email me a link'}</Button>
      <p id={`${id}-err`} role="alert" className="acct__err">{error}</p>
    </form>
  );
}

function SignIn({ account, search }: { account: Account; search: string }) {
  const [error, setError] = useState('');
  const google = new URLSearchParams(search);
  const passkey = async () => {
    setError('');
    const r = await signInWithPasskey(account);
    if (r === 'cancelled') return;
    if (r.status === 200) await account.refresh();
    else setError(r.status === 0 ? OFFLINE : r.status === 429 ? 'Too many tries. Wait a minute.' : "That passkey didn't work. Use Google or email.");
  };
  return (
    <div className="acct__signin">
      <p className="lede">An account pairs your phone with this computer. You don't need one to train.</p>
      {google.get('google') === 'check-email' && <p role="status" className="acct__note"><strong>Check your email.</strong> Open the link in this browser to finish with Google.</p>}
      {google.get('error') === 'google' && <p role="alert" className="acct__err">Google sign-in didn't finish. Try again, or use email.</p>}
      <div className="acct__ways">
        <a className="btn btn--primary btn--lg" href="/api/auth/google/start">Continue with Google</a>
        {passkeysSupported() && <Button variant="outline" size="lg" onClick={() => void passkey()}>Use a passkey</Button>}
      </div>
      <p role="alert" className="acct__err">{error}</p>
      <p className="acct__or"><span>or</span></p>
      <EmailForm account={account} />
      <p className="hint">First time? This creates your account. <Link to="/privacy">Privacy</Link></p>
    </div>
  );
}

const Row = ({ title, badge, meta, action }: { title: string; badge?: string; meta: string; action: ReactNode }) => (
  <div className="acct__item">
    <div><p className="acct__name">{title}{badge && <Badge>{badge}</Badge>}</p><p className="hint">{meta}</p></div>
    {action}
  </div>
);

function DeleteAccount({ me, account, done }: { me: Me; account: Account; done: (r: Reply, ok: string) => Promise<boolean> }) {
  const id = useId();
  const [typed, setTyped] = useState('');
  const matches = typed.trim().toLowerCase() === me.email;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (matches) void account.post('/api/account/delete', { email: typed }).then((r) => done(r, 'Account deleted.'));
  };
  return (
    <Disclosure summary="Delete account">
      <form className="acct__email" onSubmit={submit} noValidate>
        <p>This removes your account, phones and passkeys for good.</p>
        <div className="field">
          <label className="label" htmlFor={id}>Type {me.email} to confirm</label>
          <input id={id} className="input" type="email" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
        </div>
        <Button type="submit" variant="danger" aria-disabled={!matches}>Delete account</Button>
      </form>
    </Disclosure>
  );
}

function SignedIn({ me, account }: { me: Me; account: Account }) {
  const [pairing, setPairing] = useState(false);
  const [reauth, setReauth] = useState(false);
  /** Shows the outcome and reloads the lists. A 403 means the sign-in is too old for this change. */
  const done = async (r: Reply, ok: string): Promise<boolean> => {
    if (r.status === 403) { setReauth(true); return false; }
    const good = r.status === 200 || r.status === 204;
    toast(good ? { title: ok, tone: 'ok' } : { title: r.status === 0 ? OFFLINE : "That didn't work. Try again.", tone: 'err' });
    await account.refresh();
    return good;
  };
  const act = (path: string, body: unknown, ok: string) => void account.post(path, body).then((r) => done(r, ok));
  const add = async () => {
    const r: PasskeyResult = await addPasskey(account);
    if (r === 'cancelled') return;
    if (r.status === 409) toast({ title: 'This device already has a passkey.', tone: 'warn' });
    else await done(r, 'Passkey added.');
  };
  const signOut = (ok = 'Signed out.') => act('/api/auth/signout', {}, ok);
  const phones = (b: BrowserRow) => b.phones.map((p) => (
    <li key={p.id}>
      <Row title={p.name} meta={`Phone, last used ${day(p.lastSeenAt)}`}
        action={<Button variant="outline" size="sm" aria-label={`Unpair ${p.name}`} onClick={() => act('/api/devices/phone/remove', { id: p.id }, `${p.name} unpaired.`)}>Unpair</Button>} />
    </li>
  ));
  const here = me.browsers.find((b) => b.current);
  const others = me.browsers.filter((b) => !b.current);

  return (
    <div className="acct">
      <div className="acct__who">
        <p className="lede">{me.email}</p>
        <Button variant="outline" onClick={() => signOut()}>Sign out</Button>
      </div>
      {reauth && (
        <div role="alert" className="acct__note">
          <p>For your safety, sign in again to do that.</p>
          <Button size="sm" onClick={() => signOut('Now sign in again.')}>Sign in again</Button>
        </div>
      )}
      <section aria-label="Phones on this computer">
        <h2>Your phone</h2>
        {here && here.phones.length > 0
          ? <ul className="acct__list">{phones(here)}</ul>
          : <p>Use your phone as a remote and second screen.</p>}
        <div><Button variant={here?.phones.length ? 'outline' : 'primary'} size="lg" onClick={() => setPairing(true)}>Pair a phone</Button></div>
      </section>
      {others.length > 0 && (
        <section aria-label="Other browsers">
          <h2>Other browsers</h2>
          <ul className="acct__list">
            {others.map((b) => (
              <li key={b.id}>
                <Row title={b.label} meta={`Last used ${day(b.lastSeenAt)}`}
                  action={<Button variant="outline" size="sm" aria-label={`Remove ${b.label}`} onClick={() => act('/api/devices/browser/remove', { id: b.id }, `${b.label} removed.`)}>Remove</Button>} />
                {b.phones.length > 0 && <ul className="acct__list acct__list--in">{phones(b)}</ul>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {(passkeysSupported() || me.passkeys.length > 0) && (
        <section aria-label="Passkeys">
          <h2>Passkeys</h2>
          {me.passkeys.length > 0
            ? <ul className="acct__list">{me.passkeys.map((k) => (
              <li key={k.id}>
                <Row title={`Added ${day(k.createdAt)}`} meta={k.lastUsedAt ? `Last used ${day(k.lastUsedAt)}` : 'Not used yet'}
                  action={<Button variant="outline" size="sm" aria-label={`Remove passkey added ${day(k.createdAt)}`} onClick={() => act('/api/auth/passkey/remove', { id: k.id }, 'Passkey removed.')}>Remove</Button>} />
              </li>
            ))}</ul>
            : <p>Sign in with your fingerprint, face or PIN.</p>}
          {passkeysSupported() && <div><Button variant="outline" onClick={() => void add()}>Add a passkey</Button></div>}
        </section>
      )}
      <DeleteAccount me={me} account={account} done={done} />
      <PairSheet open={pairing} onClose={() => setPairing(false)} account={account} onPaired={() => void account.refresh()} />
    </div>
  );
}

export function AccountView({ account, search }: { account: Account; search: string }) {
  const state = useAccount(account);
  if (state.status === 'loading') return <p role="status" className="hint">Loading...</p>;
  if (state.status === 'error') {
    return (
      <div className="acct__signin">
        <p role="alert" className="lede">{OFFLINE}</p>
        <div><Button variant="primary" onClick={() => void account.refresh()}>Try again</Button></div>
      </div>
    );
  }
  if (state.status === 'off') return <p className="lede">Accounts aren't available yet. Training doesn't need one.</p>;
  return state.status === 'signedIn' ? <SignedIn me={state.me} account={account} /> : <SignIn account={account} search={search} />;
}
