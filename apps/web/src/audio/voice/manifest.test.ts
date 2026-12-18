// Cheap CI gate for the committed Built-in voice clips (ADR 0015): CI never renders, so a phrase
// change without `make voice` fails here, as does a missing, altered or oversized clip.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FIXED_LINES, PRELOAD_LINES } from '../speech/fixed';
import { GET_READY_MS } from '../../features/session/sessionRunner';
import manifest from './cori/manifest.json';
import index from './cori/index.json';

const DIR = join(__dirname, 'cori');
const MAX_TOTAL = 3 * 1024 * 1024; // ADR 0015 amendment: the session briefs of every preset (ADR 0019)
const MAX_PRELOAD = 256 * 1024; // every critical alert wording, Engineer and Plain (owner decision), at 64 kbps
type Clip = (typeof manifest.clips)[number] & { pinned?: boolean; sourceSha256?: string; passed?: number; tts?: string };
const clips = manifest.clips as Clip[];
const byText = new Map(clips.map((c) => [c.text, c]));

// Mirror of norm() in tools/voice/render.py: case, punctuation and number words do not count.
const ONES = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
// Applied to every line and transcript, never per line (mirror of SAME in render.py): exact homophones and spellings only.
const SAME: Record<string, string> = { too: 'two', to: 'two', break: 'brake', checkered: 'chequered' };
const TENS = '_ _ twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
const words = (n: number) => (n < 20 ? ONES[n]! : TENS[Math.floor(n / 10)]! + (n % 10 ? ` ${ONES[n % 10]}` : ''));
const norm = (t: string) =>
  t.toLowerCase().replaceAll('\u2019', "'").replaceAll('%', ' percent ').replace(/\d+/g, (d) => (Number(d) < 100 ? ` ${words(Number(d))} ` : d))
    .replaceAll("'", '').replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean).join(' ').replace(/\bcan not\b/g, 'cannot').replace(/\bin to\b/g, 'into')
    .split(' ').map((w) => SAME[w] ?? w).join(' ');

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
    for (const c of clips) if (/^\d+$/.test(c.text)) expect(c.durationMs, c.text).toBeLessThan(900);
    // The lead-in schedules Get ready to end one beat before 3: the clip must fit its slot.
    expect(byText.get('Get ready')!.durationMs).toBeLessThanOrEqual(GET_READY_MS);
  });
  it('normalises like render.py', () => {
    expect([norm('3'), norm('Three.')]).toEqual(['three', 'three']);
    expect([norm('57'), norm('Fifty-seven')]).toEqual(['fifty seven', 'fifty seven']);
    expect([norm('Go!'), norm('Go, go!'), norm("That\u2019s it."), norm('Can not pause now')]).toEqual(['go', 'go go', 'thats it', 'cannot pause now']);
    expect(norm('Input source last.')).not.toBe(norm('Input source lost.'));
    // Exact homophones and spelling variants only: a listener cannot tell them apart either.
    expect([norm('Too.'), norm('to'), norm('break input lost'), norm('Checkered flag')]).toEqual(['two', 'two', 'brake input lost', 'chequered flag']);
    expect(norm('Checked flag')).not.toBe(norm('Chequered flag.'));
    expect(norm('Steer in to 50 percent.')).toBe(norm('steer into 50%'));
    expect([norm('Hold the brake at 60%.'), norm('hold the brake at sixty percent')]).toEqual(['hold the brake at sixty percent', 'hold the brake at sixty percent']);
  });
  it('every shipped take was heard as its text by the build-time ASR check (owner-pinned takes excepted, transcript still kept)', () => {
    for (const c of clips) {
      expect(c.asr?.text, c.text).toEqual(expect.any(String));
      expect(c.asr.confidence, c.text).toBeGreaterThan(0);
      if (c.pinned) {
        expect(c.sourceSha256, c.text).toMatch(/^[0-9a-f]{64}$/);
        continue;
      }
      expect(norm(c.asr.text), `${c.text} heard as "${c.asr.text}"`).toBe(norm(c.text));
      expect(c.take, c.text).toBeLessThan(c.takes);
      expect(c.passed, c.text).toBeGreaterThan(0);
    }
    expect(clips.filter((c) => c.pinned).map((c) => c.text).sort()).toEqual(['Go', 'Go now!', 'Go!', 'Go, go!']); // owner-picked takes (tools/voice/pins.json)
    // An owner pin still records what the ASR heard, and the Go pins happen to pass it too.
    for (const c of clips.filter((x) => x.pinned)) expect(norm(c.asr.text), c.text).toBe(norm(c.text));
  });
  it('owner pins: pins.json, the files in tools/voice/pins/ and the manifest agree (a changed pin fails)', () => {
    const TOOLS = join(__dirname, '../../../../../tools/voice');
    const pins = Object.entries(JSON.parse(readFileSync(join(TOOLS, 'pins.json'), 'utf8')) as Record<string, { file: string; sha256: string }>)
      .filter(([k]) => !k.startsWith('_'));
    const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
    expect(clips.filter((c) => c.pinned).map((c) => c.text).sort()).toEqual(pins.map(([t]) => t).sort());
    for (const [text, pin] of pins) {
      expect(sha(readFileSync(join(TOOLS, pin.file))), pin.file).toBe(pin.sha256);
      const c = byText.get(text)!;
      expect([c.pinned, (c as Clip & { source?: string }).source, c.sourceSha256], text).toEqual([true, pin.file, pin.sha256]);
      // An encoded take ships byte for byte; a WAV pin is encoded, so only its source hash is comparable.
      if (pin.file.endsWith('.mp3')) expect(sha(readFileSync(join(DIR, c.file))), text).toBe(pin.sha256);
    }
    const files = readdirSync(join(TOOLS, 'pins')).sort();
    expect(files).toEqual([...new Set(pins.map(([, p]) => p.file.replace(/^pins\//, '')))].sort()); // no stray or missing pin files
  });
  it('rendered every line with the committed pronunciation overrides (TTS input only; the text and match key stay the line)', () => {
    const pron = JSON.parse(readFileSync(join(__dirname, '../../../../../tools/voice/pronounce.json'), 'utf8')) as { words: Record<string, string>; lines: Record<string, string> };
    const words = Object.entries(pron.words);
    expect(words.map(([k]) => k)).toContain('lost');
    expect(manifest.pronounce).toEqual({ words: pron.words, lines: pron.lines });
    const esc = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const speak = (t: string) => words.reduce((s, [w, sub]) => s.replace(new RegExp(`\\b${esc(w)}\\b`, 'gi'), () => sub), pron.lines[t] ?? t);
    expect(speak('Input source lost.')).toBe('Input source [[lˈɔːst]] .');
    for (const t of ['Go!', 'Go, go!', 'Go now!']) expect(speak(t), t).not.toContain('!'); // Piper reads Go lines without the exclamation
    for (const c of clips.filter((x) => !x.pinned)) expect(c.tts ?? c.text, c.text).toBe(speak(c.text));
    expect(clips.filter((c) => c.tts).length).toBeGreaterThan(0);
  });
  it('records the voice, its licence and the render parameters', () => {
    expect(manifest.voice).toMatchObject({ model: 'en_GB-cori-high', revision: expect.stringMatching(/^[0-9a-f]{40}$/), license: expect.stringMatching(/public domain/i) });
    expect(manifest.voice.sha256['en_GB-cori-high.onnx']).toMatch(/^[0-9a-f]{64}$/);
    expect(manifest.render.synth).toEqual({ length_scale: 1, noise_scale: 0.667, noise_w_scale: 0.8 });
    expect(manifest.render.clean).toMatchObject({ gap_ms: 180, highpass_hz: 70, lufs: -16, true_peak_db: -1.5 });
    expect(manifest.render.mp3).toEqual({ bitrate_kbps: 64, channels: 1 });
    expect(manifest.selection.asr).toMatchObject({ repo: 'Systran/faster-whisper-small.en', revision: expect.stringMatching(/^[0-9a-f]{40}$/), license: expect.stringMatching(/MIT/) });
  });
});
