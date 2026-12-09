import { describe, expect, it } from 'vitest';
import { describeEditTargets, scoreLayout } from '../score-layout';

const score = 'setcps(0.5)\nstack(/* @layer kick */ s("bd").gain(0.8).pan(0), /* @layer bass */ note("c2").s("sine"))';

const piano = [
  '// Piano | BPM: 86',
  'setcps(86/240)',
  '',
  'stack(',
  '  /* @layer MELODY */',
  '  // the melody',
  '  note("e4 f4")',
  '    .s("gm_piano")',
  '    .gain(perlin.range(0.4, 0.6)),',
  '',
  '  /* @layer PAD */',
  '  // a pad',
  '  (note("a3").s("sine")),',
  ')',
].join('\n');

describe('score layout', () => {
  it('gives each stack layer a slot from its marker through its pattern and grouping parentheses', () => {
    const layout = scoreLayout(piano);
    expect(layout.form).toBe('stack');
    expect(layout.layers.map(layer => piano.slice(layer.start, layer.end))).toEqual([
      '/* @layer MELODY */\n  // the melody\n  note("e4 f4")\n    .s("gm_piano")\n    .gain(perlin.range(0.4, 0.6))',
      '/* @layer PAD */\n  // a pad\n  (note("a3").s("sine"))',
    ]);
    expect(piano.slice(layout.tracksStart)).toMatch(/^stack\(/);
  });

  it('matches layer IDs and labels', () => {
    expect(describeEditTargets(score).layers).toMatchObject([
      { id: 'layer-1', label: 'kick' }, { id: 'layer-2', label: 'bass' },
    ]);
    expect(describeEditTargets('stack(s("bd"))').canRemoveLayers).toBe(false);
    expect(describeEditTargets('stack(s("bd"), s("hh"))\nstack(s("sd"))')).toMatchObject({ canAddLayers: false, canRemoveLayers: false });
  });
});

describe('$: track form', () => {
  const tracks = 'setcpm(30)\nlet form = "<0 1>"\n\n/* @layer kick */\n$: s("bd*4").mask(form).gain(0.8)\n\n/* @layer hat */\n// offbeat hats\n$: s("~ hh").gain(0.5)\n\n/* @layer pad */\n_$: note("c3").s("sine")';

  it('names $: tracks by @layer, slots them from their marker and offers adding and removing', () => {
    const targets = describeEditTargets(tracks);
    expect(targets.layers.map(layer => layer.label)).toEqual(['kick', 'hat', 'pad']);
    expect(targets).toMatchObject({ canAddLayers: true, canRemoveLayers: true });
    const [, hat] = scoreLayout(tracks).layers;
    expect(tracks.slice(hat.start, hat.end)).toBe('/* @layer hat */\n// offbeat hats\n$: s("~ hh").gain(0.5)');
  });

  it('finds arrange sections with their durations', () => {
    expect(describeEditTargets('arrange([4, s("bd")], [8, s("bd hh")])').sections)
      .toMatchObject([{ id: 'section-1', duration: '4' }, { id: 'section-2', duration: '8' }]);
  });
});
