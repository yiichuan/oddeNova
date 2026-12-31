import { describe, expect, it } from 'vitest';
import { translateAbc } from '../abc-score';
import { bodyNotes, readChain, readTrack, sameBody, setNoteValues } from '../track-model';

const ABC = [
  'M:4/4', 'L:1/8', 'Q:1/4=90', 'K:Bb',
  'V:RH sound=gm_piano gain=0.7 room=0.3',
  '!mf! z2 D2 F2 (3DCB, | c4- c2 [DF]2 | !p! e8- | e2 z2 !>!d4 |',
].join('\n');
const translation = translateAbc(ABC);
const RH = translation.tracks[0].code;

describe('readTrack', () => {
  it('reads back the notes the translation wrote, with their per-note values', () => {
    const track = readTrack(RH)!;
    const notes = bodyNotes(track.body);
    expect(notes.map(note => [note.at, note.length, note.pitches])).toEqual(
      translation.notes.map(note => [expect.closeTo(note.at, 9), expect.closeTo(note.length, 9), note.pitches]),
    );
    // A pickup rest, a triplet, a tie over a bar line and a chord all come through.
    expect(notes[3].length).toBeCloseTo(1 / 12, 9);
    expect(notes[6]).toMatchObject({ pitches: ['D4', 'F4'] });
    expect(notes[7]).toMatchObject({ pitches: ['Eb5'], at: 2, length: 1.25 });
    expect(notes[0].values.velocity).toBeGreaterThan(0);
    expect(track.body.calls.map(call => call.name)).toEqual(['s', 'gain', 'room']);
    expect(track.wrapper).toEqual([]);
  });

  it('tells the calls chained on after the score\'s own from the body', () => {
    const track = readTrack(`${RH}\n  .late(1/8)\n  .jux(rev)`, 3)!;
    expect(track.wrapper.map(call => call.name)).toEqual(['late', 'jux']);
    expect(track.wrapperText).toBe('.late(1/8) .jux(rev)');
    expect(`${track.bodyText} ${track.wrapperText}`).toBe(readChain(`${RH}.late(1/8).jux(rev)`)!.text.replace(').late', ') .late').replace(').jux', ') .jux'));
  });

  it('reads nothing from code that is not in the score\'s shape', () => {
    expect(readTrack('n("0 2 4").scale("C:major")')).toBeUndefined();
    expect(readTrack(RH.replace('D4@3', '<D4 F4>@3'))).toBeUndefined();
    expect(readTrack(RH.replace(/ {2}\.velocity\([\s\S]*?\.slow\(4\)\)\n/, ''))).toBeUndefined();
  });
});

describe('sameBody', () => {
  it('ignores layout and comments but not what plays', () => {
    const a = readTrack(RH)!.body;
    expect(sameBody(a, readTrack(`// a note\n${RH.replace(/\n {2}/g, '\n      ')}`)!.body)).toBe(true);
    expect(sameBody(a, readTrack(RH.replace('C5@9', 'D5@9'))!.body)).toBe(false);
    expect(sameBody(a, readTrack(RH.replace('.room(0.3)', '.room(0.4)'))!.body)).toBe(false);
    const velocity = RH.match(/\.velocity\(`\s*(\S+)/)![1];
    expect(sameBody(a, readTrack(RH.replace(`velocity(\`\n  ${velocity}`, `velocity(\`\n  0.99${velocity.replace(/^[\d.]+/, '')}`))!.body)).toBe(true);
  });
});

describe('setNoteValues', () => {
  it('sets one note\'s value in place, keeping the layout', () => {
    const set = setNoteValues(RH, [{ at: 2, field: 'velocity', value: 0.9 }])!;
    expect(set.split('\n').length).toBe(RH.split('\n').length);
    const notes = bodyNotes(readTrack(set)!.body);
    expect(notes.find(note => note.at === 2)!.values.velocity).toBe(0.9);
    expect(bodyNotes(readTrack(RH)!.body).filter(note => note.at !== 2))
      .toEqual(notes.filter(note => note.at !== 2));
    expect(setNoteValues(RH, [{ at: 0.3, field: 'velocity', value: 0.9 }])).toBeUndefined();
  });
});
