// /pair (opened by a camera app instead of ours) and /privacy (R-043).
import { Link } from '../../app/views';
import './account.css';

const RELEASES = 'https://github.com/arush-sal/trail-braking-trainer/releases';
export const PRIVACY_EMAIL = 'tbt-admin@aru.sh';

export function PairNotice() {
  return (
    <div className="acct__signin">
      <p className="lede">Scan the code with the Trail Braking Trainer app, not your camera.</p>
      <div><a className="btn btn--primary btn--lg" href={RELEASES} rel="noopener noreferrer">Get the Android app</a></div>
    </div>
  );
}

/** `accounts` is false while accounts are switched off, so the page only describes what exists. */
export function PrivacyContent({ accounts }: { accounts: boolean }) {
  return (
    <div className="acct privacy">
      <section>
        <h2>Training</h2>
        <p>Your inputs and results are never uploaded. Up to 200 finished sessions are kept in this browser, under History, until you delete them or newer ones replace them. You can turn History off. Your device setup is saved in this browser only.</p>
      </section>
      {accounts && (
        <section>
          <h2>If you make an account</h2>
          <p>We keep:</p>
          <ul>
            <li>your email address</li>
            <li>the names of your paired phones and browsers, and when they were last used</li>
          </ul>
          <p>We never store your training inputs or results. To limit sign-in emails, we also keep a scrambled copy of your address for up to two days.</p>
          <p>Cookies keep you signed in, and a note in this browser remembers that you have an account. Neither tracks you.</p>
          <p>Mailgun sends the sign-in emails. Cloudflare runs the site and its database.</p>
          <p>We delete an account after a year without use. Delete it yourself any time on <Link to="/account">Account</Link>.</p>
        </section>
      )}
      <section>
        <h2>Feedback</h2>
        <p>What you send goes to the developer's inbox through Mailgun. The site keeps no copy.</p>
      </section>
      <section>
        <h2>Visits</h2>
        <p>Cloudflare Web Analytics counts page loads, without cookies.</p>
      </section>
      <section>
        <h2>Voice</h2>
        <p>Voice commands, and network voices if you turn them on, may send audio or spoken text to your browser's maker.</p>
      </section>
      <section>
        <h2>Questions</h2>
        <p><a href={`mailto:${PRIVACY_EMAIL}`}>{PRIVACY_EMAIL}</a></p>
      </section>
    </div>
  );
}
