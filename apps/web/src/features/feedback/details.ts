// Device details a feedback report may carry (R-038). Identity and calibration only: never live input
// values, traces or results. The visitor sees formatDetails() text before sending and can leave it out.
import type { DeviceInfo, Mappings } from '../../input/gamepad/adapter';

export type FeedbackDetails = {
  app: string;
  commit: string;
  userAgent: string;
  source: string;
  devices: { id: string; mapping: string; axes: number; buttons: number }[];
  channels: Record<string, { min: number; max: number; invert: boolean; calibrated: boolean }>;
};

export function collectDetails(i: {
  version: string; commit: string; userAgent: string; source: string; devices: readonly DeviceInfo[]; mappings?: Mappings;
}): FeedbackDetails {
  const channels: FeedbackDetails['channels'] = {};
  for (const [axis, m] of Object.entries(i.mappings ?? {})) {
    if (m) channels[axis] = { min: m.min, max: m.max, invert: m.invert, calibrated: m.calibrated === true };
  }
  return {
    app: i.version,
    commit: i.commit,
    userAgent: i.userAgent,
    source: i.source,
    devices: i.devices.map((d) => ({ id: d.id, mapping: d.mapping || 'none', axes: d.axes.length, buttons: d.buttons.length })),
    channels,
  };
}

export function formatDetails(d: FeedbackDetails): string {
  const lines = [`App: ${d.app} (${d.commit})`, `Browser: ${d.userAgent}`, `Input: ${d.source}`];
  if (!d.devices.length) lines.push('Device: none connected');
  for (const v of d.devices) lines.push(`Device: ${v.id}, mapping ${v.mapping}, ${v.axes} axes, ${v.buttons} buttons`);
  for (const [axis, c] of Object.entries(d.channels)) {
    const flags = [c.invert ? 'inverted' : null, c.calibrated ? 'calibrated' : 'not calibrated'].filter(Boolean).join(', ');
    lines.push(`${axis}: ${c.min.toFixed(2)} to ${c.max.toFixed(2)}, ${flags}`);
  }
  return lines.join('\n');
}
