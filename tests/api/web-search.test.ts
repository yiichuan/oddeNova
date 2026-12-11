import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { searchWeb } from '../../server/web-search';

const query = 'When did the Eiffel Tower open?';
const gptResponse = (withSource = true) => Response.json({
  status: 'completed',
  output: [
    { type: 'web_search_call', status: 'completed' },
    { type: 'message', content: [{ type: 'output_text', text: withSource ? 'The tower opened in 1889.' : 'No results.',
      annotations: withSource ? [{ type: 'url_citation', url: 'https://example.org/tower', title: 'Tower history' }] : [] }] },
  ],
  usage: { input_tokens: 400, output_tokens: 20, input_tokens_details: { cached_tokens: 200 } },
});
const deepSeekResponse = () => Response.json({ choices: [{ message: {
  content: 'Opened in 1889.',
  annotations: [
    { type: 'url_citation', url_citation: { url: 'https://archive.example.org/tower', title: 'Archive' } },
    { type: 'url_citation', url_citation: { url: 'https://notexample.org/tower', title: 'Excluded' } },
  ],
} }], usage: { prompt_tokens: 300, completion_tokens: 30, prompt_cache_hit_tokens: 250 } });

function run(signal = new AbortController().signal, allowedDomains: string[] = []) {
  return searchWeb({ query, allowedDomains, signal, takePrimaryRequest: async () => true });
}

beforeEach(() => {
  vi.stubEnv('OPENROUTER_API_KEY', 'test-openrouter');
  vi.stubEnv('OFFICIAL_API_KEY', 'test-deepseek');
  vi.stubEnv('OFFICIAL_SEARCH_MODEL', undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('GPT-first web search', () => {
  it('uses GPT native search with the domain filter and preserves citations and usage', async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValueOnce(gptResponse());
    vi.stubGlobal('fetch', send);
    await expect(run(undefined, ['example.org'])).resolves.toMatchObject({
      result: { query, sources: [{ url: 'https://example.org/tower', title: 'Tower history' }] },
      attempts: [{ backend: 'openrouter', outcome: 'completed',
        usage: { inputTokens: 400, outputTokens: 20, cachedInputTokens: 200 } }],
    });
    expect(send).toHaveBeenCalledOnce();
    expect(String(send.mock.calls[0][0])).toBe('https://openrouter.ai/api/v1/responses');
    expect(JSON.parse(String(send.mock.calls[0][1]?.body))).toMatchObject({
      model: 'openai/gpt-5.2', provider: { only: ['openai'], allow_fallbacks: false },
      tools: [{ type: 'openrouter:web_search', parameters: { engine: 'native', allowed_domains: ['example.org'] } }],
    });
  });

  it('returns a completed empty search without calling DeepSeek', async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValueOnce(gptResponse(false));
    vi.stubGlobal('fetch', send);
    await expect(run()).resolves.toMatchObject({ result: { query, answer: 'No results.', sources: [] } });
    expect(send).toHaveBeenCalledOnce();
  });

  it.each([
    ['connection', () => Promise.reject(new TypeError('fetch failed')), 'openrouter_connection_failed'],
    ['rate limited', () => Promise.resolve(Response.json({}, { status: 429 })), 'openrouter_rate_limited'],
    ['region unavailable', () => Promise.resolve(Response.json({ error: { message: 'This model is not available in your region.' } },
      { status: 403 })), 'native_search_unavailable'],
    ['missing native endpoint', () => Promise.resolve(Response.json({ error: { message: 'No endpoints found' } },
      { status: 404 })), 'native_search_unavailable'],
    ['failed search in a successful HTTP response', () => Promise.resolve(Response.json({
      output: [{ type: 'web_search_call', status: 'failed' }],
    })), 'openrouter_search_not_completed'],
  ] as const)('falls back once when GPT is %s', async (_case, first, reason) => {
    const send = vi.fn<typeof fetch>().mockImplementationOnce(first).mockResolvedValueOnce(deepSeekResponse());
    vi.stubGlobal('fetch', send);
    await expect(run(undefined, ['example.org'])).resolves.toMatchObject({
      result: { query, sources: [{ url: 'https://archive.example.org/tower', title: 'Archive' }] },
      attempts: [{ backend: 'openrouter', outcome: 'failed', reason },
        { backend: 'deepseek', outcome: 'completed', usage: { inputTokens: 300, outputTokens: 30, cachedInputTokens: 250 } }],
    });
    expect(send).toHaveBeenCalledTimes(2);
    expect(String(send.mock.calls[1][0])).toContain('api.deepseek.com');
    expect(JSON.parse(String(send.mock.calls[1][1]?.body))).toMatchObject({
      model: 'deepseek-flash', messages: expect.arrayContaining([{ role: 'user', content: `${query} (site:example.org)` }]),
      tools: [{ type: 'deepseek_web_search' }],
    });
  });

  it('uses a fresh signal for DeepSeek after the GPT deadline', async () => {
    const deadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(deadline.signal);
    const send = vi.fn<typeof fetch>().mockImplementationOnce(async (_url, init) => {
      deadline.abort(new DOMException('Timed out', 'TimeoutError'));
      throw init?.signal?.reason;
    }).mockResolvedValueOnce(deepSeekResponse());
    vi.stubGlobal('fetch', send);
    await expect(run()).resolves.toMatchObject({
      attempts: [{ outcome: 'failed', reason: 'openrouter_timeout' }, { outcome: 'completed' }],
    });
    expect(timeout.mock.calls.map(([ms]) => ms).slice(0, 2)).toEqual([40_000, 30_000]);
    expect(send.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(send.mock.calls[1][1]?.signal?.aborted).toBe(false);
  });

  it('does not call DeepSeek after user cancellation', async () => {
    const cancel = new AbortController();
    const send = vi.fn<typeof fetch>().mockImplementationOnce(async () => {
      cancel.abort();
      throw cancel.signal.reason;
    });
    vi.stubGlobal('fetch', send);
    await expect(run(cancel.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(send).toHaveBeenCalledOnce();
  });

  it.each([400, 401, 402, 403])('keeps primary HTTP %s visible without fallback', async status => {
    const send = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ error: { message: 'Rejected' } }, { status }));
    vi.stubGlobal('fetch', send);
    await expect(run()).rejects.toMatchObject({
      status, attempts: [{ backend: 'openrouter', status, outcome: 'failed' }],
    });
    expect(send).toHaveBeenCalledOnce();
  });

  it('reports both attempts when the fallback also fails', async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({}, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ error: { message: 'Insufficient Balance' } }, { status: 402 }));
    vi.stubGlobal('fetch', send);
    await expect(run()).rejects.toMatchObject({
      status: 402, code: 'deepseek_balance_insufficient',
      attempts: [{ backend: 'openrouter', status: 503 }, { backend: 'deepseek', status: 402 }],
    });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('preserves DeepSeek search when OpenRouter is unconfigured or over the app quota', async () => {
    const send = vi.fn<typeof fetch>().mockImplementation(async () => deepSeekResponse());
    vi.stubGlobal('fetch', send);
    const takePrimaryRequest = vi.fn().mockResolvedValue(false);
    const input = { query, allowedDomains: [], signal: new AbortController().signal, takePrimaryRequest };
    await expect(searchWeb(input)).resolves.toMatchObject({
      attempts: [{ outcome: 'skipped', reason: 'openrouter_search_quota_reached' }, { outcome: 'completed' }],
    });
    vi.stubEnv('OPENROUTER_API_KEY', undefined);
    await expect(searchWeb(input)).resolves.toMatchObject({
      attempts: [{ outcome: 'skipped', reason: 'openrouter_key_missing' }, { outcome: 'completed' }],
    });
    expect(send).toHaveBeenCalledTimes(2);
    expect(takePrimaryRequest).toHaveBeenCalledOnce();
    expect(send.mock.calls.every(([url]) => String(url).includes('api.deepseek.com'))).toBe(true);
  });
});
