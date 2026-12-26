import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import handler from '../../../api/official/v1/chat/completions';
import type { VercelRequest, VercelResponse } from '@vercel/node';

function makeReq(
  method: string,
  body?: unknown,
  query: VercelRequest['query'] = {},
  headers: VercelRequest['headers'] = {},
): VercelRequest {
  return { method, body, query, headers } as VercelRequest;
}

interface TestResponse {
  statusCodeValue?: number;
  jsonBody?: unknown;
  sentHeaders: Record<string, string>;
  chunks: unknown[];
  status: (code: number) => TestResponse;
  json: (body: unknown) => TestResponse;
  setHeader: (name: string, value: string) => TestResponse;
  write: (chunk: unknown) => boolean;
  end: (chunk?: unknown) => TestResponse;
}

function makeRes(): TestResponse {
  const res: TestResponse = {
    sentHeaders: {},
    chunks: [],
    status(code: number) {
      this.statusCodeValue = code;
      return this;
    },
    json(body: unknown) {
      this.jsonBody = body;
      return this;
    },
    setHeader(name: string, value: string) {
      this.sentHeaders[name.toLowerCase()] = value;
      return this;
    },
    write(chunk: unknown) {
      this.chunks.push(chunk);
      return true;
    },
    end(chunk?: unknown) {
      if (chunk) this.chunks.push(chunk);
      return this;
    },
  };
  return res;
}

describe('/api/official/v1/chat/completions', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  beforeEach(() => {
    vi.restoreAllMocks();
    delete process.env.OFFICIAL_API_KEY;
    delete process.env.VITE_API_KEY;
  });

  it('returns 405 for non-POST requests', async () => {
    const res = makeRes();

    await handler(makeReq('GET'), res as unknown as VercelResponse);

    expect(res.statusCodeValue).toBe(405);
    expect(res.jsonBody).toEqual({ error: 'Method not allowed' });
  });

  it('returns 500 when no official key fallback is configured', async () => {
    const res = makeRes();

    await handler(makeReq('POST', { stream: false }), res as unknown as VercelResponse);

    expect(res.statusCodeValue).toBe(500);
    expect(res.jsonBody).toEqual({ error: 'OFFICIAL_API_KEY is not configured' });
  });

  it('uses the server-only OFFICIAL_API_KEY', async () => {
    process.env.OFFICIAL_API_KEY = 'sk-official';
    process.env.VITE_API_KEY = 'sk-vite';
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: () => Promise.resolve('{"ok":true}'),
    }));

    await handler(makeReq('POST', { stream: false }), makeRes() as unknown as VercelResponse);

    expect(fetch).toHaveBeenCalledWith(
      'https://api.deepseek.com/v1/chat/completions',
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer sk-official' }),
      }),
    );
  });

  it('ignores the legacy VITE_API_KEY', async () => {
    vi.stubEnv('VITE_API_KEY', 'sk-vite');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const res = makeRes();

    await handler(makeReq('POST', { stream: false }), res as unknown as VercelResponse);

    expect(res.statusCodeValue).toBe(500);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  const imageRequest = {
    model: 'deepseek-flash',
    messages: [
      { role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://storage.test/signed' } }] },
      { role: 'user', content: 'Read this score' },
    ],
    thinking: { type: 'enabled' },
    tools: [{ type: 'function', function: { name: 'commit' } }],
    stream: true,
  };

  it('verifies image requests and calls AI Gateway without native WebSocket', async () => {
    vi.stubGlobal('WebSocket', undefined);
    vi.stubEnv('AI_GATEWAY_API_KEY', 'sk-vision');
    vi.stubEnv('AI_GATEWAY_VISION_MODEL', 'alibaba/vision-test');
    vi.stubEnv('SUPABASE_URL', 'https://auth.test');
    vi.stubEnv('SUPABASE_ANON_KEY', 'anon-test');
    const upstream = JSON.stringify({ choices: [{ message: { content: 'A sheet score' } }] });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ id: 'user-id' }))
      .mockResolvedValueOnce(new Response(upstream, { headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    const res = makeRes();

    await handler(makeReq('POST', imageRequest, {}, { authorization: 'Bearer user-token' }),
      res as unknown as VercelResponse);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenNthCalledWith(1, 'https://auth.test/auth/v1/user', expect.objectContaining({
      headers: expect.objectContaining({ apikey: 'anon-test', Authorization: 'Bearer user-token' }),
    }));
    const [url, request] = fetchMock.mock.calls[1];
    expect(url).toBe('https://ai-gateway.vercel.sh/v1/chat/completions');
    expect(request.headers.Authorization).toBe('Bearer sk-vision');
    expect(JSON.parse(request.body)).toEqual({
      model: 'alibaba/vision-test',
      messages: [
        { role: 'system', content: expect.stringContaining('Follow the requested focus') },
        ...imageRequest.messages,
      ],
      max_tokens: 16384,
      stream: false,
    });
    expect(res.jsonBody).toMatchObject({ choices: [{ message: { content: 'A sheet score' } }] });
  });

  it.each([
    { status: 503, fallbackStatus: 200, expectedStatus: 200 },
    { status: 429, fallbackStatus: 503, expectedStatus: 502 },
    { status: 403, fallbackStatus: null, expectedStatus: 502 },
    { status: 400, fallbackStatus: null, expectedStatus: 502 },
  ])('handles $status from AI Gateway with direct fallback $fallbackStatus', async ({ status, fallbackStatus, expectedStatus }) => {
    vi.stubEnv('AI_GATEWAY_API_KEY', 'sk-vision');
    vi.stubEnv('OFFICIAL_IMAGE_MODEL', 'gateway:alibaba/primary');
    vi.stubEnv('OFFICIAL_IMAGE_FALLBACK_MODEL', 'qwen:backup');
    vi.stubEnv('OFFICIAL_VISION_API_KEY', 'sk-direct-vision');
    vi.stubEnv('OFFICIAL_VISION_BASE_URL', 'https://vision.test/compatible-mode/v1');
    vi.stubEnv('QWEN_OMNI_API_KEY', 'sk-audio');
    vi.stubEnv('SUPABASE_URL', 'https://auth.test');
    vi.stubEnv('SUPABASE_ANON_KEY', 'anon-test');
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ id: 'user-id' }))
      .mockResolvedValueOnce(Response.json({ error: { code: status } }, { status }));
    if (fallbackStatus !== null) {
      fetchMock.mockResolvedValueOnce(Response.json(
        fallbackStatus === 200 ? { choices: [{ message: { content: 'A sheet score' } }] } : { error: { code: fallbackStatus } },
        { status: fallbackStatus },
      ));
    }
    vi.stubGlobal('fetch', fetchMock);
    const res = makeRes();

    await handler(makeReq('POST', imageRequest, {}, { authorization: 'Bearer user-token' }),
      res as unknown as VercelResponse);

    expect(res.statusCodeValue).toBe(expectedStatus);
    expect(fetchMock).toHaveBeenCalledTimes(fallbackStatus === null ? 2 : 3);
    const primaryBody = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(primaryBody.model).toBe('alibaba/primary');
    if (fallbackStatus !== null) {
      const [url, request] = fetchMock.mock.calls[2];
      expect(url).toBe('https://vision.test/compatible-mode/v1/chat/completions');
      expect(request.headers.Authorization).toBe('Bearer sk-direct-vision');
      expect(JSON.parse(request.body)).toEqual({ ...primaryBody, model: 'backup', enable_thinking: false });
    }
    if (expectedStatus === 200) expect(res.jsonBody).toMatchObject({ choices: [{ message: { content: 'A sheet score' } }] });
  });

  it('reports both routes unavailable without logging signed image URLs', async () => {
    vi.stubEnv('AI_GATEWAY_API_KEY', 'sk-vision');
    vi.stubEnv('SUPABASE_URL', 'https://auth.test');
    vi.stubEnv('SUPABASE_ANON_KEY', 'anon-test');
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json({ id: 'user-id' }))
      .mockRejectedValueOnce(new Error('https://storage.test/signed')));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const res = makeRes();

    await handler(makeReq('POST', imageRequest, {}, { authorization: 'Bearer user-token' }),
      res as unknown as VercelResponse);

    expect(res.statusCodeValue).toBe(502);
    expect(res.jsonBody).toMatchObject({ code: 'VISION_UPSTREAM_UNAVAILABLE' });
    expect(warn).toHaveBeenCalledWith('[official-vision] primary failed', expect.objectContaining({ reason: 'connection_failed' }));
    expect(JSON.stringify(warn.mock.calls)).not.toContain('storage.test');
  });

  it('does not spend the AI Gateway key on unsigned requests', async () => {
    vi.stubEnv('AI_GATEWAY_API_KEY', 'sk-vision');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const res = makeRes();
    await handler(makeReq('POST', imageRequest), res as unknown as VercelResponse);
    expect(res.statusCodeValue).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('routes Kimi requests to Moonshot with the user Bearer token', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: () => Promise.resolve('{"ok":true}'),
    });
    vi.stubGlobal('fetch', fetchMock);
    const res = makeRes();

    await handler(makeReq(
      'POST',
      { stream: false },
      { provider: 'kimi' },
      { authorization: 'Bearer sk-kimi' },
    ), res as unknown as VercelResponse);

    expect(res.statusCodeValue).toBe(200);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.moonshot.cn/v1/chat/completions',
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer sk-kimi' }),
      }),
    );
  });

  it('requires a user Bearer token for Kimi requests', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const res = makeRes();

    await handler(makeReq('POST', { stream: true }, { provider: 'kimi' }), res as unknown as VercelResponse);

    expect(res.statusCodeValue).toBe(401);
    expect(res.jsonBody).toEqual({ error: 'Missing Bearer token' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends a role with a DeepSeek model set to DeepSeek with that model', async () => {
    process.env.OFFICIAL_API_KEY = 'sk-official';
    vi.stubEnv('OFFICIAL_SESSION_MODEL', 'deepseek:deepseek-v4-pro');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ ok: true })));

    await handler(makeReq('POST', { model: 'deepseek-flash', stream: false }, { role: 'session' }), makeRes() as unknown as VercelResponse);

    const [url, request] = vi.mocked(fetch).mock.calls[0];
    expect(url).toBe('https://api.deepseek.com/v1/chat/completions');
    expect(JSON.parse(String(request?.body)).model).toBe('deepseek-v4-pro');
  });

  it('sends a role routed to AI Gateway there for a signed-in user, rewritten', async () => {
    process.env.OFFICIAL_API_KEY = 'sk-official';
    vi.stubEnv('OFFICIAL_SESSION_MODEL', 'gateway:anthropic/claude-x');
    vi.stubEnv('AI_GATEWAY_API_KEY', 'sk-router');
    vi.stubEnv('SUPABASE_URL', 'https://auth.test');
    vi.stubEnv('SUPABASE_ANON_KEY', 'anon-test');
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ id: 'user-id' }))
      .mockResolvedValueOnce(new Response('data: {"ok":true}\n\n', { headers: { 'content-type': 'text/event-stream' } }));
    vi.stubGlobal('fetch', fetchMock);
    const res = makeRes();

    await handler(makeReq('POST', {
      model: 'deepseek-flash', stream: true, temperature: 0.7, thinking: { type: 'enabled' }, reasoning_effort: 'high',
      messages: [{ role: 'user', content: 'write' }],
    }, { role: 'session' }, { authorization: 'Bearer user-token' }), res as unknown as VercelResponse);

    const [url, request] = fetchMock.mock.calls[1];
    expect(url).toBe('https://ai-gateway.vercel.sh/v1/chat/completions');
    expect(request.headers.Authorization).toBe('Bearer sk-router');
    expect(JSON.parse(request.body)).toEqual({
      model: 'anthropic/claude-x', stream: true, reasoning: { effort: 'high' }, messages: [{ role: 'user', content: 'write' }],
      max_tokens: 65536, providerOptions: { gateway: { caching: 'auto' } },
    });
    expect(res.chunks.join('')).toContain('data: {"ok":true}');
  });

  it('resends with low reasoning when the routed model refuses reasoning off', async () => {
    process.env.OFFICIAL_API_KEY = 'sk-official';
    vi.stubEnv('OFFICIAL_SESSION_MODEL', 'gateway:anthropic/claude-x');
    vi.stubEnv('AI_GATEWAY_API_KEY', 'sk-router');
    vi.stubEnv('SUPABASE_URL', 'https://auth.test');
    vi.stubEnv('SUPABASE_ANON_KEY', 'anon-test');
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ id: 'user-id' }))
      .mockResolvedValueOnce(Response.json({ error: { message: 'Reasoning is mandatory for this endpoint and cannot be disabled.' } }, { status: 400 }))
      .mockResolvedValueOnce(new Response('data: {"ok":true}\n\n', { headers: { 'content-type': 'text/event-stream' } }));
    vi.stubGlobal('fetch', fetchMock);
    const res = makeRes();

    await handler(makeReq('POST', {
      stream: true, thinking: { type: 'disabled' }, messages: [{ role: 'user', content: 'write' }],
    }, { role: 'session' }, { authorization: 'Bearer user-token' }), res as unknown as VercelResponse);

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).reasoning).toEqual({ effort: 'none' });
    expect(JSON.parse(fetchMock.mock.calls[2][1].body).reasoning).toEqual({ effort: 'low' });
    expect(res.chunks.join('')).toContain('data: {"ok":true}');
  });

  it('does not spend the AI Gateway key on a routed request without a signed-in user', async () => {
    vi.stubEnv('OFFICIAL_SESSION_MODEL', 'gateway:anthropic/claude-x');
    vi.stubEnv('AI_GATEWAY_API_KEY', 'sk-router');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const res = makeRes();

    await handler(makeReq('POST', { stream: true }, { role: 'session' }), res as unknown as VercelResponse);

    expect(res.statusCodeValue).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  describe('humming notes', () => {
    const body = { model: 'deepseek-flash', stream: false, thinking: { type: 'enabled' }, reasoning_effort: 'low', messages: [{ role: 'user', content: 'frames' }] };
    beforeEach(() => {
      process.env.OFFICIAL_API_KEY = 'sk-official';
      vi.stubEnv('AI_GATEWAY_API_KEY', 'sk-router');
      vi.stubEnv('SUPABASE_URL', 'https://auth.test');
      vi.stubEnv('SUPABASE_ANON_KEY', 'anon-test');
    });

    it('go to GPT-6.2 Sol on AI Gateway at low reasoning for a signed-in user', async () => {
      const fetchMock = vi.fn()
        .mockResolvedValueOnce(Response.json({ id: 'user-id' }))
        .mockResolvedValueOnce(Response.json({ ok: true }));
      vi.stubGlobal('fetch', fetchMock);
      await handler(makeReq('POST', body, { role: 'humming' }, { authorization: 'Bearer user-token' }), makeRes() as unknown as VercelResponse);
      const [url, request] = fetchMock.mock.calls[1];
      expect(url).toBe('https://ai-gateway.vercel.sh/v1/chat/completions');
      expect(JSON.parse(request.body)).toMatchObject({ model: 'openai/gpt-6.2-sol', reasoning: { effort: 'low' } });
    });

    it('go to DeepSeek for a guest instead of failing', async () => {
      const fetchMock = vi.fn().mockResolvedValue(Response.json({ ok: true }));
      vi.stubGlobal('fetch', fetchMock);
      const res = makeRes();
      await handler(makeReq('POST', body, { role: 'humming' }), res as unknown as VercelResponse);
      expect(res.statusCodeValue).toBe(200);
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(fetchMock.mock.calls[0][0]).toBe('https://api.deepseek.com/v1/chat/completions');
      expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual(body);
    });

    it('go to DeepSeek when AI Gateway refuses, even for a reason other routes pass on', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const fetchMock = vi.fn()
        .mockResolvedValueOnce(Response.json({ id: 'user-id' }))
        .mockResolvedValueOnce(Response.json({ error: { message: 'This model is not available in your region.' } }, { status: 403 }))
        .mockResolvedValueOnce(Response.json({ ok: true }));
      vi.stubGlobal('fetch', fetchMock);
      const res = makeRes();
      await handler(makeReq('POST', body, { role: 'humming' }, { authorization: 'Bearer user-token' }), res as unknown as VercelResponse);
      expect(fetchMock.mock.calls[2][0]).toBe('https://api.deepseek.com/v1/chat/completions');
      expect(res.statusCodeValue).toBe(200);
    });
  });

  it('keeps requests without a role, such as web search, on DeepSeek', async () => {
    process.env.OFFICIAL_API_KEY = 'sk-official';
    vi.stubEnv('OFFICIAL_SESSION_MODEL', 'gateway:anthropic/claude-x');
    vi.stubEnv('OFFICIAL_ROUTER_MODEL', 'gateway:anthropic/claude-x');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ ok: true })));
    const search = { model: 'deepseek-flash', tools: [{ type: 'deepseek_web_search' }], stream: false };

    await handler(makeReq('POST', search), makeRes() as unknown as VercelResponse);

    const [url, request] = vi.mocked(fetch).mock.calls[0];
    expect(url).toBe('https://api.deepseek.com/v1/chat/completions');
    expect(JSON.parse(String(request?.body))).toEqual(search);
  });

  it('proxies streaming responses as text/event-stream', async () => {
    process.env.OFFICIAL_API_KEY = 'sk-official';
    const upstream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"ok":true}\n\n'));
        controller.close();
      },
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'text/event-stream' }),
      body: upstream,
    }));
    const res = makeRes();

    await handler(makeReq('POST', { stream: true }), res as unknown as VercelResponse);

    expect(res.sentHeaders['content-type']).toBe('text/event-stream');
    expect(res.chunks.join('')).toContain('data: {"ok":true}');
  });

  it('preserves and safely logs an upstream error for streaming requests', async () => {
    process.env.OFFICIAL_API_KEY = 'sk-official';
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const errorBody = JSON.stringify({
      error: {
        message: 'Rate limit reached',
        type: 'rate_limit_error',
        code: 'rate_limit',
      },
      private_detail: 'must not be logged',
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false,
      status: 429,
      headers: new Headers({
        'content-type': 'application/json',
        'x-request-id': 'req-123',
      }),
      text: () => Promise.resolve(errorBody),
    }));
    const res = makeRes();

    await handler(makeReq('POST', {
      stream: true,
      messages: [{ role: 'user', content: 'private prompt' }],
    }), res as unknown as VercelResponse);

    expect(res.statusCodeValue).toBe(429);
    expect(res.sentHeaders['content-type']).toBe('application/json');
    expect(res.chunks.join('')).toBe(errorBody);
    expect(consoleError).toHaveBeenCalledWith('[official-proxy] Upstream request failed', {
      status: 429,
      contentType: 'application/json',
      requestId: 'req-123',
      errorType: 'rate_limit_error',
      errorCode: 'rate_limit',
      errorMessage: 'Rate limit reached',
    });
    consoleError.mockRestore();
  });
});
