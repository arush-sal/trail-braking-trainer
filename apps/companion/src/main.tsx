import { App as Native } from '@capacitor/app';
import { CapacitorHttp } from '@capacitor/core';
import { KeepAwake } from '@capacitor-community/keep-awake';
import { createRoot } from 'react-dom/client';
import '@web/styles/tokens.css';
import '@web/styles/components.css';
import '@web/styles/train.css';
import '@web/styles/history.css';
import './companion.css';
import { App, closeTopDialog } from './App';
import { LocalNetwork } from './native/localNetwork';
import { modelName, scanQr } from './native/plugins';
import type { Http } from './pairing';
import { createSession } from './session';
import { storage } from './storage';
import { newerVersion } from './update';

async function main() {
  const root = createRoot(document.getElementById('root')!);
  if (import.meta.env.DEV) {
    // Dev server only: ?demo=<state> shows a screen without a phone or a PC, &newer with an update. Compiled out of builds.
    const { demoSession } = await import('./demo');
    const demo = demoSession(new URLSearchParams(location.search).get('demo'));
    if (demo) return root.render(<App session={demo} version="0.1.0" update={async () => (location.search.includes('newer') ? '0.2.0' : null)} />);
  }
  const { version } = await Native.getInfo().catch(() => ({ version: 'dev' })); // no native app: a browser
  const http: Http = (o) => CapacitorHttp.request(o);
  const session = createSession({
    http,
    storage,
    // No camera in a browser test: it hands over the QR text (tests/e2e/companion-app.spec.ts). Compiled out of the app.
    scan: import.meta.env.MODE === 'e2e' ? async () => ({ text: await (window as unknown as { __tbtScan(): Promise<string> }).__tbtScan() }) : scanQr,
    localNetwork: LocalNetwork,
    keepAwake: (on) => void (on ? KeepAwake.keepAwake() : KeepAwake.allowSleep()).catch(() => undefined),
    reload: () => location.reload(),
    WebSocket,
    appVersion: version,
    defaultName: await modelName(navigator),
  });
  void Native.addListener('appStateChange', ({ isActive }) => session.setActive(isActive));
  // Back: a sheet, then a pairing in progress; otherwise out of the way. It never ends a session.
  void Native.addListener('backButton', () => closeTopDialog() || session.cancel() || void Native.minimizeApp());
  window.addEventListener('online', () => document.visibilityState === 'visible' && session.setActive(true));
  root.render(<App session={session} version={version} update={() => newerVersion(http, version)} />);
  await session.start();
}
void main();
