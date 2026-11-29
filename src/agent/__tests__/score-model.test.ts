import { describe, it, expect } from 'vitest';
import { analyzeScore, spanText } from '../score-model';
import { parseScore, completedDraftPrefix } from '../parser';

const TRACKS = `// house | BPM: 124
setcpm(124/4)
let chords = chord("<Am7!8 Fmaj7!8>").dict("ireal")

/* @layer drums */
// four on the floor from cycle 9
$: s("bd*4").mask("<0@8 1@24>")

/* @layer bass */
$: n("0 ~ 0 7").set(chords).voicing()
  .s("sawtooth")
  .lpf(600)

/* @layer pad */
_$: chords.voicing().s("supersaw")`;

const SECTIONS = `setcpm(124/4)
let chords = chord("<Am7!8 Fmaj7!8>").dict("ireal")
let intro = stack(
  /* @layer bass */ n("0 ~ 0 7").set(chords).voicing().s("sawtooth")
)
let drop = stack(
  /* @layer drums */ s("bd*4"),
  /* @layer bass */ n("0 0 7 0").set(chords).voicing().s("sawtooth")
)
stack(
  arrange([8, intro], [24, drop]),
  /* @layer pad */ chords.voicing().s("supersaw")
)`;

describe('analyzeScore — 轨道写法', () => {
  const model = analyzeScore(TRACKS);

  it('识别为 tracks 的 $: 形式，按 @layer 命名每条轨道', () => {
    expect(model.shape).toBe('tracks');
    expect(model.trackForm).toBe('dollar');
    expect(model.tracks.map(t => t.name)).toEqual(['drums', 'bass', 'pad']);
    expect(model.tracks.every(t => t.origin === 'dollar' && t.named)).toBe(true);
  });

  it('_$: 是静音轨道', () => {
    expect(model.tracks.map(t => t.muted)).toEqual([false, false, true]);
  });

  it('轨道槽位从 @layer 标记开始，表达式不含 $:', () => {
    const drums = model.tracks[0];
    expect(spanText(TRACKS, drums.span)).toMatch(/^\/\* @layer drums \*\/[\s\S]*\$: s\("bd\*4"\)/);
    expect(spanText(TRACKS, drums.expression)).toBe('s("bd*4").mask("<0@8 1@24>")');
  });

  it('读取 setcpm 速度和共享绑定', () => {
    expect(model.tempo?.kind).toBe('setcpm');
    expect(model.tempo?.cps).toBeCloseTo(124 / 4 / 60);
    expect(model.bindings.map(b => b.name)).toEqual(['chords']);
  });

  it('没有 @layer 的轨道自动编号', () => {
    const auto = analyzeScore('$: s("bd*4")\n$: s("hh*8")');
    expect(auto.shape).toBe('tracks');
    expect(auto.tracks.map(t => [t.name, t.named])).toEqual([['layer_0', false], ['layer_1', false]]);
  });

  it('具名标签或多余的顶层表达式不是轨道写法', () => {
    expect(analyzeScore('drums: s("bd*4")\n$: s("hh*8")').shape).toBe('freeform');
    expect(analyzeScore('$: s("bd*4")\ns("hh*8")').shape).toBe('freeform');
  });
});

describe('analyzeScore — 段落写法', () => {
  const model = analyzeScore(SECTIONS);

  it('识别 arrange 段落、时长和起点', () => {
    expect(model.shape).toBe('sections');
    expect(model.sections.map(s => [s.name, s.cycles, s.startCycle])).toEqual([['intro', 8, 0], ['drop', 24, 8]]);
    expect(model.totalCycles).toBe(32);
  });

  it('轨道是各段 @layer 的并集，外面垫的底层也算', () => {
    expect(model.tracks.map(t => t.name)).toEqual(['bass', 'drums', 'pad']);
    expect(model.sections.map(s => s.trackNames)).toEqual([['bass'], ['drums', 'bass']]);
  });

  it('段落变量标为 section 绑定', () => {
    expect(model.bindings.filter(b => b.role === 'section').map(b => b.name)).toEqual(['intro', 'drop']);
  });

  it('直接写 arrange 且段落内联也能识别', () => {
    const inline = analyzeScore('arrange([4, stack(/* @layer a */ s("bd"))], [4, s("hh")])');
    expect(inline.shape).toBe('sections');
    expect(inline.sections.map(s => s.trackNames)).toEqual([['a'], []]);
  });
});

describe('analyzeScore — 其他形态', () => {
  it('stack 形式的轨道写法，记录整首处理', () => {
    const code = 'setcps(0.5)\nstack(\n  /* @layer kick */ s("bd*4"),\n  s("hh*8")\n).room(.2)';
    const model = analyzeScore(code);
    expect(model.shape).toBe('tracks');
    expect(model.trackForm).toBe('stack');
    expect(model.tracks.map(t => t.name)).toEqual(['kick', 'layer_0']);
    expect(spanText(code, model.globalChain!)).toBe('.room(.2)');
  });

  it('带 @layer 的 arrange 参数是轨道，不是段落编排', () => {
    const model = analyzeScore('stack(\n  /* @layer lead */ arrange([4, note("c")], [4, note("e")]),\n  /* @layer kick */ s("bd*4")\n)');
    expect(model.shape).toBe('tracks');
    expect(model.trackForm).toBe('stack');
    expect(model.tracks.map(t => t.name)).toEqual(['lead', 'kick']);
  });

  it('$: 与顶层 stack 混用归为 freeform', () => {
    const model = analyzeScore('$: s("bd*4")\nstack(s("hh*8"))');
    expect(model.shape).toBe('freeform');
    expect(model.mixedForms).toBe(true);
  });

  it('单个表达式', () => {
    expect(analyzeScore('setcps(0.5)\ns("bd*4")').shape).toBe('single');
  });

  it('语法错误归为 freeform', () => {
    expect(analyzeScore('s("bd" }}').shape).toBe('freeform');
  });
});

describe('parseScore 适配层 — 轨道写法', () => {
  it('每条 $: 轨道成为一个 layer', () => {
    const score = parseScore(TRACKS);
    expect(score.shape).toBe('tracks');
    expect(score.hasStack).toBe(false);
    expect(score.bpm).toBe(124);
    expect(score.layers.map(l => l.name)).toEqual(['drums', 'bass', 'pad']);
    expect(score.layers[1].source).toBe('n("0 ~ 0 7").set(chords).voicing()\n  .s("sawtooth")\n  .lpf(600)');
    expect(score.layers[0].envelope).toBe('mask/32');
  });

  it('layer 槽位覆盖整段 @layer 标记到语句结尾', () => {
    const score = parseScore(TRACKS);
    const pad = score.layers[2];
    expect(TRACKS.slice(pad.rawStart, pad.rawEnd)).toBe('/* @layer pad */\n_$: chords.voicing().s("supersaw")');
  });

  it('旧 stack 写法的结果不变', () => {
    const score = parseScore('setcps(0.5)\nstack(/* @layer a */ s("bd"), /* @layer b */ s("hh"))');
    expect(score.shape).toBe('tracks');
    expect(score.hasStack).toBe(true);
    expect(score.layers.map(l => l.name)).toEqual(['a', 'b']);
  });
});

describe('completedDraftPrefix — 轨道写法', () => {
  it('最后一条轨道开始前的内容都是完整的', () => {
    const partial = 'setcpm(30)\n/* @layer a */\n$: s("bd*4")\n/* @layer b */\n$: s("hh';
    expect(completedDraftPrefix(partial)).toBe('setcpm(30)\n/* @layer a */\n$: s("bd*4")');
  });

  it('只有一条未完成的轨道时只显示速度', () => {
    expect(completedDraftPrefix('setcpm(30)\n/* @layer a */\n$: s("bd')).toBe('setcpm(30)');
  });

  it('轨道内部的 stack 不当作顶层 stack', () => {
    const partial = '/* @layer a */\n$: stack(s("bd"), s("hh"))\n/* @layer b */\n$: s("';
    expect(completedDraftPrefix(partial)).toBe('/* @layer a */\n$: stack(s("bd"), s("hh"))');
  });
});

describe('trackViewIssues', () => {
  it('报出 $: 与顶层表达式混用', async () => {
    const { trackViewIssues } = await import('../score-model');
    expect(trackViewIssues('$: s("bd")\nstack(s("hh"))')).toEqual([{ kind: 'mixed-forms' }]);
  });

  it('报出 hush / all / each，不把它们算作顶层表达式', async () => {
    const { trackViewIssues, analyzeScore: analyze } = await import('../score-model');
    const code = '$: s("bd")\nall(x => x.room(.2))\nhush()';
    expect(analyze(code).shape).toBe('tracks');
    expect(trackViewIssues(code)).toEqual([
      { kind: 'repl-call', name: 'all', line: 2 },
      { kind: 'repl-call', name: 'hush', line: 3 },
    ]);
  });

  it('报出以 ( [ ` 开头、被接到上一条轨道的续行', async () => {
    const { trackViewIssues } = await import('../score-model');
    const code = '/* @layer a */\n$: s("bd")\n/* @layer b */\n$: note("c")\n["e", "g"].forEach(() => {})';
    expect(trackViewIssues(code)).toEqual([{ kind: 'line-continuation', track: 'b', line: 5 }]);
  });

  it('以 . 开头的方法链续行没有问题', async () => {
    const { trackViewIssues } = await import('../score-model');
    expect(trackViewIssues('$: s("bd")\n  .gain(.8)\n$: s("hh")')).toEqual([]);
  });
});

describe('trackViewIssues — dangling top-level patterns', () => {
  it('reports several bare top-level patterns, of which only the last would play', async () => {
    const { trackViewIssues } = await import('../score-model');
    const code = 'setcps(0.5)\n/* @layer a */\ns("bd*4")\n/* @layer b */\nnote("c2")';
    expect(trackViewIssues(code)).toEqual([{ kind: 'dangling-expressions', lines: [3, 5] }]);
  });

  it('does not count setup calls such as samples() as patterns', async () => {
    const { trackViewIssues, analyzeScore: analyze } = await import('../score-model');
    expect(trackViewIssues('samples({ x: "x.wav" })\ns("x*4")')).toEqual([]);
    expect(analyze('await samples("github:a/b")\n$: s("bd")').shape).toBe('tracks');
  });
});
