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
  it('exposes no replyLanguage field on delegation or material-read tool schemas', async () => {
    const { llm, calls } = scriptedLLM([{ content: 'Hi!', toolCalls: [] }]);
    await routeConversation(llm, [], 'hi', {
      uiLanguage: 'en',
      hasCode: true,
      hasHumming: true,
      images: [{ number: 1, from: 'this message' }],
      hummingTakes: [{ number: 1, from: 'this message', durationSeconds: 4, read: false }],
    }, {
      readImage: async () => 'obs',
      readHumming: async () => 'take',
    });
    for (const tool of calls[0][1]) {
      const params = tool.function.parameters as { properties?: Record<string, unknown>; required?: string[] };
      expect(Object.keys(params.properties ?? {})).not.toContain('replyLanguage');
      expect(params.required ?? []).not.toContain('replyLanguage');
    }
  });

  it('preserves picked-option recheck and ungrounded sound-candidate guard without replyLanguage', async () => {
    const { llm } = scriptedLLM([
      { content: 'Should I add bass?', toolCalls: [] },
      { content: null, toolCalls: [{ id: 'exec', name: 'executeSession', arguments: JSON.stringify({ instruction: 'Add bass', needsSynthesis: true }) }] },
    ]);
    const decision = await routeConversation(llm, [], 'Add bass', { hasCode: true, hasHumming: false, entryPoint: 'suggestion' });
    expect(decision).toEqual({ kind: 'execute', task: { instruction: 'Add bass', needsSynthesis: true } });

    const { llm: markerLlm } = scriptedLLM([{ content: 'Try {warm pad@sample:invented}', toolCalls: [] }]);
    const guarded = await routeConversation(markerLlm, [], 'show me pads', { hasCode: false, hasHumming: false });
    expect(guarded).toEqual({ kind: 'inspect', question: 'show me pads', includeSoundCandidates: true });
  });

  it('sends only the prompt for the requested locale', async () => {
    const { llm, calls } = scriptedLLM([{ content: '你好！', toolCalls: [] }, { content: 'Hi!', toolCalls: [] }]);
    await routeConversation(llm, [], '你好', { hasCode: false, hasHumming: false }, { locale: 'zh' });
    await routeConversation(llm, [], 'hi', { hasCode: false, hasHumming: false });
    expect(calls[0][0][0].content).toBe(ROUTER_PROMPT.zh);
    expect(calls[1][0][0].content).toBe(ROUTER_PROMPT.en);
    expect(calls[0][0][0].content).not.toMatch(/\breplyLanguage\b/i);
    expect(calls[1][0][0].content).not.toMatch(/\breplyLanguage\b/i);
  });

  it('appends the persona note in the reply prompt\'s language and passes uiLanguage without replyLanguage', async () => {
    const { llm, calls } = scriptedLLM([{ content: '好的', toolCalls: [] }]);
    await answerWithSessionResult(llm, [], '你好', {}, undefined, { name: 'oddeNova' }, undefined, 'zh', 'zh');
    const system = String(calls[0][0][0].content);
    expect(system.startsWith(ROUTER_RESULT_PROMPT.zh)).toBe(true);
    expect(system).toContain('所选人格（下面的 JSON）只决定面向用户的语气和用词');
    expect(system).not.toContain('Use the selected persona');
    const payload = JSON.parse(String(calls[0][0][1].content));
    expect(payload).toMatchObject({ message: '你好', uiLanguage: 'zh' });
    expect(payload).not.toHaveProperty('replyLanguage');
  });

  it('intercepts abnormal split replyLanguage headers in answerWithSessionResult streaming and final text while passing normal first chunks through immediately', async () => {
    const streamed: string[] = [];
    const llm: LLMCaller = {
      async chatWithTools(_messages, _tools, onText) {
        onText?.('reply');
        onText?.('Language:');
        onText?.(' en\n');
        expect(streamed).toEqual([]);
        onText?.('Try dawn or sunset.');
        expect(streamed).toEqual(['Try dawn or sunset.']);
        return { content: 'replyLanguage: en\nTry dawn or sunset.', toolCalls: [] };
      },
    };
    const final = await answerWithSessionResult(llm, [], 'hi', {}, undefined, undefined, delta => streamed.push(delta), 'en', 'en');
    expect(final).toBe('Try dawn or sunset.');
    expect(streamed).toEqual(['Try dawn or sunset.']);

    const doubleStreamed: string[] = [];
    const doubleLlm: LLMCaller = {
      async chatWithTools(_messages, _tools, onText) {
        onText?.('replyLanguage: zh\r\nreplyLanguage：en-US\r\n');
        expect(doubleStreamed).toEqual([]);
        onText?.('Hello!');
        return { content: 'replyLanguage: zh\r\nreplyLanguage：en-US\r\nHello!', toolCalls: [] };
      },
    };
    await expect(answerWithSessionResult(doubleLlm, [], 'hi', {}, undefined, undefined, delta => doubleStreamed.push(delta)))
      .resolves.toBe('Hello!');
    expect(doubleStreamed).toEqual(['Hello!']);

    for (const firstChunk of ['T', 'Hi', '烟']) {
      const immediateStreamed: string[] = [];
      const immediateLlm: LLMCaller = {
        async chatWithTools(_messages, _tools, onText) {
          onText?.(firstChunk);
          expect(immediateStreamed).toEqual([firstChunk]);
          return { content: firstChunk, toolCalls: [] };
        },
      };
      await expect(answerWithSessionResult(immediateLlm, [], 'hi', {}, undefined, undefined, delta => immediateStreamed.push(delta)))
        .resolves.toBe(firstChunk);
    }

    const normalStreamed: string[] = [];
    const normalLlm: LLMCaller = {
      async chatWithTools(_messages, _tools, onText) {
        onText?.('你好');
        expect(normalStreamed).toEqual(['你好']);
        onText?.('\nreplyLanguage: en\n正文提及不误伤');
        return { content: '你好\nreplyLanguage: en\n正文提及不误伤', toolCalls: [] };
      },
    };
    await expect(answerWithSessionResult(normalLlm, [], '你好', {}, undefined, undefined, delta => normalStreamed.push(delta)))
      .resolves.toBe('你好\nreplyLanguage: en\n正文提及不误伤');

    for (const leadingChunks of [
      ['\n', 'replyLanguage: en\n', 'Hi'],
      [' '.repeat(97), 'replyLanguage: en\n', 'Hi'],
      [' '.repeat(8193), 'replyLanguage: en\n', 'Hi'],
      ['replyLanguage: en' + ' '.repeat(80), '\nHi'],
    ]) {
      const wsStreamed: string[] = [];
      const wsLlm: LLMCaller = {
        async chatWithTools(_messages, _tools, onText) {
          for (const chunk of leadingChunks) onText?.(chunk);
          return { content: leadingChunks.join(''), toolCalls: [] };
        },
      };
      const wsFinal = await answerWithSessionResult(wsLlm, [], 'hi', {}, undefined, undefined, delta => wsStreamed.push(delta));
      expect(wsStreamed).toEqual(['Hi']);
      expect(wsFinal).toBe('Hi');
    }
  });

  it('rejects header-only EOF responses in answerWithSessionResult and strips abnormal headers from direct Router drafts', async () => {
    const headerOnlyStreamed: string[] = [];
    const headerOnlyLlm: LLMCaller = {
      async chatWithTools(_messages, _tools, onText) {
        onText?.('reply');
        onText?.('Language: en');
        return { content: 'replyLanguage: en', toolCalls: [] };
      },
    };
    await expect(answerWithSessionResult(headerOnlyLlm, [], 'hi', {}, undefined, undefined, delta => headerOnlyStreamed.push(delta)))
      .rejects.toThrow('Expected a final answer');
    expect(headerOnlyStreamed).toEqual([]);

    const { llm } = scriptedLLM([
      { content: 'replyLanguage: en', toolCalls: [] },
      { content: 'replyLanguage: en\nTry dawn or sunset.', toolCalls: [] },
    ]);
    vi.useFakeTimers();
    try {
      const pending = routeConversation(llm, [], 'hi', { hasCode: false, hasHumming: false });
      await vi.advanceTimersByTimeAsync(2000);
      expect(await pending).toEqual({ kind: 'reply', text: 'Try dawn or sunset.' });
    } finally {
      vi.useRealTimers();
    }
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

  it('offers readHumming without injecting replyLanguage into its schema', async () => {
    const readHumming = vi.fn(async () => 'take');
    const { llm, calls } = scriptedLLM([
      { content: null, toolCalls: [{ id: 'read', name: 'readHumming', arguments: '{"takes":[2]}' }] },
      { content: 'Bonjour', toolCalls: [] },
    ]);
    const result = await routeConversation(llm, [], 'Use my humming', { uiLanguage: 'en', hasCode: false, hasHumming: true, hummingTakes },
      { locale: 'en', readHumming });
    const schema = calls[0][1].find(tool => tool.function.name === 'readHumming')!.function.parameters;
    expect(Object.keys(schema.properties as object)).toEqual(['takes']);
    expect(schema.required ?? []).toEqual([]);
    expect(readHumming).toHaveBeenCalledWith([2]);
    expect(result).toMatchObject({ kind: 'reply', text: 'Bonjour' });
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
