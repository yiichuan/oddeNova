// src/agent/__tests__/tools.test.ts
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../services/strudel', () => ({
  validateCodeRuntime: vi.fn().mockReturnValue({ ok: true }),
  validateCodeTranspiler: vi.fn().mockReturnValue({ ok: true }),
  normalizeCode: vi.fn((code: string) => code),
  inspectTracks: vi.fn().mockResolvedValue([]),
}));

import { MINI_LINE_WIDTH } from '../../lib/mini-string-format';
import { CommitSignal, validateCommittedCode, TOOLS, getOpenAIToolSchemas, type AgentState, type ToolContext } from '../tools';
import { validateCodeRuntime, validateCodeTranspiler, inspectTracks } from '../../services/strudel';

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

it('rejects the wrong selected variant at validate, commit and implicit finalization', async () => {
  const { state } = makeCtx('s("hh")');
  state.selectedSound = { sound: 'hh', variant: 1, playback: 's("hh:1")' };
  const mismatch = { ok: false, error: expect.stringContaining('hh:1') };
  expect(await getHandler('validate')({}, { state })).toMatchObject(mismatch);
  expect(await getHandler('commit')({}, { state })).toMatchObject(mismatch);
  expect(await validateCommittedCode(state.code, true, state)).toMatchObject(mismatch);
  state.code = 's("hh:1")';
  vi.mocked(inspectTracks).mockResolvedValueOnce([{ track: 'main', events: 1, pitchless: 0,
    nanGain: 0, preview: 'hh', sounds: [{ sound: 'hh', variant: 1 }] }]);
  await expect(getHandler('commit')({}, { state })).rejects.toBeInstanceOf(CommitSignal);
});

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
      expect(properties.queries.items.properties).toHaveProperty('styles.items.enum', expect.arrayContaining(['city-pop']));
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

describe('writeScore unchanged resend', () => {
  const writeScore = getHandler('writeScore');
  const short = { abc: 'M:4/4\nL:1/8\nK:C\nV:a\nC8 | D6 | E8 |]', explanation: 'x' };

  it('refuses a score identical to the last one that warned, naming the warnings', async () => {
    const ctx = makeCtx('');
    expect(await writeScore(short, ctx)).toMatchObject({ ok: true, data: { warnings: [expect.stringContaining('bar 2')] } });
    expect(await writeScore({ ...short, abc: short.abc.replace('C8 |', 'C8  |') }, ctx))
      .toMatchObject({ ok: false, error: expect.stringMatching(/完全相同.*bar 2/) });
    expect(await writeScore({ ...short, abc: short.abc.replace('D6', 'D8') }, ctx)).toMatchObject({ ok: true });
    expect(await writeScore({ ...short, abc: short.abc.replace('D6', 'D8') }, ctx)).toMatchObject({ ok: true });
  });

  it('takes the same score again when its plan changed, as when a chord is renamed to explain a note', async () => {
    const ctx = makeCtx('');
    const plan = (harmony: string) => ({ motif: { contour: 'x', rhythm: 'y' }, sections: [{ name: 'A', bars: 2, energy: 3, development: 'new' }], harmony });
    const abc = 'M:4/4\nL:1/8\nK:C\nV:m\nC2 A2 D4 | G8 |]';
    expect(await writeScore({ abc, plan: plan('| C | G |'), explanation: 'x' }, ctx)).toMatchObject({ ok: true, data: { warnings: [expect.stringContaining('m 1: C / D4')] } });
    const renamed = await writeScore({ abc, plan: plan('| Dm7/C | G |'), explanation: 'x' }, ctx);
    expect(renamed).toMatchObject({ ok: true });
    expect((renamed as { data: { warnings?: string[] } }).data.warnings).toBeUndefined();
  });
});

describe('writeScore resends in the piece\'s own header', () => {
  const writeScore = getHandler('writeScore');
  const first = 'M:3/4\nL:1/8\nQ:1/4=60\nK:F\nV:MEL sound=piano\nA2 c2 f2 | e6 |]\nV:PAD sound=piano\nF,6 | C,6 |]';
  type Data = { bpm: number; seconds: number; readout: string[]; header?: string; warnings?: string[] };

  it('reads a voice sent again without its header in the meter, key and tempo the piece already has', async () => {
    const ctx = makeCtx('');
    await writeScore({ abc: first, explanation: 'x' }, ctx);
    const result = await writeScore({ abc: 'V:MEL sound=piano\nB2 c2 f2 | e6 |]', explanation: 'x' }, ctx) as { ok: boolean; data: Data };
    // 3/4 at 60, so two bars take six seconds; in F the B is B flat.
    expect(result).toMatchObject({ ok: true, data: { bpm: 60, seconds: 6 } });
    expect(result.data.warnings).toBeUndefined();
    expect(result.data.readout).toContain('  1| Bb4 C5 F5');
    expect(result.data.header).toBe('未写的 M:3/4、L:1/8、Q:1/4=60、K:F 沿用本曲当前值。');
    expect(ctx.state.code).toMatch(/setcpm\(20\)/);
  });

  it('keeps the draft\'s tempo for a first resend in a later turn, and says which defaults it read the rest in', async () => {
    const ctx = makeCtx('');
    await writeScore({ abc: first, explanation: 'x' }, ctx);
    const later = makeCtx(ctx.state.code);
    const result = await writeScore({ abc: 'M:3/4\nV:MEL sound=piano\nA2 c2 f2 | e6 |]', explanation: 'x' }, later) as { ok: boolean; data: Data };
    expect(result).toMatchObject({ ok: true, data: { bpm: 60, seconds: 6 } });
    expect(result.data.header).toBe('未写的 Q:1/4=60 沿用本曲当前值。未写的 K: 取默认值 C 大调（无升降号）；与本曲不符时写明。');
    expect(later.state.code).toMatch(/setcpm\(20\)/);
  });

  it('says nothing about the header of a first score that writes its own', async () => {
    const result = await writeScore({ abc: first, explanation: 'x' }, makeCtx('')) as { data: Data };
    expect(result.data.header).toBeUndefined();
  });
});

describe('writeScore readout and standing plan', () => {
  const writeScore = getHandler('writeScore');
  const plan = {
    motif: { contour: 'up then down', rhythm: 'quarters' },
    sections: [{ name: 'A', bars: 2, energy: 3, development: 'new' }],
    harmony: '| C | G |',
    melody: { voice: 'RH', outline: '| E4 | D4 |' },
  };
  const abc = 'M:4/4\nL:1/8\nQ:1/4=120\nK:C\nV:RH sound=piano\nC2 E2 G2 E2 | D8 |]\nV:LH sound=piano\nC,8 | G,,8 |]';

  it('reads back what each voice plays, with the seconds per bar', async () => {
    const result = await writeScore({ abc, plan, explanation: 'x' }, makeCtx(''));
    expect(result).toMatchObject({ ok: true, data: { seconds: 4, secondsPerBar: 2, readout: expect.arrayContaining(['  1| C4 E4 G4 E4', '  2| D4:4']) } });
    expect((result as { data: { warnings?: string[] } }).data.warnings).toBeUndefined();
  });

  it('keeps checking a resent voice against the plan that came before', async () => {
    const ctx = makeCtx('');
    await writeScore({ abc, plan, explanation: 'x' }, ctx);
    const resent = await writeScore({ abc: 'M:4/4\nL:1/8\nQ:1/4=120\nK:C\nV:RH sound=piano\nc2 e2 g2 e2 | d8 |]', explanation: 'x' }, ctx);
    expect(resent).toMatchObject({ ok: true, data: { warnings: [expect.stringContaining('1: E4 / C5 E5 G5 E5')] } });
    const other = await writeScore({ abc: 'M:4/4\nL:1/8\nQ:1/4=120\nK:C\nV:LH sound=piano\nC,8 | G,,8 |]', explanation: 'x' }, ctx);
    expect((other as { data: { warnings?: string[] } }).data.warnings).toBeUndefined();
  });
});

describe('writeScore with a form plan', () => {
  const writeScore = getHandler('writeScore');
  const plan = { form: [{ name: 'A', bars: 2, about: 'rises and settles' }], lead: { voice: 'RH', anchors: [{ bar: 2, note: 'D4' }] } };
  const abc = 'M:4/4\nL:1/8\nQ:1/4=120\nK:C\nV:RH sound=piano\nC2 E2 G2 E2 | D8 |]\nV:LH sound=piano\nC,8 | G,,8 |]';

  it('takes the plan without motif or harmony, and keeps checking a resent lead against its anchors', async () => {
    const reportSession = vi.fn();
    const ctx = { ...makeCtx(''), reportSession };
    const result = await writeScore({ abc, plan, explanation: 'x' }, ctx);
    expect(result).toMatchObject({ ok: true });
    expect((result as { data: { warnings?: string[] } }).data.warnings).toBeUndefined();
    expect(reportSession).toHaveBeenCalledWith({ kind: 'strategy', facts: { musicalDecisions: expect.stringContaining('Lead: RH, D4 in bar 2.') } });
    const resent = await writeScore({ abc: 'M:4/4\nL:1/8\nQ:1/4=120\nK:C\nV:RH sound=piano\nc2 e2 g2 e2 | d8 |]', explanation: 'x' }, ctx);
    expect(resent).toMatchObject({ ok: true, data: { warnings: [expect.stringContaining('2: D4 / D5')] } });
  });

  it('reports how each appearance of the planned motif compares with its first statement', async () => {
    const ctx = makeCtx('');
    const withMotif = { ...plan, motif: { voice: 'RH', bars: [1, 2] } };
    const result = await writeScore({ abc, plan: withMotif, explanation: 'x' }, ctx);
    expect(result).toMatchObject({ ok: true, data: { motif: expect.stringContaining('第 2 小节 不同') } });
    const resent = await writeScore({ abc: 'M:4/4\nL:1/8\nQ:1/4=120\nK:C\nV:RH sound=piano\nC2 E2 G2 E2 | C2 E2 G2 E2 |]', explanation: 'x' }, ctx);
    expect(resent).toMatchObject({ ok: true, data: { motif: expect.stringContaining('第 2 小节 原样') } });
    const other = await writeScore({ abc: 'M:4/4\nL:1/8\nQ:1/4=120\nK:C\nV:LH sound=piano\nC,8 | G,,8 |]', explanation: 'x' }, ctx);
    expect((other as { data: { motif?: string } }).data.motif).toBeUndefined();
  });

  it('checks a voice sent alone against the layers it sounds with, and places the lead in their groove', async () => {
    const ctx = makeCtx('');
    ctx.sounding = async () => ({
      BASS: [{ begin: 0, end: 1, midi: 45 }, { begin: 1, end: 2, midi: 45 }],
      KICK: [0, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75].map(begin => ({ begin, end: begin + 0.1, sound: 'bd' })),
      LEAD: [],
    });
    const lead = 'M:4/4\nL:1/8\nQ:1/4=120\nK:Am\nV:LEAD sound=piano\nc2 e2 c2 e2 | _B2 A2 z4 |]';
    const withBass = { form: [{ name: 'A', bars: 2 }], harmony: '| Am | Am |', lead: { voice: 'LEAD', anchors: [{ bar: 1, note: 'C5' }] } };
    const result = await writeScore({ abc: lead, plan: withBass, explanation: 'x' }, ctx) as { ok: boolean; data: { warnings?: string[]; groove?: string } };
    expect(result.ok).toBe(true);
    expect(result.data.warnings ?? []).not.toContainEqual(expect.stringContaining('强拍上的最低音'));
    expect(result.data.groove).toContain('LEAD 的 6 个起音：拍点 6');
    expect(result.data.groove).toContain('KICK（拍点 8，八分反拍 0，十六分位置 0）同时起音 6');
  });

  it('keeps the plan beside the code, not in it, so later turns can read where its sections are', async () => {
    const ctx = makeCtx('');
    await writeScore({ abc, plan, explanation: 'x' }, ctx);
    expect(ctx.state.intent).toMatchObject({ form: [{ name: 'A', from: 1, to: 2, about: 'rises and settles' }], lead: 'RH' });
    expect(ctx.state.code).not.toContain('@form');
  });

  it('offers each prompt version only the fields of the plan shape it teaches', () => {
    for (const zh of [true, false]) {
      const plan = (shape?: 'sections' | 'form') => {
        const schema = getOpenAIToolSchemas(zh, false, true, shape).find(tool => tool.function.name === 'writeScore')!;
        return { schema, plan: (schema.function.parameters as { properties: { plan: { properties: Record<string, unknown>; required?: string[] } } }).properties.plan };
      };
      expect(plan().schema).toEqual(plan('sections').schema);
      expect(Object.keys(plan().plan.properties)).toEqual(['motif', 'sections', 'harmony', 'melody']);
      const form = plan('form');
      expect(Object.keys(form.plan.properties)).toEqual(['form', 'harmony', 'motif', 'lead']);
      expect(form.plan.required).toEqual(['form']);
      expect(JSON.stringify(form.schema)).not.toMatch(/contour|plan\.melody|outline|development/);
    }
  });
});

describe('writeScore plan reporting', () => {
  const plan = {
    motif: { contour: '1-1-5-5-6-6-5', rhythm: 'quarters, long end', character: 'innocent' },
    sections: [{ name: 'Theme', bars: 2, energy: 3, development: 'new' }],
    harmony: '| C | C |',
  };
  const abc = 'M:4/4\nL:1/8\nQ:1/4=104\nK:C\nV:RH sound=piano:0 name="主旋律"\nC2 C2 G2 G2 | A2 A2 G4 |]';

  it('reports the plan as the musical decisions once the score is written', async () => {
    const reportSession = vi.fn();
    expect(await getHandler('writeScore')({ plan, abc, explanation: 'x' }, { ...makeCtx(''), reportSession }))
      .toMatchObject({ ok: true });
    expect(reportSession.mock.calls).toEqual([[{ kind: 'strategy', facts: { musicalDecisions: [
      'Score: key C, meter 4/4, tempo 1/4=104, 2 bars.',
      'Motif: 1-1-5-5-6-6-5; quarters, long end; innocent.',
      'Sections: Theme (2 bars, energy 3, new).',
      'Voices: RH on piano:0 (主旋律).',
      'Harmony: | C | C |',
    ].join('\n') } }]]);
  });

  it('reports the plan of a rejected score once its resend without a plan lands', async () => {
    const reportSession = vi.fn();
    const ctx = { ...makeCtx(''), reportSession };
    expect(await getHandler('writeScore')({ plan, abc: abc.replace('A2 A2', 'A2 & A2'), explanation: 'x' }, ctx)).toMatchObject({ ok: false });
    expect(reportSession).not.toHaveBeenCalled();
    expect(await getHandler('writeScore')({ abc, explanation: 'x' }, ctx)).toMatchObject({ ok: true });
    expect(reportSession).toHaveBeenCalledWith({ kind: 'strategy', facts: { musicalDecisions: expect.stringContaining('Motif: 1-1-5-5-6-6-5') } });
    await getHandler('writeScore')({ abc, explanation: 'x' }, ctx);
    expect(reportSession).toHaveBeenCalledOnce();
  });

  it('reports nothing without a plan or when the score is rejected', async () => {
    const reportSession = vi.fn();
    await getHandler('writeScore')({ abc, explanation: 'x' }, { ...makeCtx(''), reportSession });
    await getHandler('writeScore')({ plan, abc: 'K:C\nV:a\nC2 & D2 |]', explanation: 'x' }, { ...makeCtx(''), reportSession });
    expect(reportSession).not.toHaveBeenCalled();
  });
});

describe('setCode', () => {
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

describe('writeScore drums and score integrity', () => {
  const writeScore = getHandler('writeScore');
  const validate = getHandler('validate');
  const ABC = 'M:4/4\nL:1/8\nQ:1/4=96\nK:C\nV:mel sound=gm_piano\nc4 e4 | g8 |]';
  const DRUMS = 'M:4/4\nV:kick sound=bd\nX... .... x... .... | % |\nV:snare sound=sd\n.... X... .... X..g | % |';
  const scoreCtx = (code = ''): ToolContext => ({ state: { code, finalCode: null, scoreTracks: {}, baselineLayers: {} } });

  it('writes the pitched parts and the drum grid in one call', async () => {
    const ctx = scoreCtx();
    const result = await writeScore({ abc: ABC, drums: DRUMS, explanation: 'x' }, ctx);
    expect(result).toMatchObject({ ok: true, data: { bars: 2, bpm: 96, voices: ['MEL', 'KICK', 'SNARE'] } });
    expect((result.data as { warnings?: string[] }).warnings).toBeUndefined();
    expect(ctx.state.code).toContain('/* @layer KICK */\n  // drum voice kick\n  s(`<');
    expect(await validate({}, ctx)).toMatchObject({ ok: true });
  });

  it('adds a drum grid on its own to an existing score, in the score\'s meter, and warns when bars differ', async () => {
    const ctx = scoreCtx();
    await writeScore({ abc: ABC, explanation: 'x' }, ctx);
    const short = await writeScore({ drums: 'V:hat sound=hh\nx.x. x.x. x.x. x.x. |', explanation: 'x' }, ctx);
    expect((short.data as { warnings: string[] }).warnings).toEqual([expect.stringContaining('鼓谱有 1 小节，谱子有 2 小节')]);
    expect(ctx.state.code).toContain('setcpm(24)');
    expect(await writeScore({ drums: 'M:3/4\nV:hat sound=hh\nx x x |', explanation: 'x' }, ctx))
      .toMatchObject({ ok: false, error: expect.stringMatching(/鼓谱无法翻译.*score is in 4\/4/) });
    expect(await writeScore({ drums: 'M:4/4\nV:k sound=bd\nx... x... x... x... |', explanation: 'x' }, scoreCtx()))
      .toMatchObject({ ok: false, error: expect.stringContaining('Q:') });
    expect(await writeScore({ explanation: 'x' }, scoreCtx())).toMatchObject({ ok: false });
  });

  it('refuses edits to score tracks, randomness and hand-written drums at validate and commit', async () => {
    const ctx = scoreCtx();
    await writeScore({ abc: ABC, drums: DRUMS, explanation: 'x' }, ctx);
    const scored = ctx.state.code;
    ctx.state.code = scored.replace('.s("gm_piano")', '.s("gm_piano")\n    .jux(rev)');
    expect(await validate({}, ctx)).toMatchObject({ ok: false, error: expect.stringContaining('@layer MEL 是由谱子翻译出的轨道') });
    expect(await getHandler('commit')({ explanation: 'x' }, ctx)).toMatchObject({ ok: false });
    ctx.state.code = scored.replace(/\n\)$/, ',\n  /* @layer HAT */\n  s("hh*8").sometimes(x => x.speed(2))\n)');
    const refused = await validate({}, ctx);
    expect(refused.error).toMatch(/@layer HAT 用了随机手段（sometimes）/);
    expect(refused.error).toMatch(/@layer HAT 直接用 Strudel 写了鼓/);
  });
});

describe('writeScore', () => {
  const writeScore = getHandler('writeScore');

  it('核对谱子与 plan：一致时没有 warnings，不一致时说明哪里', async () => {
    const abc = 'M:4/4\nL:1/8\nK:C\nV:rh\nE8 | A8 |]\nV:lh\nC,8 | F,8 |]';
    const motif = { contour: '级进', rhythm: '长' };
    const sections = [{ name: 'A', bars: 2, energy: 3, development: 'new' }];
    const ok = await writeScore({ plan: { motif, sections, harmony: '| C | F |' }, abc, explanation: 'x' }, makeCtx(''));
    expect(ok.ok).toBe(true);
    expect((ok.data as { warnings?: string[] }).warnings).toBeUndefined();
    const off = await writeScore({ plan: { motif, sections, harmony: '| C | G |' }, abc, explanation: 'x' }, makeCtx(''));
    expect((off.data as { warnings: string[] }).warnings[0]).toMatch(/2: G \/ F3/);
  });

  it('plan 不完整时报错，不写入草稿', async () => {
    const ctx = makeCtx('');
    const result = await writeScore({ plan: { sections: [] }, abc: 'K:C\nV:a\nC8 |]', explanation: 'x' }, ctx);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/plan 不完整/);
    expect(ctx.state.code).toBe('');
  });
  const SCORE = 'T:Dusk\nM:4/4\nL:1/8\nQ:1/4=80\nK:C\nV:rh sound=gm_piano name="主旋律"\nc4 e4 | g8 |]\nV:bass sound=gm_acoustic_bass\nC,8 | G,,8 |]';

  it('writes a whole piece from the score on an empty draft', async () => {
    const ctx = makeCtx('');
    const result = await writeScore({ abc: SCORE, explanation: 'x' }, ctx);
    expect(result).toMatchObject({ ok: true, data: { bars: 2, bpm: 80, voices: ['RH', 'BASS'] } });
    expect(ctx.state.code).toMatch(/^\/\/ Dusk \| BPM: 80 \| 4\/4\nsetcpm\(20\)\n\nstack\(\n {2}\/\* @layer RH \*\/\n {2}\/\/ 主旋律\n {2}note\(`/);
    expect(ctx.state.code).toContain('/* @layer BASS */');
  });

  it('replaces the layer with the same name, appends new voices and sets the tempo', async () => {
    const ctx = makeCtx(TWO_LAYER_CODE);
    const result = await writeScore({ abc: SCORE, explanation: 'x' }, ctx);
    expect(result).toMatchObject({ ok: true, data: { layers: [
      { id: 'layer-1', label: 'drums' }, { id: 'layer-2', label: 'BASS' }, { id: 'layer-3', label: 'RH' },
    ] } });
    expect(ctx.state.code).toMatch(/^setcps\(0\.33333\)\nstack\(\n {2}\/\* @layer drums \*\/\n {2}s\("bd ~ sd ~"\),/);
    expect(ctx.state.code).not.toContain('note("c2 e2")');
    expect(ctx.state.code).toContain('.s("gm_acoustic_bass")');
  });

  it('returns translation errors and bar-length warnings without guessing', async () => {
    const ctx = makeCtx(TWO_LAYER_CODE);
    expect(await writeScore({ abc: 'K:C\nV:a\nC2 & D2 |]', explanation: 'x' }, ctx))
      .toMatchObject({ ok: false, error: expect.stringMatching(/谱子无法翻译：Line 3: unsupported ABC/) });
    expect(ctx.state.code).toBe(TWO_LAYER_CODE);
    expect(await writeScore({ abc: 'M:4/4\nL:1/8\nK:C\nV:a\nC8 | D6 | E8 |]', explanation: 'x' }, makeCtx('')))
      .toMatchObject({ ok: true, data: { warnings: ['Voice a, bar 2: 0.75 of a bar long (6 of 8 L: units: D4 6)'] } });
  });

});

describe('editCode', () => {
  const baseline = 'setcps(0.5)\nstack(\n  /* @layer kick */\n  s("bd").gain(0.8),\n  /* @layer bass */\n  note("c2")\n)';
  const editCode = getHandler('editCode');

  it('splices a layer into the draft, keeps the rest and returns the current IDs', async () => {
    const ctx = makeCtx(baseline);
    const result = await editCode({ layers: [{ id: 'layer-1', code: 's("bd").gain("<0.8 1>")' }] }, ctx);
    expect(result).toMatchObject({ ok: true, data: {
      changed: ['kick'], layers: [{ id: 'layer-1', label: 'kick' }, { id: 'layer-2', label: 'bass' }],
    } });
    expect(ctx.state.code).toBe(baseline.replace('gain(0.8)', 'gain("<0.8 1>")'));
  });

  it('builds on the current draft, so edits can follow one another', async () => {
    const ctx = makeCtx(baseline);
    await editCode({ addLayers: ['/* @layer hat */\ns("hh")'] }, ctx);
    await editCode({ layers: [{ id: 'layer-3', code: '/* @layer hat */\ns("hh*8")' }], removeLayers: ['layer-2'] }, ctx);
    expect(ctx.state.code).toBe('setcps(0.5)\nstack(\n  /* @layer kick */\n  s("bd").gain(0.8),\n  /* @layer hat */\n  s("hh*8")\n)');
  });

  it('reports unknown IDs without changing the draft', async () => {
    const ctx = makeCtx(baseline);
    expect(await editCode({ layers: [{ id: 'layer-9', code: 's("sd")' }] }, ctx))
      .toMatchObject({ ok: false, error: expect.stringMatching(/Unknown layer ID layer-9.*layer-1, layer-2/) });
    expect(ctx.state.code).toBe(baseline);
    expect(await editCode({ addLayers: ['s("hh")'] }, makeCtx(''))).toMatchObject({ ok: false, error: expect.stringMatching(/setCode/) });
  });

  it('says which bars now sound different, comparing the draft before and after', async () => {
    const ctx = makeCtx(baseline);
    ctx.sounding = async code => ({ bass: [{ begin: 0, end: 1, midi: code.includes('c2') ? 36 : 38, level: 0.7 }] });
    const result = await editCode({ layers: [{ id: 'layer-2', code: 'note("d2")' }] }, ctx);
    expect(result).toMatchObject({ ok: true, data: { changes: expect.stringContaining('bass 第 1 小节') } });
    const unchanged = await editCode({ layers: [{ id: 'layer-1', code: 's("bd").gain(0.9)' }] }, ctx);
    expect(unchanged).toMatchObject({ ok: true, data: { changes: '改前改后实际发出的声音没有变化。' } });
  });

  it('is offered on every turn, since writeScore can create the draft mid-turn', () => {
    for (const delegated of [false, true]) {
      expect(getOpenAIToolSchemas(false, false, delegated).map(tool => tool.function.name))
        .toEqual(expect.arrayContaining(['writeScore', 'setCode', 'editCode']));
    }
  });
});

describe('commit', () => {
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

  it('提交时把超宽的 mini-notation 排成对齐的多行', async () => {
    const steps = Array.from({ length: 20 }, (_, i) => `[c3@2 g${i % 3 + 2}@2]`).join(' ');
    const ctx = makeCtx(`stack(\n  note("<${steps}>")\n)`);
    const signal = await Promise.resolve(commit({ explanation: 'done' }, ctx)).catch((error: unknown) => error);
    expect(signal).toBeInstanceOf(CommitSignal);
    const code = (signal as CommitSignal).code;
    expect(code).toContain('note(`<[c3@2 g2@2]');
    expect(code.split('\n').every(line => line.length <= MINI_LINE_WIDTH)).toBe(true);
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

describe('styleGuide', () => {
  const guide = getHandler('styleGuide');

  it('读出风格卡', async () => {
    const result = await guide({ styles: ['city-pop'] }, makeCtx(''));
    expect(result.ok).toBe(true);
    const data = result.data as { styles: { id: string; card: string; exemplars?: unknown[] }[] };
    expect(data.styles.map(style => style.id)).toEqual(['city-pop']);
    expect(data.styles[0].card).toContain('### 和声');
  });

  it('不认识的风格报错并列出可用的 id', async () => {
    const result = await guide({ styles: ['polka'] }, makeCtx(''));
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/polka/);
    expect(result.error).toMatch(/city-pop/);
    expect((await guide({ styles: [] }, makeCtx(''))).ok).toBe(false);
  });

  it('在工具列表里给出风格目录', () => {
    const schema = getOpenAIToolSchemas(true).find(tool => tool.function.name === 'styleGuide')!;
    expect(schema.function.description).toContain('city-pop');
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

describe('readScoreImage', () => {
  it('returns the transcription for an http(s) image', async () => {
    const calls: unknown[] = [];
    const ctx = { ...makeCtx(''), readScoreImage: async (input: { url: string; page?: string; focus?: string }) => {
      calls.push(input);
      return '1=D 4/4\nbar 9: 3:0.5 5:0.5';
    } };
    const result = await getHandler('readScoreImage')({ url: 'https://a.example.com/1.jpg', page: 'https://a.example.com/1.html', focus: ' ' }, ctx);
    expect(result).toEqual({ ok: true, data: { url: 'https://a.example.com/1.jpg', transcription: '1=D 4/4\nbar 9: 3:0.5 5:0.5' } });
    expect(calls).toEqual([{ url: 'https://a.example.com/1.jpg', page: 'https://a.example.com/1.html', focus: undefined }]);
  });

  it('fails without a reader, with a non-http url, and when reading fails', async () => {
    const handler = getHandler('readScoreImage');
    expect((await handler({ url: 'https://a.example.com/1.jpg' }, makeCtx(''))).ok).toBe(false);
    const ctx = { ...makeCtx(''), isZh: false, readScoreImage: async () => { throw new Error('not_image'); } };
    expect((await handler({ url: 'file:///x.jpg' }, ctx)).ok).toBe(false);
    expect(await handler({ url: 'https://a.example.com/1.jpg' }, ctx)).toEqual({ ok: false, error: 'Could not read the score: not_image' });
  });
});
