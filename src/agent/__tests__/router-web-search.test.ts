import { describe, expect, it, vi } from 'vitest';
import { routeConversation } from '../router';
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
  const eightReads = Array.from({ length: 8 }, (_, i) => search(`r${i}`));

  it('stops offering reads after eight, and answers a read past them with no reading', async () => {
    const { llm, calls } = scriptedLLM([...eightReads, search('over'), { content: '按你记的旋律先搭一版。', toolCalls: [] }]);
    const searchWeb = vi.fn().mockResolvedValue('{"answer":"","sources":[]}');

    const decision = await routeConversation(llm, [], '做 bad guy 的开头', { hasCode: false, hasHumming: false }, { searchWeb });

    expect(searchWeb).toHaveBeenCalledTimes(8);
    expect(toolNames(calls[7][1])).toContain('webSearch');
    expect(toolNames(calls[8][1])).not.toContain('webSearch');
    expect(calls[9][0].at(-1)).toMatchObject({ role: 'tool', tool_call_id: 'over', content: expect.stringMatching(/No reads are left/) });
    expect(decision).toMatchObject({ kind: 'reply', text: '按你记的旋律先搭一版。' });
    expect((decision as { readings?: unknown[] }).readings).toHaveLength(8);
  });

  it('fails the turn when the model keeps reading after being told none are left', async () => {
    const { llm } = scriptedLLM([...eightReads, search('over'), search('again'), search('retry')]);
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
