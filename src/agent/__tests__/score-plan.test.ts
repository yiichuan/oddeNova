import { describe, expect, it } from 'vitest';
import { PlanError, bassTones, checkPlan, harmonyCells, parsePlan } from '../score-plan';
import { translateAbc } from '../abc-score';

const PLAN = {
  motif: { contour: '上行三度后级进回落', rhythm: '短短长', character: '温柔' },
  sections: [
    { name: 'A', bars: 2, energy: 3, development: 'new' },
    { name: 'A2', bars: 2, energy: 4, development: 'vary', note: '提高三度' },
  ],
  harmony: '| C | Am | F G | C |',
};

// Bass on each downbeat: C, A, F, C — matching the grid above.
const SCORE = 'M:4/4\nL:1/8\nK:C\nV:rh\nE2 G2 E4 | C2 E2 A4 | F2 A2 G2 B2 | c8 |]\nV:lh\nC,8 | A,,8 | F,,4 G,,4 | C,8 |]';

const sorted = (set: Set<number> | undefined) => [...(set ?? [])].sort((a, b) => a - b);

describe('parsePlan', () => {
  it('reads a complete plan and trims its text', () => {
    const plan = parsePlan({ ...PLAN, harmony: `  ${PLAN.harmony}  ` });
    expect(plan.sections.map(section => [section.name, section.bars, section.development])).toEqual([['A', 2, 'new'], ['A2', 2, 'vary']]);
    expect(plan.sections[1].note).toBe('提高三度');
    expect(plan.harmony).toBe(PLAN.harmony);
  });

  it('says what is missing or malformed', () => {
    expect(() => parsePlan(null)).toThrow(PlanError);
    expect(() => parsePlan({ ...PLAN, motif: { contour: 'x' } })).toThrow(/motif needs contour and rhythm/);
    expect(() => parsePlan({ ...PLAN, sections: [] })).toThrow(/at least one section/);
    expect(() => parsePlan({ ...PLAN, sections: [{ name: 'A', bars: 2.5, energy: 3, development: 'new' }] })).toThrow(/whole number/);
    expect(() => parsePlan({ ...PLAN, sections: [{ name: 'A', bars: 2, energy: 11, development: 'new' }] })).toThrow(/energy must be 0–10/);
    expect(() => parsePlan({ ...PLAN, sections: [{ name: 'A', bars: 2, energy: 3, development: 'remix' }] })).toThrow(/development must be one of repeat/);
    expect(() => parsePlan({ ...PLAN, harmony: '' })).toThrow(/bar by bar/);
  });
});

describe('chord symbols', () => {
  it('splits the grid into one cell per bar', () => {
    expect(harmonyCells('| Am7 | F G |  N.C. |')).toEqual(['Am7', 'F G', 'N.C.']);
  });

  it('knows the tones a bass may sit on', () => {
    expect(sorted(bassTones('C'))).toEqual([0, 4, 7]);
    expect(sorted(bassTones('Am7'))).toEqual([0, 4, 7, 9]); // A C E G
    expect(sorted(bassTones('Cmaj7'))).toEqual([0, 4, 7, 11]);
    expect(sorted(bassTones('Bm7b5'))).toEqual([2, 5, 9, 11]); // B D F A
    expect(sorted(bassTones('Bdim7'))).toEqual([2, 5, 8, 11]); // B D F Ab
    expect(sorted(bassTones('Gsus4'))).toEqual([0, 2, 7]);
    expect(sorted(bassTones('Cadd9'))).toEqual([0, 4, 7]); // no seventh from an added ninth
    expect(sorted(bassTones('F/G'))).toEqual([7]);
    expect(bassTones('IV')).toBeUndefined();
  });
});

describe('checkPlan', () => {
  it('finds nothing to report when the score follows its plan', () => {
    expect(checkPlan(parsePlan(PLAN), translateAbc(SCORE), true)).toEqual([]);
  });

  it('reports a section table that does not add up to the score', () => {
    const plan = parsePlan({ ...PLAN, sections: [{ name: 'A', bars: 3, energy: 3, development: 'new' }] });
    expect(checkPlan(plan, translateAbc(SCORE), false)).toEqual([
      "The plan's sections add up to 3 bars but the score has 4: make them agree.",
    ]);
  });

  it('reports a harmony grid with the wrong number of bars', () => {
    const plan = parsePlan({ ...PLAN, harmony: '| C | Am | F |' });
    expect(checkPlan(plan, translateAbc(SCORE), false)[0]).toMatch(/has 3 cells but the score has 4 bars/);
  });

  it('reports downbeats whose bass is not in the planned chord, and accepts a slash chord for an inversion', () => {
    const plan = parsePlan({ ...PLAN, harmony: '| C | G | F G | C |' });
    expect(checkPlan(plan, translateAbc(SCORE), false)[0]).toMatch(/2: G \/ A2/);
    const inverted = parsePlan({ ...PLAN, harmony: '| C | F/A | F G | C |' });
    expect(checkPlan(inverted, translateAbc(SCORE), false)).toEqual([]);
  });

  it('lets a grid skip the pickup bar, and skips bars marked N.C. or under a rest', () => {
    const score = 'M:4/4\nL:1/8\nK:C\nV:a\nG2 | C8 | z8 | E8 |]';
    expect(translateAbc(score).pickup).toBe(true);
    const plan = parsePlan({ ...PLAN, sections: [{ name: 'A', bars: 3, energy: 3, development: 'new' }], harmony: '| C | N.C. | Am |' });
    expect(checkPlan(plan, translateAbc(score), false)).toEqual([]);
  });
});
