import type { CapacitorConfig } from '@capacitor/cli';

// Android companion app (ADR 0022). The app id is permanent once published.
export default {
  appId: 'sh.aru.trailbrakingtrainer',
  appName: 'Trail Braking Trainer',
  webDir: 'dist',
} satisfies CapacitorConfig;
