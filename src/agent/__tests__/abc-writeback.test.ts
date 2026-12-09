import { describe, expect, it } from 'vitest';
import { translateAbc } from '../abc-score';
import { abcLength, carryOverrides, syncScore, voiceBarsOf, writeBars } from '../abc-writeback';
import { parseScore } from '../parser';
import { recordScore, type ScoreSource } from '../score-source';
import { bodyNotes, readTrack, type TrackNote } from '../track-model';

const ABC = [
  'T:雨意', 'M:4/4', 'L:1/8', 'Q:1/4=90', 'K:Bb',
  'V:RH sound=gm_piano gain=0.7 room=0.3',
  '!mf! B2 d2 f2 d2 | c4 e2 d2 | !<(! B2 A2 G2 F2- | F6 !<)! z2 |',
  'V:LH sound=gm_acoustic_bass gain=0.8',
  'B,,8 | F,,8 | E,,8 | B,,8 |',
].join('\n');

function piece(tracks: { code: string }[]): string {
  const indent = (text: string) => text.split('\n').map(line => (line ? `  ${line}` : line)).join('\n');
  return ['setcpm(22.5)', '', 'stack(', tracks.map(track => indent(track.code)).join(',\n\n'), ')'].join('\n');
}

const translation = translateAbc(ABC);
const source = recordScore(undefined, { abc: ABC }, translation.tracks)!;
const RH = translation.tracks[0].code;
const LH = translation.tracks[1].code;

/** The piece with the RH layer's code changed. */
const withRH = (code: string) => piece([{ code }, { code: LH }]);

function notesOf(code: string, layer: string): TrackNote[] {
  const found = parseScore(code).layers.find(item => item.name === layer)!;
  return bodyNotes(readTrack(found.source)!.body);
}

describe('abcLength', () => {
  it('writes lengths as ABC does', () => {
    expect([1, 2, 1.5, 0.5, 0.25, 2 / 3, 3].map(abcLength)).toEqual(['', '2', '3/2', '/2', '/4', '2/3', '3']);
  });
});

describe('writeBars', () => {
  const header = { M: '4/4', L: '1/8', K: 'Bb' };
  const note = (at: number, length: number, ...pitches: string[]): TrackNote => ({ at, length, pitches, values: {} });

  it('spells pitches against the key and the bar\'s own accidentals', () => {
    // Eb5 in Bb needs no accidental: the slip the trace made was writing it an octave low.
    expect(writeBars([note(0, 0.25, 'Eb5'), note(0.25, 0.25, 'Eb4'), note(0.5, 0.25, 'E4'), note(0.75, 0.25, 'E4')], 0, 1, header))
      .toEqual(['e2 E2 =E2 E2']);
    expect(writeBars([note(0, 0.5, 'F#4'), note(0.5, 0.5, 'F#4')], 0, 2, header)).toEqual(['^F4 F4', 'z8']);
  });

  it('writes octaves, rests, chords and ties over the bar line', () => {
    expect(writeBars([note(0.25, 1, 'D4', 'F4'), note(1.5, 0.5, 'Bb2')], 0, 2, { M: '4/4', L: '1/8', K: 'C' }))
      .toEqual(['z2 [DF]6-', '[DF]2 z2 _B,,4']);
    expect(writeBars([note(0, 1, 'C6')], 0, 1, { M: '4/4', L: '1/8', K: 'C' })).toEqual(["c'8"]);
  });

  it('writes a triplet as fractional lengths', () => {
    expect(writeBars([note(0, 1 / 12, 'C4'), note(1 / 12, 1 / 12, 'D4'), note(1 / 6, 1 / 12, 'E4')], 0, 1, { M: '4/4', L: '1/8', K: 'C' }))
      .toEqual(['C2/3 D2/3 E2/3 z6']);
  });
});

describe('voiceBarsOf', () => {
  it('finds each bar of a voice\'s text', () => {
    const voice = 'V:RH sound=gm_piano\n!mf! B2 d2 | c4 e4 |\n"Gm" G8 |';
    const layout = voiceBarsOf(voice)!;
    expect(layout.bars.map(bar => voice.slice(bar.start, bar.end).trim())).toEqual(['!mf! B2 d2', 'c4 e4', '"Gm" G8']);
  });

  it('leaves voices with repeats or inline changes to the code', () => {
    expect(voiceBarsOf('V:A\n|: C8 :|')).toBeUndefined();
    expect(voiceBarsOf('V:A\nC8 | [K:G] D8 |')).toBeUndefined();
    expect(voiceBarsOf('V:A\nZ4 |')).toBeUndefined();
  });
});

describe('syncScore', () => {
  it('keeps layers that read as the score made them', () => {
    const result = syncScore(source, piece(translation.tracks));
    expect(result.layers).toEqual({ RH: { kind: 'kept' }, LH: { kind: 'kept' } });
    expect(result.source).toEqual(source);
  });

  it('keeps calls chained on after the score\'s code in the code', () => {
    const result = syncScore(source, withRH(`${RH}\n  .late(1/8)`));
    expect(result.layers.RH).toEqual({ kind: 'wrapped', wrapper: '.late(1/8)' });
    expect(result.source!.voices).toEqual(source.voices);
  });

  it('writes a changed note back into its bar, the other bars as written', () => {
    // The user lowers the e in bar 2 an octave.
    const edited = RH.replace('Eb5', 'Eb4');
    expect(edited).not.toBe(RH);
    const result = syncScore(source, withRH(edited));
    expect(result.layers.RH).toMatchObject({ kind: 'written-back', bars: [2], attributes: [] });
    expect(result.source!.voices.RH).toBe('V:RH sound=gm_piano gain=0.7 room=0.3\n!mf! B2 d2 f2 d2 | c4 E2 d2 | !<(! B2 A2 G2 F2- | F6 !<)! z2 |');
    // Translated again, the score plays what the code plays.
    const again = translateAbc([ABC.split('\nV:RH')[0], result.source!.voices.RH].join('\n'));
    expect(bodyNotes(readTrack(again.tracks[0].code)!.body).map(note => note.pitches))
      .toEqual(notesOf(withRH(edited), 'RH').map(note => note.pitches));
  });

  it('keeps a hand-set velocity as an override, the score unchanged', () => {
    const velocities = RH.match(/\.velocity\(`\n {2}(\S+)/)!;
    const edited = RH.replace(`.velocity(\`\n  ${velocities[1]}`, `.velocity(\`\n  0.95${velocities[1].replace(/^[\d.]+/, '')}`);
    const result = syncScore(source, withRH(edited));
    expect(result.layers.RH).toMatchObject({ kind: 'written-back', bars: [], overrides: 1 });
    expect(result.source!.voices.RH).toBe(source.voices.RH);
    expect(result.source!.overrides!.RH).toEqual([{ at: 0, field: 'velocity', value: 0.95 }]);
  });

  it('writes a changed sound or effect onto the V: line', () => {
    const result = syncScore(source, withRH(RH.replace('.room(0.3)', '.room(0.5)').replace('.gain(0.7)', '.gain(0.6)')));
    expect(result.layers.RH).toMatchObject({ kind: 'written-back', attributes: ['gain', 'room'] });
    expect(result.source!.voices.RH.split('\n')[0]).toBe('V:RH sound=gm_piano gain=0.6 room=0.5');
  });

  it('writes notes back and keeps the wrapper in one go', () => {
    const result = syncScore(source, withRH(`${RH.replace('Eb5', 'Eb4')}\n  .late(1/8)`));
    expect(result.layers.RH).toMatchObject({ kind: 'written-back', bars: [2], wrapper: '.late(1/8)' });
  });

  it('leaves a layer the score cannot hold to the code, and only that layer', () => {
    const result = syncScore(source, withRH(RH.replace('Eb5', '<Eb5 F5>')));
    expect(result.layers).toEqual({ RH: { kind: 'left', reason: 'shape' }, LH: { kind: 'kept' } });
    expect(Object.keys(result.source!.voices)).toEqual(['LH']);
    expect(Object.keys(result.source!.generated)).toEqual(['LH']);
  });

  it('forgets layers the code no longer has', () => {
    const result = syncScore(source, piece([{ code: LH }]));
    expect(Object.keys(result.source!.generated)).toEqual(['LH']);
  });

  it('records the synced code, so the next run sees it as the score\'s', () => {
    const code = withRH(RH.replace('Eb5', 'Eb4'));
    const synced = syncScore(source, code).source as ScoreSource;
    expect(syncScore(synced, code).layers.RH).toEqual({ kind: 'kept' });
  });
});

describe('carryOverrides', () => {
  const overrides = [{ at: 0, field: 'velocity' as const, value: 0.95 }, { at: 1, field: 'velocity' as const, value: 0.4 }];

  it('keeps values on notes in bars a rewrite left alone and drops those in rewritten bars', () => {
    // Bar 2 is rewritten; bar 1 keeps its notes.
    const rewritten = translateAbc(ABC.replace('c4 e2 d2', 'c4 d2 c2')).tracks[0].code;
    const carried = carryOverrides(RH, rewritten, overrides);
    expect(carried).toMatchObject({ kept: [overrides[0]], dropped: 1 });
    expect(bodyNotes(readTrack(carried.code)!.body)[0].values.velocity).toBe(0.95);
  });

  it('leaves the code alone when there is nothing to carry', () => {
    expect(carryOverrides(RH, LH, undefined)).toEqual({ code: LH, kept: [], dropped: 0 });
  });
});

describe('taking layers into the score', () => {
  it('builds a score for a piece kept without one, playing exactly what the code plays', () => {
    const code = `// 雨意 | BPM: 90 | 4/4\n${piece(translation.tracks)}`;
    const result = syncScore(undefined, code);
    expect(result.layers).toEqual({ RH: { kind: 'adopted' }, LH: { kind: 'adopted' } });
    const built = result.source!;
    expect(built.header).toEqual({ M: '4/4', L: '1/8', K: 'Bb' });
    expect(built.voices.RH).toBe('V:RH sound=gm_piano gain=0.7 room=0.3\nB2 d2 f2 d2 | c4 e2 d2 | B2 A2 G2 F2- | F6 z2 |');
    expect(built.voices.LH).toBe('V:LH sound=gm_acoustic_bass gain=0.8\nB,,8 | F,,8 | E,,8 | B,,8 |');
    // The dynamics marks are gone from the text, so the velocities they gave are kept note by note.
    expect(built.overrides?.RH?.length).toBeGreaterThan(0);
    // The next run finds the code as the built score has it.
    expect(syncScore(built, code).layers).toEqual({ RH: { kind: 'kept' }, LH: { kind: 'kept' } });
  });

  it('writes a layer out again as a whole voice when its bars cannot take the edit', () => {
    // Removing a call the score produced leaves the V: line nothing to say it with, so the voice is written again.
    const result = syncScore(source, withRH(RH.replace(/\n\s*\.room\(0\.3\)/, '')));
    expect(result.layers.RH).toMatchObject({ kind: 'written-back' });
    expect(result.source!.voices.RH.split('\n')[0]).toBe('V:RH sound=gm_piano gain=0.7');
  });
});

describe('values the user left alone', () => {
  // trace-13: the user lowered two notes of bar 1 an octave and touched no velocity.
  const MELODY = [
    'T:小段旋律', 'M:4/4', 'L:1/8', 'Q:1/4=84', 'K:F',
    'V:MELODY sound=steinway gain=0.8 room=0.2',
    '!mp! F3 A c2 A2 | G3 A B2 G2 | A3 B c2 d2 | d3 c B2 z2 |',
    '!<(! F3 A c2 d2 | c3 d e2 c2 !<)! | !>(! d3 c A2 G2 | A2 G2 F4 !>)! |]',
  ].join('\n');
  const melody = translateAbc(MELODY);
  const kept = recordScore(undefined, { abc: MELODY }, melody.tracks)!;
  const code = melody.tracks[0].code;

  it('are not kept as per-note values when the new performance only nudges them', () => {
    const edited = code.replace('F4@3 A4 C5@2', 'F4@3 A3 C3@2');
    expect(edited).not.toBe(code);
    const result = syncScore(kept, piece([{ code: edited }]));
    expect(result.layers.MELODY).toMatchObject({ kind: 'written-back', bars: [1], overrides: 0 });
    expect(result.source!.overrides).toBeUndefined();
  });
});
