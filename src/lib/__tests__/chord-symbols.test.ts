import { beforeAll, describe, expect, it } from 'vitest';
import { chordTokens, findUnknownChords, type VoicingRegistry } from '../chord-symbols';

let registry: VoicingRegistry;

beforeAll(async () => {
  registry = (await import('@strudel/tonal')).voicingRegistry as VoicingRegistry;
});

describe('chordTokens', () => {
  it('drops mini-notation operators, rests and brackets', () => {
    expect(chordTokens('<Fm9!2 [Db^7 Ab^7]@2 ~ Eb*2>')).toEqual(['Fm9', 'Db^7', 'Ab^7', 'Eb']);
  });
});

describe('findUnknownChords', () => {
  const piece = (chords: string, dict = '.dict("ireal")') => `let chords = chord("${chords}")${dict}\n$: n("0 1 2").set(chords).voicing()`;

  it('reports maj7, which Strudel does not define, with the iReal form', () => {
    expect(findUnknownChords(piece('<Fm9 Dbmaj7 Abmaj7 Eb>'), registry)).toEqual([
      { chord: 'Dbmaj7', dictionary: 'ireal', suggestion: 'Db^7' },
      { chord: 'Abmaj7', dictionary: 'ireal', suggestion: 'Ab^7' },
    ]);
  });

  it('accepts the names Strudel defines and rejects other spellings', () => {
    expect(findUnknownChords(piece('<Fm9 Db^7 DbM7 C-7 Cm7 Bo7 Gsus G7sus Bbm7b5 Bbh7 Eb>'), registry)).toEqual([]);
    expect(findUnknownChords(piece('<Cmin7 Bdim7 Gsus4>'), registry)).toEqual([
      { chord: 'Cmin7', dictionary: 'ireal', suggestion: 'C-7' },
      { chord: 'Bdim7', dictionary: 'ireal', suggestion: 'Bo7' },
      { chord: 'Gsus4', dictionary: 'ireal', suggestion: 'Gsus' },
    ]);
  });

  it('reports lowercase roots and nonsense symbols', () => {
    expect(findUnknownChords(piece('<am7 Cfoo>'), registry)).toEqual([
      { chord: 'am7', dictionary: 'ireal', suggestion: 'Am7' },
      { chord: 'Cfoo', dictionary: 'ireal' },
    ]);
  });

  it('checks each chord pattern against its own dictionary', () => {
    const code = 'let a = chord("<C^7 Dm7>").dict("lefthand")\nlet b = chord("<C^7 Dm7>").dict("triads")\n$: a.voicing()\n$: b.voicing()';
    expect(findUnknownChords(code, registry).map(({ chord, dictionary }) => `${chord}@${dictionary}`)).toEqual(['C^7@triads', 'Dm7@triads']);
  });

  it('ignores chords that are never voiced', () => {
    expect(findUnknownChords('$: chord("<Cfoo>").rootNotes(2).note()', registry)).toEqual([]);
  });
});
