import { describe, it, expect, vi } from 'vitest';
import { hummingAttachment } from '../../lib/__tests__/fixtures/humming';
import {
  HUMMING_LLM_MODEL_VERSION,
  HUMMING_LLM_PREPROCESSING_VERSION,
  type HummingAttachment,
} from '../../types/humming';

vi.mock('../../services/strudel', () => ({
  validateCodeRuntime: vi.fn().mockReturnValue({ ok: true }),
  validateCodeTranspiler: vi.fn().mockReturnValue({ ok: true }),
  normalizeCode: vi.fn((code: string) => code),
}));

import {
  EmptyAgentResponseError,
  runAgentLoop,
  type LLMCaller,
  type ConversationTurn,
  type ProgressEvent,
} from '../loop';
import { validateCodeRuntime, validateCodeTranspiler } from '../../services/strudel';

it('publishes completed tempo and layers while writing, then publishes repairs only after setCode succeeds', async () => {
  const tempo = 'setcps(0.5)';
  const first = `${tempo}\nstack(\n  s("arpy, ~"),`;
  const draft = `${first}\n  note("c4")\n)`;
  const repaired = draft.replace('note("c4")', 'note("d4")');
  const updates: ProgressEvent[] = [];
  const setCode = (id: string, code: string) => ({
    id, name: 'setCode', arguments: JSON.stringify({ code, explanation: 'Working on the arrangement' }),
  });
  const chatWithTools = vi.fn<LLMCaller['chatWithTools']>()
    .mockImplementationOnce(async (_messages, _tools, _text, _reasoning, _signal, _thinking, _level, stream) => {
      stream?.('setCode', '{"code":"setcps(0.');
      stream?.('setCode', '{"code":"setcps(0.5)\\nstack(\\n  s(');
      expect(updates).toEqual([{ kind: 'code_draft', draft: { code: tempo, phase: 'writing' } }]);
      stream?.('setCode', JSON.stringify({ explanation: '"code" is only a word here', code: first + '\n  note(' }).slice(0, -2));
      expect(updates.at(-1)).toEqual({ kind: 'code_draft', draft: { code: first, phase: 'writing' } });
      return { content: null, toolCalls: [setCode('draft', draft), { id: 'validate', name: 'validate', arguments: '{}' }] };
    })
    .mockImplementationOnce(async (_messages, _tools, _text, _reasoning, _signal, _thinking, _level, stream) => {
      expect(stream).toBeUndefined();
      return { content: null, toolCalls: [setCode('repair', repaired), { id: 'commit', name: 'commit', arguments: '{}' }] };
    });
  const result = await runAgentLoop({
    llm: { chatWithTools }, initialCode: '', instruction: 'Create a piece', locale: 'en', systemPrompt: '',
    onProgress: event => { if (event.kind === 'code_draft') updates.push(event); },
  });
  expect(updates).toEqual([
    { kind: 'code_draft', draft: { code: tempo, phase: 'writing' } },
    { kind: 'code_draft', draft: { code: first, phase: 'writing' } },
    { kind: 'code_draft', draft: { code: draft, phase: 'writing' } },
    { kind: 'code_draft', draft: { code: repaired, phase: 'repair' } },
  ]);
  expect(result.code).toBe(repaired);
});

it('keeps an existing score in view until a complete candidate can be diffed against it', async () => {
  const baseline = 'setcps(0.5)\nstack(\n  s("arpy")\n)';
  const code = baseline.replace('s("arpy")', 's("arpy"),\n  s("pad")');
  const chatWithTools = vi.fn<LLMCaller['chatWithTools']>(async (
    _messages, _tools, _text, _reasoning, _signal, _thinking, _level, stream,
  ) => {
    expect(stream).toBeUndefined();
    return { content: null, toolCalls: [
      { id: 'draft', name: 'setCode', arguments: JSON.stringify({ code, explanation: 'Add hi-hats' }) },
      { id: 'commit', name: 'commit', arguments: '{}' },
    ] };
  });
  const onProgress = vi.fn();
  await runAgentLoop({
    llm: { chatWithTools }, initialCode: baseline, instruction: 'Add hi-hats', locale: 'en', systemPrompt: '', onProgress,
  });
  expect(onProgress.mock.calls.flat().filter(event => event.kind === 'code_draft')).toEqual([
    { kind: 'code_draft', draft: { baseline, code, phase: 'writing' } },
  ]);
});

it('reports a removed layer by name without reporting its renumbered neighbor as changed', async () => {
  const baseline = 'stack(\n  /* @layer DRUMS */ s("bd"),\n  /* @layer BASS */ note("c2"),\n  /* @layer CHORDS */ note("c4")\n)';
  const candidate = baseline.replace('  /* @layer BASS */ note("c2"),\n', '');
  const chatWithTools: LLMCaller['chatWithTools'] = async () => ({ content: null, toolCalls: [
    { id: 'draft', name: 'editCode', arguments: JSON.stringify({ removeLayers: ['layer-2'] }) },
    { id: 'check', name: 'validate', arguments: '{}' },
    { id: 'commit', name: 'commit', arguments: '{}' },
  ] });
  const onProgress = vi.fn();
  const result = await runAgentLoop({
    llm: { chatWithTools }, initialCode: baseline, instruction: 'Remove BASS', locale: 'en', systemPrompt: '',
    delegated: true, onProgress,
  });
  expect(result).toMatchObject({ code: candidate, committed: true });
  expect(onProgress.mock.calls.flat().filter(event => event.kind === 'session_progress' && event.entry.kind === 'operation'))
    .toEqual([{ kind: 'session_progress', entry: {
      kind: 'operation', facts: { action: 'removed from draft', layer: 'BASS', before: 'note("c2")' },
    } }]);
});

it('describes a code edit by its sound settings when the patterns are unchanged, and skips layout-only edits', async () => {
  const notes = Array.from({ length: 120 }, (_, i) => ['d2', 'f3', 'a2'][i % 3]).join(' ');
  const layer = (sound: string, indent: string) =>
    `/* @layer BASS */\n${indent}note(\`\n${indent}  ${notes}\n${indent}\`).s("${sound}").gain(0.5)`;
  const baseline = `stack(\n  ${layer('gm_piano', '  ')},\n  /* @layer RH */ note("a4").s("gm_piano")\n)`;
  const chatWithTools = vi.fn<LLMCaller['chatWithTools']>()
    .mockResolvedValueOnce({ content: null, toolCalls: [{ id: 'swap', name: 'editCode', arguments: JSON.stringify({
      layers: [{ id: 'layer-1', code: layer('steinway:0', '    ') }, { id: 'layer-2', code: '/* @layer RH */\n    // piano, right hand\n    note("a4")\n      .s("gm_piano")' }],
    }) }] })
    .mockResolvedValueOnce({ content: null, toolCalls: [{ id: 'commit', name: 'commit', arguments: '{}' }] });
  const onProgress = vi.fn();
  await runAgentLoop({ llm: { chatWithTools }, initialCode: baseline, instruction: 'Swap the piano', locale: 'en', systemPrompt: '', delegated: true, onProgress });
  const operations = onProgress.mock.calls.flat()
    .filter(event => event.kind === 'session_progress' && event.entry.kind === 'operation')
    .map(event => event.entry.facts);
  expect(operations).toEqual([{
    layer: 'BASS', action: 'changed in draft', patterns: 'unchanged: the notes and rhythms are as before',
    soundBefore: 'note(`…`).s("gm_piano").gain(0.5)', soundAfter: 'note(`…`).s("steinway:0").gain(0.5)',
  }]);
});

it('describes a score edit by the bars that changed and the sound settings, not by the pattern code', async () => {
  const writeScore = (id: string, abc: string) => ({ id, name: 'writeScore', arguments: JSON.stringify({ abc }) });
  const head = 'M:4/4\nL:1/8\nQ:1/4=120\nK:C\n';
  const chatWithTools = vi.fn<LLMCaller['chatWithTools']>()
    .mockResolvedValueOnce({ content: null, toolCalls: [
      writeScore('first', `${head}V:MEL sound=gm_piano\nc2 e2 g2 e2 | d8 |]\nV:LH sound=gm_piano\nC,8 | G,,8 |]`),
    ] })
    .mockResolvedValueOnce({ content: null, toolCalls: [
      writeScore('edit', `${head}V:MEL sound=gm_piano pan=0.2\nc2 e2 g2 e2 | d4 c4 |]`),
      { id: 'commit', name: 'commit', arguments: '{}' },
    ] });
  const onProgress = vi.fn();
  await runAgentLoop({ llm: { chatWithTools }, initialCode: '', instruction: 'Write a tune', locale: 'en', systemPrompt: '', delegated: true, onProgress });
  const operations = onProgress.mock.calls.flat()
    .filter(event => event.kind === 'session_progress' && event.entry.kind === 'operation')
    .map(event => event.entry.facts);
  expect(operations[0]).toMatchObject({ layer: 'MEL', action: 'added to draft', bars: ['1| C5 E5 G5 E5', '2| D5:4'] });
  expect(operations[0].sound).toContain('note(`…`)');
  expect(operations[0].sound).not.toContain('C5');
  expect(operations[1]).toMatchObject({ layer: 'LH', action: 'added to draft', bars: ['1| C3:4', '2| G2:4'] });
  const edit = operations[2];
  expect(edit).toMatchObject({ layer: 'MEL', action: 'changed in draft', changedBars: ['2| D5:4 → D5:2 C5:2'] });
  expect(edit.soundAfter).toContain('.pan(0.2)');
  expect(edit).not.toHaveProperty('after');
  expect(operations).toHaveLength(3);
});

describe('the score kept with a version', () => {
  const writeScore = (id: string, abc: string) => ({ id, name: 'writeScore', arguments: JSON.stringify({ abc }) });
  const commit = { id: 'commit', name: 'commit', arguments: '{}' };
  const SCORE = 'M:4/4\nL:1/8\nQ:1/4=120\nK:Bb\nV:MEL sound=gm_piano\nd2 f2 e2 d2 | B8 |]\nV:LH sound=gm_piano\nB,,8 | F,,8 |]';
  const userTurn = (llm: ReturnType<typeof vi.fn>) => String(llm.mock.calls[0][0].find((message: { role: string }) => message.role === 'user').content);

  async function firstVersion() {
    const chatWithTools = vi.fn<LLMCaller['chatWithTools']>()
      .mockResolvedValueOnce({ content: null, toolCalls: [writeScore('first', SCORE), commit] });
    return runAgentLoop({ llm: { chatWithTools }, initialCode: '', instruction: 'Write a tune', locale: 'en', systemPrompt: '' });
  }

  it('returns the score it wrote with the committed code', async () => {
    const result = await firstVersion();
    expect(result.scoreSource?.voices).toEqual({
      MEL: 'V:MEL sound=gm_piano\nd2 f2 e2 d2 | B8 |]',
      LH: 'V:LH sound=gm_piano\nB,,8 | F,,8 |]',
    });
    expect(result.scoreSource?.header).toMatchObject({ K: 'Bb', M: '4/4' });
  });

  it('shows the next run the score to edit, and keeps the voices it does not resend', async () => {
    const first = await firstVersion();
    const chatWithTools = vi.fn<LLMCaller['chatWithTools']>()
      .mockResolvedValueOnce({ content: null, toolCalls: [writeScore('lh', 'V:LH sound=gm_piano\nB,,4 D,4 | F,,8 |]'), commit] });
    const result = await runAgentLoop({
      llm: { chatWithTools }, initialCode: first.code, scoreSource: first.scoreSource,
      instruction: 'Move the bass', locale: 'en', systemPrompt: '',
    });
    const turn = userTurn(chatWithTools);
    expect(turn).toContain('Current score: layers MEL, LH are translated from this score');
    expect(turn).toContain('d2 f2 e2 d2 | B8 |]');
    expect(turn).toContain('K:Bb');
    expect(result.scoreSource?.voices.MEL).toBe(first.scoreSource?.voices.MEL);
    expect(result.scoreSource?.voices.LH).toBe('V:LH sound=gm_piano\nB,,4 D,4 | F,,8 |]');
    // The resent voice was read in the kept key: B, is B flat.
    expect(result.code).toContain('Bb2');
  });

  it('writes a hand edit back into the score it shows', async () => {
    const first = await firstVersion();
    const edited = first.code.replace('Bb4@4', 'C5@4');
    expect(edited).not.toBe(first.code);
    const chatWithTools = vi.fn<LLMCaller['chatWithTools']>().mockResolvedValueOnce({ content: 'nothing to do', toolCalls: [] });
    await runAgentLoop({
      llm: { chatWithTools }, initialCode: edited, scoreSource: first.scoreSource,
      instruction: 'Listen', locale: 'en', systemPrompt: '',
    });
    const turn = userTurn(chatWithTools);
    expect(turn).toContain('layers MEL, LH are translated from this score');
    expect(turn).toContain('d2 f2 e2 d2 | c8 |]');
    expect(turn).toMatch(/MEL: the notes of bar 2.* written back into the score above./);
  });

  it('leaves a layer the score cannot hold to the code', async () => {
    const first = await firstVersion();
    const chatWithTools = vi.fn<LLMCaller['chatWithTools']>().mockResolvedValueOnce({ content: 'nothing to do', toolCalls: [] });
    await runAgentLoop({
      llm: { chatWithTools }, initialCode: first.code.replace('Bb4@4', '<Bb4 C5>@4'), scoreSource: first.scoreSource,
      instruction: 'Listen', locale: 'en', systemPrompt: '',
    });
    const turn = userTurn(chatWithTools);
    expect(turn).toContain('layers LH are translated from this score');
    expect(turn).toContain('Layers MEL are hand-written code');
    expect(turn).toContain('MEL: the edit cannot be written as a score');
    expect(turn).not.toContain('d2 f2 e2 d2');
  });

  it('puts calls chained on by hand back on after a resent voice', async () => {
    const first = await firstVersion();
    const wrapped = first.code.replace(/(\.s\("gm_piano"\)\s*\.gain\([\d.]+\)[^,]*?)(,\n\n)/, '$1\n    .late(1/8)$2');
    expect(wrapped).toContain('.late(1/8)');
    const chatWithTools = vi.fn<LLMCaller['chatWithTools']>()
      .mockResolvedValueOnce({ content: null, toolCalls: [writeScore('mel', 'V:MEL sound=gm_piano\nd2 f2 g2 d2 | B8 |]'), commit] });
    const result = await runAgentLoop({
      llm: { chatWithTools }, initialCode: wrapped, scoreSource: first.scoreSource,
      instruction: 'Change a note', locale: 'en', systemPrompt: '',
    });
    expect(userTurn(chatWithTools)).toContain('MEL: .late(1/8)');
    expect(result.committed).toBe(true);
    expect(result.code).toContain('.late(1/8)');
    expect(result.code).toContain('G5');
    expect(result.scoreSource?.voices.MEL).toBe('V:MEL sound=gm_piano\nd2 f2 g2 d2 | B8 |]');
  });
});

describe('sample search diagnostics', () => {
  it('reports zero calls when the model does not search', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      const { llm } = makeCapturingLLM();
      await runAgentLoop({ initialCode: '', instruction: 'test', locale: 'zh', systemPrompt: '', llm });
      expect(info).toHaveBeenCalledWith(expect.stringMatching(/\[searchSamples\] run \d+ finished/),
        expect.objectContaining({ searchCalls: 0 }));
    } finally {
      info.mockRestore();
    }
  });

  it.each([false, true])('offers sample search only when a retriever is injected (%s)', async enabled => {
    const sampleSearch = vi.fn();
    const { llm: commitLLM } = makeCapturingLLM();
    const llm: LLMCaller = {
      async chatWithTools(...args) {
        expect(args[1].some(tool => tool.function.name === 'searchSamples')).toBe(enabled);
        return commitLLM.chatWithTools(...args);
      },
    };
    const result = await runAgentLoop({
      initialCode: '', instruction: 'test', locale: 'zh', systemPrompt: '', llm,
      sampleSearch: enabled ? sampleSearch : undefined,
    });
    expect(result.committed).toBe(true);
    expect(sampleSearch).not.toHaveBeenCalled();
  });

  it('reports rejected queries and distinguishes duplicate reuse from execution', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const llm: LLMCaller = { async chatWithTools() {
      return { content: null, toolCalls: [
        { id: 'search-1', name: 'searchSamples', arguments: '{"query":123}' },
        { id: 'search-2', name: 'searchSamples', arguments: '{"query":123}' },
        { id: 'done', name: 'commit', arguments: '{}' },
      ] };
    } };
    try {
      await runAgentLoop({ initialCode: '', instruction: 'test', locale: 'zh', systemPrompt: '', llm });
      expect(info).toHaveBeenCalledWith(expect.stringMatching(/\[searchSamples\] run \d+ result/),
        expect.objectContaining({ callId: 'search-1', result: { ok: false, error: expect.stringContaining('无效的采样查询') } }));
      expect(info).toHaveBeenCalledWith(expect.stringMatching(/\[searchSamples\] run \d+ deduplicated/),
        expect.objectContaining({ callId: 'search-2' }));
      expect(info).toHaveBeenCalledWith(expect.stringMatching(/\[searchSamples\] run \d+ finished/),
        expect.objectContaining({ searchCalls: 1 }));
    } finally {
      info.mockRestore();
    }
  });
});

// Minimal LLMCaller that returns a commit tool call on the first invocation,
// capturing the messages array it receives for assertion.
function makeCapturingLLM(commitCode = 's("bd")') {
  const calls: { messages: unknown[] }[] = [];
  const llm: LLMCaller = {
    async chatWithTools(messages) {
      calls.push({ messages: [...messages] });
      return {
        content: null,
        toolCalls: [
          {
            id: 'tc-1',
            name: 'commit',
            arguments: JSON.stringify({ code: commitCode, explanation: 'done' }),
          },
        ],
      };
    },
  };
  return { llm, calls };
}

async function runWithTimers<T>(operation: () => Promise<T>): Promise<T> {
  vi.useFakeTimers();
  try {
    const settled = operation().then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    await vi.runAllTimersAsync();
    const outcome = await settled;
    if (!outcome.ok) throw outcome.error;
    return outcome.value;
  } finally {
    vi.useRealTimers();
  }
}

describe('runAgentLoop — conversationHistory message ordering', () => {
  it('uses the supplied Chinese locale for a numeric reply', async () => {
    let userTurn = '';
    let commitDescription = '';
    const llm: LLMCaller = {
      async chatWithTools(messages, tools) {
        userTurn = String(messages.at(-1)?.content ?? '');
        commitDescription = tools.find((tool) => tool.function.name === 'commit')?.function.description ?? '';
        return {
          content: null,
          toolCalls: [
            {
              id: 'tc-1',
              name: 'commit',
              arguments: JSON.stringify({ explanation: '已更新' }),
            },
          ],
        };
      },
    };

    await runAgentLoop({
      initialCode: 's("bd")',
      instruction: '1',
      locale: 'zh',
      systemPrompt: '中文系统提示词',
      llm,
    });

    expect(userTurn).toContain('用户指令: 1');
    expect(commitDescription).toContain('终止本次 agent 循环');
  });

  it('inserts history between system prompt and user turn', async () => {
    const history: ConversationTurn[] = [
      { role: 'user', content: 'previous user message' },
      { role: 'assistant', content: 'previous assistant reply' },
    ];

    const { llm, calls } = makeCapturingLLM();

    await runAgentLoop({
      initialCode: '',
      instruction: 'add drums',
      locale: 'en',
      systemPrompt: 'You are a music assistant.',
      llm,
      conversationHistory: history,
    });

    expect(calls.length).toBeGreaterThan(0);
    const msgs = calls[0].messages as Array<{ role: string; content: unknown }>;

    expect(msgs[0].role).toBe('system');
    expect(msgs[1]).toEqual({ role: 'user', content: 'previous user message' });
    expect(msgs[2]).toEqual({ role: 'assistant', content: 'previous assistant reply' });
    expect(msgs[3].role).toBe('user');
    expect(msgs[3].content).toContain('add drums');
  });

  it('omits history slot when conversationHistory is empty', async () => {
    const { llm, calls } = makeCapturingLLM();

    await runAgentLoop({
      initialCode: '',
      instruction: 'add bass',
      locale: 'en',
      systemPrompt: 'You are a music assistant.',
      llm,
      conversationHistory: [],
    });

    const msgs = calls[0].messages as Array<{ role: string; content: unknown }>;
    expect(msgs).toHaveLength(2);
    expect(msgs[0].role).toBe('system');
    expect(msgs[1].role).toBe('user');
  });
});

describe('runAgentLoop — enableThinking forwarding', () => {
  it('passes enableThinking through to chatWithTools (defaults to true)', async () => {
    const seen: Array<boolean | undefined> = [];
    const llm: LLMCaller = {
      async chatWithTools(_messages, _tools, _onTextDelta, _onReasoningDelta, _signal, enableThinking) {
        seen.push(enableThinking);
        return { content: 'hi', toolCalls: [] };
      },
    };

    await runAgentLoop({
      initialCode: '',
      instruction: 'hello',
      locale: 'en',
      systemPrompt: 'You are a music assistant.',
      llm,
    });
    expect(seen).toEqual([true]);

    seen.length = 0;
    await runAgentLoop({
      initialCode: '',
      instruction: 'hello',
      locale: 'en',
      systemPrompt: 'You are a music assistant.',
      llm,
      enableThinking: false,
    });
    expect(seen).toEqual([false]);
  });
});

describe('runAgentLoop — thinking only in writing rounds', () => {
  it('thinks until a write lands cleanly, again to repair it, and not to validate or commit', async () => {
    const call = (name: string, args: object) => ({ id: name, name, arguments: JSON.stringify(args) });
    const score = (bars: string) => ({ abc: `M:4/4\nL:1/8\nK:C\nV:RH sound=gm_piano\n${bars} |]`, explanation: 'x' });
    const rounds = [
      [call('styleGuide', { styles: ['classical-piano'] })],
      [call('writeScore', score('C8 | D6 | E8'))],
      [call('writeScore', score('C8 | D8 | E8'))],
      [call('validate', {})],
      [call('commit', { explanation: 'done' })],
    ];
    const seen: Array<boolean | undefined> = [];
    const llm: LLMCaller = {
      async chatWithTools(_messages, _tools, _text, _reasoning, _signal, enableThinking) {
        seen.push(enableThinking);
        return { content: null, toolCalls: rounds[seen.length - 1] };
      },
    };
    const result = await runAgentLoop({
      initialCode: '', instruction: 'write', locale: 'en', systemPrompt: 'x', llm, thinkingRounds: 'writing',
    });
    expect(result.committed).toBe(true);
    expect(seen).toEqual([true, true, true, false, false]);
  });

  it('never thinks in writing rounds when thinking is off', async () => {
    const seen: Array<boolean | undefined> = [];
    const llm: LLMCaller = {
      async chatWithTools(_messages, _tools, _text, _reasoning, _signal, enableThinking) {
        seen.push(enableThinking);
        return seen.length === 1
          ? { content: null, toolCalls: [{ id: 'g', name: 'styleGuide', arguments: '{"styles":["classical-piano"]}' }] }
          : { content: 'hi', toolCalls: [] };
      },
    };
    await runAgentLoop({ initialCode: '', instruction: 'x', locale: 'en', systemPrompt: 'x', llm, enableThinking: false, thinkingRounds: 'writing' });
    expect(seen.every(value => value === false)).toBe(true);
  });
});

describe('runAgentLoop — thinkingLevel forwarding', () => {
  it('passes thinkingLevel through to chatWithTools (defaults to medium)', async () => {
    const seen: Array<string | undefined> = [];
    const llm: LLMCaller = {
      async chatWithTools(_messages, _tools, _onTextDelta, _onReasoningDelta, _signal, _enableThinking, thinkingLevel) {
        seen.push(thinkingLevel);
        return { content: 'hi', toolCalls: [] };
      },
    };

    await runAgentLoop({
      initialCode: '',
      instruction: 'hello',
      locale: 'en',
      systemPrompt: 'You are a music assistant.',
      llm,
    });
    expect(seen).toEqual(['medium']);

    seen.length = 0;
    await runAgentLoop({
      initialCode: '',
      instruction: 'hello',
      locale: 'en',
      systemPrompt: 'You are a music assistant.',
      llm,
      thinkingLevel: 'high',
    });
    expect(seen).toEqual(['high']);
  });
});

describe('runAgentLoop — pure chat replies', () => {
  it('streams chat text as an assistant reply when thinking is disabled', async () => {
    const events: Array<{ kind: string; message?: string }> = [];
    const llm: LLMCaller = {
      async chatWithTools(_messages, _tools, onTextDelta) {
        onTextDelta?.('当然可以，');
        onTextDelta?.('我们先聊聊。');
        return {
          content: '当然可以，我们先聊聊。',
          toolCalls: [],
        };
      },
    };

    const result = await runAgentLoop({
      initialCode: 'setcps(0.5)\nstack(s("bd"))',
      instruction: '你是谁',
      locale: 'zh',
      systemPrompt: 'You are a music assistant.',
      llm,
      onProgress: (event) => events.push(event),
      enableThinking: false,
    });

    expect(result).toMatchObject({
      code: '',
      explanation: '当然可以，我们先聊聊。',
      committed: false,
      iterations: 1,
    });
    expect(events).toEqual([
      { kind: 'iteration', index: 1 },
      {
        kind: 'assistant_reply_delta',
        delta: '当然可以，',
        attemptId: expect.any(String),
      },
      {
        kind: 'assistant_reply_delta',
        delta: '我们先聊聊。',
        attemptId: expect.any(String),
      },
      {
        kind: 'request_attempt_succeeded',
        attemptId: expect.any(String),
      },
    ]);
    expect(events.some((event) => event.kind === 'warn')).toBe(false);
  });

  it('throws a diagnosable error when the model returns no tools and no useful text', async () => {
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let calls = 0;
    const llm: LLMCaller = {
      async chatWithTools() {
        calls += 1;
        return {
          content: '',
          reasoning_content: 'unfinished reasoning',
          toolCalls: [],
          usage: { inputTokens: 12, outputTokens: 4 },
        };
      },
    };

    await expect(runWithTimers(() => runAgentLoop({
      initialCode: 'setcps(0.5)\nstack(s("bd"))',
      instruction: '更新一下',
      locale: 'zh',
      systemPrompt: 'You are a music assistant.',
      llm,
    }))).rejects.toBeInstanceOf(EmptyAgentResponseError);

    expect(calls).toBe(3);
    expect(consoleWarn).toHaveBeenCalledTimes(2);
    consoleWarn.mockRestore();
  });
});

describe('runAgentLoop — request retries', () => {
  it('retries a partial network stream and executes the successful tool once', async () => {
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let calls = 0;
    const events: ProgressEvent[] = [];
    const llm: LLMCaller = {
      async chatWithTools(_messages, _tools, onTextDelta, onReasoningDelta) {
        calls += 1;
        if (calls === 1) {
          onReasoningDelta?.('discarded reasoning');
          onTextDelta?.('discarded text');
          throw new TypeError('network error');
        }
        return {
          content: null,
          toolCalls: [
            {
              id: 'set-code-1',
              name: 'setCode',
              arguments: JSON.stringify({ code: 's("bd")' }),
            },
            {
              id: 'commit-1',
              name: 'commit',
              arguments: JSON.stringify({ explanation: 'done' }),
            },
          ],
        };
      },
    };

    const result = await runWithTimers(() => runAgentLoop({
      initialCode: '',
      instruction: 'add drums',
      locale: 'en',
      systemPrompt: 'system',
      llm,
      onProgress: (event) => events.push(event),
    }));

    expect(calls).toBe(2);
    expect(result).toMatchObject({ code: 's("bd")', committed: true });
    expect(events.filter((event) => event.kind === 'commit')).toHaveLength(1);
    expect(events.filter((event) => event.kind === 'tool_call')).toHaveLength(2);
    expect(events).toContainEqual({
      kind: 'request_attempt_discarded',
      attemptId: expect.any(String),
    });
    expect(consoleWarn).toHaveBeenCalledWith(
      '[agent] Retrying request',
      expect.objectContaining({
        iteration: 1,
        retryAttempt: 1,
        maxRetries: 2,
        errorName: 'TypeError',
        errorMessage: 'network error',
        receivedPartial: true,
      }),
    );
    consoleWarn.mockRestore();
  });

  it('stops after the initial attempt and two retries', async () => {
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const llm: LLMCaller = {
      chatWithTools: vi.fn(async () => {
        throw new TypeError('network error');
      }),
    };

    await expect(runWithTimers(() => runAgentLoop({
      initialCode: '',
      instruction: 'add drums',
      locale: 'en',
      systemPrompt: 'system',
      llm,
    }))).rejects.toThrow('network error');

    expect(llm.chatWithTools).toHaveBeenCalledTimes(3);
    expect(consoleWarn).toHaveBeenCalledTimes(2);
    consoleWarn.mockRestore();
  });

  it('retries empty responses and logs safe retry metadata', async () => {
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let calls = 0;
    const llm: LLMCaller = {
      async chatWithTools() {
        calls += 1;
        return calls === 1
          ? {
              content: '',
              reasoning_content: 'partial',
              toolCalls: [],
            }
          : {
              content: 'recovered',
              toolCalls: [],
            };
      },
    };

    const result = await runWithTimers(() => runAgentLoop({
      initialCode: '',
      instruction: 'hello',
      locale: 'en',
      systemPrompt: 'system',
      llm,
    }));

    expect(result.explanation).toBe('recovered');
    expect(consoleWarn).toHaveBeenCalledWith('[agent] Retrying request', {
      iteration: 1,
      retryAttempt: 1,
      maxRetries: 2,
      errorName: 'EmptyAgentResponseError',
      errorMessage: 'Model returned no text or tool calls',
      status: undefined,
      delayMs: expect.any(Number),
      receivedPartial: false,
    });
    consoleWarn.mockRestore();
  });

  it('does not retry a non-transient 401', async () => {
    const error = Object.assign(new Error('Unauthorized'), { status: 401 });
    const llm: LLMCaller = {
      chatWithTools: vi.fn(async () => {
        throw error;
      }),
    };

    await expect(runAgentLoop({
      initialCode: '',
      instruction: 'hello',
      locale: 'en',
      systemPrompt: 'system',
      llm,
    })).rejects.toBe(error);

    expect(llm.chatWithTools).toHaveBeenCalledOnce();
  });

  it('aborts during backoff without starting another request', async () => {
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      const llm: LLMCaller = {
        chatWithTools: vi.fn(async () => {
          throw new TypeError('network error');
        }),
      };
      const settled = runAgentLoop({
        initialCode: '',
        instruction: 'hello',
        locale: 'en',
        systemPrompt: 'system',
        llm,
        signal: controller.signal,
      }).then(
        () => ({ error: undefined }),
        (error: unknown) => ({ error }),
      );

      await vi.advanceTimersByTimeAsync(0);
      controller.abort();

      const outcome = await settled;
      expect(outcome.error).toMatchObject({ name: 'AbortError' });
      expect(llm.chatWithTools).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
      consoleWarn.mockRestore();
    }
  });
});

describe('runAgentLoop — pending composition confirmation', () => {
  const pendingConfirmationHistory: ConversationTurn[] = [
    { role: 'user', content: '一想到上海就激动' },
    {
      role: 'assistant',
      content: '可以做一首 130 BPM 的都市电子小曲。要不要我现在写出来？',
    },
  ];

  it('keeps music tools available for the model to decide on an ambiguous reply', async () => {
    const toolCounts: number[] = [];
    const llm: LLMCaller = {
      async chatWithTools(_messages, tools) {
        toolCounts.push(tools.length);
        return {
          content: '懂，这更像是在补充感受。想写的话你直接说“写吧”。',
          toolCalls: [],
        };
      },
    };

    const result = await runAgentLoop({
      initialCode: '',
      instruction: '我果然是住不了太村的地方',
      locale: 'zh',
      systemPrompt: 'You are a music assistant.',
      llm,
      conversationHistory: pendingConfirmationHistory,
    });

    expect(toolCounts[0]).toBeGreaterThan(0);
    expect(result).toMatchObject({
      code: '',
      explanation: '懂，这更像是在补充感受。想写的话你直接说“写吧”。',
      committed: false,
    });
  });

  it('keeps music tools available for an explicit confirmation reply', async () => {
    const toolCounts: number[] = [];
    const llm: LLMCaller = {
      async chatWithTools(_messages, tools) {
        toolCounts.push(tools.length);
        return {
          content: null,
          toolCalls: [
            {
              id: 'tc-1',
              name: 'setCode',
              arguments: JSON.stringify({ code: 's("bd")' }),
            },
            {
              id: 'tc-2',
              name: 'commit',
              arguments: JSON.stringify({ explanation: '开写。' }),
            },
          ],
        };
      },
    };

    const result = await runAgentLoop({
      initialCode: '',
      instruction: '写吧',
      locale: 'zh',
      systemPrompt: 'You are a music assistant.',
      llm,
      conversationHistory: pendingConfirmationHistory,
    });

    expect(toolCounts[0]).toBeGreaterThan(0);
    expect(result).toMatchObject({
      code: 's("bd")',
      explanation: '开写。',
      committed: true,
    });
  });
});

describe('runAgentLoop — validates the committed state code', () => {
  it('does not commit stale state when validate checked a different temporary code', async () => {
    const badCode = 'stack(s("arpy") s("pad"))';
    const fixedCode = 'stack(s("arpy"), s("pad"))';
    vi.mocked(validateCodeRuntime).mockImplementation(async (code: string) => (
      code === badCode
        ? { ok: false, error: 'missing ) after argument list', kind: 'syntax' }
        : { ok: true }
    ));
    vi.mocked(validateCodeTranspiler).mockReturnValue({ ok: true });

    let calls = 0;
    const events: ProgressEvent[] = [];
    const llm: LLMCaller = {
      async chatWithTools() {
        calls += 1;
        if (calls === 1) {
          return {
            content: null,
            toolCalls: [
              {
                id: 'tc-1',
                name: 'setCode',
                arguments: JSON.stringify({ code: badCode }),
              },
              {
                id: 'tc-2',
                name: 'validate',
                arguments: JSON.stringify({ code: fixedCode }),
              },
              {
                id: 'tc-3',
                name: 'commit',
                arguments: JSON.stringify({ explanation: 'done' }),
              },
            ],
          };
        }
        return {
          content: null,
          toolCalls: [
            {
              id: 'tc-4',
              name: 'setCode',
              arguments: JSON.stringify({ code: fixedCode }),
            },
            {
              id: 'tc-5',
              name: 'validate',
              arguments: JSON.stringify({}),
            },
            {
              id: 'tc-6',
              name: 'commit',
              arguments: JSON.stringify({ explanation: 'fixed' }),
            },
          ],
        };
      },
    };

    const result = await runAgentLoop({
      initialCode: '',
      instruction: '写一段鼓',
      locale: 'zh',
      systemPrompt: 'You are a music assistant.',
      llm,
      onProgress: (event) => events.push(event),
    });

    expect(result).toMatchObject({
      code: fixedCode,
      explanation: 'fixed',
      committed: true,
      iterations: 2,
    });
    expect(events).toContainEqual({
      kind: 'tool_result',
      name: 'commit',
      ok: false,
      error: expect.stringContaining('missing ) after argument list'),
    });
    expect(events).toContainEqual({ kind: 'commit', code: fixedCode });
  });

  it.each([
    {
      locale: 'zh' as const,
      warningLabel: '校验失败',
      syntaxLabel: '语法错误',
      explanationLabel: '校验未通过',
      oldExplanationLabel: '语法校验未通过',
    },
    {
      locale: 'en' as const,
      warningLabel: 'failed validation',
      syntaxLabel: 'syntax errors',
      explanationLabel: 'validation failed',
      oldExplanationLabel: 'syntax validation failed',
    },
  ])('uses validation-failure wording for implicit finalization ($locale)', async ({
    locale,
    warningLabel,
    syntaxLabel,
    explanationLabel,
    oldExplanationLabel,
  }) => {
    const detail = 'Unknown sample name(s): "camera_flash"';
    vi.mocked(validateCodeRuntime).mockResolvedValue({
      ok: false,
      kind: 'runtime',
      error: detail,
    });

    const events: ProgressEvent[] = [];
    const llm: LLMCaller = {
      async chatWithTools() {
        return {
          content: null,
          toolCalls: [{
            id: 'set-code-1',
            name: 'setCode',
            arguments: JSON.stringify({ code: 's("camera_flash")' }),
          }],
        };
      },
    };

    const result = await runAgentLoop({
      initialCode: '',
      instruction: 'add a custom sample',
      locale,
      systemPrompt: 'You are a music assistant.',
      llm,
      maxIter: 1,
      onProgress: (event) => events.push(event),
    });

    const warning = events.find((event): event is Extract<ProgressEvent, { kind: 'warn' }> => event.kind === 'warn');
    expect(warning?.message).toContain(warningLabel);
    expect(warning?.message).not.toContain(syntaxLabel);
    expect(warning?.message).toContain(detail);
    expect(result.explanation).toContain(explanationLabel);
    expect(result.explanation).not.toContain(oldExplanationLabel);
    vi.mocked(validateCodeRuntime).mockResolvedValue({ ok: true });
  });
});

describe('runAgentLoop — older code with randomness', () => {
  it('finalizes without a commit call when the randomness was there before the run and was left alone', async () => {
    const initialCode = [
      'setcpm(20)',
      'let riff = choose("c", "e")',
      'stack(',
      '  /* @layer HAT */',
      '  s("hh*8").sometimes(x => x.speed(2)),',
      '  /* @layer LEAD */',
      '  note("c e").s("sine")',
      ')',
    ].join('\n');
    const edited = initialCode.replace('note("c e")', 'note("c g")');
    const step = (code: string) => ({ content: null, toolCalls: [{ id: 'set', name: 'setCode', arguments: JSON.stringify({ code, explanation: 'x' }) }] });

    const kept = await runAgentLoop({
      llm: { chatWithTools: vi.fn<LLMCaller['chatWithTools']>().mockResolvedValue(step(edited)) },
      initialCode, instruction: 'change the lead', locale: 'en', systemPrompt: '', maxIter: 1,
    });
    expect(kept).toMatchObject({ committed: true, code: edited });

    const added = edited.replace('note("c g")', 'note("c g").degradeBy(0.2)');
    const refused = await runAgentLoop({
      llm: { chatWithTools: vi.fn<LLMCaller['chatWithTools']>().mockResolvedValue(step(added)) },
      initialCode, instruction: 'change the lead', locale: 'en', systemPrompt: '', maxIter: 1,
    });
    expect(refused.committed).toBe(false);
    expect(refused.explanation).toMatch(/validation failed/);
  });
});

describe('runAgentLoop — timeout warning', () => {
  it('uses a 10 minute default timeout and describes it in minutes for Chinese instructions', async () => {
    const now = vi.spyOn(Date, 'now')
      .mockReturnValueOnce(0)
      .mockReturnValueOnce(0)
      .mockReturnValueOnce(600_001);
    const onProgress = vi.fn();
    const llm: LLMCaller = {
      async chatWithTools() {
        return {
          content: null,
          toolCalls: [
            {
              id: 'tc-1',
              name: 'validate',
              arguments: JSON.stringify({}),
            },
          ],
        };
      },
    };

    try {
      await runAgentLoop({
        initialCode: 's("bd")',
        instruction: '写一段鼓',
        locale: 'zh',
        systemPrompt: 'You are a music assistant.',
        llm,
        onProgress,
      });
    } finally {
      now.mockRestore();
    }

    expect(onProgress).toHaveBeenCalledWith({
      kind: 'warn',
      message: '超时 10 分钟，强制结束',
    });
  });

  it('describes custom timeouts in minutes for English instructions', async () => {
    const now = vi.spyOn(Date, 'now')
      .mockReturnValueOnce(0)
      .mockReturnValueOnce(0)
      .mockReturnValueOnce(120_001);
    const onProgress = vi.fn();
    const llm: LLMCaller = {
      async chatWithTools() {
        return {
          content: null,
          toolCalls: [
            {
              id: 'tc-1',
              name: 'validate',
              arguments: JSON.stringify({}),
            },
          ],
        };
      },
    };

    try {
      await runAgentLoop({
        initialCode: 's("bd")',
        instruction: 'add drums',
        locale: 'en',
        systemPrompt: 'You are a music assistant.',
        llm,
        timeoutMs: 120_000,
        onProgress,
      });
    } finally {
      now.mockRestore();
    }

    expect(onProgress).toHaveBeenCalledWith({
      kind: 'warn',
      message: 'Timed out after 2 minutes, force-stopping',
    });
  });
});

describe('runAgentLoop — multi-turn tool round-trip (always-thinking models, e.g. kimi-k3)', () => {
  it('echoes reasoning_content, tool_calls and the tool result back in order on the next request', async () => {
    const captured: unknown[][] = [];
    let calls = 0;
    const llm: LLMCaller = {
      async chatWithTools(messages) {
        captured.push([...messages]);
        calls += 1;
        if (calls === 1) {
          return {
            content: null,
            reasoning_content: 'set the kick first, then commit',
            toolCalls: [
              {
                id: 'set-code-1',
                name: 'setCode',
                arguments: JSON.stringify({ code: 's("bd")', explanation: 'kick' }),
              },
            ],
          };
        }
        return {
          content: null,
          reasoning_content: 'committed',
          toolCalls: [
            { id: 'commit-1', name: 'commit', arguments: JSON.stringify({ explanation: 'done' }) },
          ],
        };
      },
    };

    const result = await runWithTimers(() => runAgentLoop({
      initialCode: '',
      instruction: 'add drums',
      locale: 'en',
      systemPrompt: 'system',
      llm,
    }));

    expect(result).toMatchObject({ code: 's("bd")', committed: true, iterations: 2 });

    const secondCall = captured[1] as Array<Record<string, unknown>>;
    // The full assistant message — reasoning_content echoed verbatim, tool_calls paired.
    expect(secondCall[2]).toEqual({
      role: 'assistant',
      content: null,
      reasoning_content: 'set the kick first, then commit',
      tool_calls: [
        {
          id: 'set-code-1',
          type: 'function',
          function: { name: 'setCode', arguments: '{"code":"s(\\"bd\\")","explanation":"kick"}' },
        },
      ],
    });
    // The tool result follows the assistant turn, pairing with its tool_call id.
    expect(secondCall[3]).toMatchObject({ role: 'tool', tool_call_id: 'set-code-1', name: 'setCode' });
    expect(secondCall).toHaveLength(4);
  });

  it('keeps thinking blocks (with signature) on the echoed assistant message', async () => {
    const captured: unknown[][] = [];
    let calls = 0;
    const llm: LLMCaller = {
      async chatWithTools(messages) {
        captured.push([...messages]);
        calls += 1;
        if (calls === 1) {
          return {
            content: null,
            thinking_blocks: [
              { type: 'thinking', thinking: 'pick a kick', signature: 'sig-1' },
            ],
            toolCalls: [
              {
                id: 'set-code-1',
                name: 'setCode',
                arguments: JSON.stringify({ code: 's("bd")' }),
              },
            ],
          };
        }
        return {
          content: 'ok',
          toolCalls: [],
        };
      },
    };

    await runWithTimers(() => runAgentLoop({
      initialCode: '',
      instruction: 'add drums',
      locale: 'en',
      systemPrompt: 'system',
      llm,
    }));

    const secondCall = captured[1] as Array<Record<string, unknown>>;
    expect(secondCall[2]).toEqual({
      role: 'assistant',
      content: null,
      thinking_blocks: [
        { type: 'thinking', thinking: 'pick a kick', signature: 'sig-1' },
      ],
      tool_calls: [
        {
          id: 'set-code-1',
          type: 'function',
          function: { name: 'setCode', arguments: '{"code":"s(\\"bd\\")"}' },
        },
      ],
    });
  });
});

describe('runAgentLoop — share-card layer notes', () => {
  const code = 'setcps(0.5)\nstack(\n  /* @layer horizon */\n  // 天空和声\n  note("c3").s("gm_pad_warm"),\n  /* @layer keys */\n  note("e4").s("gm_piano")\n)';

  it('returns the commit notes for layers in the committed code only', async () => {
    const llm: LLMCaller = {
      async chatWithTools() {
        return {
          content: null,
          toolCalls: [{
            id: 'commit-notes',
            name: 'commit',
            arguments: JSON.stringify({
              explanation: '写好了',
              layerNotes: [
                { layer: 'horizon', note: '  温暖pad铺出\n天空和声  ' },
                { layer: 'keys', note: '钢'.repeat(60) },
                { layer: 'ghost', note: '不存在的层' },
                { layer: 'keys' },
              ],
            }),
          }],
        };
      },
    };
    const result = await runAgentLoop({ initialCode: code, instruction: '写一首', locale: 'zh', systemPrompt: 'p', llm });
    expect(result.layerNotes).toEqual({ horizon: '温暖pad铺出 天空和声', keys: '钢'.repeat(40) });
  });

  it('returns the commit suggestions in order, trimmed and capped at three', async () => {
    const llm: LLMCaller = {
      async chatWithTools() {
        return { content: null, toolCalls: [{ id: 'c', name: 'commit', arguments: JSON.stringify({
          explanation: 'ok',
          suggestions: ['  补一条低音线（推荐） ', '', 7, '让中段突然安静', 'c', 'd', 'e', 'f'],
        }) }] };
      },
    };
    const result = await runAgentLoop({ initialCode: code, instruction: 'x', locale: 'zh', systemPrompt: 'p', llm });
    expect(result.suggestions).toEqual(['补一条低音线（推荐）', '让中段突然安静', 'c']);
  });

  it('returns the commit deviation trimmed, and none when it is blank', async () => {
    const run = (deviation: unknown) => runAgentLoop({ initialCode: code, instruction: 'x', locale: 'zh', systemPrompt: 'p', llm: {
      async chatWithTools() {
        return { content: null, toolCalls: [{ id: 'c', name: 'commit', arguments: JSON.stringify({ explanation: 'ok', deviation }) }] };
      },
    } });
    expect((await run('  曲库没有 808 低音，改用合成低音  ')).deviation).toBe('曲库没有 808 低音，改用合成低音');
    expect((await run('   ')).deviation).toBeUndefined();
    expect((await run(7)).deviation).toBeUndefined();
  });

  it('commits normally without notes', async () => {
    const llm: LLMCaller = {
      async chatWithTools() {
        return { content: null, toolCalls: [{ id: 'c', name: 'commit', arguments: JSON.stringify({ explanation: 'ok', layerNotes: 'not a list' }) }] };
      },
    };
    const result = await runAgentLoop({ initialCode: code, instruction: 'x', locale: 'zh', systemPrompt: 'p', llm });
    expect(result.committed).toBe(true);
    expect(result).not.toHaveProperty('layerNotes');
  });
});

it('keeps prepared image blocks on the current turn and through tool iterations', async () => {
  const image = { type: 'image_url' as const, image_url: { url: 'https://prepared.test/image.jpg' } };
  let count = 0;
  const llm: LLMCaller = { async chatWithTools(messages) {
    const user = messages.findLast(message => message.role === 'user');
    expect(user?.content).toEqual(expect.arrayContaining([image]));
    count++;
    return count === 1
      ? { content: null, toolCalls: [{ id: 'validate', name: 'validate', arguments: JSON.stringify({ code: 's("bd")' }) }] }
      : { content: 'done', toolCalls: [] };
  } };
  await runWithTimers(() => runAgentLoop({ initialCode: '', instruction: 'use picture', locale: 'en', systemPrompt: 'system', llm,
    preparedUserContent: [{ type: 'text', text: 'use picture' }, image],
  }));
  expect(count).toBe(2);
});

it.each([false, true])('preserves expired-image notices through tool iterations (with valid image: %s)', async withImage => {
  const image = { type: 'image_url' as const, image_url: { url: 'https://prepared.test/image.jpg' } };
  const expired = { type: 'text' as const, text: '图片已过期' };
  let count = 0;
  const llm: LLMCaller = { async chatWithTools(messages) {
    expect(messages.findLast(message => message.role === 'user')?.content).toEqual([
      { type: 'text', text: 'User instruction: analyze picture' }, expired, ...(withImage ? [image] : []),
    ]);
    count++;
    return count === 1
      ? { content: null, toolCalls: [{ id: 'validate', name: 'validate', arguments: '{}' }] }
      : { content: 'done', toolCalls: [] };
  } };
  await runWithTimers(() => runAgentLoop({ initialCode: '', instruction: 'analyze picture', locale: 'en', systemPrompt: 'system', llm,
    preparedUserContent: [{ type: 'text', text: 'analyze picture' }, expired, ...(withImage ? [image] : [])],
  }));
  expect(count).toBe(2);
});

it('sends prepared text with the editor context to the composition model', async () => {
  const llm: LLMCaller = { async chatWithTools(messages) {
    const content = messages.findLast(message => message.role === 'user')?.content;
    expect(content).toContain('Current playing code');
    expect(content).toContain('User instruction: arrange the score\n\nImage observations\nG4 starts on beat one.');
    return { content: 'done', toolCalls: [] };
  } };
  await runWithTimers(() => runAgentLoop({
    initialCode: 's("bd")',
    instruction: 'arrange the score',
    locale: 'en',
    systemPrompt: 'system',
    llm,
    preparedUserContent: 'arrange the score\n\nImage observations\nG4 starts on beat one.',
  }));
});

it('returns model estimates and note times through the humming tool', async () => {
  const base = hummingAttachment();
  const humming: HummingAttachment = {
    ...base,
    trimStartSeconds: 0.25,
    melodyDurationSeconds: 0.5,
    transcription: {
      ...base.transcription,
      engine: 'audio-llm',
      modelVersion: HUMMING_LLM_MODEL_VERSION,
      preprocessingVersion: HUMMING_LLM_PREPROCESSING_VERSION,
      modelRhythm: { bpm: 110, timeSignature: '3/4' },
      notes: [{ pitchMidi: 60, startSeconds: 0, durationSeconds: 0.5, levelDb: 0 }],
    },
  };
  const chatWithTools = vi.fn<LLMCaller['chatWithTools']>()
    .mockResolvedValueOnce({ content: null, toolCalls: [{ id: 'read', name: 'analyzeHummingWaveform', arguments: '{}' }] })
    .mockResolvedValueOnce({ content: 'Measured one C4.', toolCalls: [] });

  await runAgentLoop({
    initialCode: '',
    instruction: 'Analyze this humming',
    locale: 'en',
    systemPrompt: 'Analyze the recording',
    llm: { chatWithTools },
    humming,
  });
  expect(chatWithTools.mock.calls[0][1]).toEqual(expect.arrayContaining([
    expect.objectContaining({ function: expect.objectContaining({ name: 'analyzeHummingWaveform' }) }),
  ]));
  const result = chatWithTools.mock.calls[1][0].find(message => message.tool_call_id === 'read');
  expect(JSON.parse(result!.content as string)).toMatchObject({
    ok: true,
    tempo: { bpm: 110 },
    meter: { time_signature: '3/4' },
    notes: [{ pitch: 'C4', midi: 60, start_seconds: 0.25, end_seconds: 0.75, duration_seconds: 0.5 }],
  });
});

describe('tool-use nudge for tool calls written as text', () => {
  const code = 'setcps(0.5)\nstack(\n  /* @layer kick */ s("arpy*4")\n)';

  it('asks once to use the tools when the code arrives as text, then commits', async () => {
    const chatWithTools = vi.fn<LLMCaller['chatWithTools']>()
      .mockResolvedValueOnce({ content: '```json\n{"code": "setcps(0.5)\\nstack(s(\\"bd\\"))"}\n```', toolCalls: [] })
      .mockResolvedValueOnce({ content: null, toolCalls: [{ id: 'set', name: 'setCode', arguments: JSON.stringify({ code, explanation: 'x' }) }] })
      .mockResolvedValueOnce({ content: null, toolCalls: [{ id: 'commit', name: 'commit', arguments: '{"explanation":"done"}' }] });
    const result = await runAgentLoop({ llm: { chatWithTools }, initialCode: '', instruction: 'make a beat', locale: 'en', systemPrompt: '' });
    expect(result.committed).toBe(true);
    // The loop keeps appending to one messages array, so look the nudge up by content.
    const nudges = chatWithTools.mock.calls[1][0].filter(message => message.role === 'user' && /Call the code-writing tool/.test(String(message.content)));
    expect(nudges).toHaveLength(1);
  });

  it('nudges only once, and leaves an ordinary chat answer alone', async () => {
    const asText = { content: '{"name": "setCode", "arguments": {}}', toolCalls: [] };
    const twice = vi.fn<LLMCaller['chatWithTools']>().mockResolvedValueOnce(asText).mockResolvedValueOnce(asText);
    const stubborn = await runAgentLoop({ llm: { chatWithTools: twice }, initialCode: '', instruction: 'beat', locale: 'en', systemPrompt: '' });
    expect(twice).toHaveBeenCalledTimes(2);
    expect(stubborn.committed).toBe(false);

    const chat = vi.fn<LLMCaller['chatWithTools']>().mockResolvedValueOnce({ content: 'It is a lo-fi beat at 80 BPM.', toolCalls: [] });
    const answer = await runAgentLoop({ llm: { chatWithTools: chat }, initialCode: code, instruction: 'what is this?', locale: 'en', systemPrompt: '' });
    expect(chat).toHaveBeenCalledTimes(1);
    expect(answer.terminationReason).toBe('text_reply');
  });

  it('treats a long plan with nothing written as a failed turn only in a delegated session run', async () => {
    const { needsToolNudge } = await import('../loop');
    const plan = '### Direction\n' + 'House, 124 BPM, bright. '.repeat(40);
    expect(needsToolNudge(plan, { delegated: true, wroteCode: false })).toBe(true);
    expect(needsToolNudge(plan, { delegated: false, wroteCode: false })).toBe(false);
    expect(needsToolNudge('Cannot add a vocal: no vocal samples exist.', { delegated: true, wroteCode: false })).toBe(false);
  });
});

it('shows the model what the existing layers play, bar by bar, next to the code', async () => {
  const baseline = 'setcpm(30)\nstack(\n  /* @layer KICK */ s("bd*4")\n)';
  let userTurn = '';
  const chatWithTools: LLMCaller['chatWithTools'] = async messages => {
    userTurn = String(messages.at(-1)?.content ?? '');
    return { content: null, toolCalls: [{ id: 'commit', name: 'commit', arguments: '{}' }] };
  };
  const sounding = vi.fn(async () => ({ KICK: [0, 0.25, 0.5, 0.75].map(begin => ({ begin, end: begin + 0.1, sound: 'bd' })) }));
  await runAgentLoop({ llm: { chatWithTools }, initialCode: baseline, instruction: 'Add a lead', locale: 'en', systemPrompt: '', sounding });
  expect(sounding).toHaveBeenCalledWith(baseline, 1);
  expect(userTurn).toContain('KICK (unpitched, 1 step per beat)\n  1| x x x x');
  expect(userTurn.indexOf('KICK (unpitched')).toBeLessThan(userTurn.indexOf('User instruction: Add a lead'));
});

it('reads the score images one response asks for at the same time, and offers the tool only with a reader', async () => {
  const started: string[] = [];
  const finish: Record<string, (text: string) => void> = {};
  const readScoreImage = vi.fn((input: { url: string }) => new Promise<string>(resolve => {
    started.push(input.url);
    finish[input.url] = resolve;
  }));
  const read = (id: string, url: string) => ({ id, name: 'readScoreImage', arguments: JSON.stringify({ url, page: 'https://a.example.com/p.html' }) });
  const chatWithTools = vi.fn<LLMCaller['chatWithTools']>()
    .mockImplementationOnce(async (_messages, tools) => {
      expect(tools.map(tool => tool.function.name)).toContain('readScoreImage');
      return { content: null, toolCalls: [read('a', 'https://a.example.com/1.jpg'), read('b', 'https://a.example.com/2.jpg')] };
    })
    .mockImplementationOnce(async messages => {
      expect(messages.filter(message => message.role === 'tool').map(message => JSON.parse(String(message.content)).transcription))
        .toEqual(['page 1', 'page 2']);
      return { content: 'Read both pages.', toolCalls: [] };
    });
  const run = runAgentLoop({
    llm: { chatWithTools }, initialCode: '', instruction: 'Play the tune', locale: 'en', systemPrompt: '', readScoreImage,
  });
  await vi.waitFor(() => expect(started).toEqual(['https://a.example.com/1.jpg', 'https://a.example.com/2.jpg']));
  finish['https://a.example.com/2.jpg']('page 2');
  finish['https://a.example.com/1.jpg']('page 1');
  await run;
  expect(readScoreImage).toHaveBeenCalledTimes(2);

  const without = vi.fn<LLMCaller['chatWithTools']>(async (_messages, tools) => {
    expect(tools.map(tool => tool.function.name)).not.toContain('readScoreImage');
    return { content: 'Nothing to read.', toolCalls: [] };
  });
  await runAgentLoop({ llm: { chatWithTools: without }, initialCode: '', instruction: 'Play', locale: 'en', systemPrompt: '' });
});
