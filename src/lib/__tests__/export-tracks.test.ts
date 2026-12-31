import { describe, expect, it } from 'vitest';
import {
  exportableTracks,
  inspectExportTracks,
  isolateTracks,
  orderedStemFilenames,
  singleStemFilename,
  stemFilenames,
} from '../export-tracks';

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

  it('builds ordered ZIP stem names and direct single-stem names safely', () => {
    expect(orderedStemFilenames([
      { index: 1, name: 'RH' },
      { index: 2, name: 'LH:left' },
    ])).toEqual(['01_RH', '02_LH_left']);
    expect(singleStemFilename('雨间翻页', 'RH')).toBe('雨间翻页_RH');
  });
});

describe('inspectExportTracks (mute / solo / silent / flat)', () => {
  it('detects partial _$: mute without inferring solo even when only 1 track remains active', () => {
    const twoTrackOneMuted = `setcpm(120/4)
/* @layer RH */
$: note("c4").s("piano")
/* @layer LH */
_$: note("c3").s("piano")`;
    const result = inspectExportTracks(twoTrackOneMuted);
    expect(result.mode).toBe('muted');
    expect(result.mutedNames).toEqual(['LH']);
    expect(result.soloNames).toEqual([]);
    expect(result.available.map((t) => t.id)).toEqual(['RH']);
    expect(result.tracks.map((t) => [t.id, t.muted, t.solo, t.excludedReason])).toEqual([
      ['RH', false, false, ''],
      ['LH', true, false, 'muted'],
    ]);
  });

  it('detects all-muted ($: every track muted with _$:) as silent', () => {
    const allMuted = `/* @layer RH */
_$: note("c4").s("piano")
/* @layer LH */
_$: note("c3").s("piano")`;
    const result = inspectExportTracks(allMuted);
    expect(result.mode).toBe('silent');
    expect(result.available).toEqual([]);
    expect(result.mutedNames).toEqual(['RH', 'LH']);
  });

  it('supports explicit solo contract and marks non-solo tracks excluded', () => {
    const result = inspectExportTracks(STACK, { soloTracks: ['LEAD'] });
    expect(result.mode).toBe('solo');
    expect(result.soloNames).toEqual(['LEAD']);
    expect(result.available.map((t) => t.id)).toEqual(['LEAD']);
    expect(result.tracks.map((t) => [t.id, t.solo, t.excludedReason])).toEqual([
      ['鼓组', false, 'not-solo'],
      ['layer_0', false, 'not-solo'],
      ['LEAD', true, ''],
    ]);
  });

  it('marks single-track or non-separable pieces as flat', () => {
    expect(inspectExportTracks('s("bd*4")').mode).toBe('flat');
    expect(inspectExportTracks('stack(/* @layer ONLY */ s("bd*4"))').mode).toBe('flat');
    expect(inspectExportTracks(`${DOLLAR}\nhush()`).mode).toBe('flat');
  });
});
