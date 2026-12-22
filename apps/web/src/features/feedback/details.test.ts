import { describe, expect, it } from 'vitest';
import type { DeviceInfo, Mappings } from '../../input/gamepad/adapter';
import { collectDetails, formatDetails } from './details';

const dev = (over: Partial<DeviceInfo> = {}): DeviceInfo => ({
  key: 'Fanatec Wheel (Vendor: 0eb7 Product: 0020)#0', id: 'Fanatec Wheel (Vendor: 0eb7 Product: 0020)', index: 0,
  mapping: '', timestamp: 1, axes: [0.1, -1, 1, 0], buttons: [0, 0, 1], hz: 250, polls: 9, unchanged: 0, changed: true,
  vid: '0eb7', pid: '0020', ...over,
});
const mappings: Mappings = {
  brake: { deviceId: 'Fanatec Wheel (Vendor: 0eb7 Product: 0020)#0', kind: 'axis', index: 1, invert: true, min: -1, max: 1, center: 0, deadzone: 0.02, calibrated: true },
  steering: { deviceId: 'Fanatec Wheel (Vendor: 0eb7 Product: 0020)#0', kind: 'axis', index: 0, invert: false, min: -0.9, max: 0.9, center: 0.01, deadzone: 0, calibrated: false },
};

describe('collectDetails', () => {
  it('keeps device identity and calibration, never live values', () => {
    const d = collectDetails({ version: '0.2.0', commit: 'abc1234', userAgent: 'UA', source: 'gamepad', devices: [dev()], mappings });
    expect(d).toEqual({
      app: '0.2.0', commit: 'abc1234', userAgent: 'UA', source: 'gamepad',
      devices: [{ id: 'Fanatec Wheel (Vendor: 0eb7 Product: 0020)', mapping: 'none', axes: 4, buttons: 3 }],
      channels: {
        brake: { min: -1, max: 1, invert: true, calibrated: true },
        steering: { min: -0.9, max: 0.9, invert: false, calibrated: false },
      },
    });
    expect(JSON.stringify(d)).not.toContain('0.1,'); // no axis values
  });

  it('works with no devices and no mappings (phone, or before Detect)', () => {
    expect(collectDetails({ version: 'dev', commit: 'unknown', userAgent: 'UA', source: 'gamepad', devices: [] })).toEqual({
      app: 'dev', commit: 'unknown', userAgent: 'UA', source: 'gamepad', devices: [], channels: {},
    });
  });

  it('reports the standard mapping by name', () => {
    expect(collectDetails({ version: 'v', commit: 'c', userAgent: 'u', source: 'gamepad', devices: [dev({ mapping: 'standard' })] }).devices[0].mapping).toBe('standard');
  });
});

describe('formatDetails', () => {
  it('is readable text listing every field', () => {
    const text = formatDetails(collectDetails({ version: '0.2.0', commit: 'abc1234', userAgent: 'UA', source: 'gamepad', devices: [dev()], mappings }));
    expect(text).toBe([
      'App: 0.2.0 (abc1234)',
      'Browser: UA',
      'Input: gamepad',
      'Device: Fanatec Wheel (Vendor: 0eb7 Product: 0020), mapping none, 4 axes, 3 buttons',
      'brake: -1.00 to 1.00, inverted, calibrated',
      'steering: -0.90 to 0.90, not calibrated',
    ].join('\n'));
  });

  it('says when there are no devices', () => {
    expect(formatDetails(collectDetails({ version: 'v', commit: 'c', userAgent: 'u', source: 'gt7', devices: [] }))).toBe('App: v (c)\nBrowser: u\nInput: gt7\nDevice: none connected');
  });
});
