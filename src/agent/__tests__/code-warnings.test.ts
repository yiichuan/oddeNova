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

  it('flags a bracketed group stretched with @N inside <...>, where !N was meant', () => {
    expect(findCodeWarnings('s("<[hardkick:1 ~ ~ ~]@4 [hardkick:1*4]@36>")'))
      .toEqual([{ kind: 'stretched-group', track: 'main', step: '[hardkick:1 ~ ~ ~]@4' }]);
    expect(kinds('n(`<[0 ~ 0 ~]!4 [0 4]@1>`).scale("d2:minor")')).toEqual([]);
    expect(kinds('s("<[bd*4]!8 sd>").gain("<0.8@4 1@28>")')).toEqual([]);
    expect(kinds('note("[c3 e3]@3 g3")')).toEqual([]);
    // A held note or chord is a long note, not a stretched sequence.
    expect(kinds('note("<[d3,f#3,a3,c#4]@2 [e3, g#3, b3]@2 [d5]@4>")')).toEqual([]);
    expect(kinds('note("<[d3,f#3]@2 [c3 e3]@2>")')).toEqual(['stretched-group']);
    expect(kinds('s("<[[bd sd]@2 hh] cp>")')).toEqual([]);
    expect(describeCodeWarning(findCodeWarnings('s("<[hh*8]@16 [hh*16]@16>")')[0], false)).toMatch(/write \[hh\*8\]!16/);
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
