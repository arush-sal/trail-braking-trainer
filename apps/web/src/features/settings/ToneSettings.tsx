// Settings > Sound: tone style (Pulse or Classic continuous) and, for Pulse, the beep sound of each
// channel with a Preview. Changes apply to the session engine at once (no new gesture) and are saved.
import { useId } from 'react';
import { BEEP_IDS, SOUNDS, type BeepId } from '../../audio/sonify/beeps';
import type { SonifyEngine, ToneStyle, Tones } from '../../audio/sonify/SonifyEngine';
import type { Axis } from '../../input/types';
import { Button, SegmentedControl, Switch } from '../../ui/components';

const STYLES: { value: ToneStyle; label: string }[] = [{ value: 'pulse', label: 'Pulse' }, { value: 'continuous', label: 'Classic continuous' }];
const CHANNELS: [Axis, string][] = [['brake', 'Brake'], ['steering', 'Steering'], ['throttle', 'Throttle']];

export function ToneSettings({ sonify, setTones }: { sonify: SonifyEngine; setTones: (t: Partial<Tones>) => void }) {
  const id = useId();
  const t = sonify.tones; // read live: the parent re-renders after every change (and after Forget)
  const preview = async (a: Axis) => {
    if (sonify.state !== 'running') await sonify.unlock(); // the click is the gesture
    sonify.previewBeeps(a, sonify.tones.sounds[a]);
  };
  return (
    <section className="tones" aria-label="Tones">
      <SegmentedControl legend="Tone style" name="tone-style" value={t.style} options={STYLES} onChange={(style) => setTones({ style })} />
      <p className="hint">{t.style === 'pulse' ? 'Beeps for the input you pressed last; the rate carries it.' : 'Continuous tones, as before.'}</p>
      {t.style === 'pulse' && (
        <div className="tones__ch">
          {CHANNELS.map(([a, name]) => (
            <div className="tones__row" key={a}>
              <span className="field">
                <label className="label" htmlFor={`${id}-${a}`}>{name} beep sound</label>
                <select id={`${id}-${a}`} className="input" value={t.sounds[a]}
                  onChange={(e) => setTones({ sounds: { ...t.sounds, [a]: e.target.value as BeepId } })}>
                  {BEEP_IDS.map((b) => <option key={b} value={b}>{SOUNDS[b].name}</option>)}
                </select>
              </span>
              <Button variant="outline" aria-label={`Preview ${a}`} onClick={() => void preview(a)}>Preview</Button>
            </div>
          ))}
          <Switch label="Success tone" checked={t.success !== false} onChange={(success) => setTones({ success })} />
          <p className="hint">A soft chord while you are on target.</p>
          <Switch label="Position tone under beeps" checked={t.bed} onChange={(bed) => setTones({ bed })} />
        </div>
      )}
    </section>
  );
}
