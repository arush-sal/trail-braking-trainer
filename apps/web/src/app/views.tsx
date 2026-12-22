import { useState, type MouseEvent, type ReactNode } from 'react';
import { href, navigate, type Path } from './route';
import { Badge, Button, Chev } from '../ui/components';
import { Dial, Pedal, show } from '../features/train/InputsPanel';
import { LED_ZONES, ledStates, type Values } from '../features/train/live';
import type { Snapshot } from '../wasm/sessionBridge';
import { PRIVACY, SUPPORT_LINE, TESTED } from '../content/testedWith';

/** A real link (works in a new tab / without JS) that navigates client-side on a plain click. */
export function Link({ to, search = '', hash, children, current, className, label, onNavigate }: {
  to: Path; search?: string; /** Element id to scroll to after navigating (e.g. "privacy"). */ hash?: string;
  children: ReactNode; current?: boolean; className?: string; label?: string; onNavigate?: () => void;
}) {
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    onNavigate?.();
    navigate(to, search, hash ? `#${hash}` : '');
    if (hash) requestAnimationFrame(() => document.getElementById(hash)?.scrollIntoView());
  };
  return (
    <a href={href(to) + search + (hash ? `#${hash}` : '')} onClick={onClick} aria-current={current ? 'page' : undefined} className={className} aria-label={label}>
      {children}
    </a>
  );
}

/** What has been tested, straight from content/testedWith.ts (every entry is a validation-log row). */
export function TestedList() {
  return (
    <div className="tested">
      <p>{SUPPORT_LINE}</p>
      <ul className="tested__list">
        {TESTED.map((t) => <li key={t.setup}><strong>{t.setup}</strong>: {t.platform}{t.note ? ` (${t.note})` : ''}</li>)}
      </ul>
    </div>
  );
}

/** Static drawing of the idea (dashed target, solid input; brake comes off as steering builds). No values, nothing animates. */
export function Illustration({ className }: { className?: string }) {
  return (
    <svg className={className ?? 'illus'} viewBox="0 0 320 150" aria-hidden="true">
      <rect className="c-plot" x="0" y="0" width="320" height="150" rx="8" />
      <line className="c-phase" x1="96" y1="8" x2="96" y2="142" />
      <line className="c-phase" x1="224" y1="8" x2="224" y2="142" />
      <path className="illus__band" d="M12 30 H96 C150 30 170 118 224 118 H308 V128 H224 C168 128 146 40 96 40 H12Z" />
      <path className="c-target c-b" d="M12 35 H96 C150 35 170 123 224 123 H308" />
      <path className="c-actual c-b" d="M12 38 H90 C148 33 176 118 228 122 H308" />
      <path className="c-target c-s" d="M12 123 H96 C150 123 170 50 224 50 H308" />
      <path className="c-actual c-s" d="M12 121 H100 C156 124 172 56 226 52 H308" />
    </svg>
  );
}

function LiveDash(live: { values: Values; snap: Snapshot }) {
  // Pause freezes the whole frame (input and target together), so deviation, LEDs and notches stay consistent.
  const [frozen, setFrozen] = useState<{ values: Values; snap: Snapshot } | null>(null);
  const { values: v, snap } = frozen ?? live;
  const a = snap.primary;
  const tgt = snap.state === 'ACTIVE' && a ? snap.target?.values?.[a] : undefined;
  const pp = a && tgt !== undefined && v[a] !== null ? Math.round((v[a]! - tgt) * 100) : null;
  const leds = ledStates(pp, false);
  return (
    <figure className="mini" aria-labelledby="mini-cap">
      <div className="mini__bar">
        <span className="badge badge--ok"><span className="lamp" aria-hidden="true" />Live input</span>
        {pp !== null && <span className="leds leds--mini" aria-hidden="true">{LED_ZONES.map((z, i) => <span key={i} className="led" data-z={z} data-l={leds[i] || undefined} />)}</span>}
        <Button variant="ghost" size="sm" className="mini__pause" aria-pressed={frozen !== null} onClick={() => setFrozen(frozen ? null : { values: live.values, snap: live.snap })}>
          {frozen ? 'Resume live view' : 'Pause live view'}
        </Button>
      </div>
      <p className="mini__say">{snap.state === 'ACTIVE' ? `Round ${snap.round} of ${snap.rounds}` : 'Open Train to follow a target'}</p>
      <div className="mini__gauges">
        <div className="mini-g"><span className="ch ch--b" aria-hidden="true">B</span><span className="sr-only">Brake</span><Pedal a="brake" v={v.brake} target={a === 'brake' ? tgt : undefined} /><span className="mini-g__v num">{show('brake', v.brake)}</span></div>
        <div className="mini-g"><span className="ch ch--s" aria-hidden="true">S</span><span className="sr-only">Steering</span><Dial v={v.steering} target={a === 'steering' ? tgt : undefined} /><span className="mini-g__v num">{show('steering', v.steering)}</span><Badge tone="sim" className="mini-g__prov">provisional</Badge></div>
        {pp !== null && <p className="mini__dev"><span className="num">{pp > 0 ? '+' : ''}{pp} pp</span> from target</p>}
      </div>
      <figcaption id="mini-cap" className="mini__cap">Your live input.</figcaption>
    </figure>
  );
}

const QUICK: [Path, string, string][] = [['/device', 'Device', 'pick an input and calibrate it.'], ['/train', 'Train', 'choose a drill and press Start.'], ['/history', 'History', 'review each round.']];

export function MainContent({ values, snap }: { values: Values; snap: Snapshot }) {
  const live = values.brake !== null || values.steering !== null || values.throttle !== null;
  return (
    <>
      <div className="main-hero">
        <div className="main-hero__copy">
          <p className="lede">Follow a target tone with your pedals and wheel, then see how closely you matched it.</p>
          <div className="main-hero__cta"><Link to="/train" className="btn btn--lg btn--primary">Open Train</Link></div>
        </div>
        {live ? <LiveDash values={values} snap={snap} /> : (
          <figure className="mini mini--illus" aria-labelledby="mini-cap">
            <span className="badge badge--sim">Illustration</span>
            <Illustration />
            <figcaption id="mini-cap" className="mini__cap">Illustration: brake comes off as steering builds. Connect an input to see it live.</figcaption>
          </figure>
        )}
      </div>

      <section className="block" aria-labelledby="h-quick">
        <h2 id="h-quick" className="block__title">Quick start</h2>
        <ol className="quick" aria-labelledby="h-quick">
          {QUICK.map(([to, name, text], i) => (
            <li key={to}><span className="quick__n num" aria-hidden="true">{i + 1}</span><p><Link to={to}>{name}</Link>: {text}</p></li>
          ))}
        </ol>
      </section>

      <section className="block" aria-labelledby="h-need">
        <h2 id="h-need" className="block__title">What you need</h2>
        <p>A wheel, pedals or a controller, and a browser. A desktop works best; Chrome recommended.</p>
        <TestedList />
        <p><Link to="/feedback" search="?kind=hardware">Report your setup</Link></p>
        <p className="hint">{PRIVACY}</p>
      </section>

      <section className="block" aria-labelledby="h-what">
        <h2 id="h-what" className="block__title">What you train</h2>
        <ul className="cards3" aria-labelledby="h-what">
          <li className="card">
            <svg className="card__art" viewBox="0 0 120 48" aria-hidden="true"><path className="art-band" d="M4 10 H40 C62 10 70 40 116 40 V46 H4Z" /><path className="art-target" d="M4 14 H40 C62 14 72 42 116 42" /><path className="art-actual" d="M4 12 H38 C60 12 70 39 116 41" /></svg>
            <h3 className="card__title">Release shape</h3>
            <p>Ease off the brake along a curve, not in a step.</p>
          </li>
          <li className="card">
            <svg className="card__art" viewBox="0 0 120 48" aria-hidden="true"><path className="art-target" d="M4 12 H34 L58 40 H116" /><path className="art-steer" d="M4 40 H34 L64 16 H116" /><line className="art-phase" x1="34" y1="4" x2="34" y2="46" /><line className="art-phase" x1="64" y1="4" x2="64" y2="46" /></svg>
            <h3 className="card__title">Guided drills</h3>
            <p>Holds, sweeps and staged releases, from starting presets you can adjust.</p>
          </li>
          <li className="card">
            <svg className="card__art" viewBox="0 0 120 48" aria-hidden="true"><g className="art-wave"><path d="M8 24v0M14 18v12M20 12v24M26 8v32M32 12v24M38 16v16M44 20v8M50 22v4M56 23v2" /></g><g className="art-wave art-wave--future"><path d="M64 23v2M70 22v4M76 20v8M82 18v12M88 16v16M94 18v12M100 20v8M106 22v4M112 23v2" /></g></svg>
            <h3 className="card__title">Feedback by ear</h3>
            <p>Live tones while you drive, numbers after each round.</p>
          </li>
        </ul>
      </section>
    </>
  );
}

export function HistoryEmpty() {
  return (
    <div className="hempty">
      <p className="lede">No results in this tab yet. Run a session on <Link to="/train">Train</Link>.</p>
    </div>
  );
}

function More({ summary, children }: { summary: string; children: ReactNode }) {
  return (
    <details className="disclose">
      <summary>{summary}<Chev /></summary>
      <div className="disclose__body">{children}</div>
    </details>
  );
}

function Sec({ n, id, title, lead, children }: { n: number; id: string; title: string; lead: ReactNode; children?: ReactNode }) {
  return (
    <section className="gsec" aria-labelledby={id}>
      <h2 id={id}><span className="gsec__n num" aria-hidden="true">{n}</span>{title}</h2>
      <p>{lead}</p>
      {children}
    </section>
  );
}

export function GuideContent() {
  return (
    <article className="guide">
      <p className="lede">Trail braking in five short parts.</p>
      <aside className="callout callout--warn" role="note">
        <p className="callout__title">General guidance only, not coaching advice.</p>
        <p>Cars, tyres and tracks differ; the preset numbers here are starting points to adjust, not targets.</p>
      </aside>

      <Sec n={1} id="g-what" title="What trail braking is" lead="Keep some brake on past turn-in, and ease it off as steering builds.">
        <figure className="gfig">
          <Illustration className="illus illus--guide" />
          <figcaption className="hint"><span className="ch ch--b" aria-hidden="true">B</span> Brake comes off as <span className="ch ch--s" aria-hidden="true">S</span> steering builds (illustration).</figcaption>
        </figure>
        <More summary="Why it works">
          <p>Trail braking means keeping some brake pressure on past the turn-in point and easing it off progressively as steering is added, rather than finishing all braking in a straight line. The remaining load on the front tyres helps them grip while the car begins to turn; as steering increases, brake comes off so the tyres are not asked for more than they can give.</p>
        </More>
      </Sec>

      <Sec n={2} id="g-prog" title="A simple progression" lead="Build it in four steps, one at a time.">
        <More summary="The four steps">
          <ol className="steps">
            <li><span className="steps__k num" aria-hidden="true">1</span><span><strong>Consistent initial pressure:</strong> reach the same brake level every time (hold drills).</span></li>
            <li><span className="steps__k num" aria-hidden="true">2</span><span><strong>Smooth release:</strong> from that level, ease off to zero at an even rate (sweep and progressive drills).</span></li>
            <li><span className="steps__k num" aria-hidden="true">3</span><span><strong>Add steering:</strong> start turning while pressure is still coming off, releasing more as steering builds.</span></li>
            <li><span className="steps__k num" aria-hidden="true">4</span><span><strong>Hand over to throttle:</strong> finish the release before picking up throttle, without overlap (multi-stage drills).</span></li>
          </ol>
        </More>
      </Sec>

      <Sec n={3} id="g-feel" title="What it should feel like" lead="The pedal comes up gradually, and the car turns in willingly.">
        <More summary="More on feel">
          <p>The pedal comes up gradually, not in a step. The car turns in willingly without the rear stepping out, and the brake is fully off by the time you want to accelerate. If the release feels rushed, it probably is.</p>
        </More>
      </Sec>

      <Sec n={4} id="g-mist" title="Common mistakes" lead="Most problems come from releasing too fast, too early or too late.">
        <More summary="Common mistakes and fixes">
          <dl className="mistakes">
            <div className="mistake"><dt>Snapping off the brake</dt><dd>The front loses grip suddenly. Practise sweep drills and keep your tone moving with the target, without jumps.</dd></div>
            <div className="mistake"><dt>Releasing too early</dt><dd>Little front load is left at turn-in, so the car pushes wide. Carry a light pressure into the turn with hold drills.</dd></div>
            <div className="mistake"><dt>Holding too much brake too deep</dt><dd>The car either pushes or rotates too much. Start the release sooner; progressive drills help.</dd></div>
            <div className="mistake"><dt>Brake and throttle overlapping</dt><dd>The trainer flags overlap with an alert. Finish the release, then open the throttle.</dd></div>
            <div className="mistake"><dt>Inconsistent from attempt to attempt</dt><dd>Compare rounds and the consistency metrics on <Link to="/history">History</Link>, and repeat one drill until they settle.</dd></div>
          </dl>
        </More>
      </Sec>

      <Sec n={5} id="g-use" title="Practising with this trainer" lead={<>Calibrate on <Link to="/device">Device</Link>, practise on <Link to="/train">Train</Link>, review on <Link to="/history">History</Link>.</>}>
        <More summary="How to practise here">
          <ul className="gsteps">
            <li>On Device, choose a source and check the live readout responds across the full pedal travel.</li>
            <li>On Train, choose Guided, pick a preset, enable session audio and start. Dual tone plays target and input together; Deviation pulses faster the further you are from the target.</li>
            <li>Keyboard and voice shortcuts (listed under Keys on Device) work from any page, so you can run a session without looking at the screen. While a link or button has focus, Enter and Space activate it instead.</li>
            <li>An Android phone can be your remote and second screen (beta). Pair it on <Link to="/account">Account</Link>.</li>
            <li>Review each session on History; finished sessions are saved in this browser only.</li>
          </ul>
        </More>
      </Sec>

      <section id="tested" className="gsec" aria-labelledby="tested-h">
        <h2 id="tested-h">Tested with</h2>
        <TestedList />
        <p>Anything else should work but is not tested yet. <Link to="/feedback" search="?kind=hardware">Tell me how your setup works</Link>.</p>
      </section>

      <section id="privacy" className="gsec" aria-labelledby="privacy-h">
        <h2 id="privacy-h">Privacy</h2>
        <p>{PRIVACY}</p>
        <p><Link to="/privacy">Accounts and everything else</Link></p>
      </section>
    </article>
  );
}
