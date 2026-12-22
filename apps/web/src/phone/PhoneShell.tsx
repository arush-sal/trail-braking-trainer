// The site on a phone (R-039): Main plus an allowlist of light pages, static, no input or audio
// services, no core. Phone reports carry no device details: the phone says nothing about the rig.
import type { ReactNode } from 'react';
import { FeedbackView } from '../features/feedback/FeedbackView';
import { kindFrom } from '../features/feedback/client';
import { Illustration, TestedList } from '../app/views';
import { PRIVACY } from '../content/testedWith';
import './phone.css';

/**
 * Pages a phone may open besides Main (owner decision; everything else renders Main). An entry must
 * not load the core or start gamepad/audio services, and must import nothing from app/App or wasm/.
 * tests/e2e/phone.spec.ts asserts no core request for every path listed here.
 */
export const PHONE_PAGES: Record<string, { title: string; render: () => ReactNode }> = {
  '/feedback': { title: 'Feedback', render: () => <FeedbackView details={null} initialKind={kindFrom(location.search)} /> },
};

function Main() {
  return (
    <>
      <h1 id="ph-h">Brake release, <span className="hl">trained by ear.</span></h1>
      <p className="lede">Smooth brake release, steering and throttle, trained by ear. Follow a target tone, then see how closely you matched it.</p>
      <figure className="mini mini--illus" aria-label="Illustration: brake comes off as steering builds"><Illustration /></figure>
      <p className="phone__desk">Training needs a desktop browser with a wheel, pedals or controller.</p>
      <TestedList />
      <p className="hint">{PRIVACY}</p>
    </>
  );
}

export function PhoneShell() {
  const page = PHONE_PAGES[location.pathname.replace(/(.)\/$/, '$1')];
  const full = new URLSearchParams(location.search);
  full.set('full', '1');
  return (
    <>
      <header className="hdr"><div className="hdr__in"><a className="brand" href="/"><span className="brand__name">Trail Braking Trainer</span></a></div></header>
      <main id="content" className="phone">
        <section className="view" aria-labelledby="ph-h">
          {page ? <><h1 id="ph-h">{page.title}</h1>{page.render()}</> : <Main />}
        </section>
      </main>
      <footer className="foot">
        <nav className="foot__links" aria-label="Site">
          <a href="/feedback">Feedback</a>
          <a href={`${location.pathname}?${full.toString()}`}>Show the full site</a>
        </nav>
      </footer>
    </>
  );
}
