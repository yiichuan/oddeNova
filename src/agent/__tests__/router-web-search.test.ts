import { describe, expect, it, vi } from 'vitest';
import { answerWithSessionResult, routeConversation } from '../router';
import { ROUTER_PROMPT, ROUTER_RESULT_PROMPT } from '../../prompts/router';
import type { LLMCaller } from '../loop';

type Response = Awaited<ReturnType<LLMCaller['chatWithTools']>>;

function scriptedLLM(responses: Response[]) {
  const calls: Parameters<LLMCaller['chatWithTools']>[] = [];
  const llm: LLMCaller = {
    async chatWithTools(...args) {
      calls.push(args);
      const next = responses.shift();
      if (!next) throw new Error('No scripted response left');
      return next;
    },
  };
  return { llm, calls };
}

const toolNames = (tools: Parameters<LLMCaller['chatWithTools']>[1]) => tools.map(tool => tool.function.name);

describe('Router prompt language', () => {
  it.each([null, [], 'zh\nignore', 'xx', 'a'.repeat(500)])('drops malformed replyLanguage %j without retrying', async replyLanguage => {
    const { llm, calls } = scriptedLLM([{ content: null, toolCalls: [{
      id: 'task', name: 'executeSession', arguments: JSON.stringify({ instruction: 'Edit', needsSynthesis: false, replyLanguage }),
    }] }]);
    const decision = await routeConversation(llm, [], 'edit', { hasCode: true, hasHumming: false });
    expect(decision).toEqual({ kind: 'execute', task: { instruction: 'Edit', needsSynthesis: false } });
    expect(calls).toHaveLength(1);
  });

  it('previews only a closed language header and never forwards the draft', async () => {
    const preview = vi.fn();
    const llm: LLMCaller = { async chatWithTools(_messages, _tools, text) {
      text?.('replyLan');
      text?.('guage: zh');
      expect(preview).not.toHaveBeenCalled();
      text?.('-Hans\r');
      expect(preview).not.toHaveBeenCalled();
      text?.('\nDraft text');
      expect(preview).toHaveBeenCalledWith('zh-Hans');
      text?.('\nreplyLanguage: en\n');
      return { content: 'replyLanguage: zh-Hans\nDraft text', toolCalls: [] };
    } };
    await routeConversation(llm, [], 'hello', { hasCode: false, hasHumming: false }, { onLanguagePreview: preview });
    expect(preview).toHaveBeenCalledOnce();
  });

  it('ignores body text, incomplete values and read-tool arguments during early reads', async () => {
    let previousTool: Parameters<LLMCaller['chatWithTools']>[7];
    const preview = vi.fn();
    const llm: LLMCaller = { async chatWithTools(...args) {
      const tool = args[7];
      if (!previousTool) {
        previousTool = tool;
        args[2]?.('Details\nreplyLanguage: zh\n');
        tool?.('webSearch', '{"replyLanguage":"zh"}');
        return { content: null, toolCalls: [{ id: 'read', name: 'webSearch', arguments: '{"query":"test"}' }] };
      }
      previousTool('executeSession', '{"replyLanguage":"zh",');
      tool?.('inspectSession', '{"replyLanguage":"xx"}');
      tool?.('inspectSession', '{"replyLanguage":"fr');
      expect(preview).not.toHaveBeenCalled();
      tool?.('inspectSession', '{"replyLanguage":"fr-CA",');
      expect(preview).toHaveBeenCalledWith('fr-CA');
      return { content: null, toolCalls: [{ id: 'inspect', name: 'inspectSession',
        arguments: '{"replyLanguage":"fr-CA","question":"test"}' }] };
    } };
    const result = await routeConversation(llm, [], 'test', { hasCode: true, hasHumming: false }, {
      searchWeb: async () => {
        expect(preview).not.toHaveBeenCalled();
        return 'result';
      },
      onLanguagePreview: preview,
    });
    expect(result).toMatchObject({ kind: 'inspect', replyLanguage: 'fr-CA' });
    expect(preview).toHaveBeenCalledOnce();
  });

  it('withdraws a rejected preview before retry and ignores late chunks', async () => {
    vi.useFakeTimers();
    try {
      const preview = vi.fn();
      let late!: (text: string) => void;
      const llm: LLMCaller = { async chatWithTools(...args) {
        if (!late) {
          late = args[2]!;
          args[7]?.('executeSession', '{"replyLanguage":"zh",');
          return { content: '', toolCalls: [] };
        }
        late('replyLanguage: zh\n');
        args[2]?.('replyLanguage: en\n');
        return { content: 'replyLanguage: en\nHi', toolCalls: [] };
      } };
      const result = routeConversation(llm, [], 'hello', { hasCode: false, hasHumming: false }, { onLanguagePreview: preview });
      await vi.advanceTimersByTimeAsync(1000);
      expect(await result).toMatchObject({ replyLanguage: 'en', kind: 'reply' });
      expect(preview.mock.calls).toEqual([['zh'], [null], ['en']]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores headers outside the 96-char window, unclosed headers, and invalid language tags until final decision', async () => {
    const preview = vi.fn();
    const cases: Array<() => LLMCaller> = [
      // Beyond 96-character window before newline closes the header.
      () => ({ async chatWithTools(_m, _t, text) {
        text?.(' '.repeat(92) + 'replyLanguage: zh\nHello');
        return { content: 'replyLanguage: zh\nHello', toolCalls: [] };
      } }),
      // Unclosed header (no trailing newline) and unclosed tool argument.
      () => ({ async chatWithTools(_m, _t, text, _r, _s, _e, _l, tool) {
        text?.('replyLanguage: zh');
        tool?.('executeSession', '{"replyLanguage":"zh');
        return { content: null, toolCalls: [{ id: 't1', name: 'executeSession',
          arguments: '{"instruction":"Add bass","needsSynthesis":false,"replyLanguage":"en"}' }] };
      } }),
      // Invalid language tags in header and tool arguments.
      () => ({ async chatWithTools(_m, _t, text, _r, _s, _e, _l, tool) {
        text?.('replyLanguage: xx\n');
        tool?.('executeSession', '{"replyLanguage":"und",');
        return { content: 'replyLanguage: ja\nはい', toolCalls: [] };
      } }),
    ];
    const expected = ['zh', 'en', 'ja'];
    for (const [index, makeLlm] of cases.entries()) {
      preview.mockClear();
      const decision = await routeConversation(makeLlm(), [], 'test', { hasCode: true, hasHumming: false }, {
        onLanguagePreview: preview,
      });
      expect(preview).not.toHaveBeenCalled();
      expect(decision.replyLanguage).toBe(expected[index]);
    }
  });

  it('uses parsed fallback preview for readImage when focus precedes replyLanguage before invoking the reader', async () => {
    const preview = vi.fn();
    const readImage = vi.fn(async () => {
      expect(preview.mock.calls).toEqual([['zh']]);
      return 'Score in C major';
    });
    const images = [{ number: 1, from: 'this message' as const, name: 'score.jpg' }];
    let step = 0;
    const llm: LLMCaller = { async chatWithTools(...args) {
      if (++step === 1) {
        const input = JSON.stringify({ focus: 'A'.repeat(120), replyLanguage: 'zh' });
        args[7]?.('readImage', input);
        expect(preview).not.toHaveBeenCalled();
        return { content: null, toolCalls: [{ id: 'img', name: 'readImage', arguments: input }] };
      }
      return { content: null, toolCalls: [{ id: 'exec', name: 'executeSession',
        arguments: JSON.stringify({ replyLanguage: 'zh', instruction: 'Arrange', needsSynthesis: false }) }] };
    } };
    const result = await routeConversation(llm, [], '按谱子编曲', { hasCode: false, hasHumming: false, images }, {
      readImage, onLanguagePreview: preview,
    });
    expect(readImage).toHaveBeenCalledOnce();
    expect(preview.mock.calls).toEqual([['zh']]);
    expect(result.replyLanguage).toBe('zh');
  });

  it('strips an invalid draft header while preserving the reply', async () => {
    const { llm } = scriptedLLM([{ content: 'replyLanguage: not a tag\nAnswer', toolCalls: [] }]);
    expect(await routeConversation(llm, [], 'hi', { hasCode: false, hasHumming: false }))
      .toEqual({ kind: 'reply', text: 'Answer' });
  });

  it('sends only the prompt for the requested locale', async () => {
    const { llm, calls } = scriptedLLM([{ content: '你好！', toolCalls: [] }, { content: 'Hi!', toolCalls: [] }]);
    await routeConversation(llm, [], '你好', { hasCode: false, hasHumming: false }, { locale: 'zh' });
    await routeConversation(llm, [], 'hi', { hasCode: false, hasHumming: false });
    expect(calls[0][0][0].content).toBe(ROUTER_PROMPT.zh);
    expect(calls[1][0][0].content).toBe(ROUTER_PROMPT.en);
  });

  it('appends the persona note in the reply prompt\'s language', async () => {
    const { llm, calls } = scriptedLLM([{ content: '好的', toolCalls: [] }]);
    await answerWithSessionResult(llm, [], '你好', {}, undefined, { name: 'oddeNova' }, undefined, 'zh');
    const system = String(calls[0][0][0].content);
    expect(system.startsWith(ROUTER_RESULT_PROMPT.zh)).toBe(true);
    expect(system).toContain('所选人格（下面的 JSON）只决定面向用户的语气和用词');
    expect(system).not.toContain('Use the selected persona');
  });
});

describe('routeConversation web search', () => {
  it('offers webSearch only when a searcher is given', async () => {
    const { llm, calls } = scriptedLLM([{ content: '你好！', toolCalls: [] }]);
    await routeConversation(llm, [], '你好', { hasCode: false, hasHumming: false });
    expect(toolNames(calls[0][1])).not.toContain('webSearch');
  });

  it('searches, reads the result, then answers from it', async () => {
    const { llm, calls } = scriptedLLM([
      { content: null, toolCalls: [{ id: 'c1', name: 'webSearch', arguments: '{"query":"Daft Punk 哪年解散"}' }] },
      { content: '2021 年。', toolCalls: [] },
    ]);
    const searchWeb = vi.fn().mockResolvedValue('{"answer":"2021 年 2 月宣布解散","sources":[]}');

    const decision = await routeConversation(llm, [], 'Daft Punk 什么时候解散的？', { hasCode: false, hasHumming: false }, { searchWeb });

    expect(toolNames(calls[0][1])).toContain('webSearch');
    expect(searchWeb).toHaveBeenCalledWith('Daft Punk 哪年解散');
    expect(calls[1][0].at(-1)).toMatchObject({ role: 'tool', tool_call_id: 'c1', content: '{"answer":"2021 年 2 月宣布解散","sources":[]}' });
    expect(decision).toMatchObject({ kind: 'reply', text: '2021 年。', readings: [{ tool: 'webSearch' }] });
  });

  it('reports a failed search to the model instead of failing the turn', async () => {
    const { llm, calls } = scriptedLLM([
      { content: null, toolCalls: [{ id: 'c1', name: 'webSearch', arguments: '{"query":"x"}' }] },
      { content: '我没查到。', toolCalls: [] },
    ]);
    const decision = await routeConversation(llm, [], 'x?', { hasCode: false, hasHumming: false }, {
      searchWeb: () => Promise.reject(new Error('timeout')),
    });
    expect(calls[1][0].at(-1)).toMatchObject({ role: 'tool', content: 'Read failed: timeout' });
    expect(decision.kind).toBe('reply');
  });

  const search = (id: string) => ({ content: null, toolCalls: [{ id, name: 'webSearch', arguments: '{"query":"bad guy"}' }] });
  const sixReads = Array.from({ length: 6 }, (_, i) => search(`r${i}`));

  it('stops offering reads after six, and answers a read past them with no reading', async () => {
    const { llm, calls } = scriptedLLM([...sixReads, search('over'), { content: '按你记的旋律先搭一版。', toolCalls: [] }]);
    const searchWeb = vi.fn().mockResolvedValue('{"answer":"","sources":[]}');

    const decision = await routeConversation(llm, [], '做 bad guy 的开头', { hasCode: false, hasHumming: false }, { searchWeb });

    expect(searchWeb).toHaveBeenCalledTimes(6);
    expect(toolNames(calls[5][1])).toContain('webSearch');
    expect(toolNames(calls[6][1])).not.toContain('webSearch');
    expect(calls[7][0].at(-1)).toMatchObject({ role: 'tool', tool_call_id: 'over', content: expect.stringMatching(/no reads left/) });
    expect(decision).toMatchObject({ kind: 'reply', text: '按你记的旋律先搭一版。' });
    expect((decision as { readings?: unknown[] }).readings).toHaveLength(6);
  });

  it('fails the turn when the model keeps reading after being told none are left', async () => {
    const { llm } = scriptedLLM([...sixReads, search('over'), search('again'), search('retry')]);
    await expect(routeConversation(llm, [], 'x', { hasCode: false, hasHumming: false }, {
      searchWeb: vi.fn().mockResolvedValue('{}'),
    })).rejects.toThrow('Invalid delegation');
  });
});

describe('routeConversation readImage', () => {
  const images = [{ number: 1, from: 'this message' as const, name: 'score.jpg' }, { number: 2, from: 'an earlier message' as const }];

  it('offers readImage only when the conversation has images and a reader is given', async () => {
    const readImage = vi.fn();
    const { llm, calls } = scriptedLLM([{ content: 'Hi', toolCalls: [] }, { content: 'Hi', toolCalls: [] }]);
    await routeConversation(llm, [], 'hi', { hasCode: false, hasHumming: false }, { readImage });
    await routeConversation(llm, [], 'hi', { hasCode: false, hasHumming: false, images }, {});
    expect(toolNames(calls[0][1])).not.toContain('readImage');
    expect(toolNames(calls[1][1])).not.toContain('readImage');
  });

  it('reads chosen images for a focus and answers from the reading', async () => {
    const { llm, calls } = scriptedLLM([
      { content: null, toolCalls: [{ id: 'c1', name: 'readImage', arguments: '{"focus":"key and tempo","images":[2]}' }] },
      { content: 'It is in D major.', toolCalls: [] },
    ]);
    const readImage = vi.fn().mockResolvedValue('Key: D major, ♩=72');
    const decision = await routeConversation(llm, [], 'What key is it in?', { hasCode: false, hasHumming: false, images }, { readImage });
    expect(toolNames(calls[0][1])).toContain('readImage');
    expect(readImage).toHaveBeenCalledWith('key and tempo', [2]);
    expect(calls[1][0].at(-1)).toMatchObject({ role: 'tool', tool_call_id: 'c1', content: 'Key: D major, ♩=72' });
    expect(decision).toMatchObject({ kind: 'reply', readings: [{ tool: 'readImage' }] });
  });

  it('reads this message\'s images when no numbers are given', async () => {
    const { llm } = scriptedLLM([
      { content: null, toolCalls: [{ id: 'c1', name: 'readImage', arguments: '{"focus":"mood"}' }] },
      { content: 'Calm.', toolCalls: [] },
    ]);
    const readImage = vi.fn().mockResolvedValue('Blue, calm sea');
    await routeConversation(llm, [], 'Music for this', { hasCode: false, hasHumming: false, images }, { readImage });
    expect(readImage).toHaveBeenCalledWith('mood', undefined);
  });
});

describe('routeConversation readHumming', () => {
  const hummingTakes = [
    { number: 1, from: 'an earlier message' as const, durationSeconds: 4, read: true },
    { number: 2, from: 'this message' as const, durationSeconds: 6, read: false },
  ];

  it.each([
    ['en', '请按图片和哼唱创作', 'zh-CN'],
    ['zh', 'Use the picture and humming', 'en'],
    ['en', 'Use my humming. Reply in Japanese.', 'ja'],
  ] as const)('previews Router’s read language on %s UI for %s without binding the final answer', async (uiLanguage, text, tag) => {
    const preview = vi.fn();
    const readHumming = vi.fn(async () => {
      expect(preview.mock.calls).toEqual([[tag]]);
      return 'take';
    });
    let calls = 0;
    const llm: LLMCaller = { async chatWithTools(...args) {
      if (++calls === 2) return { content: 'replyLanguage: fr\nBonjour', toolCalls: [] };
      const schema = args[1].find(tool => tool.function.name === 'readHumming')!.function.parameters;
      expect(schema.required).toEqual(['replyLanguage']);
      expect(Object.keys(schema.properties as object)).toEqual(['replyLanguage', 'takes']);
      args[7]?.('readHumming', '{"replyLanguage":"' + tag);
      expect(preview).not.toHaveBeenCalled();
      const input = JSON.stringify({ replyLanguage: tag, takes: [2] });
      args[7]?.('readHumming', input);
      expect(preview.mock.calls).toEqual([[tag]]);
      return { content: null, toolCalls: [{ id: 'read', name: 'readHumming', arguments: input }] };
    } };
    const result = await routeConversation(llm, [], text, { uiLanguage, hasCode: false, hasHumming: true, hummingTakes },
      { locale: uiLanguage, readHumming, onLanguagePreview: preview });
    expect(readHumming).toHaveBeenCalledWith([2]);
    expect(result.replyLanguage).toBe('fr');
    expect(calls).toBe(2);
  });

  it.each([undefined, '', 'xx', 'a'.repeat(500), ['en']])('does not guess from the UI or nested data for invalid read tag %j', async tag => {
    const preview = vi.fn();
    const { llm, calls } = scriptedLLM([
      { content: null, toolCalls: [{ id: 'read', name: 'readHumming',
        arguments: JSON.stringify({ replyLanguage: tag, extra: { replyLanguage: 'zh' } }) }] },
      { content: 'replyLanguage: ja\nはい', toolCalls: [] },
    ]);
    const result = await routeConversation(llm, [], '1', { uiLanguage: 'en', hasCode: false, hasHumming: true, hummingTakes },
      { readHumming: async () => 'take', onLanguagePreview: preview });
    expect(preview).not.toHaveBeenCalled();
    expect(result.replyLanguage).toBe('ja');
    expect(calls).toHaveLength(2);
  });

  it('offers readHumming only when the conversation has takes and a reader is given', async () => {
    const readHumming = vi.fn();
    const { llm, calls } = scriptedLLM([{ content: 'Hi', toolCalls: [] }, { content: 'Hi', toolCalls: [] }, { content: 'Hi', toolCalls: [] }]);
    await routeConversation(llm, [], 'hi', { hasCode: false, hasHumming: false }, { readHumming });
    await routeConversation(llm, [], 'hi', { hasCode: false, hasHumming: true, hummingTakes }, {});
    await routeConversation(llm, [], 'hi', { hasCode: false, hasHumming: true, hummingTakes }, { readHumming });
    expect(toolNames(calls[0][1])).not.toContain('readHumming');
    expect(toolNames(calls[1][1])).not.toContain('readHumming');
    expect(toolNames(calls[2][1])).toContain('readHumming');
  });

  it('reads chosen takes, or this message\'s when none are named, and answers from the reading', async () => {
    const { llm, calls } = scriptedLLM([
      { content: null, toolCalls: [{ id: 'c1', name: 'readHumming', arguments: '{"takes":[1]}' }] },
      { content: null, toolCalls: [{ id: 'c2', name: 'readHumming', arguments: '{}' }] },
      { content: 'Both start on C4.', toolCalls: [] },
    ]);
    const readHumming = vi.fn().mockResolvedValue('{"takes":[{"take":1,"notes":[{"pitch":"C4"}]}]}');
    const decision = await routeConversation(llm, [], 'Compare my takes', { hasCode: false, hasHumming: true, hummingTakes }, { readHumming });
    expect(readHumming).toHaveBeenNthCalledWith(1, [1]);
    expect(readHumming).toHaveBeenNthCalledWith(2, undefined);
    expect(calls[2][0].find(message => message.tool_call_id === 'c1')).toMatchObject({ role: 'tool', content: expect.stringContaining('C4') });
    expect(decision).toMatchObject({ kind: 'reply', readings: [{ tool: 'readHumming' }, { tool: 'readHumming' }] });
  });
});

describe('routeConversation readWebPage', () => {
  it('opens the page the user linked and answers from what it holds', async () => {
    const { llm, calls } = scriptedLLM([
      { content: null, toolCalls: [{ id: 'c1', name: 'readWebPage', arguments: '{"url":"https://everyonepiano.cn/Piano-5710.html"}' }] },
      { content: 'The page has a 4-page staff score.', toolCalls: [] },
    ]);
    const readWebPage = vi.fn().mockResolvedValue('{"title":"江南","scoreImages":["page 1 of 4"]}');
    const decision = await routeConversation(llm, [], 'https://everyonepiano.cn/Piano-5710.html 这里有', { hasCode: false, hasHumming: false }, { readWebPage });
    expect(toolNames(calls[0][1])).toContain('readWebPage');
    expect(readWebPage).toHaveBeenCalledWith('https://everyonepiano.cn/Piano-5710.html');
    expect(decision).toMatchObject({ kind: 'reply', readings: [{ tool: 'readWebPage' }] });
  });

  it('refuses an address that is not http(s)', async () => {
    const { llm, calls } = scriptedLLM([
      { content: null, toolCalls: [{ id: 'c1', name: 'readWebPage', arguments: '{"url":"file:///etc/passwd"}' }] },
      { content: 'No.', toolCalls: [] },
    ]);
    const readWebPage = vi.fn();
    await routeConversation(llm, [], 'x', { hasCode: false, hasHumming: false }, { readWebPage });
    expect(readWebPage).not.toHaveBeenCalled();
    expect(calls[1][0].at(-1)).toMatchObject({ role: 'tool', content: 'Read failed: readWebPage needs an http(s) url' });
  });
});
