// Cheap CI gate for the committed Built-in voice clips (ADR 0015): CI never renders, so a phrase
// change without `make voice` fails here, as does a missing, altered or oversized clip.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FIXED_LINES, PRELOAD_LINES } from '../speech/fixed';
import manifest from './cori/manifest.json';
import index from './cori/index.json';

const DIR = join(__dirname, 'cori');
const MAX_TOTAL = 2 * 1024 * 1024;
const MAX_PRELOAD = 192 * 1024; // every critical alert wording, Engineer and Plain (owner decision; ~160 KB, renders vary)
const byText = new Map(manifest.clips.map((c) => [c.text, c]));

describe('voice clip manifest', () => {
  it('has exactly one clip per fixed line, with the same text', () => {
    expect(FIXED_LINES.filter((t) => !byText.has(t))).toEqual([]); // changed or new phrase: run make voice
    expect(manifest.clips.map((c) => c.text).filter((t) => !FIXED_LINES.includes(t))).toEqual([]); // stale clip
    expect(byText.size).toBe(manifest.clips.length);
    expect(index).toEqual(Object.fromEntries(manifest.clips.map((c) => [c.text, c.file]))); // the runtime map agrees
  });
  it('every clip file exists with the recorded sha256 and size, and no stray files ship', () => {
    for (const c of manifest.clips) {
      const b = readFileSync(join(DIR, c.file));
      expect(createHash('sha256').update(b).digest('hex'), c.file).toBe(c.sha256);
      expect(b.length, c.file).toBe(c.bytes);
    }
    expect(readdirSync(DIR).filter((f) => f.endsWith('.mp3')).sort()).toEqual(manifest.clips.map((c) => c.file).sort());
  });
  it('stays within the size budget; the preload set is small; countdown clips fit their 1 s beat', () => {
    expect(manifest.clips.reduce((s, c) => s + c.bytes, 0)).toBeLessThan(MAX_TOTAL);
    expect(PRELOAD_LINES.reduce((s, t) => s + byText.get(t)!.bytes, 0)).toBeLessThan(MAX_PRELOAD);
    for (const c of manifest.clips) if (/^\d+$/.test(c.text)) expect(c.durationMs, c.text).toBeLessThan(1000);
  });
  it('records the voice, its licence and the render parameters', () => {
    expect(manifest.voice).toMatchObject({ model: 'en_GB-cori-high', revision: expect.stringMatching(/^[0-9a-f]{40}$/), license: expect.stringMatching(/public domain/i) });
    expect(manifest.voice.sha256['en_GB-cori-high.onnx']).toMatch(/^[0-9a-f]{64}$/);
    expect(manifest.render.synth).toEqual({ length_scale: 1, noise_scale: 0.667, noise_w_scale: 0.8 });
    expect(manifest.render.clean).toMatchObject({ gap_ms: 180, highpass_hz: 70, lufs: -16, true_peak_db: -1.5 });
  });
});
