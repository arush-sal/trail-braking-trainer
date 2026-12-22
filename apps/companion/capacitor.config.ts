import type { CapacitorConfig } from '@capacitor/cli';

// Android companion app (ADR 0022). The app id is permanent once published.
export default {
  appId: 'sh.aru.trailbrakingtrainer',
  appName: 'Trail Braking Trainer',
  webDir: 'dist',
  backgroundColor: '#10221D', // --bg, so the WebView never flashes white
  loggingBehavior: 'none', // Capacitor logs every plugin call with its data, the device token included
  server: { errorPath: 'webview-error.html' }, // in android/app/src/main/webview-error
  android: {
    // Vite's build target and color-mix() in the site's styles both need Chromium 111; WebRTC data
    // channels and the plugins need less. An older WebView gets the error page above.
    minWebViewVersion: 111,
    // webContentsDebuggingEnabled stays unset: on in debug builds, off in release builds.
  },
  plugins: { SystemBars: { style: 'DARK' } }, // light icons on the app's dark background
} satisfies CapacitorConfig;
