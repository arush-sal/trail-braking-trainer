export type VoiceInfo = { name: string; lang: string; localService?: boolean; default?: boolean };

const NOVELTY = /\b(albert|bad news|bahh|bells|boing|bubbles|cellos|deranged|good news|hysterical|organ|trinoids|whisper|zarvox|jester|superstar|wobble)\b/i;
const ROBOTIC = /espeak|festival|flite|mbrola/i;
// Apple's Eloquence voices: retro-synthetic, fine for novelty, poor for long feedback.
const ELOQUENCE = /^(eddy|flo|grandma|grandpa|reed|rocko|sandy|shelley)\b/i;
const OLD_DESKTOP = /microsoft (david|zira|mark|hazel|james|george)\b.*desktop|\bdesktop\b/i;

// Browsers do not expose gender, so UK female voices are recognised by name (best-effort).
const UK_FEMALE = /google uk english female|\b(libby|sonia|maisie|hazel|susan|bella|abbi|olivia|mia|hollie|serena|kate|stephanie|martha)\b|\bfemale\b/i;

/** Naturalness within a class and tier; higher is better. Names vary by OS/browser, so this is best-effort. */
function naturalness(v: VoiceInfo): number {
  let s = 0;
  if (/natural|neural/i.test(v.name)) s += 300;
  else if (/premium/i.test(v.name)) s += 280;
  else if (/\bsiri\b/i.test(v.name)) s += 270;
  else if (/enhanced/i.test(v.name)) s += 250;
  else if (/google/i.test(v.name)) s += 200;
  else if (/microsoft|apple/i.test(v.name)) s += 100;
  if (/compact/i.test(v.name)) s -= 40;
  return s;
}

/** Quality class: a robotic, old-desktop or novelty voice never beats a normal one in the same language. */
function quality(v: VoiceInfo): number {
  if (NOVELTY.test(v.name)) return 0;
  if (ROBOTIC.test(v.name) || ELOQUENCE.test(v.name)) return 1;
  return OLD_DESKTOP.test(v.name) ? 2 : 3;
}

/** Ranking key, compared in order: page language, quality class, tier (en-GB female, exact locale, rest), naturalness. */
function key(v: VoiceInfo, lang: string): number[] {
  const want = lang.toLowerCase();
  const have = v.lang.toLowerCase().replace('_', '-');
  const sameLang = have.split('-')[0] === want.split('-')[0];
  const uk = want === 'en-gb' && have === 'en-gb' && UK_FEMALE.test(v.name);
  return [sameLang ? 1 : 0, quality(v), uk ? 2 : have === want ? 1 : 0, naturalness(v)];
}

export function rankVoices<T extends VoiceInfo>(voices: readonly T[], lang: string): T[] {
  return voices.map((v, i) => ({ v, i, k: key(v, lang) })).sort((a, b) => {
    for (let n = 0; n < a.k.length; n++) if (a.k[n] !== b.k[n]) return b.k[n]! - a.k[n]!;
    return a.i - b.i;
  }).map((x) => x.v);
}
export const pickBest = <T extends VoiceInfo>(voices: readonly T[], lang: string): T | null => rankVoices(voices, lang)[0] ?? null;
