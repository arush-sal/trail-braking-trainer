// The site on a phone (R-039): Main and Feedback only, static, no input or audio services, no core.
// Phone reports carry no device details: the phone's own browser says nothing about the rig.
import { FeedbackView } from '../features/feedback/FeedbackView';
import { Illustration, TestedList } from '../app/views';
import { PRIVACY } from '../content/testedWith';
import './phone.css';

export function PhoneShell() {
  const onFeedback = location.pathname.replace(/\/$/, '') === '/feedback';
  return (
    <>
      <header className="hdr"><div className="hdr__in"><a className="brand" href="/"><span className="brand__name">Trail Braking Trainer</span></a></div></header>
      <main id="content" className="phone">
        {onFeedback ? (
          <section className="view" aria-labelledby="ph-fb">
            <h1 id="ph-fb">Feedback</h1>
            <FeedbackView details={null} />
          </section>
        ) : (
          <section className="view" aria-labelledby="ph-main">
            <h1 id="ph-main">Brake release, <span className="hl">trained by ear.</span></h1>
            <p className="lede">Smooth brake release, steering and throttle, trained by ear. Follow a target tone, then see how closely you matched it.</p>
            <figure className="mini mini--illus" aria-label="Illustration: brake comes off as steering builds"><Illustration /></figure>
            <p className="phone__desk">Training needs a desktop browser with a wheel, pedals or controller.</p>
            <TestedList />
            <p className="hint">{PRIVACY}</p>
          </section>
        )}
      </main>
      <footer className="foot">
        <nav className="foot__links" aria-label="Site">
          <a href="/feedback">Feedback</a>
          <a href={`${location.pathname}?full=1`}>Show the full site</a>
        </nav>
      </footer>
    </>
  );
}
