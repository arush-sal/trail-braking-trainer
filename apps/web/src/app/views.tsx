import type { MouseEvent, ReactNode } from 'react';
import { href, navigate, type Path } from './route';

/** A real link (works in a new tab / without JS) that navigates client-side on a plain click. */
export function Link({ to, children, current, className, label, onNavigate }: {
  to: Path; children: ReactNode; current?: boolean; className?: string; label?: string; onNavigate?: () => void;
}) {
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    onNavigate?.();
    navigate(to);
  };
  return (
    <a href={href(to)} onClick={onClick} aria-current={current ? 'page' : undefined} className={className} aria-label={label}>
      {children}
    </a>
  );
}

export function MainContent() {
  return (
    <>
      <p>
        An audio-first practice tool for brake release. Connect pedals, a gamepad or the GT7 collector, pick a drill, and
        follow a target trace by ear so your eyes can stay where they belong. Afterwards, see how closely you matched it.
      </p>
      <section className="card" aria-labelledby="train-what-h">
        <h2 id="train-what-h">What you train</h2>
        <ul>
          <li>
            <strong>Release shape.</strong> Let the brake off along a target curve instead of stepping off the pedal; the
            trainer measures how closely your input follows it.
          </li>
          <li>
            <strong>Guided drills.</strong> Holds, sweeps, progressive releases and multi-stage brake-to-throttle drills,
            timed or self-paced. Preset values are proposed starting points.
          </li>
          <li>
            <strong>Feedback by ear.</strong> Live tones for target and input, short spoken summaries after each round, and
            graphs and metrics to review afterwards.
          </li>
        </ul>
      </section>
      <section className="card" aria-labelledby="quick-h">
        <h2 id="quick-h">Quick start</h2>
        <ol aria-labelledby="quick-h">
          <li>
            <Link to="/device">Device</Link>: choose an input (gamepad / wheel, or the GT7 collector), then map and calibrate
            it.
          </li>
          <li>
            <Link to="/train">Train</Link>: pick a preset or freeform drill, enable session audio, and press Start (or use
            the keyboard shortcut).
          </li>
          <li>
            <Link to="/history">History</Link>: review graphs, metrics and suggestions for the session.
          </li>
        </ol>
      </section>
    </>
  );
}

export function GuideContent() {
  return (
    <>
      <p className="callout" role="note">
        General guidance only, not coaching advice. Cars, tyres and tracks differ; the preset numbers in this trainer are
        proposed examples, not targets.
      </p>
      <section className="card" aria-labelledby="g-what-h">
        <h2 id="g-what-h">What trail braking is</h2>
        <p>
          Trail braking means keeping some brake pressure on past the turn-in point and easing it off progressively as
          steering is added, rather than finishing all braking in a straight line. The remaining load on the front tyres
          helps them grip while the car begins to turn; as steering increases, brake comes off so the tyres are not asked
          for more than they can give.
        </p>
      </section>
      <section className="card" aria-labelledby="g-prog-h">
        <h2 id="g-prog-h">A simple progression</h2>
        <ol>
          <li>Consistent initial pressure: reach the same brake level every time (hold drills).</li>
          <li>Smooth release: from that level, ease off to zero at an even rate (sweep and progressive drills).</li>
          <li>Add steering: start turning while pressure is still coming off, releasing more as steering builds.</li>
          <li>Hand over to throttle: finish the release before picking up throttle, without overlap (multi-stage drills).</li>
        </ol>
      </section>
      <section className="card" aria-labelledby="g-feel-h">
        <h2 id="g-feel-h">What it should feel like</h2>
        <p>
          The pedal comes up gradually, not in a step. The car turns in willingly without the rear stepping out, and the
          brake is fully off by the time you want to accelerate. If the release feels rushed, it probably is.
        </p>
      </section>
      <section className="card" aria-labelledby="g-mist-h">
        <h2 id="g-mist-h">Common mistakes and fixes</h2>
        <dl>
          <dt>Snapping off the brake</dt>
          <dd>The front loses grip suddenly. Practise sweep drills and keep your tone moving with the target, without jumps.</dd>
          <dt>Releasing too early</dt>
          <dd>Little front load is left at turn-in, so the car pushes wide. Carry a light pressure into the turn with hold drills.</dd>
          <dt>Holding too much brake too deep</dt>
          <dd>The car either pushes or rotates too much. Start the release sooner; progressive drills help.</dd>
          <dt>Brake and throttle overlapping</dt>
          <dd>The trainer flags overlap with an alert. Finish the release, then open the throttle.</dd>
          <dt>Inconsistent from attempt to attempt</dt>
          <dd>Compare rounds and the consistency metrics on the History page, and repeat one drill until they settle.</dd>
        </dl>
      </section>
      <section className="card" aria-labelledby="g-use-h">
        <h2 id="g-use-h">Practising with this trainer</h2>
        <ul>
          <li>On <Link to="/device">Device</Link>, choose a source and check the live readout responds across the full pedal travel.</li>
          <li>On <Link to="/train">Train</Link>, choose Guided, pick a preset, enable session audio and start. Dual tone plays target and input together; Deviation pulses faster the further you are from the target.</li>
          <li>Keyboard and voice shortcuts (listed under Controls on Device) work from any page, so you can run a session without looking at the screen. While a link or button has focus, Enter and Space activate it instead.</li>
          <li>Review each session on <Link to="/history">History</Link>; results are kept in this tab only.</li>
        </ul>
      </section>
    </>
  );
}
