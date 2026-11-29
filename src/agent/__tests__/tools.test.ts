// src/agent/__tests__/tools.test.ts
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../services/strudel', () => ({
  validateCodeRuntime: vi.fn().mockReturnValue({ ok: true }),
  validateCodeTranspiler: vi.fn().mockReturnValue({ ok: true }),
  normalizeCode: vi.fn((code: string) => code),
  compareTrackViews: vi.fn().mockResolvedValue({ ok: true }),
  inspectTracks: vi.fn().mockResolvedValue([]),
}));

import { CommitSignal, TOOLS, getOpenAIToolSchemas, type AgentState, type ToolContext } from '../tools';
import { validateCodeRuntime, validateCodeTranspiler, compareTrackViews, inspectTracks } from '../../services/strudel';

// Helper: find a tool handler by name
function getHandler(name: string) {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) throw new Error(`Tool "${name}" not found`);
  return tool.handler;
}

// Helper: build a minimal ctx
function makeCtx(code: string): ToolContext {
  const state: AgentState = { code, finalCode: null };
  return { state };
}

// Standard 2-layer code used as the initial state for most tests
const TWO_LAYER_CODE = `setcps(0.5)
stack(
  /* @layer drums */
  s("bd ~ sd ~"),
  /* @layer bass */
  note("c2 e2")
)`;

describe('searchSamples', () => {
  const search = getHandler('searchSamples');

  it('passes every role to one batch retriever and preserves partial failures', async () => {
    const sampleSearch = vi.fn().mockResolvedValue([
      { id: 'keys', ok: true, candidates: [{ name: 'piano' }] },
      { id: 'drums', ok: false, error: 'Missing query result; retry this id.' },
      { id: 'bass', ok: true, candidates: [] },
    ]);
    const result = await search({ queries: [
      { id: 'keys', query: 'soft piano', features: { brightness: 'dark' } },
      { id: 'drums', query: 'dry drums', limit: 2 },
      { id: 'bass', query: 'bass' },
    ] }, { ...makeCtx(''), sampleSearch });
    expect(sampleSearch).toHaveBeenCalledTimes(1);
    expect(sampleSearch).toHaveBeenCalledWith({ queries: [
      expect.objectContaining({ id: 'keys', limit: 3, features: { brightness: 'dark' } }),
      expect.objectContaining({ id: 'drums', limit: 2 }),
      expect.objectContaining({ id: 'bass', limit: 3 }),
    ] });
    expect(result).toMatchObject({ ok: true, data: { results: [
      { id: 'keys', ok: true, candidates: [{ name: 'piano' }] },
      { id: 'drums', ok: false },
      { id: 'bass', ok: true, candidates: [], notice: expect.stringContaining('没有匹配') },
    ] } });
  });

  it('rejects invalid batches before invoking the retriever', async () => {
    const sampleSearch = vi.fn();
    expect((await search({ queries: [{ id: 'x', query: 'piano' }, { id: 'x', query: 'drums' }] },
      { ...makeCtx(''), sampleSearch })).ok).toBe(false);
    expect(sampleSearch).not.toHaveBeenCalled();
  });

  it('returns a tool failure when the entire model request fails', async () => {
    const result = await search({ queries: [{ id: 'x', query: 'piano' }] }, {
      ...makeCtx(''), sampleSearch: vi.fn().mockRejectedValue(Error('network')),
    });
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining('检索暂不可用') });
  });

  it('returns an unavailable error without loading the catalog when there is no retriever', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    try {
      const result = await search({ queries: [{ id: 'keys', query: 'piano' }] }, makeCtx(''));
      expect(result).toEqual({ ok: false, error: '当前会话未启用音色检索。' });
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
    }
  });

  it('retains the result shape of historical single-query calls', async () => {
    const result = await search({ query: 'piano' }, { ...makeCtx(''), sampleSearch: vi.fn().mockResolvedValue([
      { id: 'query', ok: true, candidates: [{ name: 'piano' }] },
    ]) });
    expect(result).toEqual({ ok: true, data: { candidates: [{ name: 'piano' }], notice: undefined } });
  });

  it('exposes required batch inputs and localized nested descriptions in both languages', () => {
    for (const isZh of [true, false]) {
      const schema = getOpenAIToolSchemas(isZh).find(t => t.function.name === 'searchSamples')!.function.parameters;
      expect(schema.required).toEqual(['queries']);
      const properties = schema.properties as { queries: { items: { required: string[]; properties: { id: { description: string }; limit: Record<string, unknown> } } } };
      expect(properties.queries).not.toHaveProperty('maxItems');
      expect(properties.queries.items.properties).toHaveProperty('limit');
      expect(properties.queries.items.properties.limit).not.toHaveProperty('maximum');
      expect(properties.queries.items.required).toEqual(['id', 'query']);
      expect(properties.queries.items.properties.id.description).toContain(isZh ? '唯一' : 'Unique');
    }
  });
});

describe('validate', () => {
  const validate = getHandler('validate');

  it('代码合法 — 返回 ok: true, valid: true', async () => {
    const ctx = makeCtx('s("bd ~ sd ~")');
    const result = await validate({}, ctx);
    expect(result.ok).toBe(true);
    expect((result.data as { valid: boolean }).valid).toBe(true);
  });

  it('拒绝校验不同于当前状态的临时代码，避免提交旧代码', async () => {
    const ctx = makeCtx('stack(s("bd") s("hh"))');
    const result = await validate({ code: 'stack(s("bd"), s("hh"))' }, ctx);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/setCode/);
    expect(ctx.state.code).toBe('stack(s("bd") s("hh"))');
  });

  it('接受与 setCode 相同但含 GM 别名的原始代码（normalize 后不应误拒）', async () => {
    const raw = `setcps(0.5)
stack(
  /* @layer keys */
  note("c3 e3").s("gm_acoustic_grand_piano")
)`;
    const setCode = getHandler('setCode');
    const ctx = makeCtx('');
    await setCode({ code: raw, explanation: 'add keys' }, ctx);
    // state holds the normalized code (gm_piano), so it differs from raw
    expect(ctx.state.code).not.toBe(raw);
    const result = await validate({ code: raw }, ctx);
    expect(result.ok).toBe(true);
  });

  it('发现 "|" in <> — transpiler 返回 ok: false，error 含 Mini-notation，code 不改变', async () => {
    const badCode = 'n("<0 ~ 2 | 4 ~ 3>/2")';
    vi.mocked(validateCodeTranspiler).mockReturnValueOnce({
      ok: false,
      error: '[mini] parse error at line 1: Expected ... but "|" found.',
    });
    const ctx = makeCtx(badCode);
    const result = await validate({}, ctx);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/Mini-notation 错误/);
    // code must not be modified; it is up to the agent to decide how to fix it
    expect(ctx.state.code).toBe(badCode);
  });

  it('语法错误 — 返回 ok: false，error 含"语法错误"', async () => {
    vi.mocked(validateCodeRuntime).mockResolvedValueOnce({ ok: false, error: 'Unexpected token }', kind: 'syntax' });
    const ctx = makeCtx('s("bd") }}}');
    const result = await validate({}, ctx);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/语法错误/);
  });

  it('运行时错误（幻觉 API）— 返回 ok: false，error 含"运行时错误"和 TidalCycles 提示', async () => {
    vi.mocked(validateCodeRuntime).mockResolvedValueOnce({ ok: false, error: 'by is not defined', kind: 'runtime' });
    const ctx = makeCtx('s("bd").every(2, by(0.5, fast(2)))');
    const result = await validate({}, ctx);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/运行时错误/);
    expect(result.error).toMatch(/TidalCycles/);
  });

  it('sometimesBy 在 Strudel 中存在 — 其报错不附加 TidalCycles 提示', async () => {
    vi.mocked(validateCodeRuntime).mockResolvedValueOnce({ ok: false, error: 'sometimesBy is not defined', kind: 'runtime' });
    const ctx = makeCtx('s("bd").sometimesBy(0.5, fast(2))');
    const result = await validate({}, ctx);
    expect(result.error).not.toMatch(/TidalCycles/);
  });

  it('运行时错误（与 TidalCycles 专有 API 无关）— 不附加误导性的 TidalCycles 提示', async () => {
    vi.mocked(validateCodeRuntime).mockResolvedValueOnce({ ok: false, error: 'Invalid argument', kind: 'runtime' });
    const ctx = makeCtx('s("bd").late("[0 .04]*4")');
    const result = await validate({}, ctx);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/运行时错误/);
    expect(result.error).not.toMatch(/TidalCycles/);
  });

  it('运行时错误（多音层）— 隔离复现出同一错误的音层，在 error 中标出 @layer 名称', async () => {
    vi.mocked(validateCodeRuntime)
      .mockResolvedValueOnce({ ok: false, error: 'Invalid argument', kind: 'runtime' }) // full code
      .mockResolvedValueOnce({ ok: true }) // drums layer in isolation: passes
      .mockResolvedValueOnce({ ok: false, error: 'Invalid argument', kind: 'runtime' }); // bass layer in isolation: reproduces
    const ctx = makeCtx(`setcps(0.5)
stack(
  /* @layer drums */
  s("bd ~ sd ~"),
  /* @layer bass */
  s("bd sd").late("[0 .04]*4")
)`);
    const result = await validate({}, ctx);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/@layer bass/);
  });

  it('运行时错误（$: 轨道）— 单独运行每条轨道时保留共享绑定', async () => {
    vi.mocked(validateCodeRuntime)
      .mockResolvedValueOnce({ ok: false, error: 'Invalid argument', kind: 'runtime' })
      .mockResolvedValueOnce({ ok: false, error: 'Invalid argument', kind: 'runtime' })
      .mockResolvedValueOnce({ ok: true });
    const ctx = makeCtx(`setcps(0.5)
let form = "<0 1>"
/* @layer drums */
$: s("bd").mask(form).late("x")
/* @layer bass */
$: note("c2").mask(form)`);
    const result = await validate({}, ctx);
    expect(result.error).toMatch(/@layer drums/);
    const calls = vi.mocked(validateCodeRuntime).mock.calls.slice(-2).map(([code]) => code);
    expect(calls[0]).toContain('let form');
    expect(calls[0]).toContain('s("bd")');
    expect(calls[0]).not.toContain('note("c2")');
    expect(calls[1]).toContain('let form');
    expect(calls[1]).not.toContain('s("bd")');
  });

  it('运行时错误（多音层，隔离后无法复现）— 不猜测位置', async () => {
    vi.mocked(validateCodeRuntime)
      .mockResolvedValueOnce({ ok: false, error: 'Invalid argument', kind: 'runtime' }) // full code
      .mockResolvedValueOnce({ ok: true }) // drums layer in isolation: passes
      .mockResolvedValueOnce({ ok: true }); // bass layer in isolation: also passes (error only appears in combination)
    const ctx = makeCtx(`setcps(0.5)
stack(
  /* @layer drums */
  s("bd ~ sd ~"),
  /* @layer bass */
  s("bd sd").late("[0 .04]*4")
)`);
    const result = await validate({}, ctx);
    expect(result.ok).toBe(false);
    expect(result.error).not.toMatch(/@layer/);
  });
});

describe('reportArrangement', () => {
  it('returns the plan and the musical decisions as separate internal events', async () => {
    const reportSession = vi.fn();
    const ctx = { ...makeCtx(''), reportSession };
    expect(await getHandler('reportArrangement')({ plan: 'Check the motif', strategy: 'Keep the melody on piano' }, ctx)).toEqual({ ok: true });
    expect(reportSession.mock.calls).toEqual([
      [{ kind: 'plan', facts: { nextStep: 'Check the motif' } }],
      [{ kind: 'strategy', facts: { musicalDecisions: 'Keep the melody on piano' } }],
    ]);
  });
});

describe('setCode', () => {
  it('reports an out-of-scope candidate and keeps the previous tool state', async () => {
    const ctx = { ...makeCtx('s("bd")'), validateScope: () => ({ ok: false as const, reason: 'Existing layer layer-1 changed.' }) };
    const result = await getHandler('setCode')({ code: 's("hh")' }, ctx);
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/authorized edit scope.*Existing layer layer-1 changed\./) });
    expect(ctx.state.code).toBe('s("bd")');
  });

  const setCode = getHandler('setCode');

  const FULL_CODE = `setcps(0.5)
stack(
  /* @layer drums */
  s("bd ~ sd ~")
    .gain(0.8),
  /* @layer bass */
  note("c2 e2")
    .s("sawtooth")
    .gain(0.6)
)`;

  it('设置完整代码后 ctx.state.code 更新', async () => {
    const ctx = makeCtx('');
    const result = await setCode({ code: FULL_CODE }, ctx);
    expect(result.ok).toBe(true);
    expect(ctx.state.code).toBe(FULL_CODE.trim());
  });

  it('返回正确的 layers 数量（2）和 bpm（120）', async () => {
    const ctx = makeCtx('');
    const result = await setCode({ code: FULL_CODE }, ctx);
    expect(result.ok).toBe(true);
    const data = result.data as { layers: number; bpm: number };
    expect(data.layers).toBe(2);
    expect(data.bpm).toBe(120);
  });

  it('替换已有代码', async () => {
    const ctx = makeCtx(TWO_LAYER_CODE);
    const result = await setCode({ code: FULL_CODE }, ctx);
    expect(result.ok).toBe(true);
    expect(ctx.state.code).toBe(FULL_CODE.trim());
  });

  it('code 为空字符串返回 ok: false', async () => {
    const ctx = makeCtx('');
    const result = await setCode({ code: '' }, ctx);
    expect(result.ok).toBe(false);
  });

  it('code 仅含空白字符返回 ok: false', async () => {
    const ctx = makeCtx('');
    const result = await setCode({ code: '   \n  ' }, ctx);
    expect(result.ok).toBe(false);
  });

  it('把 MIDI 标准 GM 名归一化为 strudel 规范名', async () => {
    const ctx = makeCtx('');
    const result = await setCode(
      { code: 'note("c4 e4 g4").s("gm_acoustic_grand_piano")' },
      ctx,
    );
    expect(result.ok).toBe(true);
    expect(ctx.state.code).toBe('note("c4 e4 g4").s("gm_piano")');
  });

  it('requires explanation in the schema (both languages)', () => {
    for (const isZh of [true, false]) {
      const schema = getOpenAIToolSchemas(isZh).find((s) => s.function.name === 'setCode');
      expect(schema, `setCode schema missing (isZh=${isZh})`).toBeDefined();
      const params = schema!.function.parameters as {
        properties: Record<string, { description?: string }>;
        required: string[];
      };
      expect(params.properties).toHaveProperty('explanation');
      expect(params.required).toContain('explanation');
      // param description must be localized, not the raw ZH fallback in the EN schema
      expect(params.properties.explanation.description).toBeTruthy();
    }
  });
});

describe('commit', () => {
  it('does not commit a normalized candidate rejected by the scope validator', async () => {
    const ctx = { ...makeCtx('s("bd")'), validateScope: () => ({ ok: false as const, reason: 'Restore the tempo.' }) };
    await expect(getHandler('commit')({}, ctx)).resolves.toMatchObject({
      ok: false, error: expect.stringMatching(/authorized edit scope.*Restore the tempo\./),
    });
  });

  const commit = getHandler('commit');

  it('当前状态代码语法错误时返回失败，不提交', async () => {
    vi.mocked(validateCodeRuntime).mockResolvedValueOnce({
      ok: false,
      error: 'missing ) after argument list',
      kind: 'syntax',
    });
    const ctx = makeCtx('stack(s("bd") s("hh"))');
    const result = await commit({ explanation: 'done' }, ctx);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/missing \) after argument list/);
  });

  it('当前状态代码合法时仍发出 CommitSignal', async () => {
    const ctx = makeCtx('stack(s("bd"), s("hh"))');
    await expect(commit({ explanation: 'done' }, ctx)).rejects.toThrow(CommitSignal);
  });
});

describe('setCode / validate / commit — 段落写法', () => {
  const tracks = 'setcps(0.5)\nstack(\n  /* @layer kick */ s("bd*4"),\n  /* @layer bass */ note("c2")\n)';
  const sections = 'let a = stack(/* @layer kick */ s("bd*4"), /* @layer bass */ note("c2"))\narrange([4, a])';
  const setCode = getHandler('setCode');
  const validate = getHandler('validate');
  const commit = getHandler('commit');

  it('保存段落写法，commit 时一起交出', async () => {
    const ctx = makeCtx('');
    expect((await setCode({ code: tracks, sections, explanation: 'x' }, ctx)).ok).toBe(true);
    expect(ctx.state.sectionCode).toBe(sections);
    expect((await validate({}, ctx)).ok).toBe(true);
    expect(vi.mocked(compareTrackViews)).toHaveBeenCalledWith(tracks, sections, expect.any(Number));
    await expect(commit({ explanation: 'x' }, ctx)).rejects.toMatchObject({ code: tracks, sectionCode: sections });
  });

  it('拒绝不是段落写法的 sections，以及不是轨道写法的 code', async () => {
    const ctx = makeCtx('');
    expect((await setCode({ code: tracks, sections: tracks, explanation: 'x' }, ctx)).error).toMatch(/段落写法/);
    expect((await setCode({ code: 's("bd")', sections, explanation: 'x' }, ctx)).error).toMatch(/轨道写法/);
  });

  it('已有段落写法时改轨道写法必须同步更新或显式删除', async () => {
    const ctx = makeCtx(tracks);
    ctx.state.sectionCode = sections;
    const edited = tracks.replace('note("c2")', 'note("eb2")');
    expect((await setCode({ code: edited, explanation: 'x' }, ctx)).ok).toBe(false);
    expect((await setCode({ code: edited, sections: '', explanation: 'x' }, ctx)).ok).toBe(true);
    expect(ctx.state.sectionCode).toBeNull();
  });

  it('两种写法不等价时 validate 指出轨道和 cycle', async () => {
    vi.mocked(compareTrackViews).mockResolvedValueOnce({ ok: false, kind: 'events', track: 'bass', cycle: 3 });
    const ctx = makeCtx(tracks);
    ctx.state.sectionCode = sections;
    const result = await validate({}, ctx);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/@layer bass.*第 3 个 cycle/);
  });
});

describe('validate — 警告与 inspect', () => {
  const validate = getHandler('validate');

  it('通过校验时附上静态和运行时警告，不让校验失败', async () => {
    vi.mocked(inspectTracks).mockResolvedValueOnce([
      { track: 'lead', events: 4, preview: 'c4 e4', pitchless: 0, nanGain: 0 },
      { track: 'bass', events: 0, preview: '', pitchless: 0, nanGain: 0 },
    ]);
    const ctx = makeCtx('stack(\n  /* @layer lead */ note("c4 e4").add(7),\n  /* @layer bass */ note("c2").mask("0")\n)');
    const result = await validate({}, ctx);
    expect(result.ok).toBe(true);
    const warnings = (result.data as { warnings: string[] }).warnings;
    expect(warnings.some(warning => /lead.*add/.test(warning))).toBe(true);
    expect(warnings.some(warning => /bass.*一个音都没有/.test(warning))).toBe(true);
  });

  it('各轨道循环长度对不上时给出警告', async () => {
    const ctx = makeCtx('stack(\n  /* @layer a */ note("<c d e f>/8"),\n  /* @layer b */ note("<c d e>/8")\n)');
    const result = await validate({}, ctx);
    expect((result.data as { warnings: string[] }).warnings.join(' ')).toMatch(/a 32, b 24.*96/);
  });

  it('inspect 返回每条轨道的预览', async () => {
    vi.mocked(inspectTracks).mockResolvedValueOnce([{ track: 'lead', events: 4, preview: 'c4 e4', pitchless: 0, nanGain: 0 }]);
    const ctx = makeCtx('stack(/* @layer lead */ note("c4 e4"))');
    const result = await validate({ inspect: true }, ctx);
    expect(result.data).toEqual({ valid: true, inspect: { lead: 'c4 e4' } });
  });
});

describe('strudelDocs', () => {
  const docs = getHandler('strudelDocs');

  it('批量查函数和主题，标出不存在的名字', async () => {
    const result = await docs({ functions: ['arrange', 'by'], topics: ['pitfalls'] }, makeCtx(''));
    expect(result.ok).toBe(true);
    const data = result.data as { functions: { name: string; status: string }[]; topics: { id: string }[]; notice2?: string };
    expect(data.functions.map(entry => [entry.name, entry.status])).toEqual([['arrange', 'ok'], ['by', 'absent']]);
    expect(data.topics.map(topic => topic.id)).toEqual(['pitfalls']);
    expect(data.notice2).toBeTruthy();
  });

  it('什么都没给时报错', async () => {
    expect((await docs({}, makeCtx(''))).ok).toBe(false);
  });
});
