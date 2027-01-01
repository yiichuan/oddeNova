import { describe, expect, it } from 'vitest';
import en from '../../../themes/beta-1.0/theme.en.strudel.js?raw';
import zh from '../../../themes/beta-1.0/theme.zh.strudel.js?raw';
import { abcToStrudel, translateAbc } from '../../agent/abc-score';
import { recordScore } from '../../agent/score-source';
import { parseScore } from '../../agent/parser';
import { getPlaybackTimeline } from '../strudel-timing';
import { gridSource, musicMap, musicTicks, signature, tempoPatch, validBpm } from '../track-music';

describe('verified quarter-note mapping', () => {
  it.each([['en', en], ['zh', zh]])('keeps the %s released theme through tempo, order and name changes', (_, code) => {
    const map = musicMap(code)!;
    expect(map).toMatchObject({ quarters: 4, bpm: 96, meter: { n: 4, d: 4 } });
    const changed = tempoPatch(code, map, 120)!;
    expect(changed.next).toContain('BPM: 120');
    const score = parseScore(changed.next);
    const reordered = changed.next.slice(0, score.stackArgsStart) +
      score.layers.reverse().map(l => changed.next.slice(l.rawStart, l.rawEnd)).join(',') + '\n)';
    const reopened = musicMap(reordered.replace('@layer horizon', '@layer 新名字'))!;
    expect(reopened.bpm).toBe(120);
    expect(gridSource(reopened)).toBe(gridSource(map));
    expect(gridSource({ ...map, identity: map.identity + 'x' })).not.toBe(gridSource(map));
    expect(gridSource({ ...map, meter: { n: 3, d: 4 } })).not.toBe(gridSource(map));
    expect([8,16].map(c => c / map.cps)).toEqual([20,40]);
    expect([8,16].map(c => c / reopened.cps)).toEqual([16,32]);
    expect(getPlaybackTimeline(changed.next, '', false, false).durationSeconds).toBe(64);
    expect(musicMap(changed.next.replace('stack(', 'stack(silence,'))).toBeNull();
    expect(tempoPatch(changed.next, map, 140)).toBeNull();
  });
  it('reads a real generated score with a padded pickup and a non-quarter tempo unit', () => {
    const abc = 'M:6/8\nL:1/8\nQ:3/8=64\nK:C\nV:signal\nA | A2 z A2 z |]';
    const generated = translateAbc(abc);
    expect(generated.pickup).toBe(true);
    const code = abcToStrudel(abc);
    const source = recordScore(undefined, { abc }, generated.tracks);
    const map = musicMap(code, [{ code, scoreSource: source }]);
    expect(map).toMatchObject({ bpm: 96, quarters: 3, meter: { n: 6, d: 8 } });
    const edited = tempoPatch(code, map!, 120)!;
    expect(musicMap(edited.next, [{ code, scoreSource: source }])?.bpm).toBe(120);
  });
  const layer = 'freq("440*4").s("sine")';
  const code = 'setcpm(32)\nstack(/* @layer A */ ' + layer + ')';
  const source = { header: { M: '6/8', Q: '3/8=64' }, voices: { A: 'V:A' }, generated: { A: layer } };
  it('validates the recorded translation and uses quarter BPM even for compound time', () => {
    const versions = [{ code, scoreSource: source }];
    const map = musicMap(code, versions)!;
    expect(map).toMatchObject({ bpm: 96, quarters: 3 });
    expect(musicMap(code.replace('setcpm(32)', 'setcpm(48)'), versions)).toBeNull();
    const next = tempoPatch(code, map, 120.25)!;
    expect(musicMap(next.next, versions)?.bpm).toBe(120.25);
    expect(next.next.slice(next.insert.length)).toEqual(code.slice(next.to));
    expect(musicMap(code, [{ code, scoreSource: { ...source, header: {} } }])).toMatchObject({ assumed: true, quarters: 4 });
    expect(musicMap(code, [{ code, scoreSource: { ...source, header: { M: '3/4', Q: '1/4=120' } } }])).toBeNull();
    expect(musicMap(code, [{ code, scoreSource: { ...source, generated: {} } }])).toBeNull();
    expect(musicMap(code, [{ code, scoreSource: { ...source, drums: { meter: '4/4', voices: {} } } }])).toBeNull();
  });
  it('rejects guesses, detached sources, dynamic rates and pitch-dependent transforms', () => {
    expect(musicMap('// BPM: 96 | 4/4\n' + code)).toBeNull();
    expect(musicMap(code.replace(layer, 'silence'), [{ code, scoreSource: source }])).toBeNull();
    for (const setter of ['setcps(0.4)\nsetcpm(15)', 'setcps(rate)', 'if (true) setcps(.4)', '']) {
      expect(musicMap(zh.replace('setcps(0.4)', setter))).toBeNull();
    }
    const unsafe = layer + '.loopAt(2)';
    const fit = code.replace(layer, unsafe);
    const map = musicMap(fit, [{ code: fit, scoreSource: { ...source, generated: { A: unsafe } } }])!;
    expect(map.blocked).toBe('unsafe');
    expect(tempoPatch(fit, map, 120)).toBeNull();
  });
  it('checks edit boundaries', () => {
    for (const v of ['20', '120.25', '400']) expect(validBpm(v)).toBe(true);
    for (const v of ['19.99','400.01','1e2','120.003','']) expect(validBpm(v)).toBe(false);
    for (const v of ['1/2','5/4','7/8','32/16']) expect(signature(v)).toBeTruthy();
    for (const v of ['0/4','33/4','2/3','2.5/8']) expect(signature(v)).toBeNull();
  });
});

describe('meter grid independent of transport', () => {
  it('numbers from one, crosses cycle boundaries, and accents 3+3', () => {
    const grid = musicTicks(0, 2, 2, 960, 4, { n: 6, d: 8 });
    expect(grid.bars).toEqual([0, .75, 1.5]);
    expect(grid.groups).toEqual([.375, 1.125, 1.875]);
    expect(grid.labels.get(0)).toBe('1');
    expect(grid.labels.get(1)).toBe('2.3');
    expect(musicTicks(.8, 2, 1, 500, 4, { n: 6, d: 8 }).labels.get(1)).toBe('2.3');
  });
  it('thins labels without a phase shift and bounds work at low zoom', () => {
    const grid = musicTicks(0, 3200, 3200, 180, 4, { n: 1, d: 16 });
    expect(grid.labels.size).toBeLessThanOrEqual(5);
    expect(grid.labels.get(0)).toBe('1');
    expect(musicTicks(0, 4, 4, 800, 4, { n: 5, d: 4 }).bars).toEqual([0,1.25,2.5,3.75]);
  });
});
