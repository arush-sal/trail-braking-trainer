/**
 * The core's MaxFrameGapMs (session.DefaultConfig, ADR 0016): the longest hole between frames that is
 * still live input. Also the app's freshness window (n/a, loss) and the gamepad gap threshold.
 */
export const MAX_FRAME_GAP_MS = 500;

export type Axis = 'brake' | 'steering' | 'throttle';
export type InputSource = 'gamepad' | 'gt7' | 'mock';

export type Measurement = {
  available: boolean;
  rawValue: number | null;
  rawUnit: string;
  normalized: number | null;
  calibrationId?: string;
};

export type InputFrame = {
  schemaVersion: 1;
  source: InputSource;
  sourceId: string;
  sequence?: number;
  receivedMonoMs: number;
  sourceTimestampMs?: number;
  brake: Measurement; // normalized [0,1] when supported
  steering: Measurement; // signed; unit semantics unresolved until live validation
  throttle: Measurement; // normalized [0,1] when supported
  quality: { gap: boolean; stale: boolean; calibrated: boolean };
};
