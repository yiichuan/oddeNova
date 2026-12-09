import { describe, expect, it, vi } from 'vitest';
import type OpenAI from 'openai';
import { createDeepSeekWebSearcher, sourcesFrom, supportsWebSearch } from '../web-search';

describe('sourcesFrom', () => {
  it('keeps cited pages in order without duplicates', () => {
    expect(sourcesFrom({ annotations: [
      { type: 'url_citation', url_citation: { url: 'https://a.example/1', title: 'A' } },
      { type: 'url_citation', url_citation: { url: 'https://a.example/1', title: 'A again' } },
      { type: 'url_citation', url_citation: { url: 'https://b.example/2', title: '' } },
    ] })).toEqual([
      { url: 'https://a.example/1', title: 'A' },
      { url: 'https://b.example/2', title: 'https://b.example/2' },
    ]);
  });

  it('falls back to the pages the search returned when nothing is cited', () => {
    expect(sourcesFrom({ server_tool_calls: [{ calls: [
      { sources: [{ url: 'https://c.example', title: 'C' }, { url: 'javascript:alert(1)', title: 'bad' }] },
    ] }] })).toEqual([{ url: 'https://c.example', title: 'C' }]);
  });
});

describe('supportsWebSearch', () => {
  it('is offered for DeepSeek and the official DeepSeek proxy only', () => {
    expect(supportsWebSearch({ provider: 'deepseek' })).toBe(true);
    expect(supportsWebSearch({ provider: 'official' })).toBe(true);
    expect(supportsWebSearch({ provider: 'anthropic' })).toBe(false);
    expect(supportsWebSearch({ provider: 'openai' })).toBe(false);
  });
});

describe('createDeepSeekWebSearcher', () => {
  it('asks deepseek-flash with only the server search tool and returns the answer with sources', async () => {
    const create = vi.fn().mockResolvedValue({ choices: [{ message: {
      role: 'assistant',
      content: ' 这首歌发行于 2003 年。 ',
      annotations: [{ type: 'url_citation', url_citation: { url: 'https://d.example', title: 'D', start_index: 0, end_index: 3 } }],
    } }] });
    const search = createDeepSeekWebSearcher({ chat: { completions: { create } } } as unknown as OpenAI);

    await expect(search('这首歌哪年发行？')).resolves.toEqual({
      query: '这首歌哪年发行？',
      answer: '这首歌发行于 2003 年。',
      sources: [{ url: 'https://d.example', title: 'D' }],
    });
    expect(create.mock.calls[0][0]).toMatchObject({
      model: 'deepseek-flash',
      tools: [{ type: 'deepseek_web_search' }],
      thinking: { type: 'disabled' },
      stream: false,
    });
  });

  it('fails when the search returns no answer', async () => {
    const create = vi.fn().mockResolvedValue({ choices: [{ message: { role: 'assistant', content: '' } }] });
    const search = createDeepSeekWebSearcher({ chat: { completions: { create } } } as unknown as OpenAI);
    await expect(search('q')).rejects.toThrow('no answer');
  });
});
