import { describe, expect, it } from 'vitest';
import { drumTracks } from '../drum-tracks';

/** Whether a track with this name and code counts as drums. */
const isDrum = (name: string, source: string, before = '') =>
  drumTracks(`${before}\nstack(\n  /* @layer ${name} */\n  ${source},\n  /* @layer OTHER */\n  note("c3").s("sine")\n)`).has(name);

describe('drumTracks', () => {
  it.each([
    ['a plain kick', 'A', 's("bd*4")'],
    ['several parts in one layer', 'A', 's("bd ~ [~ bd] ~, ~ sd ~ sd, hh*8")'],
    ['a drum machine bank', 'A', 's("bd(3,8) cr:2").bank("RolandTR808").gain(.8)'],
    ['a full machine sample name', 'A', 's("RolandTR909_hh*8")'],
    ['hand percussion', 'A', 's("conga*4, shaker_small*8, ~ cowbell ~ ~")'],
    ['the drum grid\'s own form', 'A', 's(`<\n  [bd ~ bd:1 ~]!2\n>`)\n  .velocity(`<\n  [.8 0 .6 0]!2\n>`)'],
    ['a nested stack of drums', 'A', 'stack(s("bd*4"), s("~ cp"))'],
    ['a kick tuned by note(), named as one', 'KICK', 'note("c1*4").s("bd")'],
  ])('takes %s (A8)', (_case, name, source) => {
    expect(isDrum(name, source)).toBe(true);
  });

  it.each([
    ['an 808 bass line', 'BASS', 'note("c1 eb1").s("808bd")'],
    ['a synth', 'A', 'note("c2").s("sawtooth")'],
    ['vinyl noise', 'VINYL', 's("vinyl")'],
    ['timpani', 'A', 's("timpani")'],
    ['drums mixed with something else', 'DRUMS', 'stack(s("bd*4"), note("c2").s("sawtooth"))'],
    ['a name that only contains a drum word', 'BRIDE', 'note("c4")'],
    ['a drum named in a comment only', 'A', '// s("bd")\n  note("c4")'],
  ])('leaves out %s (A9)', (_case, name, source) => {
    expect(isDrum(name, source)).toBe(false);
  });

  it('follows a binding, then falls back to the name (A10)', () => {
    expect(isDrum('A', 'beat', 'const beat = s("bd*4")')).toBe(true);
    expect(isDrum('鼓组', 'make()', 'const make = () => silence')).toBe(true);
    expect(isDrum('A', 'make()', 'const make = () => silence')).toBe(false);
  });

  it('needs every section\'s version of a track to be drums', () => {
    const code = (second: string) => `arrange(
  [4, stack(/* @layer A */ s("bd*4"), /* @layer B */ note("c2"))],
  [4, stack(/* @layer A */ ${second}, /* @layer B */ note("c2"))]
)`;
    expect(drumTracks(code('s("hh*8")'))).toEqual(new Set(['A']));
    expect(drumTracks(code('note("c4").s("sine")'))).toEqual(new Set());
  });
});
