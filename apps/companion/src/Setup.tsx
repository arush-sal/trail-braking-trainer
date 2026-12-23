// Setup from the phone (R-047): the drill, the controls and the sound, between sessions. The PC owns all of it; a
// change shows once the PC has it, so nothing here can say something else than what will be trained.
import { useEffect, useRef, useState } from 'react';
import { TOGGLEABLE, TOGGLE_LABEL } from '@web/audio/speech/announcer';
import { MAX_GAIN } from '@web/audio/synth/mapping';
import type { Op, SetupMsg } from '@web/companion/protocol';
import { DrillEditor, parseCoreError } from '@web/features/drills/DrillEditor';
import { SHORT, buildDrill, fromDrill, type FormState } from '@web/features/drills/form';
import { PRESETS } from '@web/features/drills/presets';
import type { Axis } from '@web/input/types';
import { Button, NumberStepper, SegmentedControl, Sheet, Slider, Switch } from '@web/ui/components';
import { LiveBars } from './SecondScreen';
import type { Session } from './session';

type Tab = 'drill' | 'controls' | 'sound';
const TABS: { value: Tab; label: string }[] = [{ value: 'drill', label: 'Drill' }, { value: 'controls', label: 'Controls' }, { value: 'sound', label: 'Sound' }];
/** Asks the PC and shows why it refused; true when it did it. */
type Ask = (o: Op) => Promise<boolean>;
type Props = { setup: SetupMsg; label: string; session: Pick<Session, 'op' | 'idle' | 'live'>; open: boolean; onClose: () => void };

export function Setup({ setup, label, session, open, onClose }: Props) {
  const [tab, setTab] = useState<Tab>('drill');
  const [why, setWhy] = useState('');
  const [form, setForm] = useState<FormState | null>(null); // the drill being changed
  const latest = useRef(0);
  const root = useRef<HTMLDivElement>(null);
  const adjusting = form !== null;
  // Each part opens at its top, the drill list (longer than the screen) at the chosen one. Here and not in the list: this runs after the sheet is shown.
  useEffect(() => {
    const body = root.current?.querySelector('.sheet__body');
    if (!body) return;
    body.scrollTop = 0;
    if (!adjusting) void body.querySelector('.drill.is-on')?.scrollIntoView?.({ block: 'center' });
  }, [open, tab, adjusting]);
  /** Clears the notice; answers to anything asked before stay unsaid (a cancelled detection "fails" too). */
  const hush = () => { setWhy(''); return ++latest.current; };
  const ask: Ask = async (o) => {
    const n = hush();
    const r = await session.op(o);
    if (n === latest.current) setWhy(r ?? '');
    return r === null;
  };
  const go = (t: Tab) => { hush(); setTab(t); };
  const close = () => { hush(); setForm(null); onClose(); };
  return (
    <div className="tall" ref={root}>
      <Sheet title={form ? 'Adjust drill' : 'Setup'} open={open} onClose={close} side="bottom">
        {form ? (
          <Adjust form={form} onChange={setForm} error={why} onBack={() => { hush(); setForm(null); }}
            onUse={async () => { if (await ask({ kind: 'setDrill', drill: buildDrill(form), ...(form.timing === 'selfPaced' && { completion: form.completion }) })) setForm(null); }} />
        ) : (
          <>
            <div className="tabs"><SegmentedControl legend="Setup" name="setup-tab" value={tab} options={TABS} onChange={go} /></div>
            <p className="notice" role="status">{why}</p>
            {tab === 'drill' && <Drills drills={setup.drills} label={label} ask={ask} onAdjust={setForm} />}
            {tab === 'controls' && <Controls setup={setup} session={session} ask={ask} />}
            {tab === 'sound' && <Sound sound={setup.sound} ask={ask} />}
          </>
        )}
      </Sheet>
    </div>
  );
}

// ---- drill ----

function Drills({ drills: { presets, selected, current, completion = 'either' }, label, ask, onAdjust }: { drills: SetupMsg['drills']; label: string; ask: Ask; onAdjust: (f: FormState) => void }) {
  const adjust = current && <Button onClick={() => onAdjust({ ...fromDrill(current), completion })}>Adjust</Button>; // as it is on the PC, not the preset's own values
  const name = current?.name || label; // the label is the last session's once one has ended
  return (
    <ul className="drills">
      {selected === null && name && (
        <li className="drill is-on"><span className="drill__name"><strong>{name}</strong><small>On your PC now</small></span>{adjust}</li>
      )}
      {presets.map(({ id, name }) => {
        const def = PRESETS.find((p) => p.id === id)?.def; // a newer site may have drills this app does not know
        return (
          <li key={id} className={selected === id ? 'drill is-on' : 'drill'}>
            <label className="drill__name">
              <input type="radio" name="drill" className="sr-only" aria-label={name} checked={selected === id} onChange={() => void ask({ kind: 'selectDrill', preset: id })} />
              <strong>{name}</strong>
              {def && <small>{SHORT(def.controls)}{def.timing === 'selfPaced' && ', self-paced'}</small>}
            </label>
            {selected === id && adjust}
          </li>
        );
      })}
    </ul>
  );
}

function Adjust({ form, onChange, error, onBack, onUse }: { form: FormState; onChange: (f: FormState) => void; error: string; onBack: () => void; onUse: () => void }) {
  const set = (p: Partial<FormState>) => onChange({ ...form, ...p });
  return (
    <>
      <div className="adjust">
        <NumberStepper label="Rounds" value={form.rounds} min={1} max={100} onChange={(rounds) => set({ rounds })} />
        <NumberStepper label="Rest (s)" value={form.restS} min={0} max={600} onChange={(restS) => set({ restS })} />
        <NumberStepper label="Countdown (s)" value={form.countdownS} min={0} max={60} onChange={(countdownS) => set({ countdownS })} />
      </div>
      <DrillEditor form={form} onChange={onChange} error={parseCoreError(error || undefined)} />
      <div className="foot">
        <Button keycap="default" className="big" onClick={onBack}>Back</Button>
        <Button keycap="signal" className="big" onClick={onUse}>Use this drill</Button>
      </div>
    </>
  );
}

// ---- controls ----

const AXES = [['brake', 'Brake'], ['steering', 'Steering'], ['throttle', 'Throttle']] as const satisfies readonly (readonly [Axis, string])[];
const STATUS = { none: 'Not set', mapped: 'Not calibrated', calibrated: 'Calibrated' } as const;
type Step = { axis: Axis; what: 'detect' | 'range' };
const cancelled = ({ axis, what }: Step): Op => (what === 'detect' ? { kind: 'detect', axis, cancel: true } : { kind: 'captureRange', axis, step: 'cancel' });

function Controls({ setup: { channels, tuning }, session, ask }: { setup: SetupMsg; session: Props['session']; ask: Ask }) {
  const [step, setStep] = useState<Step | null>(null);
  const running = useRef<Step | null>(null); // what the PC is waiting for
  const now = (s: Step | null) => { running.current = s; setStep(s); };
  useEffect(() => {
    session.idle(true);
    return () => {
      session.idle(false);
      if (running.current) void session.op(cancelled(running.current)); // else the next press on the PC would still count
    };
  }, [session]);

  async function detect(axis: Axis) {
    const mine: Step = { axis, what: 'detect' };
    now(mine);
    await ask({ kind: 'detect', axis });
    if (running.current === mine) now(null);
  }
  async function range(axis: Axis) {
    const mine: Step = { axis, what: 'range' };
    now(mine); // before the PC answers: leaving now has to cancel it as well
    if (!(await ask({ kind: 'captureRange', axis, step: 'start' })) && running.current === mine) now(null);
  }
  function done(axis: Axis) {
    now(null);
    void ask({ kind: 'captureRange', axis, step: 'stop' });
  }
  function cancel(s: Step) {
    now(null);
    void ask(cancelled(s));
  }

  return AXES.map(([axis, name]) => {
    const has = channels[axis] !== 'none';
    const t = tuning?.[axis];
    const mine = step?.axis === axis ? step : null;
    return (
      <section key={axis} className="ctl" aria-label={name} data-busy={mine ? true : undefined}>
        <header className="ctl__head">
          <h3>{name}</h3>
          <span className="ctl__status"><span className={channels[axis] === 'calibrated' ? 'lamp lamp--ok' : 'lamp'} aria-hidden="true" />{STATUS[channels[axis]]}</span>
        </header>
        <LiveBars live={session.live} controls={[axis]} />
        {mine && (
          <>
            <p className="ctl__say" role="status">
              {mine.what === 'detect' ? `Move only the ${name.toLowerCase()}.` : axis === 'steering' ? 'Turn fully left, then fully right.' : 'Press it all the way, then let go.'}
            </p>
            <div className="ctl__keys">
              <Button onClick={() => cancel(mine)}>Cancel</Button>
              {mine.what === 'range' && <Button variant="primary" onClick={() => done(axis)}>Done</Button>}
            </div>
          </>
        )}
        {!step && (
          <div className="ctl__keys">
            <Button variant={has ? 'default' : 'primary'} onClick={() => void detect(axis)}>Detect</Button>
            {has && <Button variant={channels[axis] === 'mapped' ? 'primary' : 'default'} onClick={() => void range(axis)}>Calibrate</Button>}
            {has && axis === 'steering' && <Button onClick={() => void ask({ kind: 'setCenter', axis })}>Centre</Button>}
          </div>
        )}
        {has && t && !step && (
          <div className="ctl__tune">
            <Switch label="Invert" checked={t.invert} onChange={(on) => void ask({ kind: 'invert', axis, on })} />
            <Dragged label="Deadzone" value={t.deadzone} max={0.5} format={(v) => `${Math.round(v * 100)}%`} send={(value) => ask({ kind: 'deadzone', axis, value })} />
          </div>
        )}
      </section>
    );
  });
}

// ---- sound ----

function Sound({ sound, ask }: { sound: SetupMsg['sound']; ask: Ask }) {
  return (
    <>
      <Dragged label="Volume" value={sound.volume} max={MAX_GAIN} format={(v) => `${Math.round((v / MAX_GAIN) * 100)}%`} send={(value) => ask({ kind: 'volume', value })} />
      <SegmentedControl legend="Tones" name="tone-style" value={sound.toneStyle} options={[{ value: 'pulse', label: 'Pulse' }, { value: 'continuous', label: 'Classic continuous' }]}
        onChange={(style) => void ask({ kind: 'toneStyle', style })} />
      <div className="speech" role="group" aria-label="Spoken">
        <span className="label" aria-hidden="true">Spoken</span>
        {TOGGLEABLE.map((c) => {
          const on = sound.speech[c];
          return on !== undefined && <Switch key={c} label={TOGGLE_LABEL[c]} checked={on} onChange={(v) => void ask({ kind: 'speechToggle', category: c, on: v })} />;
        })}
      </div>
    </>
  );
}

/** A slider that follows the finger, sends one change at a time and always the last one; then it shows the PC's value. */
function Dragged({ label, value, max, format, send }: { label: string; value: number; max: number; format: (v: number) => string; send: (v: number) => Promise<unknown> }) {
  const [draft, setDraft] = useState<number | null>(null);
  const next = useRef<number | null>(null);
  const busy = useRef(false);
  async function drag(v: number) {
    setDraft(v);
    next.current = v;
    if (busy.current) return;
    busy.current = true;
    while (next.current !== null) {
      const n = next.current;
      next.current = null;
      await send(n);
    }
    busy.current = false;
    setDraft(null);
  }
  return <Slider label={label} value={draft ?? value} min={0} max={max} step={0.01} format={format} onChange={(v) => void drag(v)} />;
}
