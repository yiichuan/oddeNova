import { describe, expect, it } from 'vitest';
import { translateAbc } from '../abc-score';
import { parsePlan } from '../score-plan';
import { checkTonality } from '../score-tonality';

const plan = (harmony: string, bars: number) => parsePlan({
  motif: { contour: '级进', rhythm: '长短' }, sections: [{ name: 'A', bars, energy: 3, development: 'new' }], harmony,
});

describe('checkTonality', () => {
  it('passes a melody that stays in key and lands strong beats on the planned chords', () => {
    const score = translateAbc('M:4/4\nL:1/8\nK:Am\nV:m\nA2 B c e2 d c B | ^G4 B2 e2 | A8 |]');
    expect(checkTonality(score, plan('| Am | E7 | Am |', 3), true)).toEqual([]);
  });

  it('names out-of-key notes the plan does not explain, but lets short chromatic passing notes and borrowed chords through', () => {
    const score = translateAbc('M:4/4\nL:1/8\nK:C\nV:m\nC2 D ^D E4 | _A4 G4 | F4 ^F4 | C8 |]');
    const [warning] = checkTonality(score, plan('| C | Fm | F | C |', 4), false);
    expect(warning).toMatch(/outside the key/);
    expect(warning).toContain('m 3: F#4');
    expect(warning).not.toContain('D#');
    expect(warning).not.toContain('Ab');
  });

  it('names long strong-beat notes outside the planned chord that no step joins to the notes around them', () => {
    const score = translateAbc('M:4/4\nL:1/8\nK:C\nV:m\nC2 A2 D4 | G8 |]');
    expect(checkTonality(score, plan('| C | G |', 2), true)).toEqual([
      expect.stringContaining('m 1: C / D4'),
    ]);
  });

  it('hears appoggiaturas, suspensions and passing notes on strong beats as embellishments', () => {
    const appoggiatura = translateAbc('M:4/4\nL:1/8\nK:C\nV:m\nD4 C4 | G8 |]');
    expect(checkTonality(appoggiatura, plan('| C | G |', 2), true)).toEqual([]);
    const suspension = translateAbc('M:4/4\nL:1/8\nK:C\nV:m\nc8 | c4 B4 |]');
    expect(checkTonality(suspension, plan('| C | G |', 2), true)).toEqual([]);
    const passing = translateAbc('M:4/4\nL:1/8\nK:C\nV:m\nE2 G2 A2 B2 | c8 |]');
    expect(checkTonality(passing, plan('| C | C |', 2), true)).toEqual([]);
  });

  it('checks only the key when there is no plan', () => {
    const score = translateAbc('M:3/4\nL:1/8\nK:G\nV:m\nG2 B2 =F2 | G6 |]');
    expect(checkTonality(score, undefined, false)).toEqual([expect.stringContaining('m 1: F4')]);
  });
});

describe('checkTonality with a form plan', () => {
  it('checks only the key when the plan gives no harmony', () => {
    const score = translateAbc('M:4/4\nL:1/8\nK:C\nV:m\nC2 A2 D4 | ^F8 |]');
    const formOnly = parsePlan({ form: [{ name: 'A', bars: 2 }] });
    expect(checkTonality(score, formOnly, false)).toEqual([expect.stringContaining('m 2: F#4')]);
  });
});
