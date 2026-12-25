import { describe, expect, it } from 'vitest';
import { PlanError, bassTones, checkMelody, checkPlan, compareMotif, describePlanDecisions, harmonyCells, parsePlan } from '../score-plan';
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
  it('normalizes musical accidentals only in pitch and chord fields', () => {
    const melody = { voice: 'rh', outline: '| B♭4 | F♯5 | G4 | C5 |' };
    const parsed = parsePlan({ ...PLAN, melody, harmony: '| B♭ | F♯m | G | C |' });
    expect(parsed.melody?.outline).toBe('| Bb4 | F#5 | G4 | C5 |');
    expect(parsed.harmony).toBe('| Bb | F#m | G | C |');
    const form = [{ name: 'F♯', bars: 1 }];
    const lead = (note: string) => parsePlan({ form, lead: { voice: 'rh', anchors: [{ bar: 1, note }] } });
    expect(lead('F♯4').melody?.anchors).toEqual([{ bar: 1, note: 'F#4' }]);
    expect(lead('B♭4').sections[0].name).toBe('F♯');
    expect(() => lead('B♭')).toThrow(/anchors/);
  });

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

describe('plan.melody', () => {
  const withMelody = (outline: string, voice = 'RH') => parsePlan({ ...PLAN, melody: { voice, outline } });

  it('reads the outline and refuses pitches without an octave', () => {
    expect(withMelody(' | E4 | A4 | G4 | C5 | ').melody).toEqual({ voice: 'RH', outline: '| E4 | A4 | G4 | C5 |' });
    expect(() => withMelody('| E | A4 | G4 | C5 |')).toThrow(/E cannot be read/);
    expect(() => parsePlan({ ...PLAN, melody: { voice: 'rh' } })).toThrow(/needs voice .* and outline/);
    expect(parsePlan(PLAN).melody).toBeUndefined();
  });

  it('finds nothing when the line passes through its outline, a held note and "-" included', () => {
    expect(checkPlan(withMelody('| E4 | C4 A4 | - | C5 |'), translateAbc(SCORE), true)).toEqual([]);
    const held = translateAbc('M:4/4\nL:1/8\nK:C\nV:rh\nc8- | c4 B4 |]');
    expect(checkMelody({ voice: 'rh', outline: '| C5 | C5 B4 |' }, held, true)).toEqual([]);
  });

  it('names bars where the line misses its outline, with what plays there instead', () => {
    const [warning] = checkMelody({ voice: 'rh', outline: '| E5 | A4 | G4 | C5 |' }, translateAbc(SCORE), false);
    expect(warning).toContain('1: E5 / E4 G4 E4');
    expect(warning).not.toContain('2:');
  });

  it('says when the voice is missing or the outline has the wrong number of cells', () => {
    expect(checkMelody({ voice: 'lead', outline: '| E4 | A4 | G4 | C5 |' }, translateAbc(SCORE), false)).toEqual([
      expect.stringContaining('names voice lead'),
    ]);
    expect(checkMelody({ voice: 'rh', outline: '| E4 | A4 |' }, translateAbc(SCORE), false)).toEqual([
      expect.stringContaining('2 cells but the score has 4 bars'),
    ]);
  });

  it('reports the outline with the musical decisions', () => {
    expect(describePlanDecisions(withMelody('| E4 | A4 | G4 | C5 |'), SCORE)).toContain('Melody outline (RH): | E4 | A4 | G4 | C5 |');
  });
});

describe('the form shape', () => {
  const FORM = {
    form: [{ name: '问句', bars: 2, about: '轻轻提出' }, { name: '答句', bars: 2 }],
    harmony: '| C | Am | F G | C |',
  };

  it('reads form, optional harmony and an optional lead with anchors', () => {
    const plan = parsePlan({ ...FORM, lead: { voice: 'rh', anchors: [{ bar: 2, note: 'A4' }, { bar: 4, note: 'C5' }] } });
    expect(plan.shape).toBe('form');
    expect(plan.motif).toBeUndefined();
    expect(plan.sections).toEqual([{ name: '问句', bars: 2, about: '轻轻提出' }, { name: '答句', bars: 2 }]);
    expect(plan.melody).toEqual({ voice: 'rh', anchors: [{ bar: 2, note: 'A4' }, { bar: 4, note: 'C5' }] });
    expect(parsePlan({ form: FORM.form }).harmony).toBeUndefined();
    expect(parsePlan({ form: FORM.form, lead: { voice: 'rh' } }).melody).toEqual({ voice: 'rh' });
  });

  it('says what is missing or malformed', () => {
    expect(() => parsePlan({ form: [] })).toThrow(/plan.form needs at least one/);
    expect(() => parsePlan({ form: [{ name: 'A', bars: 0 }] })).toThrow(/whole number/);
    expect(() => parsePlan({ form: FORM.form, harmony: 3 })).toThrow(/chords bar by bar as text/);
    expect(() => parsePlan({ form: FORM.form, lead: {} })).toThrow(/plan.lead needs voice/);
    expect(() => parsePlan({ form: FORM.form, lead: { voice: 'rh', anchors: [{ bar: 2, note: 'A' }] } })).toThrow(/anchors\[0\]/);
  });

  it('checks the form total and, when given, the harmony', () => {
    expect(checkPlan(parsePlan(FORM), translateAbc(SCORE), true)).toEqual([]);
    expect(checkPlan(parsePlan({ form: [{ name: 'A', bars: 3 }] }), translateAbc(SCORE), false)).toEqual([
      "The plan's form adds up to 3 bars but the score has 4: make them agree.",
    ]);
    expect(checkPlan(parsePlan({ ...FORM, harmony: '| C | G | F G | C |' }), translateAbc(SCORE), false)[0]).toMatch(/2: G \/ A2/);
  });

  it('checks only the anchors it names, held notes included, and says where the lead misses one', () => {
    const lead = (anchors: { bar: number; note: string }[]) => parsePlan({ form: FORM.form, lead: { voice: 'rh', anchors } });
    expect(checkPlan(lead([{ bar: 2, note: 'A4' }, { bar: 4, note: 'C5' }]), translateAbc(SCORE), false)).toEqual([]);
    const held = translateAbc('M:4/4\nL:1/8\nK:C\nV:rh\nc8- | c4 B4 |]');
    expect(checkMelody({ voice: 'rh', anchors: [{ bar: 2, note: 'C5' }] }, { ...held }, false)).toEqual([]);
    const [warning] = checkPlan(lead([{ bar: 1, note: 'E5' }]), translateAbc(SCORE), false);
    expect(warning).toContain('plan.lead.anchors');
    expect(warning).toContain('1: E5 / E4 G4 E4');
    expect(checkPlan(lead([{ bar: 9, note: 'C5' }]), translateAbc(SCORE), false)).toEqual([expect.stringContaining('beyond the score')]);
    expect(checkMelody({ voice: 'lead' }, translateAbc(SCORE), false)).toEqual([expect.stringContaining('plan.lead names voice lead')]);
  });

  it('reports the form, the lead and its anchors with the musical decisions, without a motif line', () => {
    const decisions = describePlanDecisions(parsePlan({ form: FORM.form, lead: { voice: 'RH', anchors: [{ bar: 4, note: 'C5' }] } }), SCORE);
    expect(decisions).toContain('Sections: 问句 (2 bars: 轻轻提出) → 答句 (2 bars).');
    expect(decisions).toContain('Lead: RH, C5 in bar 4.');
    expect(decisions).not.toMatch(/Motif|Harmony/);
  });
});

describe('motif placement (form plan)', () => {
  const form = [{ name: 'A', bars: 4 }];
  // Bar 1 states the motif; bar 2 repeats it; bar 3 is a sequence a step higher; bar 4 keeps only its pitches.
  const score = 'M:4/4\nL:1/8\nK:C\nV:HOOK\nC2 E2 G4 | C2 E2 G4 | D2 F2 A4 | C4 E2 G2 |]';

  it('reads voice, bars, length and about, and refuses what it cannot read', () => {
    expect(parsePlan({ form, motif: { voice: 'HOOK', bars: [1, 2, 3], about: ' 三音上行 ' } }).motifPlacement)
      .toEqual({ voice: 'HOOK', bars: [1, 2, 3], length: 1, about: '三音上行' });
    expect(() => parsePlan({ form, motif: { voice: 'HOOK', bars: [] } })).toThrow(/plan.motif needs voice/);
    expect(() => parsePlan({ form, motif: { voice: 'HOOK', bars: [1], length: 0 } })).toThrow(/length/);
  });

  it('reports how each appearance compares with the first statement', () => {
    const plan = parsePlan({ form, motif: { voice: 'HOOK', bars: [1, 2, 3, 4] } });
    expect(compareMotif(plan.motifPlacement!, translateAbc(score), false)).toEqual({
      warnings: [],
      report: 'Motif (HOOK, 1 bar from bar 1), each appearance against the first: bar 2: the same; bar 3: same rhythm and contour, starting 2 semitones higher; bar 4: same pitches, other rhythm.',
    });
    const moved = 'M:4/4\nL:1/8\nK:C\nV:HOOK\nC2 E2 G4 | D2 ^F2 A4 |]';
    expect(compareMotif({ voice: 'HOOK', bars: [1, 2], length: 1 }, translateAbc(moved), true).report)
      .toBe('动机（HOOK 第 1 小节起 1 小节）各次出现与首次相比：第 2 小节 原样整体上移 2 个半音。');
  });

  it('warns when the voice is missing or the bars run past the score', () => {
    expect(compareMotif({ voice: 'LEAD', bars: [1], length: 1 }, translateAbc(score), false).warnings[0]).toMatch(/names voice LEAD/);
    expect(compareMotif({ voice: 'HOOK', bars: [1, 4], length: 2 }, translateAbc(score), false).warnings[0]).toMatch(/run past the score/);
  });
});
