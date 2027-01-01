import { beforeAll, describe, expect, it } from 'vitest';
import { barRange, buildArrangeView, offersArrangeView, sanitizeLabels, sectionRole } from '../arrange-view';
import { compareTrackSignatures, compareTrackViews, queryTrackSignatures } from '../strudel';

const STACK = `// house | BPM: 124
setcpm(124/4)
let form = "<0@4 1@8 0@4>"
stack(
  /* @layer drums */
  // four on the floor
  s("bd*4"),
  /* @layer bass */
  note("<c2 eb2 g2 bb2>*2").s("sawtooth").mask(form),
  /* @layer lead */
  note("<c4 d4 eb4>").s("triangle").mask("<0@12 1@4>")
).room(.2)`;

// A signal-driven .late() pushes notes across the cuts between sections.
const DRIFT = `setcpm(124/4)
stack(
  /* @layer keys */
  note("<c4 e4 g4 b4 d5 f5 a5 c6>*8").s("triangle")
    .late(sine.range(0, 0.012).slow(6))
    .gain("<0.3@4 0.5@8 0@4>"),
  /* @layer drums */
  s("bd*4").gain("<0@4 1@8 0@4>"),
  /* @layer lead */
  note("c5*2").s("sine").gain("<0@12 0.4@4>")
)`;

// Shared harmony and an alternation inside a step.
const CHORDS = `setcpm(120/4)
let chords = chord("<C^7 A-7 D-7 G7>").dict("ireal")
stack(
  /* @layer keys */
  n("<[0 <2 4>] [1 <2 4>]>").set(chords).voicing().s("piano").gain("<0@4 0.8@12>"),
  /* @layer drums */
  s("bd*4").gain("<1@12 0@4>"),
  /* @layer hats */
  s("hh*8").gain("<0@8 0.5@8>")
)`;

const DOLLAR = `setcpm(124/4)
let form = "<0@4 1@8 0@4>"
/* @layer drums */
$: s("bd*4")
/* @layer bass */
$: note("<c2 eb2 g2 bb2>*2").s("sawtooth").mask(form)
/* @layer ghost */
_$: s("cp")`;

describe('buildArrangeView with the real Strudel engine', () => {
  beforeAll(async () => {
    const { evalScope } = await import('@strudel/core');
    await evalScope(import('@strudel/core'), import('@strudel/mini'), import('@strudel/tonal'));
  });

  it('keeps distinct colliding voices across rests and re-entry', async () => {
    const source = 'stack(/* @layer hit */ s("bd").mask("<1@4 0@4 1@4>"), /* @layer hit */ s("~ hh").mask("<0@4 1@8>"))';
    const view = await buildArrangeView(source);
    expect(view?.sections.map(s => s.tracks)).toEqual([['hit'], ['hit'], ['hit', 'hit']]);
    expect(view?.code).toContain('s("bd")');
    expect(view?.code).toContain('s("~ hh")');
    expect(view?.code.match(/@layer hit /g)).toHaveLength(4);
  });

  it('writes voices, then each section\'s own material, then the arrangement', async () => {
    const view = await buildArrangeView(STACK, { zh: false });
    expect(view).not.toBeNull();
    expect(view!.sections.map(({ start, end, tracks }) => [start, end, tracks])).toEqual([
      [0, 4, ['drums']], [4, 12, ['drums', 'bass']], [12, 16, ['drums', 'lead']],
    ]);
    const code = view!.code;
    expect(code).toContain('let form = "<0@4 1@8 0@4>"');
    expect(code.indexOf('// ───────────── voices')).toBeLessThan(code.indexOf('// ───────────── sections'));
    expect(code.indexOf('// ───────────── sections')).toBeLessThan(code.indexOf('// ───────────── arrangement'));
    expect(code).toContain('// drums · four on the floor\nconst drums = s("bd*4")');
    // Masks open wherever the track sounds drop out; the lead's section starts
    // in step with its alternation, so it plays as written.
    expect(code).toContain('const lead = note("<c4 d4 eb4>").s("triangle")\n');
    // An alternation sped up with `*2` is cut like any other: no ribbon.
    expect(code).toContain('const bass = note("<c2 eb2 g2 bb2>*2").s("sawtooth")\n');
    expect(code).not.toContain('ribbon');
    expect(code).toMatch(/arrange\(\n {2}\[4, part1\],\n {2}\[8, part2\],\n {2}\[4, part3\]\n\)\.room\(\.2\)\n$/);
    // One pass of the form plays exactly as the track view.
    expect(await compareTrackViews(STACK, code, 16)).toEqual({ ok: true });
  });

  it('cuts sub-voices of an inner stack, timelines inside signals and repeated inner alternations', async () => {
    const nested = `setcpm(120/4)
stack(
  /* @layer drums */
  stack(
    s("bd*4").gain("<1 0.9>"),
    s("~ sd ~ <sd [sd*3]>")
  ).mask("<0@4 1@12>"),
  /* @layer bass */
  note("<c2 eb2>*2").s("sawtooth").lpf(sine.range(0, 400).add("<800@8 1500@8>")).mask("<1@12 0@4>"),
  /* @layer hats */
  s("<[hh*4]!4 <[hh*8] [hh*16]>!4 ~!8>").gain("<0.2 0.4>*2")
)`;
    const view = await buildArrangeView(nested, { zh: false });
    expect(view).not.toBeNull();
    const code = view!.code;
    expect(code).not.toContain('ribbon');
    expect(code).toContain('const bass = add => note("<c2 eb2>*2").s("sawtooth").lpf(sine.range(0, 400).add(add))\n');
    expect(code).not.toContain('.mask(1)');
    expect(code).toContain('bass(1500)');
    expect(code).toContain('hats("hh*8")');
    expect(await compareTrackViews(nested, code, 16)).toEqual({ ok: true });
  });

  it('keeps shared harmony in the voice and writes inner alternations out per section', async () => {
    const view = await buildArrangeView(CHORDS, { zh: false });
    expect(view).not.toBeNull();
    const code = view!.code;
    // `[0 <2 4>]` plays 2 on one pass of the outer alternation and 4 on the
    // next; every section the keys play in has the same cut, so it is the voice.
    expect(code).toContain('const keys = n("<[0 2] [1 2] [0 4] [1 4]>").set(chords).voicing().s("piano").gain(0.8)');
    expect(code).toContain('/* @layer keys */\n  keys,');
    // Each section's own levels stay with it.
    expect(code).toContain('const hats = s("hh*8").gain(0.5)');
    expect(await compareTrackViews(CHORDS, code, 16, { steady: true })).toEqual({ ok: true });
  });

  it('handles the $: form and leaves muted tracks out', async () => {
    const view = await buildArrangeView(DOLLAR, { zh: true });
    expect(view).not.toBeNull();
    expect(view!.code).not.toContain('ghost');
    expect(view!.code).not.toContain('$:');
    expect(await compareTrackViews(DOLLAR, view!.code, 16)).toEqual({ ok: true });
  });

  it('builds a piece whose signal-driven late() crosses the section cuts', async () => {
    const view = await buildArrangeView(DRIFT, { zh: false });
    expect(view).not.toBeNull();
    expect(view!.sections.map(({ start, end }) => [start, end])).toEqual([[0, 4], [4, 12], [12, 16]]);
    expect(view!.code).toContain('.late(sine.range(0, 0.012).slow(6))');
    expect(await compareTrackViews(DRIFT, view!.code, 16, { cuts: [0, 4, 12], steady: true })).toEqual({ ok: true });
  });

  it('uses section labels as identifiers and notes', async () => {
    const view = await buildArrangeView(STACK, { zh: false, labels: [
      { name: 'intro', note: 'drums alone' }, { name: 'groove', note: 'bass joins' }, { name: 'outro', note: 'lead takes over' },
    ] });
    expect(view!.code).toContain('// intro · bars 1–4 · drums alone · drums\nlet intro = stack(');
    expect(view!.code).toContain('// groove · bars 5–12 · bass joins · drums, bass\nlet groove = stack(');
    expect(view!.code).toContain('arrange(\n  [4, intro],\n  [8, groove],\n  [4, outro]\n)');
    expect(await compareTrackViews(STACK, view!.code, 16)).toEqual({ ok: true });
  });

  it('offers the view only from 3 sections on', async () => {
    expect(await offersArrangeView(STACK)).toBe(true);
    expect(await offersArrangeView('stack(/* @layer a */ s("bd*4"), /* @layer b */ s("hh*8"))')).toBe(false);
    expect(await buildArrangeView('s("bd*4")')).toBeNull();
  });
});

describe('section headers', () => {
  const sections = [
    { start: 0, end: 4, tracks: ['MOTIF', 'PAD'] },
    { start: 4, end: 8, tracks: ['MOTIF', 'KICK', 'BASS', 'PAD'] },
    { start: 8, end: 24, tracks: ['MOTIF', 'KICK', 'BASS', 'HAT', 'PAD'] },
    { start: 24, end: 36, tracks: ['MOTIF', 'PAD', 'LEAD'] },
  ];

  it('counts bars from 1, one cycle per bar', () => {
    expect(barRange(sections[0], true)).toBe('第 1–4 小节');
    expect(barRange(sections[3], false)).toBe('bars 25–36');
    expect(barRange({ start: 7, end: 8, tracks: [] }, true)).toBe('第 8 小节');
  });

  it('says what a section does from who enters and leaves', () => {
    expect(sections.map((_, index) => sectionRole(sections, index, true))).toEqual([
      '前奏',
      '推进：KICK、BASS 进入',
      '全编制主段：HAT 进入',
      '尾声：LEAD 进入，KICK、BASS、HAT 退出',
    ]);
    expect(sectionRole(sections, 1, false)).toBe('build: KICK, BASS join');
  });

  it('writes the default headers in Chinese', async () => {
    const view = await buildArrangeView(STACK, { zh: true });
    expect(view!.code).toContain('// part1 · 第 1–4 小节 · 前奏 · drums\nlet part1 = stack(');
    expect(view!.code).toContain('// part2 · 第 5–12 小节 · 全编制主段：bass 进入 · drums、bass\n');
  });
});

describe('compareTrackSignatures', () => {
  const event = (begin: number, end: number, note = 'c4') => ({ begin, key: `${begin.toFixed(6)}|${end.toFixed(6)}|${note}` });
  const tracks = (...events: { begin: number; key: string }[]) => new Map([['keys', events]]);

  it('allows a note trimmed at a cut and the stub it leaves after it', async () => {
    const original = tracks(event(3.881, 4.006), event(4.006, 4.131));
    expect(compareTrackSignatures(original, tracks(event(3.881, 4), event(4, 4.006), event(4.006, 4.131)))).toEqual({ ok: true });
  });

  it('still reports a shortened note away from a cut, or a moved onset', async () => {
    expect(compareTrackSignatures(tracks(event(1.5, 1.75)), tracks(event(1.5, 1.74)))).toEqual({ ok: false, kind: 'events', track: 'keys', cycle: 1 });
    expect(compareTrackSignatures(tracks(event(2, 2.25)), tracks(event(2.001, 2.25)))).toEqual({ ok: false, kind: 'events', track: 'keys', cycle: 2 });
    expect(compareTrackSignatures(tracks(event(2, 2.25)), tracks(event(2, 2.25, 'd4')))).toEqual({ ok: false, kind: 'events', track: 'keys', cycle: 2 });
  });

  it('queries in the given pieces', async () => {
    const signatures = await queryTrackSignatures(DRIFT, 16, { spans: [[4, 12]] });
    const begins = [...signatures!.values()].flat().map(({ begin }) => begin);
    expect(begins.length).toBeGreaterThan(0);
    expect(begins.every(begin => begin >= 4 && begin < 12)).toBe(true);
  });
});

describe('sanitizeLabels', () => {
  it('keeps unique safe identifiers and replaces unusable ones', () => {
    expect(sanitizeLabels([{ name: 'intro' }, { name: 'intro' }, { name: 'let' }], 3, [])).toEqual([
      { name: 'intro' }, { name: 'intro2' }, { name: 'part3' },
    ]);
    expect(sanitizeLabels([{ name: 'form' }], 1, ['form'])).toEqual([{ name: 'form2' }]);
    expect(sanitizeLabels([{ name: 'a' }], 2, [])).toBeUndefined();
  });
});
