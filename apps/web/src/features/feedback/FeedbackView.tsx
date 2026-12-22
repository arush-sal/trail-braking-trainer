// Feedback / report-a-bug page (R-038). Posts to the site's Worker, which mails the developer. On any
// failure the visitor's text stays and "Copy report" appears, so nothing typed is ever lost.
import { useId, useState } from 'react';
import { Button, SegmentedControl } from '../../ui/components';
import { submitFeedback, type FeedbackPayload, type Kind, type SubmitResult } from './client';
import { formatDetails, type FeedbackDetails } from './details';
import './feedback.css';

const MAX = 4000;
const KINDS: { value: Kind; label: string }[] = [
  { value: 'bug', label: 'Bug' },
  { value: 'hardware', label: 'Hardware report' },
  { value: 'idea', label: 'Idea' },
];
const codePoints = (s: string) => [...s].length;

export function FeedbackView({ details, initialKind, submit = submitFeedback }: {
  details: FeedbackDetails | null;
  /** From a `?kind=` link. Undefined leaves the visitor's choice alone. */
  initialKind?: Kind;
  submit?: (p: FeedbackPayload) => Promise<SubmitResult>;
}) {
  const id = useId();
  const [kind, setKind] = useState<Kind>(initialKind ?? 'bug');
  // The view stays mounted; a later link such as "Report this device" changes only the kind, never
  // the typed text (state adjusted during render, React's pattern for a prop change).
  const [lastInitial, setLastInitial] = useState(initialKind);
  if (initialKind !== lastInitial) {
    setLastInitial(initialKind);
    if (initialKind) setKind(initialKind);
  }
  const [message, setMessage] = useState('');
  const [email, setEmail] = useState('');
  const [include, setInclude] = useState(true);
  const [website, setWebsite] = useState(''); // honeypot: inert, so people never reach or fill it
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<SubmitResult | null>(null);
  const [copy, setCopy] = useState('');
  const count = codePoints(message);
  const ready = message.trim() !== '' && count <= MAX;
  const detailsText = details ? formatDetails(details) : '';
  const edit = (set: (v: string) => void) => (v: string) => { set(v); if (result?.ok) setResult(null); };

  const payload = (): FeedbackPayload => ({
    kind,
    message,
    ...(email.trim() ? { email: email.trim() } : {}),
    ...(details && include ? { details } : {}),
    website,
  });
  const reportText = () => [
    `Type: ${KINDS.find((k) => k.value === kind)!.label}`,
    message,
    `Reply email: ${email.trim() || 'none'}`,
    ...(details && include ? ['', detailsText] : []),
  ].join('\n');

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (sending || !ready) return;
    const sent = payload();
    setSending(true);
    setResult(null);
    setCopy('');
    const r = await submit(sent);
    setSending(false);
    setResult(r);
    if (r.ok) { // clear only what was sent: text typed while sending stays
      setMessage((m) => (m === sent.message ? '' : m));
      setEmail((v) => (v.trim() === (sent.email ?? '') ? '' : v));
    }
  };
  const onCopy = async () => {
    try {
      if (!navigator.clipboard) throw new Error('no clipboard');
      await navigator.clipboard.writeText(reportText());
      setCopy('Copied.');
    } catch {
      setCopy('Could not copy. Select your text above and copy it.');
    }
  };

  return (
    <form className="feedback" onSubmit={onSubmit} noValidate>
      <p className="lede">Found a bug, tried a new wheel, or have an idea? Tell me.</p>
      <SegmentedControl legend="Type" name={`${id}-kind`} value={kind} options={KINDS} onChange={setKind} />
      <div className="field">
        <label className="label" htmlFor={`${id}-msg`}>Message</label>
        <textarea id={`${id}-msg`} className="input feedback__msg" rows={7} value={message}
          onChange={(e) => edit(setMessage)(e.target.value)} aria-describedby={`${id}-count`} />
        <span id={`${id}-count`} className={`hint tnum${count > MAX ? ' feedback__over' : ''}`}>{count} / {MAX}</span>
      </div>
      <div className="field">
        <label className="label" htmlFor={`${id}-email`}>Reply email (optional)</label>
        <input id={`${id}-email`} className="input" type="email" autoComplete="email" value={email} onChange={(e) => edit(setEmail)(e.target.value)} />
      </div>
      {details && (
        <div className="field">
          <label className="feedback__check">
            <input type="checkbox" checked={include} onChange={(e) => setInclude(e.target.checked)} /> Include these details
          </label>
          <pre className={`feedback__details${include ? '' : ' is-off'}`}>{detailsText}</pre>
        </div>
      )}
      <div className="feedback__hp" aria-hidden="true" inert>
        <label>Website <input name="website" tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} /></label>
      </div>
      <p className="hint">Sent to the developer's inbox by email (Mailgun). Nothing is stored on this site. Your email is used only to reply.</p>
      <div className="feedback__actions">
        <Button type="submit" variant="primary" aria-disabled={sending || !ready}>{sending ? 'Sending...' : 'Send'}</Button>
        {result && !result.ok && <Button variant="outline" onClick={() => void onCopy()}>Copy report</Button>}
        {copy && <span className="hint">{copy}</span>}
      </div>
      <p role="status" className="feedback__ok">{result?.ok ? 'Thanks. Your report was sent.' : ''}</p>
      <p role="alert" className="feedback__err">{result && !result.ok ? result.message : ''}</p>
    </form>
  );
}
