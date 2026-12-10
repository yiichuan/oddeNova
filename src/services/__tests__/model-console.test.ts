import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { VercelRequest, VercelResponse } from '@vercel/node';

const authenticateUser = vi.hoisted(() => vi.fn());
const requireAuthUser = vi.hoisted(() => vi.fn());
vi.mock('../../../server/session-utils', () => ({ authenticateUser, requireAuthUser }));

import { readConsoleSettings, setConsoleClientForTests, takeOpenRouterRequest, writeConsoleSetting } from '../../../server/console-store';
import { handleConsoleRequest } from '../../../server/model-console';
import { probeModel } from '../../../server/model-probe';
import chatHandler from '../../../api/official/v1/chat/completions';

/** A stand-in for the service-role client: rows in memory, calls recorded. */
function fakeStore(rows: { key: string; value: unknown; updated_at?: string; updated_by?: string | null }[] = [], rpc: () => { data?: unknown; error?: unknown } = () => ({ data: true })) {
  const calls: { op: string; args: unknown[] }[] = [];
  const client = {
    from: () => ({
      select: async () => ({ data: rows.map(row => ({ updated_at: '2026-12-09T00:00:00Z', updated_by: null, ...row })), error: null }),
      upsert: async (row: unknown) => { calls.push({ op: 'upsert', args: [row] }); return { error: null }; },
      delete: () => ({ eq: async (column: string, value: unknown) => { calls.push({ op: 'delete', args: [column, value] }); return { error: null }; } }),
    }),
    rpc: async (name: string, args: unknown) => { calls.push({ op: 'rpc', args: [name, args] }); return { data: null, error: null, ...rpc() }; },
  };
  return { client: client as unknown as SupabaseClient, calls };
}

function makeRes() {
  const res = {
    statusCode: 0, body: undefined as unknown, headers: {} as Record<string, string>, chunks: [] as string[],
    headersSent: false,
    status(code: number) { this.statusCode = code; return this; },
    json(body: unknown) { this.body = body; return this; },
    setHeader(name: string, value: string) { this.headers[name.toLowerCase()] = value; return this; },
    write(chunk: string) { this.chunks.push(chunk); return true; },
    end(chunk?: string) { if (chunk) this.chunks.push(chunk); return this; },
  };
  return res;
}
const req = (method: string, body?: unknown, query: Record<string, string> = { resource: 'console' }) =>
  ({ method, body, query, headers: { authorization: 'Bearer token' } }) as unknown as VercelRequest;

beforeEach(() => {
  authenticateUser.mockReset();
  requireAuthUser.mockReset();
  vi.stubEnv('VERCEL_ENV', 'preview');
  vi.stubEnv('CONSOLE_ADMIN_USER_IDS', 'admin-id, other-admin');
});
afterEach(() => {
  setConsoleClientForTests(undefined);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('console store', () => {
  it('reads models and limits, passes over what it does not understand, and caches', async () => {
    const store = fakeStore([
      { key: 'nonproduction.model.session', value: { model: 'openrouter:moonshotai/kimi-k3.1-pro', providers: ['moonshotai', 3] }, updated_by: 'admin-id' },
      { key: 'nonproduction.model.router', value: { model: 'gpt-anything' } },
      { key: 'nonproduction.limit.openrouter_daily_requests', value: 40 },
      { key: 'nonproduction.limit.openrouter_max_tokens', value: -1 },
    ]);
    setConsoleClientForTests(store.client);
    const settings = await readConsoleSettings();
    expect(settings.models).toEqual({ session: { model: 'openrouter:moonshotai/kimi-k3.1-pro', providers: ['moonshotai'] } });
    expect(settings.dailyRequests).toBe(40);
    expect(settings.maxTokens).toBeUndefined();
    expect(settings.changes['model.session']).toEqual({ at: '2026-12-09T00:00:00Z', by: 'admin-id' });
    expect(await readConsoleSettings()).toBe(settings);
  });

  it('isolates production settings, cache and usage from Preview and Development', async () => {
    const store = fakeStore([
      { key: 'production.model.image', value: { model: 'openrouter:qwen/production' } },
      { key: 'nonproduction.model.image', value: { model: 'openrouter:qwen/preview' } },
      { key: 'model.image', value: { model: 'openrouter:qwen/legacy' } },
    ]);
    setConsoleClientForTests(store.client);
    expect((await readConsoleSettings()).models.image?.model).toBe('openrouter:qwen/preview');
    await takeOpenRouterRequest('user', 10);
    vi.stubEnv('VERCEL_ENV', 'development');
    expect((await readConsoleSettings()).models.image?.model).toBe('openrouter:qwen/preview');
    vi.stubEnv('VERCEL_ENV', 'production');
    expect((await readConsoleSettings()).models.image?.model).toBe('openrouter:qwen/production');
    await takeOpenRouterRequest('user', 10);
    expect(store.calls.map(call => call.args[1])).toEqual([
      { p_environment: 'nonproduction', p_user_id: 'user', p_limit: 10 },
      { p_environment: 'production', p_user_id: 'user', p_limit: 10 },
    ]);
  });

  it('reads as empty and counts nothing without a store', async () => {
    setConsoleClientForTests(null);
    expect(await readConsoleSettings()).toEqual({ models: {}, changes: {} });
    expect(await takeOpenRouterRequest('user', 1)).toBe(true);
    await expect(writeConsoleSetting('model.session', { model: 'deepseek:x' }, 'admin-id')).rejects.toThrow(/not configured/);
  });

  it('writes, clears, and counts usage through the store; a failing count means no', async () => {
    const store = fakeStore([], () => ({ data: false }));
    setConsoleClientForTests(store.client);
    await writeConsoleSetting('model.session', { model: 'deepseek:x' }, 'admin-id');
    await writeConsoleSetting('model.session', null, 'admin-id');
    expect(await takeOpenRouterRequest('user', 5)).toBe(false);
    expect(store.calls.map(call => call.op)).toEqual(['upsert', 'delete', 'rpc']);
    expect(store.calls[0].args[0]).toMatchObject({ key: 'nonproduction.model.session', value: { model: 'deepseek:x' }, updated_by: 'admin-id' });
    expect(store.calls[2].args).toEqual(['take_scoped_model_request', { p_environment: 'nonproduction', p_user_id: 'user', p_limit: 5 }]);

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    setConsoleClientForTests(fakeStore([], () => ({ error: { code: '42883' } })).client);
    expect(await takeOpenRouterRequest('user', 5)).toBe(false);
    warn.mockRestore();
  });
});

describe('console API', () => {
  it('answers 404 to anyone but an administrator, and to everyone when none is named', async () => {
    authenticateUser.mockResolvedValue({ user: { id: 'someone' } });
    const res = makeRes();
    await handleConsoleRequest(req('GET'), res as unknown as VercelResponse);
    expect(res.statusCode).toBe(404);

    authenticateUser.mockResolvedValue(null);
    await handleConsoleRequest(req('GET'), res as unknown as VercelResponse);
    expect(res.statusCode).toBe(404);

    vi.stubEnv('CONSOLE_ADMIN_USER_IDS', '');
    authenticateUser.mockResolvedValue({ user: { id: 'admin-id' } });
    await handleConsoleRequest(req('GET'), res as unknown as VercelResponse);
    expect(res.statusCode).toBe(404);
    expect(authenticateUser).toHaveBeenCalledTimes(2);
  });

  it('shows an administrator what each role uses and where it comes from', async () => {
    authenticateUser.mockResolvedValue({ user: { id: 'admin-id' } });
    vi.stubEnv('OFFICIAL_ROUTER_MODEL', 'deepseek:deepseek-v4-pro');
    setConsoleClientForTests(fakeStore([{ key: 'nonproduction.model.session', value: { model: 'openrouter:moonshotai/kimi-k3.1-pro' } }]).client);
    const res = makeRes();
    await handleConsoleRequest(req('GET'), res as unknown as VercelResponse);
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('private, no-store');
    const body = res.body as { roles: { role: string; model: string | null; source: string }[]; limits: unknown; choices: unknown[]; storeConfigured: boolean };
    expect(body.storeConfigured).toBe(true);
    expect(body.roles.find(role => role.role === 'session')).toMatchObject({ model: 'openrouter:moonshotai/kimi-k3.1-pro', source: 'console' });
    expect(body.roles.find(role => role.role === 'router')).toMatchObject({ model: 'deepseek:deepseek-v4-pro', source: 'environment' });
    expect(body.roles.find(role => role.role === 'samples')).toMatchObject({ model: null, source: 'default' });
    expect(body.limits).toMatchObject({ dailyRequests: 300, maxTokens: 65536, dailyRequestsSource: 'default' });
    expect(body.choices.length).toBeGreaterThan(0);
  });

  it('reports the raw-audio model and offers only visual catalog entries for vision roles', async () => {
    authenticateUser.mockResolvedValue({ user: { id: 'admin-id' } });
    vi.stubEnv('QWEN_OMNI_API_KEY', 'audio-secret');
    vi.stubEnv('QWEN_OMNI_BASE_URL', 'https://qwen.test/compatible-mode/v1');
    setConsoleClientForTests(fakeStore().client);
    const res = makeRes();
    await handleConsoleRequest(req('GET'), res as unknown as VercelResponse);
    expect(res.body).toMatchObject({
      hummingAudio: { model: 'qwen3.8-omni-flash', configured: true },
      visionChoices: expect.arrayContaining([
        expect.objectContaining({ model: 'openrouter:google/gemini-3.8-flash' }),
        expect.objectContaining({ model: 'openrouter:anthropic/claude-haiku-5.5' }),
        expect.objectContaining({ model: 'openrouter:moonshotai/kimi-k3.1-pro' }),
        expect.objectContaining({ model: 'openrouter:z-ai/glm-5.3-flash' }),
      ]),
    });
    const body = res.body as { roles: { role: string }[]; visionChoices: { model: string }[] };
    expect(body.roles.map(role => role.role)).not.toContain('intent');
    expect(body.visionChoices.every(choice => choice.model.startsWith('openrouter:'))).toBe(true);
    expect(JSON.stringify(body)).not.toContain('audio-secret');

    const update = async (role: string, model: string) => {
      const response = makeRes();
      await handleConsoleRequest(req('PUT', { kind: 'model', role, model }), response as unknown as VercelResponse);
      return response.statusCode;
    };
    expect(await update('image', 'openrouter:google/gemini-3.8-flash')).toBe(200);
    expect(await update('image', 'deepseek:deepseek-flash')).toBe(400);
    expect(await update('intent', 'deepseek:deepseek-flash')).toBe(400);
  });

  it('reports the effective fallback models without offering fallback edits or probes', async () => {
    authenticateUser.mockResolvedValue({ user: { id: 'admin-id' } });
    vi.stubEnv('OFFICIAL_SCORE_FALLBACK_MODEL', 'qwen:score-from-env');
    const store = fakeStore([{ key: 'nonproduction.fallback.image', value: { model: 'qwen:previously-saved' } }]);
    setConsoleClientForTests(store.client);
    const state = makeRes();
    await handleConsoleRequest(req('GET'), state as unknown as VercelResponse);
    expect(state.body).toMatchObject({
      roles: expect.arrayContaining([
        expect.objectContaining({ role: 'image', fallback: true, model: 'qwen:previously-saved' }),
        expect.objectContaining({ role: 'score', fallback: true, model: 'qwen:score-from-env' }),
      ]),
    });
    expect(state.body).not.toHaveProperty('visionFallbackChoices');

    for (const [method, options] of [
      ['PUT', { kind: 'model', model: null }],
      ['PUT', { kind: 'model', model: 'qwen:qwen4-max' }],
      ['POST', { action: 'test', model: 'qwen:qwen4-max' }],
    ] as const) {
      const response = makeRes();
      await handleConsoleRequest(req(method, { ...options, role: 'image', fallback: true }), response as unknown as VercelResponse);
      expect(response.statusCode).toBe(400);
    }
    expect(store.calls).toEqual([]);
  });

  it('saves only offered models, valid upstream names and whole-number limits', async () => {
    authenticateUser.mockResolvedValue({ user: { id: 'admin-id' } });
    const store = fakeStore();
    setConsoleClientForTests(store.client);
    const put = async (body: unknown) => {
      const res = makeRes();
      await handleConsoleRequest(req('PUT', body), res as unknown as VercelResponse);
      return res.statusCode;
    };
    expect(await put({ kind: 'model', role: 'session', model: 'openrouter:someone/expensive-model' })).toBe(400);
    expect(await put({ kind: 'model', role: 'admin', model: 'deepseek:deepseek-flash' })).toBe(400);
    expect(await put({ kind: 'model', role: 'session', model: 'openrouter:moonshotai/kimi-k3.1-pro', providers: ['Bad Name'] })).toBe(400);
    expect(await put({ kind: 'limits', dailyRequests: 2.5 })).toBe(400);
    expect(store.calls).toEqual([]);

    expect(await put({ kind: 'model', role: 'session', model: 'openrouter:moonshotai/kimi-k3.1-pro', providers: ['moonshotai'] })).toBe(200);
    expect(await put({ kind: 'model', role: 'router', model: 'deepseek:deepseek-v4-pro', providers: ['ignored'] })).toBe(200);
    expect(await put({ kind: 'model', role: 'session', model: null })).toBe(200);
    expect(await put({ kind: 'limits', dailyRequests: 50, maxTokens: null })).toBe(200);
    expect(store.calls.map(call => [call.op, call.args[0]])).toEqual([
      ['upsert', expect.objectContaining({ key: 'nonproduction.model.session', value: { model: 'openrouter:moonshotai/kimi-k3.1-pro', providers: ['moonshotai'] } })],
      ['upsert', expect.objectContaining({ key: 'nonproduction.model.router', value: { model: 'deepseek:deepseek-v4-pro' } })],
      ['delete', 'key'],
      ['upsert', expect.objectContaining({ key: 'nonproduction.limit.openrouter_daily_requests', value: 50 })],
      ['delete', 'key'],
    ]);
  });

  it('tests an offered model live from the server', async () => {
    authenticateUser.mockResolvedValue({ user: { id: 'admin-id' } });
    vi.stubEnv('OPENROUTER_API_KEY', 'sk-router');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ error: { message: 'This model is not available in your region.' } }, { status: 403 })));
    const res = makeRes();
    await handleConsoleRequest(req('POST', { action: 'test', model: 'openrouter:anthropic/claude-opus-5.5' }), res as unknown as VercelResponse);
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ ok: false, error: '403: This model is not available in your region.' });
    const sent = JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string);
    expect(sent).toMatchObject({ model: 'anthropic/claude-opus-5.5', reasoning: { effort: 'low' }, max_tokens: 8000 });
  });

  it('is reached through the official chat function', async () => {
    authenticateUser.mockResolvedValue(null);
    const res = makeRes();
    await chatHandler(req('GET'), res as unknown as VercelResponse);
    expect(res.statusCode).toBe(404);
  });
});

describe('model probe', () => {
  const reply = (message: object) => Response.json({ choices: [{ message }] });
  const chordCall = (bar: number) => ({ role: 'assistant', content: null, reasoning_details: [{ type: 'reasoning.text', text: 'x' }],
    tool_calls: [{ id: `c${bar}`, type: 'function', function: { name: 'getChord', arguments: JSON.stringify({ bar }) } }] });

  it('passes a model that looks every bar up and answers with all four chords, sending its reasoning back', async () => {
    const send = vi.fn()
      .mockResolvedValueOnce(reply(chordCall(1))).mockResolvedValueOnce(reply(chordCall(2)))
      .mockResolvedValueOnce(reply(chordCall(3))).mockResolvedValueOnce(reply(chordCall(4)))
      .mockResolvedValueOnce(reply({ role: 'assistant', content: 'Fmaj7, Em7, Dm9, G13; walk the bass down.' }));
    const result = await probeModel({ upstream: 'openrouter', model: 'm' }, { openrouter: 'k' }, send as unknown as typeof fetch);
    expect(result).toMatchObject({ ok: true, rounds: [{ details: 1 }, {}, {}, {}, { toolCalls: [] }] });
    const last = JSON.parse(send.mock.calls[4][1].body);
    expect(last.messages.filter((message: { reasoning_details?: unknown }) => message.reasoning_details)).toHaveLength(4);
    expect(last.messages.some((message: { reasoning_content?: unknown }) => 'reasoning_content' in message)).toBe(false);
  });

  it('fails a model that answers without the tools, and one with no key', async () => {
    const send = vi.fn().mockResolvedValue(reply({ role: 'assistant', content: 'Fmaj7 Em7 Dm9 G13' }));
    expect(await probeModel({ upstream: 'deepseek' }, { deepseek: 'k' }, send as unknown as typeof fetch))
      .toMatchObject({ ok: false, error: 'The model answered without looking the chords up' });
    expect(JSON.parse(send.mock.calls[0][1].body)).toMatchObject({ model: 'deepseek-flash', thinking: { type: 'enabled' } });
    expect(await probeModel({ upstream: 'openrouter', model: 'm' }, {})).toMatchObject({ ok: false, error: 'OPENROUTER_API_KEY is not configured' });
  });
});

describe('daily limit on OpenRouter calls', () => {
  it('sends a user past today\'s limit to DeepSeek as the client wrote the request', async () => {
    vi.stubEnv('OFFICIAL_API_KEY', 'sk-official');
    vi.stubEnv('OPENROUTER_API_KEY', 'sk-router');
    setConsoleClientForTests(fakeStore([{ key: 'nonproduction.model.session', value: { model: 'openrouter:moonshotai/kimi-k3.1-pro' } }], () => ({ data: false })).client);
    requireAuthUser.mockResolvedValue({ id: 'user-id' });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ ok: true })));
    const body = { model: 'deepseek-flash', stream: false, messages: [{ role: 'user', content: 'write' }] };
    await chatHandler(req('POST', body, { role: 'session' }), makeRes() as unknown as VercelResponse);
    const [url, request] = vi.mocked(fetch).mock.calls[0];
    expect(url).toBe('https://api.deepseek.com/v1/chat/completions');
    expect((request!.headers as Record<string, string>).Authorization).toBe('Bearer sk-official');
    expect(JSON.parse(request!.body as string)).toEqual(body);
  });

  it('sends a user within the limit to the console\'s model', async () => {
    vi.stubEnv('OPENROUTER_API_KEY', 'sk-router');
    setConsoleClientForTests(fakeStore([
      { key: 'nonproduction.model.session', value: { model: 'openrouter:moonshotai/kimi-k3.1-pro' } },
      { key: 'nonproduction.limit.openrouter_max_tokens', value: 20000 },
    ]).client);
    requireAuthUser.mockResolvedValue({ id: 'user-id' });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ ok: true })));
    await chatHandler(req('POST', { model: 'deepseek-flash', stream: false, max_tokens: 131072 }, { role: 'session' }), makeRes() as unknown as VercelResponse);
    const [url, request] = vi.mocked(fetch).mock.calls[0];
    expect(url).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(JSON.parse(request!.body as string)).toMatchObject({ model: 'moonshotai/kimi-k3.1-pro', max_tokens: 20000 });
  });
});
