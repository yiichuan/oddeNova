// src/agent/__tests__/parser.test.ts
import { describe, it, expect } from 'vitest';
import { parseScore, bpmToCps, summariseScore } from '../parser';

describe('parseScore — 基础结构', () => {
  it('空字符串返回空结果', () => {
    const r = parseScore('');
    expect(r.hasStack).toBe(false);
    expect(r.layers).toEqual([]);
    expect(r.cps).toBeNull();
  });

  it('只有 setcps 无 stack', () => {
    const r = parseScore('setcps(0.5)');
    expect(r.cps).toBeCloseTo(0.5);
    expect(r.bpm).toBe(120);
    expect(r.hasStack).toBe(false);
    expect(r.layers).toEqual([]);
  });

  it('setcps 为算术表达式（如 100/240）应正确求值', () => {
    const r = parseScore('setcps(100/240)');
    expect(r.cps).toBeCloseTo(100 / 240);
    expect(r.bpm).toBe(100);
  });

  it('顶部注释写了 BPM 时按它读速度，不按每小节 4 拍反推（5/4、3/4）', () => {
    expect(parseScore('// Five Notes | BPM: 84\nsetcpm(16.8)\nstack(note("a3"))').bpm).toBe(84);
    expect(parseScore('// 生日快乐 | BPM: 100\nsetcpm(33.333)\nstack(note("e4"))').bpm).toBe(100);
    expect(parseScore('// Five Notes | BPM: 84\nstack(note("a3"))').bpm).toBeNull();
  });

  it('顶部注释写了拍号时按拍号和实际速度算 BPM，手改 setcpm 后注释过时也读对', () => {
    expect(parseScore('// Five Notes | BPM: 84 | 5/4\nsetcpm(16.8)\nstack(note("a3"))').bpm).toBe(84);
    expect(parseScore('// Five Notes | BPM: 84 | 5/4\nsetcpm(20)\nstack(note("a3"))').bpm).toBe(100);
    expect(parseScore('// Jig | BPM: 60 | 6/8\nsetcpm(30)\nstack(note("d4"))').bpm).toBe(60);
  });

  it('setcpm(N) 按每分钟循环数识别，换算为 N/60 cps', () => {
    const code = '// 140 BPM in 4/4\nsetcpm(140/4)\nstack(s("bd*4"))';
    const r = parseScore(code);
    expect(r.cps).toBeCloseTo(140 / 4 / 60);
    expect(r.bpm).toBe(140);
    expect(r.setcpsMatch).not.toBeNull();
    expect(code.slice(r.setcpsMatch!.start, r.setcpsMatch!.end)).toBe('setcpm(140/4)');
  });

  it('注释和字符串里的 setcpm 不算速度声明', () => {
    const r = parseScore('// setcpm(30)\ns("setcpm(30)")');
    expect(r.cps).toBeNull();
    expect(r.setcpsMatch).toBeNull();
  });

  it('标准结构：setcps + stack + 2 层', () => {
    const code = `setcps(0.5)
stack(
  /* @layer drums */
  s("bd ~ sd ~"),
  /* @layer bass */
  note("c2 e2")
)`;
    const r = parseScore(code);
    expect(r.hasStack).toBe(true);
    expect(r.layers).toHaveLength(2);
    expect(r.layers[0].name).toBe('drums');
    expect(r.layers[1].name).toBe('bass');
  });

  it('@layer 标记被识别，source 不含标记本身', () => {
    const code = `stack(\n  /* @layer pad */\n  note("c4")\n)`;
    const r = parseScore(code);
    expect(r.layers[0].name).toBe('pad');
    expect(r.layers[0].source).not.toContain('@layer');
    expect(r.layers[0].source).toContain('note("c4")');
  });

  it('@layer 名称允许连字符与非 ASCII 字符（模型实际会生成这类名字）', () => {
    const code = `stack(\n  /* @layer OPEN-HAT点缀 */\n  s("~ ~ ~ oh"),\n  /* @layer lead synth */\n  note("c4")\n)`;
    const r = parseScore(code);
    expect(r.layers[0].name).toBe('OPEN-HAT点缀');
    expect(r.layers[0].source).not.toContain('@layer');
    expect(r.layers[1].name).toBe('lead synth');
  });

  it('无标记时自动命名 layer_0 / layer_1', () => {
    const code = `stack(\n  s("bd"),\n  s("sd")\n)`;
    const r = parseScore(code);
    expect(r.layers[0].name).toBe('layer_0');
    expect(r.layers[1].name).toBe('layer_1');
  });
});

describe('parseScore — 边界 case', () => {
  it('嵌套括号内的逗号不被误切为 layer 分隔符', () => {
    const code = `stack(
  /* @layer melody */
  note("c3 e3").lpf(note("c3 e3")),
  /* @layer drums */
  s("bd sd")
)`;
    const r = parseScore(code);
    expect(r.layers).toHaveLength(2);
    expect(r.layers[0].name).toBe('melody');
    expect(r.layers[1].name).toBe('drums');
  });

  it('字符串内的逗号不被误切', () => {
    const code = `stack(\n  /* @layer x */\n  s("bd, sd")\n)`;
    const r = parseScore(code);
    expect(r.layers).toHaveLength(1);
    expect(r.layers[0].source).toContain('"bd, sd"');
  });

  it('注释内的 stack 关键字不触发 hasStack', () => {
    const code = `// stack(s("bd"))\nnote("c4")`;
    const r = parseScore(code);
    expect(r.hasStack).toBe(false);
  });

  it('silence 裸代码 layers 为空', () => {
    const r = parseScore('setcps(0.5)\nsilence');
    expect(r.layers).toEqual([]);
  });
});

describe('parseScore — marker / name 区间（UTF-16，左闭右开）', () => {
  it('标记层给出 markerRange 与 nameRange，且切片逐字对应', () => {
    const code = 'stack(\n  /* @layer 鼓组 */ s("bd"),\n  /* @layer 贝斯 */ s("cp")\n)';
    const r = parseScore(code);
    const [drums, bass] = r.layers;
    expect(code.slice(drums.markerRange!.from, drums.markerRange!.to)).toBe('/* @layer 鼓组 */');
    expect(code.slice(drums.nameRange!.from, drums.nameRange!.to)).toBe('鼓组');
    expect(code.slice(bass.markerRange!.from, bass.markerRange!.to)).toBe('/* @layer 贝斯 */');
    expect(code.slice(bass.nameRange!.from, bass.nameRange!.to)).toBe('贝斯');
    // marker 在 slot 内、name 在 marker 内。
    expect(drums.rawStart).toBeLessThanOrEqual(drums.markerRange!.from);
    expect(drums.markerRange!.to).toBeLessThanOrEqual(drums.rawEnd);
    expect(drums.markerRange!.from).toBeLessThanOrEqual(drums.nameRange!.from);
    expect(drums.nameRange!.to).toBeLessThanOrEqual(drums.markerRange!.to);
  });

  it('标记周围多余空白不进入 nameRange', () => {
    const code = 'stack(/*  @layer   空格名  */ s("bd"))';
    const r = parseScore(code);
    expect(r.layers[0].name).toBe('空格名');
    expect(code.slice(r.layers[0].nameRange!.from, r.layers[0].nameRange!.to)).toBe('空格名');
    expect(code.slice(r.layers[0].markerRange!.from, r.layers[0].markerRange!.to)).toBe('/*  @layer   空格名  */');
  });

  it('名称含 emoji 时区间按 UTF-16 code unit 计算且可整段替换', () => {
    const code = 'stack(/* @layer 旋律🎵 */ s("bd"))';
    const r = parseScore(code);
    const range = r.layers[0].nameRange!;
    expect(code.slice(range.from, range.to)).toBe('旋律🎵');
    const renamed = code.slice(0, range.from) + '主鼓' + code.slice(range.to);
    expect(parseScore(renamed).layers[0].name).toBe('主鼓');
  });

  it('自动命名层没有 markerRange / nameRange', () => {
    const r = parseScore('stack(s("bd"), s("sd"))');
    expect(r.layers[0].markerRange).toBeUndefined();
    expect(r.layers[0].nameRange).toBeUndefined();
    expect(r.layers[1].markerRange).toBeUndefined();
  });

  it('行内说明注释不影响标记区间', () => {
    const code = 'stack(\n  /* @layer 鼓组 */ // 提供稳定的节奏\n  s("bd")\n)';
    const r = parseScore(code);
    expect(code.slice(r.layers[0].markerRange!.from, r.layers[0].markerRange!.to)).toBe('/* @layer 鼓组 */');
    expect(r.layers[0].source).toContain('// 提供稳定的节奏');
  });
});

describe('bpmToCps', () => {
  it('120 BPM = 0.5 CPS', () => {
    expect(bpmToCps(120)).toBeCloseTo(0.5);
  });

  it('240 BPM = 1.0 CPS', () => {
    expect(bpmToCps(240)).toBeCloseTo(1.0);
  });

  it('极小 BPM 被限制在 0.05', () => {
    expect(bpmToCps(1)).toBeCloseTo(0.05);
  });
});

describe('summariseScore', () => {
  it('包含 bpm 和 layers 的 name', () => {
    const code = `setcps(0.5)\nstack(\n  /* @layer drums */\n  s("bd")\n)`;
    const r = summariseScore(parseScore(code));
    expect(r.bpm).toBe(120);
    expect(r.layers[0].name).toBe('drums');
  });

  it('超长 source 被截断为 80 字符以内', () => {
    const longSrc = 's("bd")' + '.gain(0.5)'.repeat(20); // >> 80 chars
    const code = `stack(\n  /* @layer x */\n  ${longSrc}\n)`;
    const r = summariseScore(parseScore(code));
    expect(r.layers[0].preview.length).toBeLessThanOrEqual(80);
  });
});

describe('envelope extraction', () => {
  it('从 .mask("<...>/N") 层提取出窗口', () => {
    const code = 'setcps(0.5)\nstack(\n  /* @layer drums */\n  s("bd*4").mask("<1 0 1 1>/16")\n)';
    const { layers } = parseScore(code);
    expect(layers[0].envelope).toBeDefined();
    expect(layers[0].envelope).toContain('16');
    expect(layers[0].envelope).toContain('mask');
  });

  it('从 pattern 内的 <...>/N 交替提取出窗口', () => {
    const code = 'setcps(0.5)\nstack(\n  /* @layer drums */\n  s("<bd*4 [bd*2 sd]>/8")\n)';
    const { layers } = parseScore(code);
    expect(layers[0].envelope).toContain('8');
  });

  it('从 @ 权重写法 .mask("<0@4 1@24 0@4>") 提取出总窗口（权重和）', () => {
    const code = 'setcps(0.42)\nstack(\n  /* @layer bass */\n  note("c2 g2").mask("<0@4 1@24 0@4>")\n)';
    const { layers } = parseScore(code);
    expect(layers[0].envelope).toBeDefined();
    expect(layers[0].envelope).toContain('mask/32');
  });

  it('静态层 envelope 为 undefined', () => {
    const code = 'setcps(0.5)\nstack(\n  /* @layer drums */\n  s("bd*4 sd")\n)';
    const { layers } = parseScore(code);
    expect(layers[0].envelope).toBeUndefined();
  });

  it('不带 /N 的 1-cycle <a b> 交替被排除', () => {
    const code = 'setcps(0.5)\nstack(\n  /* @layer drums */\n  s("bd <sd cp>")\n)';
    const { layers } = parseScore(code);
    expect(layers[0].envelope).toBeUndefined();
  });

  it('summariseScore 有包络时输出、无包络时省略', () => {
    const code =
      'setcps(0.5)\nstack(\n  /* @layer drums */\n  s("bd*4").mask("<1 1 0 1>/16"),\n  /* @layer bass */\n  note("c2*2")\n)';
    const { layers } = summariseScore(parseScore(code));
    expect(layers[0].envelope).toContain('16');
    expect(layers[1].envelope).toBeUndefined();
  });
});
