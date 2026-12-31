import { describe, expect, it } from 'vitest';
import { instrumentationSections } from '../arrangement-sections';

const every = (from: number, to: number, step = 1) =>
  Array.from({ length: Math.ceil((to - from) / step) }, (_, index) => ({ begin: from + index * step, end: from + index * step + 0.25 }));

describe('instrumentationSections', () => {
  it('finds intro, body and outro from which tracks sound', () => {
    const events = new Map([
      ['drums', every(0, 32)],
      ['bass', every(8, 24)],
      ['pad', every(8, 24)],
    ]);
    expect(instrumentationSections(events, 32)).toEqual([
      { start: 0, end: 8, tracks: ['drums'] },
      { start: 8, end: 24, tracks: ['drums', 'bass', 'pad'] },
      { start: 24, end: 32, tracks: ['drums'] },
    ]);
  });

  it('folds fills and brief drop-outs shorter than 4 cycles into their neighbours', () => {
    const events = new Map([
      ['drums', [...every(0, 15), ...every(16, 32)]], // one-cycle break at 15
      ['crash', every(0, 32, 8)], // one hit every 8 cycles
    ]);
    expect(instrumentationSections(events, 32)).toEqual([{ start: 0, end: 32, tracks: ['drums', 'crash'] }]);
  });

  it('counts a held note as sounding across the cycles it spans', () => {
    const events = new Map([
      ['pad', [{ begin: 0, end: 16 }]],
      ['drums', every(4, 16)],
    ]);
    expect(instrumentationSections(events, 16)).toEqual([
      { start: 0, end: 4, tracks: ['pad'] },
      { start: 4, end: 16, tracks: ['pad', 'drums'] },
    ]);
  });

  it('a loop that never changes is one section', () => {
    expect(instrumentationSections(new Map([['a', every(0, 4)]]), 4)).toEqual([{ start: 0, end: 4, tracks: ['a'] }]);
    expect(instrumentationSections(new Map(), 0)).toEqual([]);
  });

  it('keeps a track in its section through pauses shorter than 4 cycles', () => {
    // A chord track that sounds two cycles out of every four (the others hit
    // chords it cannot voice) must not break the form into flicker.
    const chordsOnly = (from: number, to: number) => every(from, to).filter(({ begin }) => Math.floor(begin) % 4 === 0 || Math.floor(begin) % 4 === 3);
    const events = new Map([
      ['kick', every(0, 24)],
      ['pad', chordsOnly(4, 32)],
      ['lead', every(26, 32)],
    ]);
    // The 2-cycle stretch 24–26 with the pad alone differs from both neighbours
    // by one track; it opens the section after it, as an entrance would.
    expect(instrumentationSections(events, 32).map(({ start, end, tracks }) => [start, end, tracks])).toEqual([
      [0, 4, ['kick']],
      [4, 24, ['kick', 'pad']],
      [24, 32, ['pad', 'lead']],
    ]);
  });

  it('moves an edge off a held note to the nearest cycle that cuts none', () => {
    // A storm plays 16–21 and birds enter at 25, but the pad holds two-cycle
    // chords and the wind four-cycle swells: 21 moves back to 20, 25 to 24.
    const events = new Map([
      ['pad', Array.from({ length: 16 }, (_, index) => ({ begin: index * 2, end: index * 2 + 2 }))],
      ['wind', Array.from({ length: 8 }, (_, index) => ({ begin: index * 4, end: index * 4 + 4 }))],
      ['storm', every(16, 21)],
      ['birds', every(25, 32)],
    ]);
    expect(instrumentationSections(events, 32).map(({ start, end }) => [start, end])).toEqual([
      [0, 16],
      [16, 20],
      [20, 24],
      [24, 32],
    ]);
  });

  it('leaves an edge where it is when every nearby cycle cuts a note', () => {
    const events = new Map([
      ['drone', [{ begin: 0, end: 16 }]],
      ['drums', every(4, 16)],
    ]);
    expect(instrumentationSections(events, 16).map(({ start, end }) => [start, end])).toEqual([[0, 4], [4, 16]]);
  });

  it('ignores a note that runs past an edge by less than the trim the arrange view allows', () => {
    const events = new Map([
      ['keys', [...every(0, 8), { begin: 7.9, end: 8 + 1 / 128 }]],
      ['drums', every(8, 16)],
    ]);
    expect(instrumentationSections(events, 16).map(({ start, end }) => [start, end])).toEqual([[0, 8], [8, 16]]);
  });
});
