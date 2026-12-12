import { describe, expect, it } from 'vitest';
import { exportableTracks, isolateTracks, stemFilenames } from '../export-tracks';

const STACK = `setcpm(120/4)
let form = "<0@4 1@4>"
stack(
  /* @layer 鼓组 */
  s("bd*4"),
  note("c2").s("sawtooth").mask(form),
  /* @layer LEAD */
  note("c4").s("triangle")
).room(.2)`;

const DOLLAR = `setcpm(120/4)
/* @layer KICK */
$: s("bd*4")
/* @layer PAD */
_$: note("c3")
/* @layer BASS */
$: note("c2").s("sawtooth")`;

const SECTIONS = `let verse = stack(
  /* @layer KICK */
  s("bd*4"),
  /* @layer BASS */
  note("c2")
)
let chorus = stack(
  /* @layer KICK */
  s("bd*8"),
  /* @layer LEAD */
  note("c5")
)
arrange([4, verse], [4, chorus], [4, verse])`;

describe('exportableTracks', () => {
  it('lists named and unnamed stack layers in source order (A1)', () => {
    expect(exportableTracks(STACK)).toEqual(['鼓组', 'layer_0', 'LEAD']);
  });

  it('leaves out muted $: tracks (A2)', () => {
    expect(exportableTracks(DOLLAR)).toEqual(['KICK', 'BASS']);
  });

  it('lists a track once however many sections play it (A3)', () => {
    expect(exportableTracks(SECTIONS)).toEqual(['KICK', 'BASS', 'LEAD']);
  });

  it.each([
    ['empty code', '  '],
    ['a lone pattern', 's("bd*4")'],
    ['code that does not parse', 'stack(s("bd"), '],
    ['hush()', `${DOLLAR}\nhush()`],
    ['a section outside any track', 'arrange([4, stack(s("bd"), s("hh"))], [4, note("c3")])'],
  ])('offers nothing for %s (A4)', (_name, code) => {
    expect(exportableTracks(code)).toEqual([]);
  });
});

describe('isolateTracks', () => {
  it('silences only the other tracks (A5)', () => {
    expect(isolateTracks(STACK, ['layer_0'])).toBe(`setcpm(120/4)
let form = "<0@4 1@4>"
stack(
  /* @layer 鼓组 */
  silence,
  note("c2").s("sawtooth").mask(form),
  /* @layer LEAD */
  silence
).room(.2)`);
    expect(isolateTracks(DOLLAR, ['BASS'])).toContain('$: silence\n/* @layer PAD */');
  });

  it('keeps the track in every section and survives a repeated section (A3, A6)', () => {
    const isolated = isolateTracks(SECTIONS, ['KICK'])!;
    expect(isolated).toBe(SECTIONS.replace('note("c2")', 'silence').replace('note("c5")', 'silence'));
  });

  it('keeps several tracks together', () => {
    expect(isolateTracks(STACK, ['鼓组', 'LEAD'])).toBe(STACK.replace('note("c2").s("sawtooth").mask(form)', 'silence'));
    expect(isolateTracks(STACK, ['LEAD', 'GONE'])).toBeNull();
  });

  it('returns null for a track the code does not have', () => {
    expect(isolateTracks(STACK, ['GONE'])).toBeNull();
    expect(isolateTracks(DOLLAR, ['PAD'])).toBeNull();
  });
});

describe('stemFilenames', () => {
  it('replaces unsafe characters, keeps Chinese, and numbers clashes (A7)', () => {
    expect(stemFilenames('曲/名', ['鼓:组', '鼓*组', 'Lead', 'LEAD']))
      .toEqual(['曲_名 - 鼓_组', '曲_名 - 鼓_组 2', '曲_名 - Lead', '曲_名 - LEAD 2']);
  });
});
