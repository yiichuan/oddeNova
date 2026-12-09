import { describe, expect, it } from 'vitest';
import { translateAbc } from '../abc-score';
import { layerName } from '../abc-score';
import { readScore, voiceBars } from '../score-readout';

describe('readScore', () => {
  it('reads each voice back as pitch names with octave and lengths in beats', () => {
    const score = translateAbc('M:3/4\nL:1/8\nK:C\nV:RH\nz2 E G B2 | A4 z2 |]\nV:LH\nC,2 G,2 E,2 | [A,,E,]6 |]');
    expect(readScore(score, false)).toEqual([
      'Lengths in quarter notes (3 per bar), one when not written; C4 is middle C; z is a rest, ~ a note held over from the bar before, % repeats the bar above.',
      'RH: range E4–B4, highest B4 (bar 1, once), ends on A4 (bar 2); leaps wider than a fifth: none',
      '  1| z E4:½ G4:½ B4',
      '  2| A4:2 z',
      'LH: range A2–G3, highest G3 (bar 1, once), ends on [A2 E3] (bar 2); leaps wider than a fifth: none',
      '  1| C3 G3 E3',
      '  2| [A2 E3]:3',
    ]);
  });

  it('shows the octave a note was written in, and the wide leaps it makes', () => {
    // Written as A4 C5 D5 E5 | D5 B4 G4 but with lower-case a, b and g: an octave too high.
    const [, shape, first, second] = readScore(translateAbc('M:4/4\nL:1/8\nK:C\nV:RH\nA2 c2 d2 e2 | d2 b2 g2 z2 |]'), true);
    expect(first).toBe('  1| A4 C5 D5 E5');
    expect(second).toBe('  2| D5 B5 G5 z');
    expect(shape).toBe('RH：音域 A4–B5，最高音 B5（第 2 小节，共 1 次），结束在 G5（第 2 小节）；大于五度的跳进：第 2 小节 D5→B5（上行 9 个半音）');
  });

  it('marks notes held over a bar line and bars that repeat', () => {
    const lines = readScore(translateAbc('M:4/4\nL:1/8\nK:C\nV:m\nC2 E2 G4- | G4 E4 | C8 | C8 |]'), false);
    expect(lines.slice(2)).toEqual(['  1| C4 E4 G4:4', '  2| ~ E4:2', '  3| C4:4', '  4| %']);
  });

  it('reads the shape of the tune only, and says how often the line reaches its high point', () => {
    const score = translateAbc('M:4/4\nL:1/8\nK:C\nV:mel\nc2 e2 g2 e2 | g4 c4 |]\nV:LH\nC,2 C2 C,2 C2 | C,2 G,2 C4 |]');
    const lines = readScore(score, false, 'MEL');
    expect(lines[1]).toBe('mel: range C5–G5, highest G5 (bars 1, 2, 2 times), ends on C5 (bar 2); leaps wider than a fifth: none');
    // The accompaniment's octave leaps are how it moves, not news about the tune.
    expect(lines[4]).toBe('LH: range C3–C4, ends on C4 (bar 2)');
    // A resend of the accompaniment alone is still read as accompaniment.
    expect(readScore(translateAbc('M:4/4\nL:1/8\nK:C\nV:LH\nC,2 C2 C,2 C2 |]'), false, 'MEL')[1]).toBe('LH: range C3–C4, ends on C4 (bar 1)');
  });

  it('gives each voice\'s bars by layer name, to compare one version with the next', () => {
    const score = translateAbc('M:4/4\nL:1/8\nK:C\nV:mel\nc2 e2 g2 e2 | g4 c4 |]');
    expect(voiceBars(score, layerName)).toEqual({ MEL: ['C5 E5 G5 E5', 'G5:2 C5:2'] });
  });
});
