import type { Scan } from '../session';

/** One QR scan with the native scanner. Loaded on use: the package drags in a web scanner the app never runs. */
export async function scanQr(): Promise<Scan> {
  try {
    const { CapacitorBarcodeScanner, CapacitorBarcodeScannerAndroidScanningLibrary, CapacitorBarcodeScannerTypeHint } = await import('@capacitor/barcode-scanner');
    const { ScanResult } = await CapacitorBarcodeScanner.scanBarcode({
      hint: CapacitorBarcodeScannerTypeHint.QR_CODE,
      scanInstructions: 'Scan the code on your PC',
      cancelButtonAccessibilityLabel: 'Cancel',
      torchButtonOnAccessibilityLabel: 'Torch on',
      torchButtonOffAccessibilityLabel: 'Torch off',
      vibrateOnScan: false, // the app has no VIBRATE permission, so true would crash it
      android: { scanningLibrary: CapacitorBarcodeScannerAndroidScanningLibrary.ZXING }, // Google's ML Kit is left out of the app (ADR 0022)
    });
    return { text: ScanResult };
  } catch (e) {
    // Codes of the plugin's Android library (io.ionic.libs:ionbarcode-android 2.2.0, OSBARCError).
    const code = (e as { code?: unknown } | null)?.code;
    return code === 'OS-PLUG-BARC-0006' ? null : { problem: code === 'OS-PLUG-BARC-0007' ? 'camera' : 'scanner' };
  }
}

/** The phone's model from the WebView's user agent, as the first device name. */
export function modelName(ua: string): string {
  const model = /Android [^;)]+; ([^;)]+?)(?: Build\/|[;)])/.exec(ua)?.[1];
  return model && model !== 'K' ? model.slice(0, 64) : 'Android phone';
}
