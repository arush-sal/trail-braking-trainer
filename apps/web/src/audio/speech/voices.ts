export type VoiceInfo = { name: string; lang: string; localService?: boolean; default?: boolean };

const NOVELTY = /\b(albert|bad news|bahh|bells|boing|bubbles|cellos|deranged|good news|hysterical|organ|trinoids|whisper|zarvox|jester|superstar|wobble)\b/i;
const ROBOTIC = /espeak|festival|flite|mbrola/i;
// Apple's Eloquence voices: retro-synthetic, fine for novelty, poor for long feedback.
const ELOQUENCE = /^(eddy|flo|grandma|grandpa|reed|rocko|sandy|shelley)\b/i;
const OLD_DESKTOP = /microsoft (david|zira|mark|hazel|james|george)\b.*desktop|\bdesktop\b/i;

// Browsers do not expose gender, so UK female voices are recognised by name (best-effort).
const UK_FEMALE = /google uk english female|\b(libby|sonia|maisie|hazel|susan|bella|abbi|olivia|mia|hollie|serena|kate|stephanie|martha)\b|\bfemale\b/i;

/** Tiers (each wider than the naturalness range below): en-GB female, other en-GB, other English, the rest. */
/** Heuristic naturalness score from voice name/flags; higher is better. Names vary by OS/browser, so this is best-effort. */
function score(v: VoiceInfo, lang: string): number {
  const want = lang.toLowerCase();
  const have = v.lang.toLowerCase().replace('_', '-');
  let s = 0;
  if (have.split('-')[0] === want.split('-')[0]) s += 1000;
  if (have === want) s += 1000;
  if (want === 'en-gb' && have === 'en-gb' && UK_FEMALE.test(v.name)) s += 1000;
  if (/natural|neural/i.test(v.name)) s += 300;
  else if (/premium/i.test(v.name)) s += 280;
  else if (/\bsiri\b/i.test(v.name)) s += 270;
  else if (/enhanced/i.test(v.name)) s += 250;
  else if (/google/i.test(v.name)) s += 200;
  else if (/microsoft|apple/i.test(v.name)) s += 100;
  if (/compact/i.test(v.name)) s -= 40;
  if (OLD_DESKTOP.test(v.name)) s -= 150;
  if (ROBOTIC.test(v.name) || ELOQUENCE.test(v.name)) s -= 400;
  if (NOVELTY.test(v.name)) s -= 5000; // below every tier
  return s;
}

export function rankVoices<T extends VoiceInfo>(voices: readonly T[], lang: string): T[] {
  return voices.map((v, i) => ({ v, i, s: score(v, lang) })).sort((a, b) => b.s - a.s || a.i - b.i).map((x) => x.v);
}
export const pickBest = <T extends VoiceInfo>(voices: readonly T[], lang: string): T | null => rankVoices(voices, lang)[0] ?? null;
