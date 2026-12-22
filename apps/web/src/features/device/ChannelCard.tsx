// One Calibrate card (DESIGN.md section 5, the Device view's visual anchor): status badge, a live
// gauge with a big tabular value (n/a, never 0), the range bar (calibrated span, live capture span
// and the current raw position), a one-line hint and the actions. Live values are CSSOM custom
// properties and SVG attributes (CSP style-src 'self').
import { useId, type CSSProperties } from 'react';
import type { DeviceInfo } from '../../input/gamepad/adapter';
import { defaultMapping, type Kind, type Mapping } from '../../input/gamepad/normalize';
import type { Axis } from '../../input/types';
import { Badge, Button, Disclosure, Slider, Stepper, Switch } from '../../ui/components';
import { Dial, Pedal, show } from '../train/InputsPanel';
import { cardStatus } from './summaries';

const NAME: Record<Axis, string> = { brake: 'Brake', steering: 'Steering', throttle: 'Throttle' };
const LETTER: Record<Axis, string> = { brake: 'b', steering: 's', throttle: 't' };
const HINT: Record<Axis, string> = { brake: 'Press fully, then release.', steering: 'Turn lock to lock.', throttle: 'Press fully, then release.' };
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** The gamepad controls of a card; absent for sources that need no calibration (GT7, test driver). */
export type CardPad = {
  mapping: Mapping | undefined;
  raw: number | null;
  capturing: boolean;
  seen: { min: number; max: number } | null;
  detecting: boolean;
  devices: readonly DeviceInfo[];
  onMap: (m: Mapping | null) => void;
  onCapture: () => void;
  onCancel: () => void;
  onDetect: () => void;
  onCenter: () => void;
};

export function ChannelCard({ axis, value, pad, note }: { axis: Axis; value: number | null; pad?: CardPad; note?: string }) {
  const id = useId();
  const L = NAME[axis];
  const m = pad?.mapping;
  const connected = !m || !pad || pad.devices.some((d) => d.key === m.deviceId); // kept mapping, device gone: never shown calibrated
  const status = pad ? cardStatus(m, pad.capturing, connected) : null;
  // Range bar in raw units: axes report -1..1, analog buttons 0..1.
  const lo = m?.kind === 'button' ? 0 : -1;
  const at = (raw: number) => clamp01((raw - lo) / (1 - lo)).toFixed(4);
  const bar = {
    '--lo': m ? at(m.min) : 0, '--hi': m ? at(m.max) : 1,
    '--clo': pad?.seen ? at(pad.seen.min) : 0.5, '--chi': pad?.seen ? at(pad.seen.max) : 0.5,
    '--x': pad?.raw != null ? at(pad.raw) : 0.5,
  } as CSSProperties;
  const cls = ['chcard', `chcard--${LETTER[axis]}`, pad?.capturing && 'is-capturing', m && (!m.calibrated || !connected) && 'is-uncal', value === null && 'is-na'].filter(Boolean).join(' ');
  const hint = pad?.detecting ? `Move the ${L.toLowerCase()} now...`
    : pad?.capturing ? (axis === 'steering' ? 'Turn lock to lock, then Stop.' : 'Press fully, release, then Stop.')
      : note ?? (pad && !m ? 'Not mapped. Press Detect, then move it.' : HINT[axis]);
  const edit = (p: Partial<Mapping>) => m && pad!.onMap({ ...m, ...p });
  const maxIndex = (() => {
    const d = pad?.devices.find((x) => x.key === m?.deviceId);
    const n = d ? (m!.kind === 'axis' ? d.axes.length : d.buttons.length) : 0;
    return Math.max(0, n - 1, m?.index ?? 0);
  })();

  return (
    <section className={cls} data-ch={axis} aria-labelledby={id}>
      <div className="chcard__head">
        <h3 className="chcard__title" id={id}><span className={`ch ch--lg ch--${LETTER[axis]}`} aria-hidden="true">{LETTER[axis].toUpperCase()}</span>{L}</h3>
        {status && <Badge tone={status.tone}><span className="lamp" aria-hidden="true" />{status.label}</Badge>}
      </div>
      {axis === 'throttle' && <p className="hint chcard__opt">Optional: only drills with throttle use it.</p>}
      <div className="chcard__inst">
        {axis === 'steering' ? <Dial v={value} target={undefined} /> : <Pedal a={axis} v={value} target={undefined} />}
        <p className="chcard__v num" data-testid={`norm-${axis}`}>{show(axis, value)}</p>
      </div>
      {m && (
        <div className="rbar" style={bar} aria-hidden="true">
          <span className="rbar__cal" /><span className="rbar__seen" /><span className="rbar__mid" /><span className="rbar__v" />
        </div>
      )}
      <p className="chcard__guide">{hint}</p>
      <p className="sr-only" role="status">{pad?.capturing ? `Capturing ${L.toLowerCase()} range.` : ''}</p>
      {pad && (
        <>
          <div className="chcard__acts">
            {m && (
              <Button variant={pad.capturing ? 'primary' : 'outline'} className="chcard__cal" onClick={pad.onCapture}
                aria-label={pad.capturing ? `Stop and save ${L.toLowerCase()} range` : `Calibrate ${L.toLowerCase()} range`}>
                {pad.capturing ? 'Stop' : 'Calibrate range'}
              </Button>
            )}
            {pad.capturing && <Button variant="ghost" onClick={pad.onCancel} aria-label={`Cancel ${L.toLowerCase()} capture`}>Cancel</Button>}
            <Button variant="outline" onClick={pad.onDetect} aria-pressed={pad.detecting} aria-label={`Detect ${L.toLowerCase()}`}>
              {pad.detecting ? 'Stop detecting' : 'Detect'}
            </Button>
            {m && axis === 'steering' && <Button variant="outline" onClick={pad.onCenter}>Set center</Button>}
          </div>
          {m && <Switch label={<>Invert{' '}<span className="sr-only">{L.toLowerCase()}</span></>} checked={m.invert} onChange={(v) => edit({ invert: v })} />}
          <Disclosure className="chcard__more" summary={<>Advanced{' '}<span className="sr-only">{L.toLowerCase()} settings</span></>}>
            <div className="chcard__adv">
              <label className="field">
                <span className="label">Device</span>
                <select
                  className="input" aria-label={`${L} device`} value={m?.deviceId ?? ''}
                  onChange={(e) => pad.onMap(e.target.value ? defaultMapping(e.target.value, 'axis', 0) : null)}
                >
                  <option value="">(unmapped)</option>
                  {m && !pad.devices.some((d) => d.key === m.deviceId) && <option value={m.deviceId}>{m.deviceId} (disconnected)</option>}
                  {pad.devices.map((d) => <option key={d.key} value={d.key}>{d.key}</option>)}
                </select>
              </label>
              {m && (
                <>
                  <label className="field">
                    <span className="label">Kind</span>
                    <select className="input" aria-label={`${L} kind`} value={m.kind} onChange={(e) => pad.onMap(defaultMapping(m.deviceId, e.target.value as Kind, m.index))}>
                      <option value="axis">axis</option>
                      <option value="button">button (analog)</option>
                    </select>
                  </label>
                  <Stepper label="Index" name={`${L} index`} value={m.index} min={0} max={maxIndex} onChange={(v) => edit({ index: v })} />
                  <Slider label="Deadzone" name={`${L} deadzone`} value={m.deadzone} min={0} max={0.9} step={0.01} format={(v) => v.toFixed(2)}
                    onChange={(v) => edit({ deadzone: v })} />
                  <p className="hint tnum chcard__range">
                    Range {m.min.toFixed(2)} to {m.max.toFixed(2)}{axis === 'steering' ? `, center ${m.center.toFixed(2)}` : ''}. {m.calibrated ? 'Calibrated.' : 'Defaults (not calibrated).'}
                  </p>
                </>
              )}
            </div>
          </Disclosure>
        </>
      )}
    </section>
  );
}
