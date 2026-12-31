import { beforeAll, describe, expect, it } from 'vitest';
import { compareTrackViews } from '../strudel';

const TRACKS = `setcps(0.5)
let form = "<0@2 1@2>"
stack(
  /* @layer kick */ s("bd*4").mask(form),
  /* @layer bass */ note("<c2 eb2>").s("sawtooth"),
  /* @layer pad */ note("c4").s("sine").gain(0.3)
)`;

const DOLLAR = `setcps(0.5)
let form = "<0@2 1@2>"
/* @layer kick */
$: s("bd*4").mask(form)
/* @layer bass */
$: note("<c2 eb2>").s("sawtooth")
/* @layer pad */
$: note("c4").s("sine").gain(0.3)`;

const SECTIONS = `setcps(0.5)
let intro = stack(/* @layer bass */ note("<c2 eb2>").s("sawtooth"))
let drop = stack(
  /* @layer kick */ s("bd*4"),
  /* @layer bass */ note("<c2 eb2>").s("sawtooth")
)
stack(arrange([2, intro], [2, drop]), /* @layer pad */ note("c4").s("sine").gain(0.3))`;

describe('compareTrackViews with the real Strudel engine', () => {
  beforeAll(async () => {
    const { evalScope } = await import('@strudel/core');
    await evalScope(import('@strudel/core'), import('@strudel/mini'), import('@strudel/tonal'));
  });

  it('accepts a section view that plays the same as the stack-form track view', async () => {
    expect(await compareTrackViews(TRACKS, SECTIONS, 8)).toEqual({ ok: true });
  });

  it('accepts the $: form as the track view', async () => {
    expect(await compareTrackViews(DOLLAR, SECTIONS, 8)).toEqual({ ok: true });
  });

  it('names the track and cycle where the views part', async () => {
    const changed = SECTIONS.replace('stack(\n  /* @layer kick */ s("bd*4")', 'stack(\n  /* @layer kick */ s("bd*2")');
    expect(await compareTrackViews(TRACKS, changed, 8)).toEqual({ ok: false, kind: 'events', track: 'kick', cycle: 2 });
  });

  it('reports tracks missing from either view', async () => {
    const withoutPad = SECTIONS.replace(', /* @layer pad */ note("c4").s("sine").gain(0.3))', ')');
    expect(await compareTrackViews(TRACKS, withoutPad, 8)).toEqual({ ok: false, kind: 'names', missing: ['pad'], extra: [] });
  });
});

describe('inspectTracks with the real Strudel engine', () => {
  beforeAll(async () => {
    const { evalScope } = await import('@strudel/core');
    await evalScope(import('@strudel/core'), import('@strudel/mini'), import('@strudel/tonal'));
  });

  it('previews each track and flags silent and pitchless tracks', async () => {
    const { inspectTracks } = await import('../strudel');
    const code = `setcps(0.5)
stack(
  /* @layer lead */ note("c4 e4 g4"),
  /* @layer bass */ n("0 2").s("sawtooth"),
  /* @layer ghost */ s("bd*4").mask("0")
)`;
    const result = await inspectTracks(code, 4);
    expect(result.map(({ track, events, preview, pitchless }) => ({ track, events, preview, pitchless }))).toEqual([
      { track: 'lead', events: 12, preview: 'c4 e4 g4', pitchless: 0 },
      { track: 'bass', events: 8, preview: '0 2', pitchless: 8 },
      { track: 'ghost', events: 0, preview: '', pitchless: 0 },
    ]);
  });
});
