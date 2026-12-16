// Prints FIXED_LINES as JSON for render.py (bundled with rolldown by `make voice`).
import { FIXED_LINES } from '../../apps/web/src/audio/speech/fixed';
console.log(JSON.stringify(FIXED_LINES));
