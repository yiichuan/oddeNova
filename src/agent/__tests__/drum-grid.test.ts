import { beforeAll, describe, expect, it } from 'vitest';
import { DrumError, translateDrums } from '../drum-grid';
import { inspectTracks } from '../../services/strudel';

const GRID = `M:4/4
V:KICK sound=bd bank=RolandTR808 gain=0.9 nudge=0.01 name="底鼓"
X... ..x. X... .... | % | X... ..x. X..x xxxxx |
V:HAT sound=hh
x.x x.x x.x x.x | % | Z |`;

describe('translateDrums', () => {
  it('writes one track per instrument, a bar per step of <…>, with velocity from X, x and g', () => {
    const { bars, meter, tracks } = translateDrums(GRID);
    expect(bars).toBe(3);
    expect(meter).toEqual({ beats: 4, unit: 4 });
    expect(tracks.map(track => track.name)).toEqual(['KICK', 'HAT']);
    expect(tracks[0].code).toBe([
      '/* @layer KICK */',
      '// 底鼓',
      's(`<',
      '  [[bd ~ ~ ~] [~ ~ bd ~] [bd ~ ~ ~] ~]!2',
      '  [[bd ~ ~ ~] [~ ~ bd ~] [bd ~ ~ bd] [bd bd bd bd bd]]',
      '>`)',
      '  .velocity(`<',
      '  [[1 0 0 0] [0 0 0.75 0] [1 0 0 0] 0]!2',
      '  [[1 0 0 0] [0 0 0.75 0] [1 0 0 0.75] [0.75 0.75 0.75 0.75 0.75]]',
      '>`)',
      '  .bank("RolandTR808")',
      '  .gain(0.9)',
      '  .nudge(0.01)',
    ].join('\n'));
    expect(tracks[1].code).toContain('  [[hh ~ hh] [hh ~ hh] [hh ~ hh] [hh ~ hh]]!2\n  ~\n');
  });

  it('groups compound meter in dotted-quarter beats and reads a tempo', () => {
    const result = translateDrums('M:6/8\nQ:3/8=60\nV:k sound=bd\nx.. x.. |]');
    expect(result.tracks[0].code).toContain('[[bd ~ ~] [bd ~ ~]]');
    expect(result.tempo).toEqual({ bpm: 60, cpm: 30 });
    expect(() => translateDrums('M:6/8\nV:k sound=bd\nx. x. x. |')).toThrow(/has 3 beat groups, but M:6\/8 has 2 beats/);
  });

  it('refuses grids it cannot play exactly', () => {
    expect(() => translateDrums('V:k sound=bd\nx... |')).toThrow(/needs an M: line/);
    expect(() => translateDrums('M:4/4\nV:k sound=bd\nx... x... x... |')).toThrow(/3 beat groups, but M:4\/4 has 4/);
    expect(() => translateDrums('M:4/4\nV:k sound=bd\nx... x... x... xo.. |')).toThrow(/"o" in "xo.." is not a cell/);
    expect(() => translateDrums('M:4/4\nV:k sound=bd\n% |')).toThrow(/there is none/);
    expect(() => translateDrums('M:4/4\nV:k\nx... x... x... x... |')).toThrow(/needs sound=/);
    expect(() => translateDrums('M:4/4\nV:k sound=bd\nZ2 |\nV:h sound=hh\nZ |')).toThrow(/different lengths \(K 2, H 1\)/);
    expect(() => translateDrums('M:3/4\nV:k sound=bd\nx x x |', { beats: 4, unit: 4 })).toThrow(/says M:3\/4 but the score is in 4\/4/);
    expect(() => translateDrums('M:4/4\nV:k sound=bd swing=lots\nZ |')).toThrow(DrumError);
  });
});

describe('drum grid timing in the real Strudel engine', () => {
  beforeAll(async () => {
    const { evalScope } = await import('@strudel/core');
    await evalScope(import('@strudel/core'), import('@strudel/mini'), import('@strudel/tonal'));
  });

  it('plays each bar in its own cycle and fits a quintuplet into one beat', async () => {
    const { tracks } = translateDrums(GRID);
    const code = `setcpm(25)\nstack(\n${tracks.map(track => track.code).join(',\n')}\n)`;
    const [kick, hat] = await inspectTracks(code, 3);
    const onsets = kick.onsets!.map(time => Math.round(time * 1000) / 1000);
    expect(onsets.filter(time => time < 1)).toEqual([0, 0.375, 0.5]);
    expect(onsets.filter(time => time >= 2)).toEqual([2, 2.375, 2.5, 2.688, 2.75, 2.8, 2.85, 2.9, 2.95]);
    expect(hat.events).toBe(16);
  });
});
