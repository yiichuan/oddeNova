import { MINI_LINE_WIDTH } from '../../lib/mini-string-format';
import { describe, expect, it } from 'vitest';
import { AbcError, abcToStrudel, soundFamily, translateAbc } from '../abc-score';

const notes = (code: string) => code.match(/note\(`([\s\S]*?)`\)/)![1].trim().split(/\s+/);
const velocities = (code: string) => code.match(/velocity\(`([\s\S]*?)`/)![1].trim().split(/\s+/);

describe('translateAbc', () => {
  it('applies the key signature, bar accidentals and octave marks', () => {
    const { tracks } = translateAbc('M:4/4\nL:1/8\nK:D\nV:mel\nF2 ^G2 G2 =F2 | c2 C,2 c\'2 _B,2 |]');
    expect(notes(tracks[0].code)).toEqual(['F#4', 'G#4', 'G#4', 'F4', 'C#5', 'C#3', 'C#6', 'Bb3']);
  });

  it('reads minor keys and modes', () => {
    expect(notes(translateAbc('M:4/4\nL:1/8\nK:F#m\nV:a\nF C G2 A4 |]').tracks[0].code)).toEqual(['F#4', 'C#4', 'G#4@2', 'A4@4']);
    expect(notes(translateAbc('M:4/4\nL:1/8\nK:Ddor\nV:a\nF B c2 d4 |]').tracks[0].code)).toEqual(['F4', 'B4', 'C5@2', 'D5@4']);
    expect(() => translateAbc('K:Hm\nV:a\nC |]')).toThrow(AbcError);
  });

  it('lays a pickup and ties across bar lines on one sequence spanning the piece', () => {
    const result = translateAbc('M:3/4\nL:1/8\nQ:1/4=90\nK:C\nV:mel\nG2 | c4 d2 | e6- | e2 z4 |]');
    expect(result.bars).toBe(4);
    expect(result.cpm).toBe(30);
    expect(notes(result.tracks[0].code)).toEqual(['~@2', 'G4', 'C5@2', 'D5', 'E5@4', '~@2']);
    expect(result.tracks[0].code).toContain('.slow(4)');
  });

  it('writes chords, triplets, broken rhythm and whole-bar rests', () => {
    const { tracks } = translateAbc('M:2/4\nL:1/8\nK:C\nV:a\n[CEG]2 (3cde | c>d z2 | Z |]');
    expect(notes(tracks[0].code)).toEqual(['[C4,E4,G4]@12', 'C5@4', 'D5@4', 'E5@4', 'C5@9', 'D5@3', '~@12', '~@24']);
  });

  it('fits any tuplet exactly into its span, (p:q:r included', () => {
    const quintuplet = translateAbc('M:4/4\nL:1/8\nK:C\nV:a\n(5cdefg c2 c2 c2 |]');
    expect(quintuplet.warnings).toEqual([]);
    expect(notes(quintuplet.tracks[0].code)).toEqual(['C5', 'D5', 'E5', 'F5', 'G5', 'C5@5', 'C5@5', 'C5@5']);
    const septuplet = translateAbc('M:4/4\nL:1/8\nK:C\nV:a\n(7cdefgab c2 c2 c2 |]');
    expect(septuplet.warnings).toEqual([]);
    expect(notes(septuplet.tracks[0].code)[0]).toBe('C5');
    // Six sixteenths in the time of four, then five in the time of three in 6/8.
    expect(translateAbc('M:4/4\nL:1/16\nK:C\nV:a\n(6:4cdefga c4 c4 c4 |]').warnings).toEqual([]);
    expect(translateAbc('M:6/8\nL:1/8\nK:C\nV:a\n(5cdefg c3 |]').warnings).toEqual([]);
    expect(() => translateAbc('K:C\nV:a\n(12cdefgabcdefg |]')).toThrow(/\(12 is not a tuplet/);
  });

  it('reports every note with its time in bars and the key it was written in', () => {
    const { notes: written, meter } = translateAbc('M:3/4\nL:1/8\nK:Am\nV:a\nA2 c4 | [K:G] B6 |]');
    expect(meter).toEqual({ beats: 3, unit: 4 });
    expect(written.map(note => [note.at, note.pitches[0]])).toEqual([[0, 'A4'], [1 / 3, 'C5'], [1, 'B4']]);
    expect(written[0].scale).toEqual([0, 2, 4, 5, 6, 7, 8, 9, 11]);
    expect(written[2].scale).toEqual([0, 2, 4, 6, 7, 9, 11]);
  });

  it('turns dynamics, hairpins, accents and staccato into velocity and clip', () => {
    // expression=0 plays the written dynamics with no performance shaping.
    const { tracks } = translateAbc('M:4/4\nL:1/8\nK:C\nV:a expression=0\n!p! !>!C2 .D2 !<(! E2 F2 !<)! | !f! G8 |]');
    expect(velocities(tracks[0].code)).toEqual(['0.60', '0.48', '0.60', '0.72', '0.84@4']);
    expect(tracks[0].code).toMatch(/\.clip\(`\s*1 0\.45 1 1\s+1@4\s*`\.slow\(2\)\)/);
    expect(() => translateAbc('K:C\nV:a expression=2\nC8 |]')).toThrow(/expression=2 must be a number from 0 to 1/);
  });

  it('carries the voice line into the layer name, comment, sound and controls', () => {
    const { tracks } = translateAbc('K:C\nV:rh sound=gm_epiano1 gain=0.7 name="右手旋律" room=0.3 pan=0.4\nC8 |]');
    expect(tracks[0].name).toBe('RH');
    expect(tracks[0].code).toMatch(/^\/\* @layer RH \*\/\n\/\/ 右手旋律\nnote\(/);
    expect(tracks[0].code).toContain('.s("gm_epiano1")\n  .gain(0.7)\n  .room(0.3)\n  .pan(0.4)');
    expect(() => translateAbc('K:C\nV:rh room=lots\nC8 |]')).toThrow(/room=lots must be a number/);
  });

  it('warns about bars that do not fill the meter and voices of different lengths', () => {
    const { warnings } = translateAbc('M:4/4\nL:1/8\nK:C\nV:a\nC8 | D6 | E8 |]\nV:b\nC8 |]');
    expect(warnings).toEqual([
      'Voice a, bar 2: 0.75 of a bar long (6 of 8 L: units: D4 6)',
      'Voices end in different bars: a 3, b 1',
    ]);
  });

  it('names the beat group that is not a whole beat when a bar is written in beat groups', () => {
    const { warnings } = translateAbc('M:4/4\nL:1/8\nK:C\nV:a\nC2 DE F2 G2 | A2 B c2 d2 | A B c d e f g | c8 |]');
    expect(warnings[0]).toMatch(/^Voice a, bar 2: 0\.875 of a bar long .*; groups that are not whole beats: "B" 0\.5 beats\)$/);
    // Notes written apart are not beat groups, so no group is named.
    expect(warnings[1]).toMatch(/^Voice a, bar 3: 0\.875 of a bar long \([^;]*\)$/);
    const compound = translateAbc('M:6/8\nL:1/8\nK:C\nV:a\nC2D EF G3 | c6 |]').warnings;
    expect(compound[0]).toMatch(/groups that are not whole beats: "EF" 0\.667 beats\)$/);
  });

  it('reads a sharp written after its note as that note\'s sharp, and says so', () => {
    // # means nothing else in ABC; the chord symbol in quotes keeps its own spelling.
    const fixed = translateAbc('L:1/8\nK:C\nV:a\n"C#m"[C#EG]4 F#,2 c#\'2 | G##8 |]');
    const written = translateAbc('L:1/8\nK:C\nV:a\n"C#m"[^CEG]4 ^F,2 ^c\'2 | ^^G8 |]');
    expect(fixed.tracks).toEqual(written.tracks);
    expect(fixed.corrections).toEqual(["Line 4: C# → ^C, F#, → ^F,, c#' → ^c', G## → ^^G"]);
  });

  it('reads the digit after a postfix sharp as a length only while the bars still fit', () => {
    // `c#3` as ^c lasting 3 units fills the bar; `F#5` among octave-numbered names overruns it.
    expect(translateAbc('L:1/8\nK:D\nV:a\nA2 c#3 e2 c# | d8 |]').corrections).toEqual(['Line 4: c# → ^c, c# → ^c']);
    expect(() => translateAbc('L:1/8\nK:D\nV:a\nA4 D5 F#5 D5 E5 z | d8 |]'))
      .toThrow(/Line 4: "F#5" was read as a sharp lasting 5 L: units.*octave number.*F#5 → \^f/);
  });

  it('explains that a sharp goes before the note when a note carries one on both sides', () => {
    expect(() => translateAbc('K:C\nV:a\n^C#8 |]')).toThrow(/unsupported ABC at "#8.*sharp before the note/);
  });

  it('translates an accidental written after its note as that note\'s accidental, and says so', () => {
    const fixed = translateAbc('L:1/8\nK:F\nV:a\n"Bb"B_,,2 F^ A_ _B2 | B_ =B C2 c2 |]\nV:b !mf!A_B4 z4 | Z |]'.replace('V:b ', 'V:b\n'));
    const written = translateAbc('L:1/8\nK:F\nV:a\n"Bb"_B,,2 ^F _A _B2 | _B =B C2 c2 |]\nV:b\n!mf!A_B4 z4 | Z |]');
    // A_B in voice b stays A then B flat: there the flat belongs to the note after it.
    expect(fixed.tracks).toEqual(written.tracks);
    expect(fixed.corrections).toEqual(['Line 4: B_,, → _B,,, F^ → ^F, A_ → _A, B_ → _B']);
    expect(written.corrections).toEqual([]);
  });

  it('reports how long the score plays', () => {
    expect(translateAbc('M:3/4\nL:1/8\nQ:1/4=120\nK:C\nV:a\nC6 | C6 | C6 | C6 |]').seconds).toBe(6);
  });

  it('puts as many bars on a line as fit, the same bars on every sequence line, with bar lines as wider gaps', () => {
    const bars = (pitch: string, n: number) => Array.from({ length: n }, () => pitch + '8').join(' | ');
    const { tracks } = translateAbc(`M:4/4\nL:1/8\nK:C\nV:a\n${bars('F,', 4)} | ${bars('G,', 4)} |]`);
    const note = /note\(`\n([\s\S]*?)\n`\)/.exec(tracks[0].code)![1];
    expect(note).toBe('  F3  F3  F3  F3  G3  G3  G3  G3');
    const velocity = /velocity\(`\n([\s\S]*?)\n`/.exec(tracks[0].code)![1];
    expect(velocity.split('\n')).toHaveLength(1);
    expect(velocity.trim().split('  ')).toHaveLength(8);
  });

  it('falls back to a power-of-two span of bars when the whole piece does not fit on a line', () => {
    const chord = '[F,A,CEG]8';
    const { tracks } = translateAbc(`M:4/4\nL:1/8\nK:C\nV:a\n${Array(8).fill(chord).join(' | ')} |]`);
    const lines = /note\(`\n([\s\S]*?)\n`\)/.exec(tracks[0].code)![1].split('\n');
    expect(lines).toEqual(Array(2).fill('  ' + Array(4).fill('[F3,A3,C4,E4,G4]').join('  ')));
    expect(lines.every(line => line.length + 2 <= MINI_LINE_WIDTH)).toBe(true);
  });

  it('splits a rest at the bar line so each bar starts its own group', () => {
    const { tracks } = translateAbc('M:4/4\nL:1/8\nK:C\nV:a\nC6 z2 | z2 D6 |]');
    expect(tracks[0].code).toContain('note(`\n  C4@3 ~  ~ D4@3\n`)');
  });

  it('packs a single bar too wide for a line over several lines', () => {
    const run = 'C/D/E/F/G/A/B/c/ '.repeat(4).trim();
    const { tracks } = translateAbc(`M:4/4\nL:1/8\nK:C\nV:a\n${run} |]`);
    const lines = /note\(`\n([\s\S]*?)\n`\)/.exec(tracks[0].code)![1].split('\n');
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.every(line => line.length + 2 <= MINI_LINE_WIDTH)).toBe(true);
  });

  it('counts a multi-bar rest as that many full bars', () => {
    const { warnings, bars } = translateAbc('M:4/4\nL:1/8\nK:C\nV:a\nZ3 | C8 | Z2 |]\nV:b\nC8 | D8 | E8 | F8 | G8 | A8 |]');
    expect(bars).toBe(6);
    expect(warnings).toEqual([]);
  });

  it('lists each note of a wrong bar and explains the halving of a dotted pair once', () => {
    const { warnings } = translateAbc('M:4/4\nL:1/8\nK:C\nV:a\nC8 | C>C/ C>C/ G>G/ G>G/ | z A>A/ G4 | C8 |]');
    expect(warnings[0]).toBe('Voice a, bar 2: 0.875 of a bar long (7 of 8 L: units: '
      + 'C4 1.5, C4 0.25, C4 1.5, C4 0.25, G4 1.5, G4 0.25, G4 1.5, G4 0.25'
      + '; `C/` is half a unit, and in `C>D` / `C<D` the `>` or `<` already halves the other note, so do not add `/` to it)');
    expect(warnings[1]).toBe('Voice a, bar 3: 0.844 of a bar long (6.75 of 8 L: units: z 1, A4 1.5, A4 0.25, G4 4)');
  });

  it('reports what it cannot read with the line it is on', () => {
    expect(() => translateAbc('K:C\nV:a\nC2 & D2 |]')).toThrow(/Line 3: unsupported ABC at "& D2/);
    expect(() => translateAbc('K:C\nV:a\nz8 |]')).toThrow(/no notes/);
  });
});

describe('repeat signs', () => {
  it('plays repeats and volta endings once as written and warns once per voice', () => {
    const { warnings, bars, tracks } = translateAbc(
      'M:4/4\nL:1/8\nK:C\nV:a\n|: C8 | D8 |1 E8 :|2 F8 |]\nV:b\nC8 | D8 | [1 E8 :| [2 F8 |]',
    );
    expect(bars).toBe(4);
    expect(notes(tracks[0].code)).toEqual(['C4', 'D4', 'E4', 'F4']);
    expect(warnings).toEqual([
      'Voice a has repeat signs (|: before bar 1, |1 after bar 2, :|2 after bar 3), which are not expanded: '
        + 'those bars play once as written. Write the repeated bars out in full instead.',
      'Voice b has repeat signs ([1 at bar 3, :| after bar 3, [2 at bar 4), which are not expanded: '
        + 'those bars play once as written. Write the repeated bars out in full instead.',
    ]);
  });

  it('does not warn about plain, double and final bar lines', () => {
    expect(translateAbc('M:4/4\nL:1/8\nK:C\nV:a\nC8 || D8 [| E8 |]').warnings).toEqual([]);
  });
});

describe('performance', () => {
  const values = (code: string) => velocities(code).map(token => Number(token.split('@')[0]));
  const mean = (list: number[]) => list.reduce((sum, value) => sum + value, 0) / list.length;

  it('weighs beats: downbeats over mid-bar beats over off-beats, around the written dynamic', () => {
    const v = values(translateAbc('M:4/4\nL:1/8\nK:C\nV:a sound=gm_piano\n!mf! C C C C C C C C | C C C C C C C C |]').tracks[0].code);
    // Each beat stands over the off-beats beside it; the phrase arch moves the beats themselves.
    for (const beat of [2, 4, 6, 8, 10, 12]) {
      expect(v[beat]).toBeGreaterThan(v[beat - 1]);
      expect(v[beat]).toBeGreaterThan(v[beat + 1]);
    }
    expect(v[8]).toBeGreaterThan(v[10]);
    expect(mean(v)).toBeCloseTo(0.72, 1);
  });

  it('plays a waltz bass firmer than the chords after it', () => {
    const v = values(translateAbc('M:3/4\nL:1/8\nK:C\nV:lh\n!p! C,,2 [E,G,C]2 [E,G,C]2 | G,,2 [D,F,B,]2 [D,F,B,]2 | C,,2 [E,G,C]2 [E,G,C]2 |]').tracks[0].code);
    for (const bar of [0, 3, 6]) {
      expect(v[bar]).toBeGreaterThan(v[bar + 1]);
      expect(v[bar]).toBeGreaterThan(v[bar + 2]);
    }
  });

  it('lets a phrase grow toward its middle and ease off on its closing note', () => {
    const v = values(translateAbc('M:4/4\nL:1/8\nK:C\nV:a\nC2 D2 E2 F2 | G2 A2 G2 F2 | E8 | z8 |]').tracks[0].code);
    const closing = v[8];
    expect(Math.max(...v.slice(0, 8))).toBeGreaterThan(closing);
    expect(v[4]).toBeGreaterThan(v[0]); // the second bar's downbeat sits higher in the arch
  });

  it('keeps synth sequences closer to the grid than acoustic voices', () => {
    const line = 'C D E F G A B c | c B A G F E D C |]';
    const spread = (sound: string) => {
      const v = values(translateAbc(`M:4/4\nL:1/8\nK:C\nV:a sound=${sound}\n${line}`).tracks[0].code);
      return Math.max(...v) - Math.min(...v);
    };
    expect(spread('sawtooth')).toBeLessThan(spread('gm_piano'));
  });

  it('is repeatable', () => {
    const abc = 'M:4/4\nL:1/8\nK:C\nV:a sound=gm_violin\nC D E F G A B c |]';
    expect(translateAbc(abc).tracks[0].code).toBe(translateAbc(abc).tracks[0].code);
  });

  // One number per note or rest, in order, from a per-note row such as `.release(`…`)`.
  const row = (code: string, control: string) => {
    const match = code.match(new RegExp(`\\.${control}\\(\`([\\s\\S]*?)\``));
    return match ? match[1].trim().split(/\s+/).map(token => Number(token.split('@')[0])) : undefined;
  };
  const track = (voice: string, notes: string) => translateAbc(`M:4/4\nL:1/8\nQ:1/4=60\nK:C\nV:${voice}\n${notes}`).tracks[0].code;

  it('joins legato notes with a short tail and lets notes before a rest or at the end ring', () => {
    // Notes: C D E (legato), F before a rest, rest, G A (fast, legato), B to the end.
    const release = row(track('a sound=gm_violin', 'C2 D2 E2 F2 | z2 G A B4 |]'), 'release')!;
    const [c, d, e, f, rest, g, a, b] = release;
    expect([c, d, e]).toEqual([0.12, 0.12, 0.12]);
    expect(f).toBeGreaterThan(c);
    expect(rest).toBe(0.7);
    expect(g).toBeLessThanOrEqual(c);
    expect(a).toBeLessThanOrEqual(c);
    expect(b).toBe(0.7);
  });

  it('swells long bowed notes in slowly and lets short or accented ones speak at once', () => {
    const attack = row(track('a sound=gm_cello', 'C4 D D !>!E2 | F8 |]'), 'attack')!;
    const [c, d1, d2, e, f] = attack;
    expect(f).toBe(0.18);
    expect(c).toBeGreaterThan(d2);
    expect(d1).toBeGreaterThan(e);
    expect(e).toBe(0.03);
  });

  it('gives each family its own envelope, and leaves what the score writes', () => {
    expect(track('a sound=gm_piano', 'C2 D2 E2 F2 |]')).not.toMatch(/attack/);
    // Piano rings through legato as if pedalled, fast notes included, and longer at the end.
    expect(row(track('a sound=gm_piano', 'C2 D/ E/ F E2 G2 |]'), 'release')).toEqual([0.5, 0.5, 0.5, 0.5, 0.5, 0.8]);
    // Winds speak quickly: sixteenths at 60 BPM take 0.03 (the phrase's first a little softer), and nothing swells past 0.06.
    expect(row(track('a sound=gm_flute', 'C/ D/ E/ F/ G6 |]'), 'attack')).toEqual([0.04, 0.03, 0.03, 0.03, 0.06]);
    const written = track('a sound=gm_violin release=1.2 attack=0.01', 'C2 D2 E2 F2 |]');
    expect(written).toMatch(/\.release\(1\.2\)\n {2}\.attack\(0\.01\)$/);
    expect(row(written, 'release')).toBeUndefined();
    expect(row(written, 'attack')).toBeUndefined();
    expect(track('a sound=sawtooth', 'C2 D2 E2 F2 |]')).not.toMatch(/attack|release/);
    expect(track('a sound=piano', 'C2 D2 E2 F2 |]')).not.toMatch(/attack|release/);
  });

  it('collapses an envelope every note shares into one control', () => {
    expect(track('a sound=gm_cello', 'C8 | D8 |]')).toMatch(/\.attack\(0\.18\)$/);
  });

  it('stops staccato notes short in a voice that otherwise rings', () => {
    expect(row(track('a sound=gm_piano', 'C2 .D .E F4 |]'), 'release')).toEqual([0.5, 0.08, 0.08, 0.8]);
  });

  it('sorts sounds into instrument families', () => {
    expect(soundFamily('gm_string_ensemble_1')).toBe('bowed');
    expect(soundFamily('gm_pizzicato_strings')).toBe('decaying');
    expect(soundFamily('gm_contrabass')).toBe('bowed');
    expect(soundFamily('gm_acoustic_bass')).toBe('bass');
    expect(soundFamily('gm_french_horn')).toBe('wind');
    expect(soundFamily('gm_epiano1')).toBe('decaying');
    expect(soundFamily('supersaw')).toBe('synth');
    expect(soundFamily('piano')).toBe('other');
  });
});

describe('abcToStrudel', () => {
  it('heads a 5/4 or 6/8 score with its meter and the tempo in its beat', () => {
    expect(abcToStrudel('T:Five\nM:5/4\nL:1/8\nQ:1/4=84\nK:A\nV:rh\nA2 B2 c2 e2 f2 |]').split('\n').slice(0, 2))
      .toEqual(['// Five | BPM: 84 | 5/4', 'setcpm(16.8)']);
    expect(abcToStrudel('T:Jig\nM:6/8\nL:1/8\nQ:1/8=180\nK:D\nV:rh\nd3 f3 |]').split('\n')[0]).toBe('// Jig | BPM: 60 | 6/8');
  });

  it('writes a complete script with the tempo and one stack', () => {
    const code = abcToStrudel('T:Dusk\nM:4/4\nL:1/8\nQ:1/4=76\nK:C\nV:rh\nC8 |]\nV:lh\nC,8 |]');
    expect(code).toMatch(/^\/\/ Dusk \| BPM: 76 \| 4\/4\nsetcpm\(19\)\n\nstack\(\n {2}\/\* @layer RH \*\//);
    expect(code).toContain(',\n\n  /* @layer LH */');
  });
});
