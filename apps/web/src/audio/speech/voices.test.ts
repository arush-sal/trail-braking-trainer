import { describe, expect, it } from 'vitest';
import { pickBest, rankVoices, type VoiceInfo } from './voices';

const v = (name: string, lang = 'en-US', localService = true): VoiceInfo => ({ name, lang, localService });
const names = (l: VoiceInfo[]) => l.map((x) => x.name);

describe('rankVoices', () => {
  it('prefers Natural/Neural, then Premium/Enhanced, then Google, then vendor voices, then plain', () => {
    const r = rankVoices([v('Plain'), v('Microsoft Mark'), v('Google US English', 'en-US', false), v('Samantha (Enhanced)'), v('Microsoft Aria Online (Natural) - English (United States)', 'en-US', false)], 'en-US');
    expect(names(r)).toEqual([
      'Microsoft Aria Online (Natural) - English (United States)', 'Samantha (Enhanced)', 'Google US English', 'Microsoft Mark', 'Plain',
    ]);
  });
  it('Premium beats Enhanced; Siri and Online (Natural) voices rank high; Eloquence voices rank low', () => {
    const r = rankVoices([v('Plain'), v('Eddy (English (US))'), v('Ava (Enhanced)'), v('Ava (Premium)'), v('Siri Voice 2'), v('Microsoft Jenny Online (Natural) - English (United States)', 'en-US', false)], 'en-US');
    expect(names(r)).toEqual(['Microsoft Jenny Online (Natural) - English (United States)', 'Ava (Premium)', 'Siri Voice 2', 'Ava (Enhanced)', 'Plain', 'Eddy (English (US))']);
  });
  it('page-language voices come before other languages', () => {
    const r = rankVoices([v('Google Deutsch', 'de-DE', false), v('Plain', 'en-GB')], 'en-US');
    expect(names(r)).toEqual(['Plain', 'Google Deutsch']);
  });
  it('exact locale beats same-language other locale', () => {
    expect(names(rankVoices([v('Alpha', 'en-GB'), v('Alpha2', 'en-US')], 'en-US'))[0]).toBe('Alpha2');
  });
  it('robotic engines and novelty voices rank last within the language', () => {
    const r = rankVoices([v('eSpeak English'), v('Microsoft David Desktop'), v('Zarvox'), v('Festival'), v('Plain')], 'en-US');
    expect(names(r)[0]).toBe('Plain');
    expect(names(r)[1]).toBe('Microsoft David Desktop');
    expect(names(r).slice(-3).sort()).toEqual(['Festival', 'Zarvox', 'eSpeak English']);
  });
  it('is stable and does not mutate input', () => {
    const input = [v('A'), v('B')];
    expect(names(rankVoices(input, 'en'))).toEqual(['A', 'B']);
    expect(names(input)).toEqual(['A', 'B']);
  });
  it('pickBest returns null for an empty list', () => {
    expect(pickBest([], 'en-US')).toBeNull();
    expect(pickBest([v('X')], 'en-US')?.name).toBe('X');
  });
});

describe('UK female default (lang en-GB)', () => {
  const GB = 'en-GB';
  const gb = (name: string, localService = true) => v(name, GB, localService);
  const top = (list: VoiceInfo[]) => pickBest(list, GB)?.name;
  it.each([
    'Google UK English Female', 'Microsoft Libby Online (Natural) - English (United Kingdom)', 'Microsoft Sonia Online (Natural) - English (United Kingdom)',
    'Microsoft Maisie Online (Natural) - English (United Kingdom)', 'Microsoft Hazel - English (United Kingdom)', 'Microsoft Susan - English (United Kingdom)',
    'Microsoft Bella Online (Natural)', 'Microsoft Abbi Online (Natural)', 'Microsoft Olivia Online (Natural)', 'Microsoft Mia Online (Natural)', 'Microsoft Hollie Online (Natural)',
    'Serena', 'Kate', 'Stephanie', 'Martha', 'Some Voice Female',
  ])('%s is picked ahead of other en-GB and US voices', (name) => {
    expect(top([gb('Google UK English Male'), v('Microsoft Aria Online (Natural)', 'en-US'), gb('Daniel (Enhanced)'), gb(name)])).toBe(name);
  });
  it('tiers: en-GB female, en-GB other, other English, the rest', () => {
    expect(names(rankVoices([v('Google Deutsch', 'de-DE', false), v('Samantha', 'en-US'), gb('Daniel'), gb('Serena')], GB))).toEqual(['Serena', 'Daniel', 'Samantha', 'Google Deutsch']);
  });
  it('a natural en-GB female beats a robotic en-GB voice; novelty stays last', () => {
    expect(names(rankVoices([gb('eSpeak British Female'), gb('Zarvox'), gb('Microsoft Sonia Online (Natural)'), v('Plain', 'en-US')], GB))).toEqual([
      'Microsoft Sonia Online (Natural)', 'Plain', 'eSpeak British Female', 'Zarvox']);
    expect(top([gb('espeak-ng en-gb'), gb('Libby')])).toBe('Libby');
  });
  it('a robotic voice never beats a non-robotic English voice, whatever its locale or gender', () => {
    expect(top([gb('eSpeak British Female'), gb('Daniel (Enhanced)')])).toBe('Daniel (Enhanced)');
    expect(top([gb('espeak-ng en-gb'), v('Samantha (Enhanced)', 'en-US')])).toBe('Samantha (Enhanced)');
    expect(top([gb('Microsoft Hazel Desktop - English (United Kingdom)'), v('Plain', 'en-US')])).toBe('Plain');
    expect(names(rankVoices([gb('Zarvox'), gb('espeak-ng'), gb('Microsoft Hazel Desktop'), v('Plain', 'en-US')], GB))).toEqual(['Plain', 'Microsoft Hazel Desktop', 'espeak-ng', 'Zarvox']);
  });
  it('Sonia (Natural) beats everything with network consent; the best local en-GB female wins without it', () => {
    const list = [gb('Microsoft Sonia Online (Natural) - English (United Kingdom)', false), gb('Microsoft Libby'), gb('Daniel (Enhanced)'), gb('Google UK English Female', false)];
    expect(top(list)).toBe('Microsoft Sonia Online (Natural) - English (United Kingdom)');
    expect(top(list.filter((x) => x.localService))).toBe('Microsoft Libby');
  });
  it('without en-GB voices it falls back to the best English voice', () => {
    expect(top([v('Plain', 'en-US'), v('Samantha (Enhanced)', 'en-US'), v('Google Deutsch', 'de-DE', false)])).toBe('Samantha (Enhanced)');
  });
});
