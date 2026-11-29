import { describe, expect, it } from 'vitest';
import { describeCodeWarning, findCodeWarnings } from '../code-warnings';

const kinds = (code: string) => findCodeWarnings(code).map(warning => warning.kind);

describe('findCodeWarnings', () => {
  it('flags spaced scale names in double quotes but not colon spellings or scale patterns', () => {
    expect(kinds('n("0 2").scale("C4 minor pentatonic")')).toEqual(['scale-spaces']);
    expect(kinds('n("0 2").scale("C4:minor:pentatonic")')).toEqual([]);
    expect(kinds('n("0 2").scale("<C:major A:minor>")')).toEqual([]);
    expect(kinds("n(\"0 2\").scale('C major')")).toEqual([]);
  });

  it('flags a bare number added to a note or n chain, not a control or a pre-wrap add', () => {
    expect(kinds('note("c3").s("sine").add(7)')).toEqual(['add-number']);
    expect(kinds('note("c3").add(note(7))')).toEqual([]);
    expect(kinds('n("0 2".add("<0 1>")).scale("C:major")')).toEqual([]);
  });

  it('flags n without scale or voicing, and set(chords) without voicing', () => {
    expect(kinds('n("0 2 4").s("sawtooth")')).toEqual(['n-without-pitch']);
    expect(kinds('n("0 2").set(chords).s("piano")')).toEqual(['set-without-voicing']);
    expect(kinds('n("0 2").set(chords).voicing()')).toEqual([]);
  });

  it('flags controls superdough ignores', () => {
    expect(findCodeWarnings('note("c3").chorus(.5)')).toEqual([{ kind: 'no-effect', track: 'main', control: 'chorus' }]);
  });

  it('flags orbit-wide reverb/delay settings that disagree between tracks on one orbit', () => {
    const code = `stack(
  /* @layer pad */ note("c3").room(.5).roomsize(8),
  /* @layer keys */ note("e4").room(".3:2"),
  /* @layer hats */ s("hh*8").orbit(2).roomsize(1)
)`;
    expect(findCodeWarnings(code)).toEqual([{ kind: 'orbit-conflict', orbit: '1', control: 'roomsize', tracks: ['pad', 'keys'] }]);
    expect(describeCodeWarning(findCodeWarnings(code)[0], false)).toMatch(/different \.orbit\(n\)/);
  });

  it('checks every $: track on its own', () => {
    expect(findCodeWarnings('/* @layer a */\n$: note("c").add(7)\n/* @layer b */\n$: note("e")'))
      .toEqual([{ kind: 'add-number', track: 'a' }]);
  });
});
