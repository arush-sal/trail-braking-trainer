import { beforeEach, expect, it, vi } from 'vitest';

const scanBarcode = vi.hoisted(() => vi.fn());
vi.mock('@capacitor/barcode-scanner', () => ({ CapacitorBarcodeScanner: { scanBarcode }, CapacitorBarcodeScannerTypeHint: { QR_CODE: 0 }, CapacitorBarcodeScannerAndroidScanningLibrary: { ZXING: 'zxing', MLKIT: 'mlkit' } }));
import { modelName, scanQr } from './plugins';

beforeEach(() => void scanBarcode.mockReset());
const fails = (code: string) => scanBarcode.mockRejectedValue(Object.assign(new Error('x'), { code }));

it('scans QR codes only and returns the text', async () => {
  scanBarcode.mockResolvedValue({ ScanResult: 'hello', format: 0 });
  expect(await scanQr()).toEqual({ text: 'hello' });
  expect(scanBarcode.mock.calls[0]).toMatchObject([{ vibrateOnScan: false }]); // the app has no VIBRATE permission: true would crash it
  expect(scanBarcode.mock.calls[0]![0]).toMatchObject({ hint: 0, android: { scanningLibrary: 'zxing' } }); // Google's ML Kit is not in the app
});
it('tells cancelled, no camera permission and other errors apart', async () => {
  fails('OS-PLUG-BARC-0006');
  expect(await scanQr()).toBeNull();
  fails('OS-PLUG-BARC-0007');
  expect(await scanQr()).toEqual({ problem: 'camera' });
  fails('OS-PLUG-BARC-0004');
  expect(await scanQr()).toEqual({ problem: 'scanner' });
});
it.each([
  ['Mozilla/5.0 (Linux; Android 16; Pixel 7 Build/BP1A; wv) AppleWebKit/537.36', 'Pixel 7'],
  ['Mozilla/5.0 (Linux; Android 13; SM-S911B; wv) AppleWebKit/537.36', 'SM-S911B'],
  ['Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36', 'Android phone'], // reduced user agent
  ['Mozilla/5.0 (X11; Linux x86_64)', 'Android phone'],
])('names the phone after its model: %s', async (userAgent, name) => expect(await modelName({ userAgent })).toBe(name));
it('newer WebViews tell the model as a client hint only', async () => {
  const userAgent = 'Mozilla/5.0 (Linux; Android 10; K; wv) AppleWebKit/537.36';
  const hint = (getHighEntropyValues: () => Promise<{ model?: string }>) => modelName({ userAgent, userAgentData: { getHighEntropyValues } });
  expect(await hint(async () => ({ model: 'Pixel 9' }))).toBe('Pixel 9');
  expect(await hint(async () => ({ model: '' }))).toBe('Android phone');
  expect(await hint(() => Promise.reject(new Error('NotAllowedError')))).toBe('Android phone');
});
