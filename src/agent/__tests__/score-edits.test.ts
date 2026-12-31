import { describe, expect, it } from 'vitest';
import { applyScoreEdits, type EditResult } from '../score-edits';
import { parseScore } from '../parser';

const piano = [
  '// Piano | BPM: 86',
  'setcps(86/240)',
  '',
  'stack(',
  '  /* @layer MELODY */',
  '  // the melody',
  '  note("e4 f4")',
  '    .s("gm_piano")',
  '    .late(0.01),',
  '',
  '  /* @layer TIMPANI */',
  '  // a soft pulse',
  '  note("a1")',
  '    .s("timpani")',
  '    .gain(perlin.range(0.34, 0.48).slow(7))',
  ')',
].join('\n');

const codeOf = (result: EditResult) => {
  if (!result.ok) throw new Error(result.error);
  return result.code;
};

describe('applyScoreEdits', () => {
  it('appends stack layers and shared definitions without touching existing layers', () => {
    const result = applyScoreEdits(piano, {
      definitions: 'let chords = chord("<Am G>").dict("ireal")',
      addLayers: ['/* @layer CELLO */\n// low roots\nn("0").set(chords)\n  .s("gm_cello")', '/* @layer HORN */\nnote("e4")'],
    });
    expect(codeOf(result)).toBe(piano
      .replace('stack(', 'let chords = chord("<Am G>").dict("ireal")\n\nstack(')
      .replace('.slow(7))\n)', '.slow(7)),\n\n  /* @layer CELLO */\n  // low roots\n  n("0").set(chords)\n    .s("gm_cello"),'
        + '\n\n  /* @layer HORN */\n  note("e4")\n)'));
    expect(result).toMatchObject({ changed: ['CELLO', 'HORN'] });
  });

  it('keeps a trailing comma after appended layers', () => {
    const code = codeOf(applyScoreEdits('stack(\n  s("bd"),\n)', { addLayers: ['s("hh")'] }));
    expect(code).toBe('stack(\n  s("bd"),\n\n  s("hh"),\n)');
  });

  it('replaces a targeted layer, its comment and an expression parameter', () => {
    const code = codeOf(applyScoreEdits(piano, {
      layers: [{ id: 'layer-2', code: '  /* @layer TIMPANI */\n  // accents at phrase ends\n  note("a1")\n    .s("timpani")\n    .gain("<1@3 1.4>".mul(perlin.range(0.3, 0.44)))' }],
    }));
    expect(code).toBe(piano.replace('// a soft pulse', '// accents at phrase ends')
      .replace('perlin.range(0.34, 0.48).slow(7)', '"<1@3 1.4>".mul(perlin.range(0.3, 0.44))'));
  });

  it('keeps the layer marker when a replacement leaves it out and strips a stray comma', () => {
    const code = codeOf(applyScoreEdits(piano, {
      layers: [{ id: 'layer-1', code: 'note("e4 g4"),' }],
    }));
    expect(code).toContain('stack(\n  /* @layer MELODY */\n  note("e4 g4"),\n\n  /* @layer TIMPANI */');
  });

  it('combines edits in one call and names unknown IDs', () => {
    const code = codeOf(applyScoreEdits(piano, {
      layers: [{ id: 'layer-1', code: '/* @layer MELODY */\nnote("e4 g4")' }],
      addLayers: ['/* @layer CELLO */\nnote("a2")'],
      tempo: '90/240',
    }));
    expect(code).toContain('setcps(90/240)');
    expect(code).toContain('  /* @layer MELODY */\n  note("e4 g4"),');
    expect(code).toMatch(/slow\(7\)\),\n\n {2}\/\* @layer CELLO \*\/\n {2}note\("a2"\)\n\)$/);
    expect(applyScoreEdits(piano, { layers: [{ id: 'layer-7', code: 's("bd")' }] }))
      .toMatchObject({ ok: false, error: expect.stringMatching(/Unknown layer ID layer-7; current layers are layer-1, layer-2/) });
    expect(applyScoreEdits(piano, { layers: [{ id: 'layer-1', code: 's("bd")' }], removeLayers: ['layer-1'] }))
      .toMatchObject({ ok: false, error: expect.stringMatching(/both replaced and removed/) });
  });

  it('explains a replacement that would split into two layers', () => {
    expect(applyScoreEdits(piano, {
      layers: [{ id: 'layer-1', code: 'note("e4"), note("g4")' }],
    })).toMatchObject({ ok: false, error: expect.stringMatching(/Expected 2 layers after the edit, found 3/) });
  });

  it('only accepts declarations as definitions', () => {
    expect(applyScoreEdits(piano, { addLayers: ['s("hh")'], definitions: 's("bd")' }))
      .toMatchObject({ ok: false, error: expect.stringMatching(/let\/const\/function declarations/) });
  });

  it('removes stack layers at the start, middle and end with balanced commas', () => {
    const three = 'stack(\n  /* @layer A */ s("bd"),\n  /* @layer B */ s("hh"),\n  /* @layer C */ s("sd")\n).gain(0.9)';
    const remove = (targets: string[]) => codeOf(applyScoreEdits(three, { removeLayers: targets }));
    expect(remove(['layer-1'])).toBe('stack(\n  /* @layer B */ s("hh"),\n  /* @layer C */ s("sd")\n).gain(0.9)');
    expect(remove(['layer-2'])).toBe('stack(\n  /* @layer A */ s("bd"),\n  /* @layer C */ s("sd")\n).gain(0.9)');
    expect(remove(['layer-3'])).toBe('stack(\n  /* @layer A */ s("bd"),\n  /* @layer B */ s("hh")\n).gain(0.9)');
    expect(remove(['layer-2', 'layer-3'])).toBe('stack(\n  /* @layer A */ s("bd")\n).gain(0.9)');
    expect(applyScoreEdits(three, {
      removeLayers: ['layer-1', 'layer-2', 'layer-3'],
    })).toMatchObject({ ok: false, error: expect.stringMatching(/At least one layer must remain/) });
  });

  it('edits $: tracks in their own form', () => {
    const tracks = 'setcpm(30)\n\n/* @layer kick */\n$: s("bd*4")\n\n/* @layer hat */\n// offbeat hats\n$: s("~ hh")\n\n/* @layer pad */\n$: note("c3")';
    expect(codeOf(applyScoreEdits(tracks, { removeLayers: ['layer-2'] })))
      .toBe('setcpm(30)\n\n/* @layer kick */\n$: s("bd*4")\n\n/* @layer pad */\n$: note("c3")');
    expect(codeOf(applyScoreEdits(tracks, { addLayers: ['/* @layer clap */\n$: s("~ cp")'] })))
      .toBe(tracks + '\n\n/* @layer clap */\n$: s("~ cp")');
    expect(codeOf(applyScoreEdits(tracks, {
      layers: [{ id: 'layer-2', code: '/* @layer hat */\n// busier hats\n$: s("hh*8")' }],
    }))).toBe(tracks.replace('// offbeat hats\n$: s("~ hh")', '// busier hats\n$: s("hh*8")'));
  });

  it('replaces a section pattern and the tempo', () => {
    const arranged = 'setcps(0.5)\narrange([4, s("bd")], [8, s("bd hh")])';
    expect(codeOf(applyScoreEdits(arranged, {
      sections: [{ id: 'section-2', code: 's("bd hh sd")' }],
    }))).toBe('setcps(0.5)\narrange([4, s("bd")], [8, s("bd hh sd")])');
    expect(codeOf(applyScoreEdits(arranged, { tempo: '132/240' }))).toBe(arranged.replace('0.5', '132/240'));
    expect(applyScoreEdits(arranged, { tempo: 'speed()' }))
      .toMatchObject({ ok: false, error: expect.stringMatching(/number or simple arithmetic/) });
  });

  it('keeps the top comment BPM in step with a tempo change, in the score\'s own beats', () => {
    const fiveFour = '// Five Notes | BPM: 84\nsetcpm(16.8)\nstack(\n  /* @layer LEAD */\n  note("a3 b3")\n)';
    const code = codeOf(applyScoreEdits(fiveFour, { tempo: '21' }));
    expect(code.split('\n')[0]).toBe('// Five Notes | BPM: 105');
    expect(parseScore(code).bpm).toBe(105);
  });
});
