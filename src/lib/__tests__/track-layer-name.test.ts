import { describe, expect, it } from 'vitest';
import { parseScore } from '../../agent/parser';
import { resolveStackLayerNames } from '../track-layer-name';

function resolve(stackCode: string) {
  const score = parseScore(stackCode);
  return resolveStackLayerNames(stackCode, score.layers);
}

describe('resolveStackLayerNames', () => {
  it('prefers explicit @layer names over direct variable identifiers', () => {
    const code = 'stack(/* @layer 主鼓 */ drums, /* @layer Lead_Vox */ vocals)';
    expect(resolve(code)).toEqual([
      { name: '主鼓', fromVariable: false },
      { name: 'Lead_Vox', fromVariable: false },
    ]);
  });

  it('uses direct variable identifiers verbatim, preserving casing and underscores', () => {
    const code = 'stack(instrumental, noise_bed, Vocals_Lead, $sub, _fx2)';
    expect(resolve(code)).toEqual([
      { name: 'instrumental', fromVariable: true },
      { name: 'noise_bed', fromVariable: true },
      { name: 'Vocals_Lead', fromVariable: true },
      { name: '$sub', fromVariable: true },
      { name: '_fx2', fromVariable: true },
    ]);
    // parseScore itself stays untouched so AI editing and score parsing are not polluted.
    expect(parseScore(code).layers.map(layer => layer.name)).toEqual([
      'layer_0',
      'layer_1',
      'layer_2',
      'layer_3',
      'layer_4',
    ]);
  });

  it('preserves original positional layer_N numbering when variables and anonymous items are mixed', () => {
    expect(resolve('stack(a, s("bd"), b, s("hh"))').map(item => item.name)).toEqual([
      'a',
      'layer_1',
      'b',
      'layer_3',
    ]);

    expect(resolve('stack(s("bd"), noise_bed, s("hh"))').map(item => item.name)).toEqual([
      'layer_0',
      'noise_bed',
      'layer_2',
    ]);

    const mixedWithExplicit = 'stack(/* @layer kit */ drums, bass_line, s("hh"), Lead_2, s("cp"))';
    expect(resolve(mixedWithExplicit)).toEqual([
      { name: 'kit', fromVariable: false },
      { name: 'bass_line', fromVariable: true },
      { name: 'layer_1', fromVariable: false },
      { name: 'Lead_2', fromVariable: true },
      { name: 'layer_3', fromVariable: false },
    ]);
  });

  it('falls back to original layer_N for non-direct or non-variable expressions', () => {
    const code = [
      'stack(',
      '  drums.gain(0.8),',
      '  (vocals),',
      '  kit.snare,',
      '  kit[0],',
      '  makeLayer(),',
      '  flag ? a : b,',
      '  a || b,',
      '  stack(inner_a, inner_b),',
      '  true,',
      '  null,',
      '  "bd"',
      ')',
    ].join('\n');
    const resolved = resolve(code);
    expect(resolved.every(item => !item.fromVariable)).toBe(true);
    expect(resolved.map(item => item.name)).toEqual(
      Array.from({ length: 11 }, (_, i) => `layer_${i}`),
    );
  });

  it('ignores non-@layer comments around direct variable arguments', () => {
    const code = 'stack(\n  /* main groove */\n  instrumental,\n  // bed\n  noise_bed /* tail */,\n)';
    expect(resolve(code)).toEqual([
      { name: 'instrumental', fromVariable: true },
      { name: 'noise_bed', fromVariable: true },
    ]);
  });

  it('supports duplicate variable names and @layer names matching variables', () => {
    expect(resolve('stack(pulse, pulse)')).toEqual([
      { name: 'pulse', fromVariable: true },
      { name: 'pulse', fromVariable: true },
    ]);
    expect(resolve('stack(/* @layer pulse */ s("bd"), pulse)')).toEqual([
      { name: 'pulse', fromVariable: false },
      { name: 'pulse', fromVariable: true },
    ]);
  });

  it('falls back safely to parseScore layer names when stack syntax cannot be reliably parsed', () => {
    const layers = [
      { name: 'layer_0', markerRange: undefined },
      { name: 'layer_1', markerRange: undefined },
    ];
    expect(resolveStackLayerNames('stack(a, ???)', layers)).toEqual([
      { name: 'layer_0', fromVariable: false },
      { name: 'layer_1', fromVariable: false },
    ]);
    expect(resolveStackLayerNames('other(a, b)', layers)).toEqual([
      { name: 'layer_0', fromVariable: false },
      { name: 'layer_1', fromVariable: false },
    ]);
  });
});
