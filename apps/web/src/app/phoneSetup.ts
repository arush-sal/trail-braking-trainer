// Setup from the phone (R-047): joins the page parts that own calibration, the drill and the sound into the
// companion host's port. The parts stay the owners; each hands itself over while it is mounted. Network voices,
// voice commands and the microphone are deliberately not here: they need consent on this device.
import type { Outcome, SetupPort } from '../companion/host';
import { DETECT_MS, parsePhoneMessage, type ChannelStatus } from '../companion/protocol';
import { TOGGLEABLE, type Announcer } from '../audio/speech/announcer';
import type { SonifyEngine, Tones } from '../audio/sonify/SonifyEngine';
import { PRESETS } from '../features/drills/presets';
import type { GamepadAdapter } from '../input/gamepad/adapter';
import type { Axis } from '../input/types';
import type { CompletionMode, DrillDefinition } from '../wasm/sessionBridge';

export type PadPart = {
  /** The gamepad is the training source; otherwise the adapter reads nothing. */
  active: boolean;
  adapter: GamepadAdapter;
  /** Show and save what changed. */
  refresh: () => void;
  /** Maps the next control that moves; done(false) when it was cancelled or replaced. Returns cancel. */
  detect: (axis: Axis, done: (ok: boolean) => void) => () => void;
};
export type DrillPart = {
  /** The chosen preset, or null (freeform or a custom drill). */
  selected: string | null;
  /** What the next session trains; null in Freeform and while the core does not accept it. */
  current: DrillDefinition | null;
  /** How a self-paced round ends. */
  completion: CompletionMode;
  choose: (preset: string) => void;
  /** The core's verdict. */
  validate: (d: DrillDefinition) => { error?: string };
  /** Takes a drill the core accepted; false when the page's editor cannot hold it unchanged. */
  custom: (d: DrillDefinition, completion?: CompletionMode) => boolean;
};

const OK: Outcome = { ok: true };
const no = (reason: string): Outcome => ({ ok: false, reason: reason.slice(0, 512) });
const presets = PRESETS.map((p) => ({ id: p.id, name: p.def.name ?? p.id }));

export function createPhoneSetup(d: {
  sonify: Pick<SonifyEngine, 'volume' | 'setVolume' | 'tones'>;
  announcer: Pick<Announcer, 'isEnabled' | 'setEnabled'>;
  setup: { changed: () => void; setTones: (t: Partial<Tones>) => void };
}) {
  let pad: PadPart | null = null;
  let drills: DrillPart | null = null;
  let current: DrillDefinition | null = null; // drills.current, if the protocol can carry it (it bounds the name and the steps, the core does not)
  let stopDetect: (() => void) | null = null;

  const port: SetupPort = {
    read() {
      if (!pad || !drills) return null;
      const m = pad.adapter.getMappings();
      const status = (a: Axis): ChannelStatus => (m[a] ? (m[a].calibrated ? 'calibrated' : 'mapped') : 'none');
      return {
        channels: { brake: status('brake'), steering: status('steering'), throttle: status('throttle') },
        tuning: Object.fromEntries(Object.entries(m).map(([a, { invert, deadzone }]) => [a, { invert, deadzone }])),
        sound: { volume: d.sonify.volume, toneStyle: d.sonify.tones.style, speech: Object.fromEntries(TOGGLEABLE.map((c) => [c, d.announcer.isEnabled(c)])) },
        drills: { presets, selected: drills.selected, ...(current && { current, completion: drills.completion }) },
      };
    },
    run(op) {
      switch (op.kind) {
        case 'volume': d.sonify.setVolume(op.value); d.setup.changed(); return OK;
        case 'toneStyle': d.setup.setTones({ style: op.style }); return OK;
        case 'speechToggle': d.announcer.setEnabled(op.category, op.on); d.setup.changed(); return OK;
        case 'selectDrill':
          if (!drills) return no('not-ready');
          if (!presets.some((p) => p.id === op.preset)) return no('not-found');
          drills.choose(op.preset);
          return OK;
        case 'validateDrill': case 'setDrill': {
          if (!drills) return no('not-ready');
          const { error } = drills.validate(op.drill);
          if (error) return no(error);
          if (op.kind === 'validateDrill') return OK;
          return drills.custom(op.drill, op.completion) ? OK : no('unsupported');
        }
        default: return calibrate(op);
      }
    },
  };

  function calibrate(op: Extract<Parameters<SetupPort['run']>[0], { axis: Axis }>): Outcome | Promise<Outcome> {
    if (!pad?.active) return no('no-gamepad');
    const { adapter, refresh, detect } = pad;
    const { axis } = op;
    if (op.kind === 'detect') {
      if (op.cancel) return stopDetect?.(), OK;
      return new Promise((done) => {
        const cancel = detect(axis, (ok) => {
          clearTimeout(timer);
          done(ok ? OK : no('no-movement'));
        });
        stopDetect = cancel; // a cancel that comes late does nothing
        const timer = setTimeout(cancel, DETECT_MS); // so a later press changes nothing
      });
    }
    const m = adapter.getMappings()[axis];
    if (!m) return no('not-mapped');
    const result = ((): Outcome => {
      switch (op.kind) {
        case 'invert': adapter.setMapping(axis, { ...m, invert: op.on }); return OK;
        case 'deadzone': adapter.setMapping(axis, { ...m, deadzone: op.value }); return OK;
        case 'setCenter': return adapter.setCenterFromCurrent(axis) ? OK : no('no-reading');
        case 'captureRange':
          if (op.step === 'cancel') return adapter.cancelRangeCapture(axis), OK;
          if (op.step === 'stop') return adapter.stopRangeCapture(axis) ? OK : no('no-movement');
          adapter.startRangeCapture(axis);
          return OK;
      }
    })();
    refresh();
    return result;
  }

  function setDrills(p: DrillPart | null) {
    drills = p;
    const back = p?.current && parsePhoneMessage({ type: 'op', id: 'check', kind: 'setDrill', drill: p.current });
    current = back && back.type === 'op' ? p.current : null;
  }

  return { port, setPad: (p: PadPart | null) => void (pad = p), setDrills };
}
export type PhoneSetup = ReturnType<typeof createPhoneSetup>;
