import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { liveStatusLabel } from '../../components/conversation/router-progress-display';
import type { RunAgentOptions } from '../../agent/loop';
import type { ConversationTurn } from '../llm';
import { hummingAttachment, hummingRecording } from '../../lib/__tests__/fixtures/humming';
import { HUMMING_AGENT_PREPROCESSING_VERSION, type HummingAttachment } from '../../types/humming';

const runAgentLoopMock = vi.hoisted(() => vi.fn());
const getActivePersonaSyncMock = vi.hoisted(() => vi.fn((): { id: string; name: string; prompt?: string } => ({
  id: 'persona-1',
  name: 'Nocturne',
  prompt: 'CUSTOM_PERSONA',
})));
const openAIChatCreateMock = vi.hoisted(() => vi.fn());
const loadSampleCatalogMock = vi.hoisted(() => vi.fn());
const readHummingTakeMock = vi.hoisted(() => vi.fn());
const soundingEventsMock = vi.hoisted(() => vi.fn());

vi.mock('../../lib/sample-search', async importOriginal => {
  const sampleSearch = await importOriginal<typeof import('../../lib/sample-search')>();
  loadSampleCatalogMock.mockImplementation(sampleSearch.loadSampleCatalog);
  return { ...sampleSearch, loadSampleCatalog: loadSampleCatalogMock };
});

vi.mock('../auth-service', () => ({ getAccessToken: async () => 'signed-in-token' }));
vi.mock('../humming-reader', () => ({ readHummingTake: readHummingTakeMock }));
vi.mock('../strudel', () => ({ soundingEvents: soundingEventsMock }));

vi.mock('../../agent/loop', () => ({
  runAgentLoop: runAgentLoopMock,
}));

vi.mock('openai', () => ({
  default: vi.fn(() => ({
    chat: {
      completions: {
        create: openAIChatCreateMock,
      },
    },
  })),
}));

vi.mock('../../prompts/system-prompt', () => ({
  AGENT_SYSTEM_PROMPT_OPENAI: vi.fn((personaBlock: string, personaName: string) =>
    `zh system prompt ${personaName} ${personaBlock}`
  ),
  AGENT_SYSTEM_PROMPT_EN: vi.fn((personaBlock: string, personaName: string) =>
    `en system prompt ${personaName} ${personaBlock}`
  ),
}));

vi.mock('../../lib/persona-storage', () => ({
  BUILTIN_PERSONA_ID: 'oddenova',
  getActivePersonaSync: getActivePersonaSyncMock,
  getPersonaPrompt: vi.fn(() => 'CUSTOM_PERSONA'),
}));

vi.mock('../../prompts/persona/oddenova', () => ({
  buildPersonaBlock: vi.fn(() => 'BUILTIN_PERSONA'),
}));

vi.mock('../../lib/i18n', async original => ({
  ...await original<typeof import('../../lib/i18n')>(),
  isZh: vi.fn(() => false),
  zh: false,
}));

vi.mock('../../agent/tools', () => ({
  getOpenAIToolSchemas: vi.fn(() => []),
}));

const officialModelConfig = {
  provider: 'official' as const,
  protocol: 'openai' as const,
  model: 'test-model',
  apiKey: 'official-proxy',
  baseURL: '/api/official/v1',
};
const getActiveModelConfigMock = vi.hoisted(() => vi.fn());
const getSelectedThinkingLevelMock = vi.hoisted(() => vi.fn(() => 'medium'));

vi.mock('../llm-config', () => ({
  getActiveModelConfig: getActiveModelConfigMock,
  getSelectedThinkingLevel: getSelectedThinkingLevelMock,
}));

const anthropicStreamMock = vi.hoisted(() => vi.fn());
vi.mock('@anthropic-ai/sdk', () => ({
  default: vi.fn(() => ({ messages: { stream: anthropicStreamMock } })),
}));

vi.mock('../../demo/demo-config', () => ({
  isDemoMode: vi.fn(() => false),
  resolveDemoScenario: vi.fn(() => undefined),
  getActiveDemoSet: vi.fn(() => []),
  getDemoMoodInstruction: vi.fn(() => '根据我的心情生成音乐'),
  getDemoMoodScenario: vi.fn(() => ({ roleSnippets: {}, rounds: [] })),
  getDemoPrefill: vi.fn(() => 'demo prefill'),
  getDemoPrefillScenario: vi.fn(() => ({ roleSnippets: {}, rounds: [] })),
}));

vi.mock('../../demo/demo-llm', () => ({
  createDemoLLMCaller: vi.fn(),
  createDemoMoodLLMCaller: vi.fn(),
}));

import { getActiveLLMCaller, runConversationTurn, type ConversationRequest } from '../llm';
import type { ChatMsg } from '../../agent/loop';
import { isZh } from '../../lib/i18n';
import { buildPersonaBlock } from '../../prompts/persona/oddenova';
import * as webSearchPreference from '../../lib/web-search-preference';

describe('model callers', () => {
  beforeEach(() => {
    runAgentLoopMock.mockReset();
    openAIChatCreateMock.mockReset();
    getActivePersonaSyncMock.mockClear();
    vi.mocked(isZh).mockReturnValue(false);
    runAgentLoopMock.mockResolvedValue({
      code: 's("bd")',
      explanation: 'done',
      iterations: 1,
      committed: true,
    });
    getActiveModelConfigMock.mockReset().mockReturnValue(officialModelConfig);
    getSelectedThinkingLevelMock.mockReset().mockReturnValue('medium');
    anthropicStreamMock.mockReset().mockReturnValue({
      on: vi.fn(),
      finalMessage: vi.fn(async () => ({
        content: [{ type: 'text', text: 'ok' }],
        usage: { input_tokens: 1, output_tokens: 1 },
      })),
    });
  });

  it('publishes cumulative OpenAI tool arguments before the response finishes', async () => {
    const onArguments = vi.fn();
    openAIChatCreateMock.mockImplementationOnce(async function* () {
      yield { choices: [{ delta: { tool_calls: [{ index: 0, id: 'draft', function: { name: 'setCode', arguments: '{"code":"' } }] } }] };
      expect(onArguments).toHaveBeenCalledWith('setCode', '{"code":"');
      yield { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 's(1)"}' } }] } }] };
    });
    const response = await getActiveLLMCaller().chatWithTools([], [], undefined, undefined, undefined, false, 'medium', onArguments);
    expect(onArguments.mock.calls.at(-1)).toEqual(['setCode', '{"code":"s(1)"}']);
    expect(response.toolCalls[0].arguments).toBe('{"code":"s(1)"}');
  });

  it('publishes cumulative Anthropic tool arguments from indexed stream events', async () => {
    getActiveModelConfigMock.mockReturnValue({ ...officialModelConfig, provider: 'anthropic', protocol: 'anthropic' });
    const onArguments = vi.fn();
    const on = vi.fn();
    anthropicStreamMock.mockReturnValueOnce({ on, finalMessage: async () => {
      const stream = on.mock.calls.find(([name]) => name === 'streamEvent')?.[1];
      stream({ type: 'content_block_start', index: 2, content_block: { type: 'tool_use', name: 'setCode' } });
      stream({ type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"code":"' } });
      stream({ type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: 's(1)"}' } });
      expect(onArguments.mock.calls).toEqual([['setCode', '{"code":"'], ['setCode', '{"code":"s(1)"}']]);
      return { content: [{ type: 'tool_use', id: 'draft', name: 'setCode', input: { code: 's(1)' } }], usage: { input_tokens: 1, output_tokens: 1 } };
    } });
    const response = await getActiveLLMCaller().chatWithTools([], [], undefined, undefined, undefined, false, 'medium', onArguments);
    expect(response.toolCalls[0].arguments).toBe('{"code":"s(1)"}');
  });

  it('gives the OpenAI-compatible agent call a larger completion budget', async () => {
    async function* stream() {
      yield { choices: [{ delta: {} }] };
      yield { choices: [{ delta: {} }], usage: { prompt_tokens: 10, completion_tokens: 1 } };
    }
    openAIChatCreateMock.mockResolvedValue(stream());

    await getActiveLLMCaller({ role: 'session' }).chatWithTools([{ role: 'user', content: 'go' }], []);

    expect(openAIChatCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        max_tokens: 131072,
      }),
      expect.any(Object),
    );
  });

  it('names the model that answered, which the official proxy may have chosen', async () => {
    openAIChatCreateMock.mockImplementation(async () => (async function* () {
      yield { model: 'anthropic/claude-opus-5.5', provider: 'Anthropic', choices: [{ delta: { content: 'compose' } }] };
      yield { model: 'anthropic/claude-opus-5.5', provider: 'Anthropic', choices: [{ delta: {} }] };
    })());
    expect(await getActiveLLMCaller({ role: 'session' }).chatWithTools([{ role: 'user', content: 'go' }], []))
      .toMatchObject({ servedBy: { model: 'anthropic/claude-opus-5.5', provider: 'Anthropic' } });
  });

  it('reads usage from an OpenAI stream tail chunk with no choices', async () => {
    openAIChatCreateMock.mockResolvedValueOnce((async function* () {
      yield { choices: [{ delta: { content: 'done' } }] };
      yield { choices: [], usage: { prompt_tokens: 100, completion_tokens: 10, prompt_cache_hit_tokens: 80 } };
    })());
    const response = await getActiveLLMCaller({ role: 'session' }).chatWithTools([], []);
    expect(response.usage).toEqual({ inputTokens: 100, outputTokens: 10, cachedInputTokens: 80 });
  });

});

describe('createOpenAILLMCaller thinking params', () => {
  beforeEach(() => {
    runAgentLoopMock.mockReset();
    openAIChatCreateMock.mockReset();
    runAgentLoopMock.mockResolvedValue({ code: '', explanation: 'done', iterations: 1, committed: true });
    getActiveModelConfigMock.mockReset().mockReturnValue(officialModelConfig);
    getSelectedThinkingLevelMock.mockReset().mockReturnValue('medium');
  });

  async function captureLLM() {
    async function* stream() {
      yield { choices: [{ delta: {} }] };
      yield { choices: [{ delta: {} }], usage: { prompt_tokens: 1, completion_tokens: 1 } };
    }
    openAIChatCreateMock.mockResolvedValue(stream());
    return getActiveLLMCaller({ role: 'session' });
  }

  it('merges resolved thinking params into the request when thinking is enabled', async () => {
    const llm = await captureLLM();
    await llm.chatWithTools([{ role: 'user', content: 'go' }], [], undefined, undefined, undefined, true, 'high');

    expect(openAIChatCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({ thinking: { type: 'enabled' }, reasoning_effort: 'max' }),
      expect.any(Object),
    );
  });

  it('turns DeepSeek thinking off explicitly for the main agent when the intent is chat', async () => {
    const llm = await captureLLM();
    await llm.chatWithTools([{ role: 'user', content: 'go' }], [], undefined, undefined, undefined, false);

    // DeepSeek thinks when the field is omitted, so "no thinking" has to be said.
    const body = openAIChatCreateMock.mock.lastCall?.[0];
    expect(body).not.toHaveProperty('reasoning_effort');
    expect(body.thinking).toEqual({ type: 'disabled' });
  });

  it('defaults thinkingLevel to medium when the caller omits it', async () => {
    const llm = await captureLLM();
    await llm.chatWithTools([{ role: 'user', content: 'go' }], [], undefined, undefined, undefined, true);

    expect(openAIChatCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({ reasoning_effort: 'high' }),
      expect.any(Object),
    );
  });
});

describe('DeepSeek thinking params by request type', () => {
  it.each(['deepseek', 'official'] as const)('disables %s thinking for sample retrieval while retaining it for composition', async provider => {
    getActiveModelConfigMock.mockReset().mockReturnValue({ ...officialModelConfig, provider, model: 'deepseek-flash' });
    function stream(delta: object) {
      return (async function* () { yield { choices: [{ delta }] }; })();
    }
    openAIChatCreateMock.mockReset()
      .mockResolvedValueOnce(stream({ content: 'retrieved' }))
      .mockResolvedValueOnce(stream({ content: 'done' }));
    await getActiveLLMCaller({ disableDeepSeekThinking: true, role: 'samples' }).chatWithTools([], [], undefined, undefined, undefined, false);
    await getActiveLLMCaller({ role: 'session' }).chatWithTools([], []);
    const [retrieval, composition] = openAIChatCreateMock.mock.calls.map(([body]) => body);
    expect(retrieval.thinking).toEqual({ type: 'disabled' });
    expect(retrieval).not.toHaveProperty('reasoning_effort');
    expect(composition.thinking).toEqual({ type: 'enabled' });
  });
});

describe('anthropicLLMCaller thinking params', () => {
  beforeEach(() => {
    runAgentLoopMock.mockReset();
    runAgentLoopMock.mockResolvedValue({ code: '', explanation: 'done', iterations: 1, committed: true });
    getActiveModelConfigMock.mockReset().mockReturnValue({
      provider: 'anthropic' as const,
      protocol: 'anthropic' as const,
      model: 'claude-sonnet-5',
      apiKey: 'sk-ant-test',
      baseURL: 'https://api.anthropic.com',
    });
    getSelectedThinkingLevelMock.mockReset().mockReturnValue('medium');
    anthropicStreamMock.mockReset().mockReturnValue({
      on: vi.fn(),
      finalMessage: vi.fn(async () => ({
        content: [{ type: 'text', text: 'ok' }],
        usage: { input_tokens: 1, output_tokens: 1 },
      })),
    });
  });

  async function captureLLM() {
    return getActiveLLMCaller({ role: 'session' });
  }

  function lastBody() {
    return anthropicStreamMock.mock.calls.at(-1)?.[0] as Record<string, unknown>;
  }

  it('adaptive models use thinking: adaptive with output_config.effort and no temperature', async () => {
    const llm = await captureLLM();
    await llm.chatWithTools([{ role: 'user', content: 'go' }], [], undefined, undefined, undefined, true, 'high');

    expect(anthropicStreamMock).toHaveBeenCalledWith(
      expect.objectContaining({
        thinking: { type: 'adaptive' },
        output_config: { effort: 'max' },
      }),
      expect.any(Object),
    );
    expect(lastBody()).not.toHaveProperty('temperature');
  });

  it('adaptive models map medium to output_config.effort medium', async () => {
    const llm = await captureLLM();
    await llm.chatWithTools([{ role: 'user', content: 'go' }], [], undefined, undefined, undefined, true, 'medium');

    expect(anthropicStreamMock).toHaveBeenCalledWith(
      expect.objectContaining({ output_config: { effort: 'medium' } }),
      expect.any(Object),
    );
  });

  it('claude-haiku-4-5 keeps the legacy budget_tokens path with temperature and the 64k output cap', async () => {
    getActiveModelConfigMock.mockReturnValue({
      provider: 'anthropic' as const,
      protocol: 'anthropic' as const,
      model: 'claude-haiku-4-5',
      apiKey: 'sk-ant-test',
      baseURL: 'https://api.anthropic.com',
    });
    const llm = await captureLLM();
    await llm.chatWithTools([{ role: 'user', content: 'go' }], [], undefined, undefined, undefined, true, 'high');

    expect(anthropicStreamMock).toHaveBeenCalledWith(
      expect.objectContaining({
        thinking: { type: 'enabled', budget_tokens: 60000 },
        max_tokens: 64000,
        temperature: 1,
      }),
      expect.any(Object),
    );
  });

  it('unknown anthropic models keep the full 131072 output budget on the legacy path', async () => {
    getActiveModelConfigMock.mockReturnValue({
      provider: 'anthropic' as const,
      protocol: 'anthropic' as const,
      model: 'claude-legacy-override',
      apiKey: 'sk-ant-test',
      baseURL: 'https://api.anthropic.com',
    });
    const llm = await captureLLM();
    await llm.chatWithTools([{ role: 'user', content: 'go' }], [], undefined, undefined, undefined, true, 'high');

    expect(anthropicStreamMock).toHaveBeenCalledWith(
      expect.objectContaining({
        thinking: { type: 'enabled', budget_tokens: 60000 },
        max_tokens: 131072,
      }),
      expect.any(Object),
    );
  });

  it('omits the thinking field entirely when thinking is disabled', async () => {
    const llm = await captureLLM();
    await llm.chatWithTools([{ role: 'user', content: 'go' }], [], undefined, undefined, undefined, false);

    expect(lastBody()).not.toHaveProperty('thinking');
    expect(lastBody()).not.toHaveProperty('output_config');
  });

  it('converts echoed thinking blocks and tool calls into Anthropic-shaped multi-turn history', async () => {
    const llm = await captureLLM();
    await llm.chatWithTools(
      [
        { role: 'system', content: 'system prompt' },
        { role: 'user', content: 'add drums' },
        {
          role: 'assistant',
          content: null,
          thinking_blocks: [{ type: 'thinking', thinking: 'pick a kick', signature: 'sig-1' }],
          tool_calls: [{
            id: 'tu-1',
            type: 'function',
            function: { name: 'setCode', arguments: '{"code":"s(\\"bd\\")"}' },
          }],
        },
        { role: 'tool', tool_call_id: 'tu-1', name: 'setCode', content: '{"ok":true}' },
      ],
      [],
      undefined,
      undefined,
      undefined,
      true,
      'high',
    );

    const body = lastBody() as { messages: Array<{ role: string; content: unknown }> };
    expect(body.messages[1]).toEqual({
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: 'pick a kick', signature: 'sig-1' },
        { type: 'tool_use', id: 'tu-1', name: 'setCode', input: { code: 's("bd")' } },
      ],
    });
    expect(body.messages[2]).toEqual({
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'tu-1', content: '{"ok":true}' }],
    });
  });
});

describe('createOpenAILLMCaller provider-shaped requests', () => {
  beforeEach(() => {
    runAgentLoopMock.mockReset();
    openAIChatCreateMock.mockReset();
    runAgentLoopMock.mockResolvedValue({ code: '', explanation: 'done', iterations: 1, committed: true });
    getActiveModelConfigMock.mockReset().mockReturnValue(officialModelConfig);
    getSelectedThinkingLevelMock.mockReset().mockReturnValue('medium');
  });

  async function captureAgentBody(cfg: {
    provider: 'official' | 'kimi' | 'openai';
    protocol: 'openai';
    model: string;
    apiKey: string;
    baseURL: string;
  }) {
    getActiveModelConfigMock.mockReturnValue(cfg);
    async function* stream() {
      yield { choices: [{ delta: {} }] };
      yield { choices: [{ delta: {} }], usage: { prompt_tokens: 1, completion_tokens: 1 } };
    }
    openAIChatCreateMock.mockResolvedValue(stream());
    await getActiveLLMCaller({ role: 'session' }).chatWithTools([{ role: 'user', content: 'go' }], []);
    return openAIChatCreateMock.mock.calls.at(-1)?.[0] as Record<string, unknown>;
  }

  it('keeps temperature and max_tokens for deepseek / official', async () => {
    const body = await captureAgentBody(officialModelConfig);

    expect(body.temperature).toBe(0.7);
    expect(body.max_tokens).toBe(131072);
    expect(body).not.toHaveProperty('max_completion_tokens');
  });

  it('kimi requests send no temperature (fixed server-side) but keep max_tokens', async () => {
    const body = await captureAgentBody({
      provider: 'kimi' as const,
      protocol: 'openai' as const,
      model: 'kimi-k2.6',
      apiKey: 'sk-kimi',
      baseURL: 'https://api.moonshot.cn/v1',
    });

    expect(body).not.toHaveProperty('temperature');
    expect(body.max_tokens).toBe(131072);
    expect(body).not.toHaveProperty('max_completion_tokens');
  });

  it('openai GPT-5 requests use max_completion_tokens and no temperature', async () => {
    const body = await captureAgentBody({
      provider: 'openai' as const,
      protocol: 'openai' as const,
      model: 'gpt-5.5',
      apiKey: 'sk-openai',
      baseURL: 'https://api.openai.com/v1',
    });

    expect(body).not.toHaveProperty('temperature');
    expect(body.max_completion_tokens).toBe(131072);
    expect(body).not.toHaveProperty('max_tokens');
  });

  it('a no-thinking call sends no thinking params for non-always-thinking models', async () => {
    async function* stream() {
      yield { choices: [{ delta: { content: 'chat' } }] };
      yield { choices: [{ delta: {} }], usage: { prompt_tokens: 5, completion_tokens: 1 } };
    }
    getActiveModelConfigMock.mockReturnValue({
      provider: 'openai' as const,
      protocol: 'openai' as const,
      model: 'gpt-5.5',
      apiKey: 'sk-openai',
      baseURL: 'https://api.openai.com/v1',
    });
    openAIChatCreateMock.mockResolvedValue(stream());

    await getActiveLLMCaller({ disableDeepSeekThinking: true, role: 'samples' }).chatWithTools([], [], undefined, undefined, undefined, false);

    const classifyBody = openAIChatCreateMock.mock.calls[0][0] as Record<string, unknown>;
    expect(classifyBody).not.toHaveProperty('reasoning_effort');
    expect(classifyBody).not.toHaveProperty('thinking');
  });

  it('a no-thinking call for kimi-k3 sends the lowest effective strength instead of a disable', async () => {
    async function* stream() {
      yield { choices: [{ delta: { content: 'chat' } }] };
      yield { choices: [{ delta: {} }], usage: { prompt_tokens: 5, completion_tokens: 1 } };
    }
    getActiveModelConfigMock.mockReturnValue({
      provider: 'kimi' as const,
      protocol: 'openai' as const,
      model: 'kimi-k3',
      apiKey: 'sk-kimi',
      baseURL: 'https://api.moonshot.cn/v1',
    });
    openAIChatCreateMock.mockResolvedValue(stream());

    await getActiveLLMCaller({ disableDeepSeekThinking: true, role: 'samples' }).chatWithTools([], [], undefined, undefined, undefined, false);

    const classifyBody = openAIChatCreateMock.mock.calls[0][0] as Record<string, unknown>;
    expect(classifyBody.reasoning_effort).toBe('low');
    expect(classifyBody).not.toHaveProperty('thinking');
  });

  it('a no-thinking call for glm-5.3 sends the lowest effective strength instead of a disable', async () => {
    async function* stream() {
      yield { choices: [{ delta: { content: 'chat' } }] };
      yield { choices: [{ delta: {} }], usage: { prompt_tokens: 5, completion_tokens: 1 } };
    }
    getActiveModelConfigMock.mockReturnValue({
      provider: 'glm' as const,
      protocol: 'openai' as const,
      model: 'glm-5.3',
      apiKey: 'glm-key',
      baseURL: 'https://open.bigmodel.cn/api/paas/v4',
    });
    openAIChatCreateMock.mockResolvedValue(stream());

    await getActiveLLMCaller({ disableDeepSeekThinking: true, role: 'samples' }).chatWithTools([], [], undefined, undefined, undefined, false);

    const classifyBody = openAIChatCreateMock.mock.calls[0][0] as Record<string, unknown>;
    expect(classifyBody).toEqual(expect.objectContaining({
      thinking: { type: 'enabled' },
      reasoning_effort: 'low',
    }));
  });
});

describe('Router and Session integration', () => {
  const humming: HummingAttachment = {
    ...hummingAttachment(),
    trimStartSeconds: 0.25,
    transcription: {
      engine: 'audio-llm', modelVersion: 'test-transcriber', preprocessingVersion: HUMMING_AGENT_PREPROCESSING_VERSION,
      modelRhythm: { bpm: 100, timeSignature: '4/4' },
      notes: [{ pitchMidi: 61, startSeconds: 0, durationSeconds: 0.5 }], warnings: [],
    },
  };

  function editTask(needsSynthesis = false) {
    return { instruction: 'Lower the kick gain only.', needsSynthesis };
  }

  function request(text: string, over: Partial<ConversationRequest> = {}): ConversationRequest {
    return {
      text,
      ref: { sessionId: 'session-1', turnId: 'turn-1', messageId: 'message-1' },
      current: { code: 's("bd").gain(0.8)', revisionId: 'rev-current' },
      previous: { code: 's("bd").gain(1)', revisionId: 'rev-previous' },
      signal: new AbortController().signal,
      ...over,
    };
  }

  function respond(text: string, name?: string, args?: unknown) {
    return {
      on: vi.fn(),
      finalMessage: async () => ({
        content: [
          ...(text ? [{ type: 'text', text }] : []),
          ...(name ? [{ type: 'tool_use', id: 'call-1', name, input: args }] : []),
        ],
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
    };
  }

  beforeEach(() => {
    runAgentLoopMock.mockReset().mockResolvedValue({
      code: 's("bd").gain(0.4)', explanation: 'Lowered the kick', iterations: 1, committed: true,
    });
    getActiveModelConfigMock.mockReturnValue({ ...officialModelConfig, provider: 'anthropic', protocol: 'anthropic' });
    anthropicStreamMock.mockReset();
  });

  it('shows native Codex Agent sources in ordinary progress, persists refs, and hides the duplicate search schema', async () => {
    const { CodexResearch } = await import('../codex-research');
    const visible = vi.fn();
    const save = vi.fn();
    const onFindings = vi.fn();
    const sources = [{ url: 'https://example.com/2', title: 'Second' }, { url: 'https://example.com/1', title: 'First' }];
    const record = { query: '江南', sources, answer: 'Two scores.' };
    const id = 'a'.repeat(64);
    const input = request('Find sheet music online', {
      onProgress: visible, onFindings,
      nativeRouter: phase => ({ managesRouterRequest: true, async chatWithTools(_messages, tools) {
        if (phase === 'decision') {
          const names = tools.map(tool => tool.function.name);
          expect(names).toEqual(expect.arrayContaining(['readWebPage', 'readImage', 'readResearch']));
          expect(names).not.toContain('webSearch');
          input.codexResearch!.receive({ type: 'researchStatus', action: 'search', phase: 'started' }, 'router');
          for (const cached of [false, true]) input.codexResearch!.receive({
            type: 'research', action: 'search', record, cached, id, durationMs: 10,
          }, 'router');
        }
        return { toolCalls: [], content: phase === 'progress'
          ? '[{"index":0,"title":"Search","detail":"Two scores."}]' : 'Found two scores.' };
      } }),
    });
    input.codexResearch = new CodexResearch(input, [], save);
    input.codexResearch.scope.web = true;
    await runConversationTurn(input);
    expect(visible).toHaveBeenCalledWith({ kind: 'router_stage', stage: 'web' });
    expect(visible).toHaveBeenCalledWith({ kind: 'router_progress', entry: expect.objectContaining({ sources }) });
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith([{ id, sessionId: input.ref.sessionId }]);
    expect(onFindings).toHaveBeenCalledWith({ webResearch: [record] });
  });

  it('wakes the native Router while Session is still writing and hands it the actual receipt', async () => {
    const phases: string[] = [];
    const visible = vi.fn();
    const input = request('Quieter kick please', {
      onProgress: visible,
      nativeRouter: phase => ({ async chatWithTools(messages) {
        phases.push(phase);
        if (phase === 'decision') return { content: null, toolCalls: [
          { name: 'executeSession', id: 'delegate', arguments: JSON.stringify(editTask()) },
        ] };
        const payload = JSON.parse(String(messages.at(-1)?.content));
        if (phase === 'progress') {
          expect(payload.events[0].facts).toEqual({ action: 'kick lowered' });
          return { toolCalls: [], content: '[{"index":0,"title":"Kick","detail":"Softer kick."}]' };
        }
        expect(payload.sessionResult).toMatchObject({ playback: 'played', implementationNote: 'Reduced gain.' });
        return { toolCalls: [], content: 'Done.' };
      } }),
      executeSession: async ({ onProgress }) => {
        onProgress?.({ kind: 'session_progress', entry: { kind: 'operation', facts: { action: 'kick lowered' } } });
        await vi.waitFor(() => expect(visible).toHaveBeenCalledWith({
          kind: 'router_progress', entry: expect.objectContaining({ detail: 'Softer kick.' }),
        }));
        return { code: 's("bd").gain(0.4)', committed: true, iterations: 1, explanation: 'Reduced gain.' };
      },
    });
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const result = await runConversationTurn(input).then(turn => {
      // One narration batch and one shared deadline for finishing the turn.
      expect(timeout).toHaveBeenCalledWith(5500);
      expect(timeout).toHaveBeenCalledWith(6000);
      return turn;
    }).finally(() => timeout.mockRestore());
    if (result.kind !== 'execute' || !result.synthesize) throw Error('Missing Router synthesis');
    expect(phases).toEqual(['decision', 'progress']);
    expect(await result.synthesize({ ref: input.ref, status: 'saved', playback: 'played' })).toBe('Done.');
    expect(phases).toEqual(['decision', 'progress', 'delivery']);
    expect(anthropicStreamMock).not.toHaveBeenCalled();
    expect(runAgentLoopMock).not.toHaveBeenCalled();
  });

  it('delegates only the music step and synthesizes from the native handoff and actual receipt', async () => {
    anthropicStreamMock.mockReturnValueOnce(respond('', 'executeSession', editTask()))
      .mockReturnValueOnce(respond('The kick is softer.'));
    const executeSession = vi.fn().mockResolvedValue({ code: 's("bd").gain(0.4)', committed: true,
      iterations: 1, explanation: 'Kick gain reduced.' });
    const result = await runConversationTurn(request('Quieter kick please', { executeSession }));
    expect(runAgentLoopMock).not.toHaveBeenCalled();
    expect(executeSession).toHaveBeenCalledOnce();
    expect(JSON.parse(executeSession.mock.calls[0][0].instruction)).toMatchObject({
      task: editTask().instruction, userRequest: 'Quieter kick please', baselineRevision: 'rev-current',
    });
    if (result.kind !== 'execute' || !result.synthesize) throw Error('Missing Router synthesis');
    expect(result.status).toBe('candidate');
    expect(anthropicStreamMock).toHaveBeenCalledOnce();
    expect(await result.synthesize({ ref: request('').ref, status: 'saved', playback: 'played' })).toBe('The kick is softer.');
    const payload = JSON.parse(anthropicStreamMock.mock.calls.at(-1)![0].messages.at(-1).content);
    expect(payload.sessionResult).toMatchObject({ implementationNote: 'Kick gain reduced.', playback: 'played' });
  });

  it('uses the language captured at submission only as fallback and still respects a Router decision', async () => {
    vi.mocked(isZh).mockReturnValue(false);
    anthropicStreamMock.mockReturnValueOnce(respond('', 'executeSession', editTask()))
      .mockReturnValueOnce(respond('', 'executeSession', { ...editTask(), replyLanguage: 'ja' }));
    const fallback = await runConversationTurn(request('1', { uiLanguage: 'zh' }));
    const explicit = await runConversationTurn(request('2', { uiLanguage: 'zh' }));
    expect(fallback.replyLanguage).toBe('zh');
    expect(explicit.replyLanguage).toBe('ja');
    expect(anthropicStreamMock).toHaveBeenCalledTimes(2);
  });

  it('previews a split OpenAI delegation field before completion without starting Session or an extra request', async () => {
    vi.useFakeTimers();
    try {
      getActiveModelConfigMock.mockReturnValue(officialModelConfig);
      const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
      const preview = vi.fn();
      const decided = vi.fn();
      const stages: string[] = [];
      async function* stream() {
        await wait(150);
        yield { choices: [{ delta: { tool_calls: [{ index: 0, id: 'a', function: {
          name: 'executeSession', arguments: '{"replyLanguage":"zh',
        } }] } }] };
        await wait(100);
        yield { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '","instruction":"' } }] } }] };
        await wait(1488);
        yield { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'edit","needsSynthesis":false}' } }] } }] };
      }
      openAIChatCreateMock.mockReset().mockResolvedValueOnce(stream());
      const turn = runConversationTurn(request('edit', {
        onLanguagePreview: preview,
        onReplyLanguage: decided,
        onProgress: event => { if (event.kind === 'router_stage') stages.push(event.stage); },
      }));
      await vi.advanceTimersByTimeAsync(249);
      expect(preview).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(preview.mock.calls).toEqual([['zh']]);
      expect(decided).not.toHaveBeenCalled();
      expect(stages).toEqual(['routing']);
      expect(runAgentLoopMock).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1488);
      expect(await turn).toMatchObject({ kind: 'execute', replyLanguage: 'zh' });
      expect(decided.mock.calls).toEqual([['zh']]);
      expect(stages).toEqual(['routing', 'structure']);
      expect(openAIChatCreateMock).toHaveBeenCalledOnce();
      expect(runAgentLoopMock).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('uses an Anthropic header during routing without exposing the draft or replacing the final tool language', async () => {
    const preview = vi.fn();
    const decided = vi.fn();
    const route = respond('replyLanguage: en\nDraft', 'executeSession', { replyLanguage: 'en', ...editTask() });
    route.on.mockImplementation((event, callback) => {
      if (event === 'text') {
        callback('replyLanguage: e');
        callback('n\nDraft');
        expect(preview.mock.calls).toEqual([['en']]);
        expect(decided).not.toHaveBeenCalled();
      }
    });
    anthropicStreamMock.mockReturnValueOnce(route);
    const turn = await runConversationTurn(request('edit', { onLanguagePreview: preview, onReplyLanguage: decided }));
    expect(turn.replyLanguage).toBe('en');
    expect(decided.mock.calls).toEqual([['en']]);
    expect(anthropicStreamMock).toHaveBeenCalledOnce();
  });

  it.each([
    ['A段降半音', 'zh'],
    ['回答用英语，降低鼓音量', 'en'],
    ['Please reply in Chinese and lower the kick', 'zh'],
    ['Lower the kick', 'en'],
    ['Make a song inspired by 江南', 'en'],
    ['Make a song with 中国风', 'en'],
    ['Add more bass，增强节奏感', 'en'],
    ['Please arrange 《夜空中最亮的星》', 'en'],
    ['把 bass 和 kick 调轻一点', 'zh'],
    ['帮我做一首 Lo-fi hip hop 音乐', 'zh'],
    ['请改编 “Fly Me to the Moon”', 'zh'],
  ])('propagates the mocked Router decision for %s independently of UI', async (text, expected) => {
    vi.mocked(isZh).mockReturnValue(expected === 'en');
    try {
      anthropicStreamMock.mockReturnValueOnce(respond('', 'executeSession', { ...editTask(true), replyLanguage: expected }))
        .mockReturnValueOnce(respond('Done.'));
      const onReplyLanguage = vi.fn();
      const input = request(text, {
        onReplyLanguage,
        history: [{ role: 'assistant', content: '之前的回复' }],
      });
      const turn = await runConversationTurn(input);
      if (turn.kind !== 'execute' || !turn.synthesize) throw new Error('Expected synthesis');
      await turn.synthesize({ ref: input.ref, revisionId: 'rev-new', status: 'saved', playback: 'played' });
      const [route, reply] = anthropicStreamMock.mock.calls.map(([payload]) => payload.system);
      expect(route).toContain(expected === 'en' ? '分步创作' : 'Stepwise composition');
      expect(turn.replyLanguage).toBe(expected);
      expect(onReplyLanguage).toHaveBeenCalledOnce();
      expect(onReplyLanguage).toHaveBeenCalledWith(expected);
      expect(onReplyLanguage.mock.invocationCallOrder[0]).toBeLessThan(runAgentLoopMock.mock.invocationCallOrder[0]);
      expect(anthropicStreamMock).toHaveBeenCalledTimes(2);
      expect(runAgentLoopMock.mock.calls[0][0].locale).toBe(expected);
      expect(reply).toContain('replyLanguage');
      expect(JSON.parse(runAgentLoopMock.mock.calls[0][0].preparedUserContent).replyLanguage).toBe(expected);
    } finally {
      vi.mocked(isZh).mockReturnValue(false);
    }
  });

  it.each(['2', '就按第二种来', 'Write out this melody', ''])('passes history and attachment context to Router for %s', async text => {
    const humming = text === 'Write out this melody' ? hummingRecording() : undefined;
    const images = text ? undefined : [{ id: 'a', name: 'a.png', path: 'a', size: 1, width: 1, height: 1, mimeType: 'image/png' }];
    anthropicStreamMock.mockReturnValueOnce(respond('replyLanguage: ja\nはい。')).mockReturnValueOnce(respond('了解です。'));
    const turn = await runConversationTurn(request(text, {
      history: [{ role: 'assistant', content: 'どちらにしますか？' }], humming, images,
    }));
    expect(turn).toMatchObject({ replyLanguage: 'ja', text: '了解です。' });
    expect(anthropicStreamMock).toHaveBeenCalledTimes(2);
    const [first, final] = anthropicStreamMock.mock.calls.map(([payload]) => payload);
    expect(JSON.stringify(first.messages)).toContain('どちらにしますか？');
    const session = JSON.parse(first.messages.at(-1).content).session;
    expect(session.uiLanguage).toBe('en');
    if (humming) expect(session.defaultHummingInstruction).toBe(true);
    if (images) expect(session.images).toHaveLength(1);
    const input = JSON.parse(final.messages.at(-1).content);
    expect(input.replyLanguage).toBe('ja');
    expect(input.sessionResult.conversationDraft).toBe('はい。');
  });

  it('keeps the session brief and synthesis in a third language with an English template', async () => {
    anthropicStreamMock.mockReturnValueOnce(respond('', 'executeSession', { ...editTask(true), replyLanguage: 'fr' }))
      .mockReturnValueOnce(respond('Terminé.'));
    const input = request('请用法语回答');
    const turn = await runConversationTurn(input);
    if (turn.kind !== 'execute' || !turn.synthesize) throw new Error('Expected synthesis');
    expect(turn.replyLanguage).toBe('fr');
    const options = runAgentLoopMock.mock.calls[0][0];
    expect(options.locale).toBe('en');
    expect(JSON.parse(options.preparedUserContent).replyLanguage).toBe('fr');
    await turn.synthesize({ ref: input.ref, status: 'saved', playback: 'played' });
    expect(JSON.parse(anthropicStreamMock.mock.calls[1][0].messages.at(-1).content).replyLanguage).toBe('fr');
  });

  it('styles a direct reply after neutral routing and never calls the music loop', async () => {
    anthropicStreamMock.mockReturnValueOnce(respond('The melody would feel closer.'))
      .mockReturnValueOnce(respond('The melody would feel closer.'));
    await expect(runConversationTurn(request('What if the drums were quieter?'))).resolves.toEqual({
      kind: 'reply', replyLanguage: 'en', route: 'reply', text: 'The melody would feel closer.',
    });
    expect(anthropicStreamMock).toHaveBeenCalledTimes(2);
    expect(anthropicStreamMock.mock.calls[0][0].system).not.toContain('Nocturne');
    expect(anthropicStreamMock.mock.calls[1][0].system).toContain('Nocturne');
    expect(anthropicStreamMock.mock.calls[1][0].system).toContain('CUSTOM_PERSONA');
    expect(runAgentLoopMock).not.toHaveBeenCalled();
  });

  it('renders the selected order directly and carries only the latest preview menu into another batch', async () => {
    const candidates = [{ variantId: 'abc123', sound: 'keys:2', label: 'Warm', reason: 'Wooden attack' },
      { variantId: 'abc456', sound: 'keys:1', label: 'Bright' }];
    const auditionSession = vi.fn(async () => ({ status: 'ready' as const, candidates }));
    const phases: string[] = [];
    const result = await runConversationTurn(request('More like these', {
      current: { code: 'note("c3 e3 g3")' }, auditionSession,
      history: [{ role: 'assistant', content: '{Old@sample:old}' },
        { role: 'user', content: 'Show me acoustic pianos' },
        { role: 'assistant', content: '{First@sample:p1} {Second@sample:p2}' }],
      nativeRouter: phase => ({ async chatWithTools() {
        phases.push(phase);
        return { content: null, toolCalls: [
          { name: 'inspectSession', id: 'preview', arguments: JSON.stringify({ question: 'keys', includeSoundCandidates: true,
            different: true, useCurrentPiece: true }) },
        ] };
      } }),
    }));
    expect(phases).toEqual(['decision']);
    expect(auditionSession).toHaveBeenCalledOnce();
    expect(auditionSession).toHaveBeenCalledWith(expect.objectContaining({
      userRequest: 'More like these', previous: ['p1', 'p2'], targetMidi: 52,
      evidence: expect.objectContaining({ previousRequest: 'Show me acoustic pianos' }),
      query: { different: true, useCurrentPiece: true },
    }));
    expect(result).toMatchObject({ kind: 'reply', text: '1. {Warm@sample:abc123} — Wooden attack\n2. {Bright@sample:abc456}' });
  });

  it('keeps ordinary Codex Agent inspections out of the picker', async () => {
    const auditionSession = vi.fn();
    anthropicStreamMock.mockReturnValueOnce(respond('', 'inspectSession', { question: 'Compare versions' }))
      .mockReturnValueOnce(respond('Quieter.'));
    await runConversationTurn(request('Compare', { auditionSession }));
    expect(auditionSession).not.toHaveBeenCalled();
  });

  it('routes an ungrounded audition draft through the catalog before replying', async () => {
    const text = '主音旋律的音色我想换下，再提供几个选择';
    const variantId = 'cd'.repeat(32);
    loadSampleCatalogMock.mockResolvedValueOnce({
      schemaVersion: 1,
      samples: [{ key: 'gm_epiano1', aliases: [], summary: 'Electric piano', variants: [
        { id: variantId, index: 0, playback: 's("gm_epiano1:0")', rootNote: null, features: null },
      ] }],
    });
    anthropicStreamMock
      .mockReturnValueOnce(respond('点开听 {轻微颤音锯齿@sample:invented}'))
      .mockReturnValueOnce(respond('', 'readSampleDetails', { names: ['gm_epiano1'] }))
      .mockReturnValueOnce(respond('', 'returnCandidates', { results: [{ id: 'audition', variantIds: ['v1'] }] }))
      .mockReturnValueOnce(respond(`试试 {柔和电钢琴@sample:${variantId}}。`));

    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ gm_epiano1: 'Electric piano' }) })));
    try {
      await expect(runConversationTurn(request(text))).resolves.toEqual({
        kind: 'reply', replyLanguage: 'en', route: 'inspect', text: `试试 {柔和电钢琴@sample:${variantId}}。`,
      });
      expect(JSON.stringify(anthropicStreamMock.mock.calls[1][0].messages)).toContain(text);
      expect(JSON.stringify(anthropicStreamMock.mock.calls[3][0].messages)).not.toContain('invented');
      expect(runAgentLoopMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('offers verified catalog sounds in prose and applies the same variant when the user names one', async () => {
    const variantId = 'abababababab';
    const openHat = { id: variantId, index: 2, playback: 's("oh:2")', rootNote: null, articulation: null, features: null };
    const catalog = { schemaVersion: 1, samples: [{ key: 'oh', aliases: [], category: 'hi-hat', summary: 'short open hat', variants: [openHat] }] };
    loadSampleCatalogMock.mockResolvedValueOnce(catalog).mockResolvedValueOnce(catalog);
    const label = `{短尾开镲@sample:${variantId}}`;
    anthropicStreamMock.mockReturnValueOnce(respond('', 'inspectSession', { question: 'Short, light hi-hat', includeSoundCandidates: true }))
      .mockReturnValueOnce(respond('', 'readSampleDetails', { names: ['oh'] }))
      .mockReturnValueOnce(respond('', 'returnCandidates', { results: [{ id: 'audition', variantIds: ['v1'] }] }))
      .mockReturnValueOnce(respond('试试 {短尾开镲@sample:c1}。{沙锤@sample:invented} 也可以作为方向。\n\n[[options]]\n- 换开镲'));

    vi.stubGlobal('fetch', vi.fn(async (url: string) => ({ ok: true,
      json: async () => url.endsWith('/guide.json') ? { oh: 'short open hat' } : {},
    })));
    try {
      const offer = await runConversationTurn(request('踩镲的声音不好听，给几个选择'));
      expect(offer).toEqual({ kind: 'reply', replyLanguage: 'en', route: 'inspect', text: `试试 ${label}。沙锤 也可以作为方向。` });
      expect(String(anthropicStreamMock.mock.calls[3][0].messages[0].content)).toContain('"variantId":"c1"');
      expect(JSON.stringify(anthropicStreamMock.mock.calls[3][0].messages)).not.toContain(variantId);
      expect(runAgentLoopMock).not.toHaveBeenCalled();

      anthropicStreamMock.mockReturnValueOnce(respond('', 'executeSession', {
        ...editTask(), instruction: 'Replace the hi-hat with the short open hat.', sampleCandidateId: 's1',
      }));
      runAgentLoopMock.mockResolvedValueOnce({ code: openHat.playback, explanation: 'Changed the hi-hat', iterations: 1, committed: true });
      const result = await runConversationTurn(request('用刚才那个短尾开镲', {
        history: [{ role: 'assistant', content: offer.kind === 'reply' ? offer.text : '' }],
      }));
      expect(JSON.stringify(anthropicStreamMock.mock.calls[4][0].messages)).toContain('{短尾开镲@sample:s1}');
      expect(JSON.stringify(anthropicStreamMock.mock.calls[4][0].messages)).not.toContain(variantId);
      expect(result).toMatchObject({ kind: 'execute', result: { committed: true, code: openHat.playback } });
      const brief = JSON.parse(runAgentLoopMock.mock.calls[0][0].instruction);
      expect(brief.selectedSound).toMatchObject({ variantId, playback: openHat.playback, scoreVoiceSound: 'oh:2' });
      expect(runAgentLoopMock.mock.calls[0][0].selectedSound).toMatchObject({ sound: 'oh', variant: 2 });
      expect(anthropicStreamMock).toHaveBeenCalledTimes(5);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('does not edit the score if Router references a candidate it did not offer', async () => {
    anthropicStreamMock.mockReturnValueOnce(respond('', 'executeSession', { ...editTask(), sampleCandidateId: 'invented' }));
    await expect(runConversationTurn(request('Use that one', {
      history: [{ role: 'user', content: '{made up@sample:invented}' }],
    }))).resolves.toMatchObject({ kind: 'reply', route: 'reply' });
    expect(runAgentLoopMock).not.toHaveBeenCalled();
  });

  describe('humming', () => {
    const recording = hummingRecording();
    beforeEach(() => {
      readHummingTakeMock.mockReset().mockResolvedValue(humming);
    });

    it('lets Router read this message\'s takes, keeps the reading on the message and answers from it', async () => {
      anthropicStreamMock.mockReturnValueOnce(respond('', 'readHumming', {}))
        .mockReturnValueOnce(respond('The note is C sharp.'))
        .mockReturnValueOnce(respond('You hummed C♯4.'));
      const onHummingRead = vi.fn();
      await expect(runConversationTurn(request('What pitch did I hum?', {
        humming: recording, ownerKey: 'user:me', onHummingRead,
      }))).resolves.toMatchObject({ kind: 'reply', text: 'You hummed C♯4.' });

      const first = anthropicStreamMock.mock.calls[0][0];
      expect(first.tools.map((tool: { name: string }) => tool.name)).toContain('readHumming');
      const routed = JSON.parse(first.messages.at(-1).content);
      expect(routed.message).toContain('[attached humming takes #1]');
      expect(routed.session.hummingTakes).toEqual([{ number: 1, from: 'this message', durationSeconds: 5, read: false }]);
      expect(JSON.stringify(first.messages)).not.toContain('C#4');
      expect(readHummingTakeMock).toHaveBeenCalledWith(recording, 'user:me', expect.any(AbortSignal), undefined);
      expect(onHummingRead).toHaveBeenCalledWith('message-1', humming);
      // Router decides from a summary; note timing stays with the Session brief.
      const reading = anthropicStreamMock.mock.calls[1][0].messages.at(-1).content[0].content;
      expect(reading).toContain('take #1: ~100 BPM; 4/4; 1 notes over 4.1 s, range C#4; opens C#4');
      expect(reading).not.toContain('start_seconds');
      const answer = JSON.stringify(anthropicStreamMock.mock.calls[2][0].messages);
      expect(answer).toContain('hummingReadings');
      expect(answer).not.toContain('start_seconds');
      expect(runAgentLoopMock).not.toHaveBeenCalled();
    });

    it.each([false, true])('reports native waveform estimates once unless already transcribed (read=%s)', async read => {
      const onProgress = vi.fn();
      const facts: unknown[] = [];
      let decisions = 0;
      await runConversationTurn(request('Play my humming', {
        ownerKey: 'user:me', humming: recording, onProgress,
        earlierHumming: [{ messageId: 'previous', humming: { ...recording, id: 'earlier' } }],
        nativeRouter: phase => ({ async chatWithTools(messages) {
          if (phase === 'progress') {
            const { events } = JSON.parse(String(messages.at(-1)?.content));
            for (const event of events) facts.push(event.facts);
            return { content: '[{"index":0,"title":"识别哼唱","detail":"音高有些不确定。"}]', toolCalls: [] };
          }
          return { content: null, toolCalls: [read && decisions++ === 0
            ? { name: 'readHumming', id: 'read', arguments: '{"takes":[2]}' }
            : { name: 'executeSession', id: 'write', arguments: JSON.stringify(editTask()) }] };
        } }),
        executeSession: async ({ onProgress }) => {
          onProgress?.({ kind: 'humming_waveform', takes: [{ recordingSeconds: 4.4, estimate: {
            startSeconds: 0.89, lowestMidi: 43, highestMidi: 47, openingMidi: [43, 45, 47], uncertain: true,
          } }] });
          return { code: 's("piano")', committed: true, iterations: 1, explanation: 'Piano' };
        },
      }));
      expect(readHummingTakeMock).toHaveBeenCalledTimes(read ? 1 : 0);
      expect(facts).toHaveLength(1);
      expect(facts[0]).toMatchObject(read ? { action: 'transcribe humming' } : {
        action: 'analyzeHummingWaveform', takes: [{ take: 2, recordingSeconds: 4.4, waveformEstimate: {
          openingPitches: ['G2', 'A2', 'B2'], lowestPitch: 'G2', highestPitch: 'B2', startSeconds: 0.89, uncertain: true,
        } }],
      });
      expect(onProgress).toHaveBeenCalledWith({ kind: 'router_progress', entry: expect.objectContaining({
        toolAction: read ? 'transcribe humming' : 'analyzeHummingWaveform',
      }) });
    });

    it('shares one transcription across the native Router, Session brief and repeated Session reads', async () => {
      let decisions = 0;
      const onHummingRead = vi.fn();
      const result = await runConversationTurn(request('Arrange my earlier melody', {
        ownerKey: 'user:me', earlierHumming: [{ messageId: 'previous', humming: recording }], onHummingRead,
        nativeRouter: () => ({ async chatWithTools() {
          return { content: null, toolCalls: [decisions++ === 0
            ? { name: 'readHumming', id: 'read', arguments: '{"takes":[1]}' }
            : { name: 'executeSession', id: 'write', arguments: JSON.stringify(editTask()) }] };
        } }),
        executeSession: async ({ instruction, readers }) => {
          const brief = JSON.parse(instruction);
          expect(brief.hummingReadings.takes[0]).toMatchObject({ take: 1, notes: [{ pitch: 'C#4' }] });
          const read = () => readers!.read('readHumming', { takes: [1] }).then(JSON.parse);
          expect(await Promise.all([read(), read()])).toEqual([brief.hummingReadings, brief.hummingReadings]);
          return { code: 's("bd")', committed: true, iterations: 1, explanation: 'Added drums.' };
        },
      }));
      expect(result.kind).toBe('execute');
      expect(onHummingRead).toHaveBeenCalledOnce();
      expect(onHummingRead).toHaveBeenCalledWith('previous', humming);
      expect(readHummingTakeMock).toHaveBeenCalledOnce();
    });

    it('lets Session read the full take when Router delegates without reading', async () => {
      anthropicStreamMock.mockReturnValueOnce(respond('', 'executeSession', editTask()));
      runAgentLoopMock.mockImplementationOnce(async (options: RunAgentOptions) => {
        const brief = JSON.parse(String(options.preparedUserContent));
        expect(brief.userRequest).toBe('Play what I hummed');
        expect(brief.hummingTakes).toEqual([expect.objectContaining({ number: 1, from: 'this message' })]);
        expect(readHummingTakeMock).not.toHaveBeenCalled();
        const reading = JSON.parse(await options.readers!.read('readHumming', { takes: [1] }));
        expect(reading.takes).toEqual([expect.objectContaining({
          take: 1, notes: [expect.objectContaining({ pitch: 'C#4', start_seconds: 0.25 })],
        })]);
        expect(reading.guidance).toContain('as counts of grid slots, and omit @1');
        return { code: 's("bd").gain(0.4)', explanation: '', iterations: 1, committed: true };
      });
      await runConversationTurn(request('Play what I hummed', { humming: recording, ownerKey: 'user:me' }));
      expect(readHummingTakeMock).toHaveBeenCalledOnce();
    });

    it('offers an earlier message\'s takes and reads them only when Router asks', async () => {
      anthropicStreamMock.mockReturnValueOnce(respond('', 'readHumming', { takes: [1] }))
        .mockReturnValueOnce(respond('', 'executeSession', editTask()));
      const onHummingRead = vi.fn();
      await runConversationTurn(request('Put a bass under the tune I hummed before', {
        ownerKey: 'user:me', onHummingRead, earlierHumming: [{ messageId: 'user-0', humming: recording }],
      }));
      const session = JSON.parse(anthropicStreamMock.mock.calls[0][0].messages.at(-1).content).session;
      expect(session.hummingTakes).toEqual([{ number: 1, from: 'an earlier message', durationSeconds: 5, read: false }]);
      expect(onHummingRead).toHaveBeenCalledWith('user-0', humming);
      expect(JSON.parse(String(runAgentLoopMock.mock.calls[0][0].preparedUserContent)).hummingReadings.takes)
        .toHaveLength(1);
    });

    it('shows earlier takes in history as numbered summaries, without their note data', async () => {
      anthropicStreamMock.mockReturnValueOnce(respond('Sounds good.')).mockReturnValueOnce(respond('Sounds good.'));
      await runConversationTurn(request('Nice?', { ownerKey: 'user:me',
        history: [{ role: 'user', content: 'hum', humming }, { role: 'assistant', content: 'Done.' }],
        earlierHumming: [{ messageId: 'user-0', humming }] }));
      const messages = anthropicStreamMock.mock.calls[0][0].messages;
      expect(messages[0].content).toBe('hum\n\n[hummed recording, one take (#1)\n take #1: ~100 BPM; 4/4; 1 notes over 4.1 s, range C#4; opens C#4]');
      expect(JSON.stringify(messages)).not.toContain('start_seconds');
    });

    it('does not offer the tool when the recordings cannot be read on this device', async () => {
      anthropicStreamMock.mockReturnValueOnce(respond('Send it again from this device.'))
        .mockReturnValueOnce(respond('Send it again from this device.'));
      await runConversationTurn(request('What did I hum?', { humming: recording }));
      const first = anthropicStreamMock.mock.calls[0][0];
      expect(first.tools.map((tool: { name: string }) => tool.name)).not.toContain('readHumming');
      expect(JSON.parse(first.messages.at(-1).content).message).toContain('[attached humming, which cannot be read on this device]');
      expect(readHummingTakeMock).not.toHaveBeenCalled();
    });
  });

  it('loads the full built-in persona only for the user-facing reply to a greeting', async () => {
    getActivePersonaSyncMock.mockReturnValueOnce({ id: 'oddenova', name: 'oddeNova' });
    vi.mocked(isZh).mockReturnValueOnce(true);
    const draft = '你好！现在还没有任何编曲内容。';
    const reply = '你好呀。我是 oddeNova。我在这里，听你说。';
    anthropicStreamMock.mockReturnValueOnce(respond(draft)).mockReturnValueOnce(respond(reply));

    await expect(runConversationTurn(request('你好', {
      current: { code: '', revisionId: 'rev-empty' },
    }))).resolves.toEqual({ kind: 'reply', replyLanguage: 'zh', route: 'reply', text: reply });

    expect(buildPersonaBlock).toHaveBeenLastCalledWith('zh');
    expect(anthropicStreamMock).toHaveBeenCalledTimes(2);
    const [route, answer] = anthropicStreamMock.mock.calls.map(([payload]) => payload);
    expect(route.system).not.toContain('BUILTIN_PERSONA');
    expect(answer.system).toContain('BUILTIN_PERSONA');
    expect(answer.tools).toBeUndefined();
    expect(runAgentLoopMock).not.toHaveBeenCalled();
  });

  it('streams only the user-facing Router reply', async () => {
    const draft = respond('Neutral draft');
    const reply = respond('Hello there.');
    reply.on.mockImplementation((event, listener) => {
      if (event === 'text') {
        listener('Hello');
        listener(' there.');
      }
    });
    anthropicStreamMock.mockReturnValueOnce(draft).mockReturnValueOnce(reply);
    const onProgress = vi.fn();

    await expect(runConversationTurn(request('Hi', { onProgress }))).resolves.toMatchObject({
      kind: 'reply', text: 'Hello there.',
    });
    expect(draft.on).not.toHaveBeenCalledWith('text', expect.any(Function));
    expect(onProgress.mock.calls[0][0]).toEqual({ kind: 'router_stage', stage: 'routing' });
    expect(onProgress.mock.calls.map(([event]) => event).filter(event => event.kind.startsWith('router_reply_'))).toEqual([
      { kind: 'router_reply_delta', delta: 'Hello' },
      { kind: 'router_reply_delta', delta: ' there.' },
      { kind: 'router_reply_complete', text: 'Hello there.' },
    ]);
  });

  it('executes a picked option that Router first answered by asking for confirmation', async () => {
    anthropicStreamMock.mockReturnValueOnce(respond('你选的是把弦乐提前半拍，确认一下？'))
      .mockReturnValueOnce(respond('', 'executeSession', editTask()));
    await expect(runConversationTurn(request('把第 20 小节第 4 拍的弦乐重入提前半拍', { entryPoint: 'suggestion' })))
      .resolves.toMatchObject({ kind: 'execute', result: { committed: true } });
    expect(anthropicStreamMock).toHaveBeenCalledTimes(2);
    const recheck = anthropicStreamMock.mock.calls[1][0].messages;
    expect(JSON.stringify(recheck.at(-2))).toContain('确认一下');
    expect(JSON.stringify(recheck.at(-1))).toContain('choice is already made');
    expect(runAgentLoopMock).toHaveBeenCalledOnce();
  });

  it('keeps a direct reply to a picked option that is a question after one recheck', async () => {
    anthropicStreamMock.mockReturnValueOnce(respond('The chorus is bars 9–16.'))
      .mockReturnValueOnce(respond('The chorus is bars 9–16.'))
      .mockReturnValueOnce(respond('The chorus is bars 9–16.'));
    await expect(runConversationTurn(request('Where is the chorus?', { entryPoint: 'suggestion' })))
      .resolves.toMatchObject({ kind: 'reply', route: 'reply' });
    expect(anthropicStreamMock).toHaveBeenCalledTimes(3);
    expect(runAgentLoopMock).not.toHaveBeenCalled();
  });

  it('does not recheck a typed message that Router answers directly', async () => {
    anthropicStreamMock.mockReturnValueOnce(respond('It would feel lighter.'))
      .mockReturnValueOnce(respond('It would feel lighter.'));
    await runConversationTurn(request('What if the drums were quieter?', { entryPoint: 'text' }));
    expect(anthropicStreamMock).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(anthropicStreamMock.mock.calls[1][0].messages)).not.toContain('choice is already made');
  });

  it('passes the Router brief, original request and recent context to Session', async () => {
    anthropicStreamMock.mockReturnValueOnce(respond('', 'executeSession', editTask()));
    const text = '把鼓调轻一点';
    const history: ConversationTurn[] = [{ role: 'assistant', content: '鼓使用底鼓音色。' }];
    await expect(runConversationTurn(request(text, { history }))).resolves.toMatchObject({
      kind: 'execute', result: { committed: true }, synthesize: undefined,
    });
    expect(anthropicStreamMock).toHaveBeenCalledOnce();
    expect(runAgentLoopMock).toHaveBeenCalledOnce();
    expect(runAgentLoopMock).toHaveBeenCalledWith(expect.objectContaining({
      instruction: expect.stringContaining('Lower the kick gain only.'),
      preparedUserContent: expect.stringContaining(text),
      initialCode: 's("bd").gain(0.8)', preparedHistory: history, enableThinking: true,
      systemPrompt: expect.not.stringContaining('Nocturne'),
    }));
  });

  it.each(['deepseek', 'official'] as const)('runs a %s Session that thinks only in writing rounds, at the selected level', async provider => {
    getActiveModelConfigMock.mockReturnValue({ ...officialModelConfig, provider, model: 'deepseek-flash' });
    getSelectedThinkingLevelMock.mockReturnValue('high');
    const stream = (delta: object) => (async function* () { yield { choices: [{ delta }] }; })();
    openAIChatCreateMock.mockReset().mockResolvedValueOnce(stream({ tool_calls: [{
      index: 0, id: 'route', function: { name: 'executeSession', arguments: JSON.stringify(editTask()) },
    }] }));
    await runConversationTurn(request('把鼓调轻一点'));
    const { llm, enableThinking, thinkingRounds, thinkingLevel } = runAgentLoopMock.mock.calls[0][0] as RunAgentOptions;
    expect({ enableThinking, thinkingRounds, thinkingLevel }).toEqual({ enableThinking: true, thinkingRounds: 'writing', thinkingLevel: 'high' });
    openAIChatCreateMock.mockResolvedValueOnce(stream({ content: 'done' })).mockResolvedValueOnce(stream({ content: 'done' }));
    await llm.chatWithTools([], [], undefined, undefined, undefined, false);
    await llm.chatWithTools([], [], undefined, undefined, undefined, true, 'high');
    const [lookup, writing] = openAIChatCreateMock.mock.calls.slice(-2).map(([body]) => body);
    expect(lookup.thinking).toEqual({ type: 'disabled' });
    expect(lookup).not.toHaveProperty('reasoning_effort');
    expect(writing).toMatchObject({ thinking: { type: 'enabled' }, reasoning_effort: 'max' });
  });

  it('thinks in the writing rounds of a delegated task, ignoring a stale depth field', async () => {
    getActiveModelConfigMock.mockReturnValue({ ...officialModelConfig, model: 'deepseek-flash' });
    const stream = (delta: object) => (async function* () { yield { choices: [{ delta }] }; })();
    openAIChatCreateMock.mockReset().mockResolvedValueOnce(stream({ tool_calls: [{
      index: 0, id: 'route', function: { name: 'executeSession', arguments: JSON.stringify({ ...editTask(), depth: 'light' }) },
    }] }));
    await runConversationTurn(request('把鼓调轻一点'));
    const { thinkingRounds, instruction } = runAgentLoopMock.mock.calls[0][0] as RunAgentOptions;
    expect(thinkingRounds).toBe('writing');
    expect(JSON.parse(instruction)).not.toHaveProperty('depth');
  });

  it.each(['deepseek', 'official'] as const)('gives %s an empty reasoning_content for a round that ran without thinking', async provider => {
    getActiveModelConfigMock.mockReturnValue({ ...officialModelConfig, provider, model: 'deepseek-flash' });
    const stream = (delta: object) => (async function* () { yield { choices: [{ delta }] }; })();
    openAIChatCreateMock.mockReset().mockResolvedValueOnce(stream({ tool_calls: [{
      index: 0, id: 'route', function: { name: 'executeSession', arguments: JSON.stringify(editTask()) },
    }] }));
    await runConversationTurn(request('把鼓调轻一点'));
    const { llm } = runAgentLoopMock.mock.calls[0][0] as RunAgentOptions;
    const history: ChatMsg[] = [
      { role: 'user', content: 'go' },
      { role: 'assistant', content: null, tool_calls: [{ id: 'a', type: 'function', function: { name: 'styleGuide', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'a', name: 'styleGuide', content: '{}' },
      { role: 'assistant', content: null, reasoning_content: 'kept', tool_calls: [{ id: 'b', type: 'function', function: { name: 'validate', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'b', name: 'validate', content: '{}' },
    ];
    openAIChatCreateMock.mockResolvedValueOnce(stream({ content: 'done' })).mockResolvedValueOnce(stream({ content: 'done' }));
    await llm.chatWithTools(history, [], undefined, undefined, undefined, true);
    await llm.chatWithTools(history, [], undefined, undefined, undefined, false);
    const [thinking, plain] = openAIChatCreateMock.mock.calls.slice(-2).map(([body]) => body.messages);
    expect(thinking.filter((m: ChatMsg) => m.role === 'assistant').map((m: ChatMsg) => m.reasoning_content)).toEqual(['', 'kept']);
    expect(plain[1]).not.toHaveProperty('reasoning_content');
  });

  it('names each official call\'s role and sends the signed-in user\'s token with it', async () => {
    getActiveModelConfigMock.mockReturnValue({ ...officialModelConfig, model: 'deepseek-flash' });
    const stream = (delta: object) => (async function* () { yield { choices: [{ delta }] }; })();
    openAIChatCreateMock.mockReset().mockResolvedValueOnce(stream({ tool_calls: [{
      index: 0, id: 'route', function: { name: 'executeSession', arguments: JSON.stringify(editTask()) },
    }] }));
    await runConversationTurn(request('把鼓调轻一点'));
    expect(openAIChatCreateMock.mock.calls[0][1]).toMatchObject({
      query: { role: 'router' }, headers: { Authorization: 'Bearer signed-in-token' },
    });
    const { llm } = runAgentLoopMock.mock.calls[0][0] as RunAgentOptions;
    openAIChatCreateMock.mockResolvedValueOnce(stream({ content: 'done' }));
    await llm.chatWithTools([{ role: 'user', content: 'go' }], []);
    expect(openAIChatCreateMock.mock.calls.at(-1)![1]).toMatchObject({ query: { role: 'session' } });
  });

  it('shows OpenRouter reasoning and returns its pieces, put back together, to be sent back', async () => {
    getActiveModelConfigMock.mockReturnValue({ ...officialModelConfig, model: 'deepseek-flash' });
    const chunks = (...deltas: object[]) => (async function* () { for (const delta of deltas) yield { choices: [{ delta }] }; })();
    openAIChatCreateMock.mockReset().mockResolvedValueOnce(chunks({ tool_calls: [{
      index: 0, id: 'route', function: { name: 'executeSession', arguments: JSON.stringify(editTask()) },
    }] }));
    await runConversationTurn(request('把鼓调轻一点'));
    const { llm } = runAgentLoopMock.mock.calls[0][0] as RunAgentOptions;
    openAIChatCreateMock.mockResolvedValueOnce(chunks(
      { reasoning: 'Think', reasoning_details: [{ type: 'reasoning.text', index: 0, text: 'Think' }] },
      { reasoning: 'ing', reasoning_details: [{ type: 'reasoning.text', index: 0, text: 'ing', signature: 'sig' }] },
      { reasoning_details: [{ type: 'reasoning.encrypted', index: 1, data: 'opaque' }] },
      { content: 'done' },
    ));
    const shown: string[] = [];
    const response = await llm.chatWithTools([{ role: 'user', content: 'go' }], [], undefined, delta => shown.push(delta));
    expect(shown.join('')).toBe('Thinking');
    expect(response.reasoning_content).toBe('Thinking');
    expect(response.reasoning_details).toEqual([
      { type: 'reasoning.text', index: 0, text: 'Thinking', signature: 'sig' },
      { type: 'reasoning.encrypted', index: 1, data: 'opaque' },
    ]);
  });

  it('emits the actual Router to Session handoff and evidence before returning the answer', async () => {
    anthropicStreamMock
      .mockReturnValueOnce(respond('', 'inspectSession', { question: 'What gain changed?' }))
      .mockReturnValueOnce(respond('The gain went from 1 to 0.8.'));
    const trace = vi.fn();
    await runConversationTurn(request('What changed?', { trace }));
    expect(trace.mock.calls.map(([event]) => [event.from, event.to])).toEqual([
      ['client', undefined], ['client', 'router'], ['router', 'model'], ['model', 'router'], ['router', 'session'],
      ['session', 'router'], ['router', 'model'], ['model', 'router'], ['router', 'client'],
    ]);
    expect(trace.mock.calls[5][0].data).toMatchObject({
      current: { revisionId: 'rev-current' }, previous: { revisionId: 'rev-previous' },
    });
  });

  it('narrows Router inspection to sound-candidate auditions while the score is empty', async () => {
    const variantId = 'cd'.repeat(32);
    loadSampleCatalogMock.mockResolvedValueOnce({
      schemaVersion: 1,
      samples: [{ key: 'gm_acoustic_bass', aliases: [], summary: 'Warm acoustic bass', variants: [
        { id: variantId, index: 0, playback: 's("gm_acoustic_bass:0")', rootNote: null, features: null },
      ] }],
    });
    anthropicStreamMock
      .mockReturnValueOnce(respond('', 'inspectSession', { question: 'Bass sounds to audition', includeSoundCandidates: true }))
      .mockReturnValueOnce(respond('', 'readSampleDetails', { names: ['gm_acoustic_bass'] }))
      .mockReturnValueOnce(respond('', 'returnCandidates', { results: [{ id: 'audition', variantIds: ['v1'] }] }))
      .mockReturnValueOnce(respond('先听听 {温暖原声贝斯@sample:c1}。'));

    vi.stubGlobal('fetch', vi.fn(async (url: string) => ({ ok: true,
      json: async () => url.endsWith('/guide.json') ? { gm_acoustic_bass: 'Warm acoustic bass' } : {},
    })));
    try {
      const result = await runConversationTurn(request('先给我听几个贝斯音色', {
        current: { code: '', revisionId: 'rev-empty' }, previous: undefined,
      }));
      const routerTools = anthropicStreamMock.mock.calls[0][0].tools as Array<{
        name: string;
        input_schema: { required?: string[] };
      }>;
      expect(routerTools.map(tool => tool.name)).toEqual(['inspectSession', 'executeSession']);
      expect(routerTools[0].input_schema.required).toEqual(['replyLanguage', 'question', 'includeSoundCandidates']);
      expect(result).toEqual({
        kind: 'reply',
        replyLanguage: 'en',
        route: 'inspect',
        text: `先听听 {温暖原声贝斯@sample:${variantId}}。`,
      });
      expect(runAgentLoopMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('tells the answer outright when the inspected score is empty', async () => {
    anthropicStreamMock
      .mockReturnValueOnce(respond('', 'inspectSession', { question: 'What did the old version have?' }))
      .mockReturnValueOnce(respond('The current score is empty.'));
    await runConversationTurn(request('What was in the earlier version?', {
      current: { code: '', revisionId: 'rev-cleared' },
    }));
    expect(JSON.stringify(anthropicStreamMock.mock.calls.at(-1)![0].messages)).toContain('\\"empty\\":true');
  });

  it('passes both versions to a read-only answer, with no generation or write tools', async () => {
    anthropicStreamMock
      .mockReturnValueOnce(respond('', 'inspectSession', { question: 'What gain changed?' }))
      .mockReturnValueOnce(respond('The gain went from 1 to 0.8.'));
    await expect(runConversationTurn(request('What changed in the last revision?'))).resolves.toEqual({
      kind: 'reply', replyLanguage: 'en', route: 'inspect', text: 'The gain went from 1 to 0.8.',
    });
    expect(runAgentLoopMock).not.toHaveBeenCalled();
    const answerRequest = anthropicStreamMock.mock.calls[1][0];
    expect(answerRequest.tools).toBeUndefined();
    expect(JSON.stringify(answerRequest.messages)).toContain('rev-previous');
    expect(JSON.stringify(answerRequest.messages)).toContain('rev-current');
    expect(JSON.stringify(answerRequest.messages)).toContain('\\"scoreChanged\\":false');
  });

  it('hands the Session suggestions to Router for the reply options', async () => {
    anthropicStreamMock
      .mockReturnValueOnce(respond('', 'executeSession', editTask(true)))
      .mockReturnValue(respond('The kick sits farther back now.'));
    runAgentLoopMock.mockResolvedValueOnce({
      code: 's("bd").gain(0.4)', explanation: '', iterations: 1, committed: true,
      suggestions: ['Add a bass line (recommended)', 'Drop the middle to near silence'],
    });
    const input = request('Lower the kick and explain the effect.');
    const result = await runConversationTurn(input);
    if (result.kind !== 'execute') throw new Error('Expected execution');
    await result.synthesize?.({ ref: input.ref, revisionId: 'rev-new', status: 'saved', playback: 'played' });
    const answerMessages = JSON.stringify(anthropicStreamMock.mock.calls.at(-1)![0].messages);
    expect(answerMessages).toContain('Add a bass line (recommended)');
    expect(answerMessages).toContain('Drop the middle to near silence');
  });

  it('hands Router the Session deviation and replies even when the brief needed no synthesis', async () => {
    anthropicStreamMock
      .mockReturnValueOnce(respond('', 'executeSession', editTask()))
      .mockReturnValue(respond('There is no 808 bass in the library, so this is a synth bass.'));
    runAgentLoopMock.mockResolvedValueOnce({
      code: 's("bd").gain(0.4)', explanation: '', iterations: 1, committed: true,
      deviation: 'No 808 bass in the library; used a synth bass instead.',
    });
    const input = request('Lower the kick.');
    const result = await runConversationTurn(input);
    if (result.kind !== 'execute') throw new Error('Expected execution');
    expect(result.synthesize).toBeDefined();
    await result.synthesize?.({ ref: input.ref, revisionId: 'rev-new', status: 'saved', playback: 'played' });
    expect(JSON.stringify(anthropicStreamMock.mock.calls.at(-1)![0].messages))
      .toContain('No 808 bass in the library; used a synth bass instead.');
  });

  it('waits for an execution receipt before synthesizing and gives that call no tools', async () => {
    anthropicStreamMock
      .mockReturnValueOnce(respond('Working on it', 'executeSession', editTask(true)))
      .mockReturnValueOnce(respond('The kick sits farther back now.'));
    const input = request('Lower the kick and explain the effect.');
    const result = await runConversationTurn(input);
    expect(anthropicStreamMock).toHaveBeenCalledOnce();
    if (result.kind !== 'execute') throw new Error('Expected execution');
    await expect(result.synthesize?.({
      ref: input.ref, revisionId: 'rev-new', status: 'saved', playback: 'failed',
    })).resolves.toBe('The kick sits farther back now.');
    expect(anthropicStreamMock.mock.calls[1][0].tools).toBeUndefined();
    expect(JSON.stringify(anthropicStreamMock.mock.calls[1][0].messages)).toContain('rev-new');
  });

  it('hands Session the brief with the current layer IDs and keeps its notes out of the result', async () => {
    anthropicStreamMock.mockReturnValueOnce(respond('', 'executeSession', editTask()));
    const trace = vi.fn();
    const input = request('Lower the kick only.', { trace });
    runAgentLoopMock.mockImplementationOnce(async (options: RunAgentOptions) => {
      expect(options.delegated).toBe(true);
      expect(JSON.parse(String(options.preparedUserContent))).toMatchObject({
        task: 'Lower the kick gain only.', layers: [{ id: 'layer-1' }],
      });
      return { code: 's("bd").gain(0.4)', explanation: 'Private working notes', iterations: 1, committed: true };
    });
    const result = await runConversationTurn(input);
    expect(result).toMatchObject({ kind: 'execute', status: 'candidate', created: false });
    expect(JSON.stringify(result)).not.toContain('Private working notes');
    expect(trace).toHaveBeenCalledWith(expect.objectContaining({
      label: '传入实施任务与作品基线',
      data: expect.objectContaining({ current: input.current }),
    }));
  });

  it('reads the same baseline for Router and Session after a contradictory brief', async () => {
    const baseline = 'setcps(0.5)\nstack(/* @layer kick */ s("bd"), /* @layer melody */ note("c4"))';
    soundingEventsMock.mockReset().mockResolvedValue({
      kick: [{ begin: 0, end: 0.2, sound: 'bd' }],
      melody: [{ begin: 0, end: 0.5, sound: 'piano', note: 'c4', midi: 60 }],
    });
    anthropicStreamMock.mockReturnValueOnce(respond('', 'pieceNotes', { from: 1, layers: ['melody'] }))
      .mockReturnValueOnce(respond('', 'executeSession', editTask()));
    runAgentLoopMock.mockImplementationOnce(async (options: RunAgentOptions) => {
      expect(JSON.parse(String(options.preparedUserContent))).toMatchObject({
        userRequest: 'Keep the kick and change the melody.', task: 'Lower the kick gain only.', baselineRevision: 'test-rev',
      });
      const notes = await options.readers!.read('pieceNotes', { from: 1, layers: ['melody'] });
      expect(notes).toBe(anthropicStreamMock.mock.calls[1][0].messages.at(-1).content[0].content);
      expect(notes).toContain('C4');
      return { code: baseline.replace('c4', 'd4'), explanation: '', iterations: 1, committed: true };
    });
    await expect(runConversationTurn(request('Keep the kick and change the melody.', {
      current: { code: baseline, revisionId: 'test-rev' },
    }))).resolves.toMatchObject({ kind: 'execute', status: 'candidate' });
    expect(soundingEventsMock).toHaveBeenCalledOnce();
  });

  it('hands off original words, relevant history and earlier source references', async () => {
    const research = {
      query: 'Find the score', answer: 'A source.',
      sources: [{ title: 'Score', url: 'https://example.com/music' }],
    };
    anthropicStreamMock.mockReturnValueOnce(respond('', 'executeSession', editTask()));
    await runConversationTurn(request('Use that source and preserve the melody.', { history: [
      { role: 'user', content: 'Find the score', webResearch: [research] },
      { role: 'assistant', content: 'Found a source.' },
    ] }));
    const options: RunAgentOptions = runAgentLoopMock.mock.calls[0][0];
    expect(JSON.parse(String(options.preparedUserContent))).toMatchObject({
      userRequest: 'Use that source and preserve the melody.',
      task: 'Lower the kick gain only.',
      webResearch: [research],
    });
    expect(options.preparedHistory).toContainEqual({ role: 'assistant', content: 'Found a source.' });
  });

  it('shares page reads, lets Session inspect a web image, and only reports read sources it used', async () => {
    const preference = vi.spyOn(webSearchPreference, 'isWebSearchEnabled').mockReturnValue(true);
    const imageUrl = 'https://example.com/music.png';
    const page = { url: 'https://example.com/music', title: 'Sheet music',
      images: [{ number: 1, url: imageUrl }], text: '[image 1]' };
    const fetchMock = vi.fn(async (_path: string, init: RequestInit) =>
      Response.json(JSON.parse(String(init.body)).action === 'image' ? { observation: 'Bar 1: G4' } : page));
    vi.stubGlobal('fetch', fetchMock);
    anthropicStreamMock.mockReturnValueOnce(respond('', 'readWebPage', { url: page.url }))
      .mockReturnValueOnce(respond('', 'executeSession', editTask()))
      .mockReturnValueOnce(respond('Used the sheet music.'));
    runAgentLoopMock.mockImplementationOnce(async (options: RunAgentOptions) => {
      expect(JSON.parse(await options.readers!.read('readWebPage', { url: page.url }))).toEqual(page);
      const image = await options.readers!.read('readImage', { url: imageUrl, page: page.url, focus: 'Read the melody' });
      expect(JSON.parse(image)).toMatchObject({ observation: 'Bar 1: G4' });
      return { code: 's("bd").gain(0.4)', explanation: '', iterations: 1, committed: true,
        sourceUrls: [imageUrl, 'https://invented.example.com/'] };
    });
    try {
      const input = request(`Use ${page.url}`);
      const result = await runConversationTurn(input);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      if (result.kind !== 'execute') throw new Error('Expected execution');
      await result.synthesize?.({ ref: input.ref, revisionId: 'rev-new', status: 'saved', playback: 'played' });
      const final = JSON.stringify(anthropicStreamMock.mock.calls.at(-1)![0].messages);
      expect(final).toContain('sourcesUsed');
      expect(final).toContain(page.url);
      expect(final).not.toContain('invented.example.com');
    } finally {
      preference.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('synthesizes a clarification even when no revision was requested', async () => {
    anthropicStreamMock.mockReturnValueOnce(respond('', 'executeSession', editTask()))
      .mockReturnValueOnce(respond('Which melody should I keep?'));
    runAgentLoopMock.mockResolvedValueOnce({
      code: '', explanation: '', committed: false, iterations: 1, clarification: 'Which melody should I keep?',
    });
    const input = request('Change that part.');
    const result = await runConversationTurn(input);
    if (result.kind !== 'execute') throw new Error('Expected execution');
    expect(result.status).toBe('no_change');
    await expect(result.synthesize?.({ ref: input.ref, status: 'no_change', playback: 'not_attempted' }))
      .resolves.toBe('Which melody should I keep?');
  });

  describe('images', () => {
    const image = {
      id: 'score', name: 'score.jpg', path: 'owner/score.jpg', mimeType: 'image/jpeg',
      size: 100, width: 100, height: 100, publicUrl: 'https://storage.test/score.jpg',
    };
    const vision = (content: string) => vi.fn(async () => Response.json({ choices: [{ message: { content } }] }));
    afterEach(() => vi.unstubAllGlobals());

    it('shows the mixed attachment stages while both reads are still pending, before the final decision', async () => {
      vi.useFakeTimers();
      try {
        const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
        const started = Date.now();
        const stages: [number, string][] = [];
        let language: string | null = null;
        const decided = vi.fn();
        vi.stubGlobal('fetch', async () => {
          await wait(2000);
          return vision('Flowers')();
        });
        readHummingTakeMock.mockImplementationOnce(async () => {
          await wait(5000);
          return humming;
        });
        anthropicStreamMock.mockReturnValueOnce(respond('', 'readImage', { focus: 'Mood', replyLanguage: 'en' }))
          .mockReturnValueOnce(respond('', 'readHumming', { replyLanguage: 'en' }))
          .mockReturnValueOnce(respond('', 'executeSession', { ...editTask(), replyLanguage: 'en' }));
        const turn = runConversationTurn(request('use this picture and humming, do some music', {
          uiLanguage: 'en', images: [image], humming: hummingRecording(), ownerKey: 'user:me',
          onLanguagePreview: value => { language = value; },
          onReplyLanguage: decided,
          onProgress: event => {
            if (event.kind === 'router_stage' && (event.stage === 'image' || event.stage === 'humming')) {
              stages.push([Date.now() - started, liveStatusLabel({ stage: event.stage, replyLanguage: language })]);
            }
          },
        }));
        await vi.advanceTimersByTimeAsync(6999);
        expect(decided).not.toHaveBeenCalled();
        expect(anthropicStreamMock).toHaveBeenCalledTimes(2);
        expect(stages).toEqual([[0, 'Looking at the image…'], [2000, 'Listening to the humming…']]);
        await vi.advanceTimersByTimeAsync(1);
        expect(decided).toHaveBeenCalledWith('en');
        await vi.runAllTimersAsync();
        expect(await turn).toMatchObject({ kind: 'execute', replyLanguage: 'en' });
      } finally {
        vi.useRealTimers();
      }
    });

    it('lets Router read the images for a focus and passes the reading to the user message and the brief', async () => {
      const fetchMock = vision('Bar 1: G4 A4 B4.');
      vi.stubGlobal('fetch', fetchMock);
      anthropicStreamMock.mockReturnValueOnce(respond('', 'readImage', { focus: 'Transcribe the melody bar by bar' }))
        .mockReturnValueOnce(respond('', 'executeSession', editTask()));
      runAgentLoopMock.mockImplementationOnce(async (options: RunAgentOptions) => {
        const brief = JSON.parse(String(options.preparedUserContent));
        expect(brief.imageReadings).toEqual([{ focus: 'Transcribe the melody bar by bar', images: [1], observation: 'Bar 1: G4 A4 B4.' }]);
        expect(brief.imageReference).toBeUndefined();
        return { code: 's("bd").gain(0.4)', explanation: '', iterations: 1, committed: true };
      });
      const onFindings = vi.fn();

      await runConversationTurn(request('Play this score', { images: [image], onFindings }));

      expect(fetchMock).toHaveBeenCalledOnce();
      expect(JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body)).messages[0].content[0])
        .toEqual({ type: 'text', text: 'Transcribe the melody bar by bar' });
      const first = anthropicStreamMock.mock.calls[0][0];
      expect(first.tools.map((tool: { name: string }) => tool.name)).toContain('readImage');
      const routed = JSON.parse(first.messages.at(-1).content);
      expect(routed.session.images).toEqual([{ number: 1, from: 'this message', name: 'score.jpg' }]);
      expect(routed.message).toContain('[attached images #1]');
      expect(JSON.stringify(anthropicStreamMock.mock.calls[1][0].messages)).toContain('Bar 1: G4 A4 B4.');
      expect(onFindings).toHaveBeenCalledWith({ imageReadings: [
        { focus: 'Transcribe the melody bar by bar', images: ['score'], observation: 'Bar 1: G4 A4 B4.' },
      ] });
    });

    it('shows Router the start of a long reading and gives Session all of it', async () => {
      const long = `Bar 1: ${'G4 '.repeat(2000)}end`;
      vi.stubGlobal('fetch', vision(long));
      anthropicStreamMock.mockReturnValueOnce(respond('', 'readImage', { focus: 'Transcribe it' }))
        .mockReturnValueOnce(respond('', 'executeSession', editTask()));
      await runConversationTurn(request('Play this score', { images: [image] }));
      const seen = anthropicStreamMock.mock.calls[1][0].messages.at(-1).content[0].content as string;
      expect(seen.length).toBeLessThan(4200);
      expect(seen).toContain('the full reading goes to the Session Agent with the brief');
      expect(JSON.parse(String(runAgentLoopMock.mock.calls[0][0].preparedUserContent)).imageReadings[0].observation).toBe(long);
    });

    it('lets Session look at images for its own purpose when Router delegates without looking', async () => {
      const fetchMock = vision('A rainy street at night.');
      vi.stubGlobal('fetch', fetchMock);
      anthropicStreamMock.mockReturnValueOnce(respond('', 'executeSession', editTask()));
      runAgentLoopMock.mockImplementationOnce(async (options: RunAgentOptions) => {
        expect(JSON.parse(String(options.preparedUserContent)).images)
          .toEqual([{ number: 1, from: 'this message', name: 'score.jpg' }]);
        expect(fetchMock).not.toHaveBeenCalled();
        await expect(options.readers!.read('readImage', { focus: 'Mood for the arrangement', images: [1] }))
          .resolves.toBe('A rainy street at night.');
        await options.readers!.read('readImage', { focus: 'Mood for the arrangement', images: [1] });
        return { code: 's("bd").gain(0.4)', explanation: '', iterations: 1, committed: true };
      });
      await runConversationTurn(request('Music for this', { images: [image] }));
      expect(fetchMock).toHaveBeenCalledOnce();
    });

    it('offers an earlier message\'s images and readings without looking at them again', async () => {
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);
      const reading = { focus: 'Transcribe the melody', images: ['score'], observation: 'Bar 1: G4 A4 B4.' };
      anthropicStreamMock.mockReturnValueOnce(respond('', 'executeSession', editTask()));
      runAgentLoopMock.mockImplementationOnce(async (options: RunAgentOptions) => {
        expect(JSON.parse(String(options.preparedUserContent)).imageReadings)
          .toEqual([{ focus: reading.focus, images: [1], observation: reading.observation }]);
        return { code: 's("bd").gain(0.4)', explanation: '', iterations: 1, committed: true };
      });
      await runConversationTurn(request('Now add a bass under it', { history: [
        { role: 'user', content: 'Play this score', images: [image], imageReadings: [reading] },
        { role: 'assistant', content: 'Done.' },
      ] }));
      expect(fetchMock).not.toHaveBeenCalled();
      const messages = anthropicStreamMock.mock.calls[0][0].messages;
      expect(messages[0].content).toBe('Play this score\n\n[attached images #1]');
      const session = JSON.parse(messages.at(-1).content).session;
      expect(session.images).toEqual([{ number: 1, from: 'an earlier message', name: 'score.jpg' }]);
      expect(session.earlierImageReadings).toEqual([{ focus: reading.focus, images: [1], observation: reading.observation }]);
    });
  });

  it('replies about a new piece even when Router asks for no synthesis', async () => {
    anthropicStreamMock.mockReturnValueOnce(respond('', 'executeSession', {
      instruction: 'Compose an improvised jazz piece.', needsSynthesis: false,
    })).mockReturnValue(respond('[]'));
    runAgentLoopMock.mockResolvedValueOnce({ code: 's("bd")', explanation: '', iterations: 2, committed: true });
    const created = await runConversationTurn(request('来一段即兴爵士乐', { current: { code: '' } }));
    expect(created).toMatchObject({ kind: 'execute', created: true, status: 'candidate' });
    expect(created.kind === 'execute' && created.synthesize).toBeTypeOf('function');

    anthropicStreamMock.mockReturnValueOnce(respond('', 'executeSession', editTask()));
    runAgentLoopMock.mockResolvedValueOnce({ code: 's("bd").gain(0.4)', explanation: '', iterations: 1, committed: true });
    const edited = await runConversationTurn(request('Lower the kick only.'));
    expect(edited).toMatchObject({ kind: 'execute', created: false });
    expect(edited.kind === 'execute' && edited.synthesize).toBeFalsy();
  });

  it('accepts a candidate that deletes the requested bass layer', async () => {
    const baseline = 'setcps(0.55)\nstack(\n  /* @layer DRUMS */ s("bd"),\n  /* @layer BASS */ note("c2"),\n  /* @layer CHORDS */ note("c4")\n)';
    const candidate = baseline.replace('  /* @layer BASS */ note("c2"),\n', '');
    anthropicStreamMock.mockReturnValueOnce(respond('', 'executeSession', {
      instruction: 'Remove BASS and leave the rest untouched', needsSynthesis: false,
    }));
    runAgentLoopMock.mockResolvedValueOnce({ code: candidate, explanation: '', iterations: 2, committed: true });
    await expect(runConversationTurn(request('去掉 bass 层', { current: { code: baseline } }))).resolves.toMatchObject({
      kind: 'execute', status: 'candidate', result: { code: candidate, committed: true },
    });
  });

  it('displays a search stage only while the sample search tool is running', async () => {
    anthropicStreamMock.mockReturnValueOnce(respond('', 'executeSession', editTask()))
      .mockReturnValue(respond('[]'));
    runAgentLoopMock.mockImplementationOnce(async ({ onProgress }: RunAgentOptions) => {
      onProgress?.({ kind: 'tool_call', name: 'searchSamples', args: { queries: [] } });
      onProgress?.({ kind: 'tool_result', name: 'searchSamples', ok: true });
      return {
        code: 's("bd").gain(0.4)', explanation: 'Lowered the kick', iterations: 1, committed: true,
      };
    });
    const onProgress = vi.fn();
    await runConversationTurn(request('Find a softer kick.', { onProgress }));
    expect(onProgress.mock.calls.flat().filter(event => event.kind === 'router_stage').map(event => event.stage))
      .toEqual(['routing', 'structure', 'search', 'analysis']);
  });

  it('uses the Session plan as the only opening arrangement plan', async () => {
    anthropicStreamMock.mockReturnValueOnce(respond('', 'executeSession', {
      instruction: 'Compose a piece.', needsSynthesis: false,
    })).mockReturnValueOnce(respond('[{"index":0,"title":"I’ll shape the arrangement in three sections.","detail":""}]'));
    runAgentLoopMock.mockImplementationOnce(async ({ onProgress }: RunAgentOptions) => {
      onProgress?.({ kind: 'session_progress', entry: { kind: 'plan', facts: { nextStep: 'shape three sections' } } });
      onProgress?.({ kind: 'session_progress', entry: { kind: 'strategy', facts: { musicalDecisions: 'three contrasting sections' } } });
      onProgress?.({ kind: 'iteration', index: 2 });
      onProgress?.({ kind: 'tool_call', name: 'setCode', args: {} });
      return { code: 's("bd")', explanation: '', iterations: 2, committed: true };
    });
    const onProgress = vi.fn();
    await runConversationTurn(request('Compose a piece.', { current: { code: '' }, onProgress }));
    expect(onProgress.mock.calls.flat().filter(event => event.kind === 'router_stage').map(event => event.stage))
      .toEqual(['routing', 'structure', 'composition']);
    const narration = JSON.stringify(anthropicStreamMock.mock.calls[1][0].messages);
    expect(narration).toContain('shape three sections');
    expect(narration).not.toContain('sketch the structure of the composition');
  });

  it('streams a repair status while omitting repair narration', async () => {
    anthropicStreamMock.mockReturnValueOnce(respond('', 'executeSession', editTask()))
      .mockReturnValue(respond('[]'));
    runAgentLoopMock.mockImplementationOnce(async ({ onProgress }: RunAgentOptions) => {
      onProgress?.({ kind: 'tool_call', name: 'validate', args: {} });
      onProgress?.({ kind: 'tool_result', name: 'validate', ok: false });
      onProgress?.({ kind: 'session_progress', entry: { kind: 'plan', facts: { nextStep: 'fix private syntax details' } } });
      onProgress?.({ kind: 'tool_call', name: 'setCode', args: {} });
      onProgress?.({ kind: 'session_progress', entry: { kind: 'tool', facts: { action: 'setCode', phase: 'finished' } } });
      onProgress?.({ kind: 'tool_call', name: 'validate', args: {} });
      onProgress?.({ kind: 'tool_result', name: 'validate', ok: true });
      return { code: 's("bd").gain(0.4)', explanation: '', iterations: 2, committed: true };
    });
    const onProgress = vi.fn();
    await runConversationTurn(request('Lower the kick.', { onProgress }));
    const stages = onProgress.mock.calls.flat().filter(event => event.kind === 'router_stage').map(event => event.stage);
    expect(stages).toEqual(['routing', 'structure', 'validation', 'repair', 'validation']);
    const narration = JSON.stringify(anthropicStreamMock.mock.calls[1][0].messages);
    expect(narration).toContain('setCode');
    expect(narration).not.toContain('fix private syntax details');
  });

  it('never delegates on an invalid tool call and recovers on the single retry', async () => {
    anthropicStreamMock
      .mockReturnValueOnce(respond('', 'executeSession', { needsSynthesis: true, sessionId: 'other' }))
      .mockReturnValueOnce(respond('Which drum do you mean?'))
      .mockReturnValueOnce(respond('Which drum do you mean?'));
    const onProgress = vi.fn();
    await expect(runConversationTurn(request('Do it', { onProgress }))).resolves.toMatchObject({ kind: 'reply' });
    expect(onProgress).toHaveBeenCalledWith({ kind: 'request_retry' });
    expect(anthropicStreamMock).toHaveBeenCalledTimes(3);
    expect(runAgentLoopMock).not.toHaveBeenCalled();
  });

  it('forwards OpenAI-compatible tool results through the same decision parser', async () => {
    getActiveModelConfigMock.mockReturnValue(officialModelConfig);
    async function* stream() {
      yield { choices: [{ delta: { tool_calls: [{
        index: 0, id: 'call-1', function: { name: 'executeSession', arguments: JSON.stringify(editTask()) },
      }] } }] };
    }
    openAIChatCreateMock.mockReset().mockResolvedValueOnce(stream());
    await expect(runConversationTurn(request('Lower the kick.'))).resolves.toMatchObject({ kind: 'execute' });
    expect(openAIChatCreateMock).toHaveBeenCalledOnce();
    expect(openAIChatCreateMock.mock.calls[0][0].tools.map(({ function: { name } }: { function: { name: string } }) => name))
      .toEqual(['inspectSession', 'executeSession', 'pieceOverview', 'pieceContour', 'pieceNotes', 'pieceTime']);
    expect(runAgentLoopMock).toHaveBeenCalledOnce();
    expect(openAIChatCreateMock.mock.calls[0][0].tool_choice).toBe('auto');
  });

  it('uses one official search request for Router and Session even with a different composing provider', async () => {
    const preference = vi.spyOn(webSearchPreference, 'isWebSearchEnabled').mockReturnValue(true);
    const trace = vi.fn();
    const query = 'When did the Eiffel Tower open?';
    const args = { query, allowedDomains: ['example.org'] };
    const result = { query, answer: 'Opened in 1889.', sources: [{ url: 'https://example.org/tower', title: 'History' }] };
    const attempts = [{ backend: 'openrouter', model: 'openai/gpt-5.2', durationMs: 15000, outcome: 'failed' },
      { backend: 'deepseek', model: 'deepseek-flash', durationMs: 400, outcome: 'completed' }];
    const send = vi.fn(async () => Response.json({ result, attempts }));
    vi.stubGlobal('fetch', send);
    anthropicStreamMock.mockReturnValueOnce(respond('', 'webSearch', args))
      .mockReturnValueOnce(respond('', 'executeSession', editTask()));
    runAgentLoopMock.mockImplementationOnce(async (options: RunAgentOptions) => {
      await expect(options.readers!.read('webSearch', args)).resolves.toBe(JSON.stringify(result));
      return { code: 's("bd").gain(0.4)', explanation: '', iterations: 1, committed: true };
    });
    try {
      await expect(runConversationTurn(request('Make a piece based on this', { trace }))).resolves.toMatchObject({ kind: 'execute' });
      expect(send).toHaveBeenCalledOnce();
      expect(send).toHaveBeenCalledWith('/api/official/v1/tools/web-reader', expect.objectContaining({
        body: JSON.stringify({ action: 'search', ...args }),
      }));
      expect(trace).toHaveBeenCalledWith(expect.objectContaining({ label: '联网搜索', data: { ...result, attempts } }));
    } finally {
      preference.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('disables all public web tools by default in both roles when the current message has no links', async () => {
    const send = vi.fn();
    vi.stubGlobal('fetch', send);
    anthropicStreamMock.mockReturnValueOnce(respond('', 'executeSession', editTask(true)))
      .mockReturnValueOnce(respond('The notes are unverified.'));
    runAgentLoopMock.mockImplementationOnce(async (options: RunAgentOptions) => {
      expect(options.readers?.schemas.map(tool => tool.function.name))
        .toEqual(['pieceOverview', 'pieceContour', 'pieceNotes', 'pieceTime']);
      const brief = JSON.parse(String(options.preparedUserContent));
      expect(brief.webAccess).toEqual({ mode: 'user_links_only', allowedUrls: [] });
      await expect(options.readers!.read('readWebPage', { url: 'https://example.org/earlier' })).rejects.toThrow();
      await expect(options.readers!.read('readWebPage', { url: 'https://duckduckgo.com/html/?q=bad+guy' })).rejects.toThrow();
      await expect(options.readers!.read('readImage', { url: 'https://example.org/score.png', focus: 'Read the notes' })).rejects.toThrow();
      return { code: 's("bd").gain(0.4)', explanation: '', iterations: 1, committed: true, deviation: 'The search timed out.' };
    });
    const input = request('Play the opening riff', {
      history: [{ role: 'user', content: 'Earlier link: https://example.org/earlier' }],
    });
    try {
      const result = await runConversationTurn(input);
      expect(result.kind).toBe('execute');
      if (result.kind !== 'execute') throw new Error('Expected an execution result');
      expect(anthropicStreamMock.mock.calls[0][0].tools.map((tool: {name: string}) => tool.name))
        .toEqual(['inspectSession', 'executeSession', 'pieceOverview', 'pieceContour', 'pieceNotes', 'pieceTime']);
      await result.synthesize?.({ ref: input.ref, revisionId: 'rev-new', status: 'saved', playback: 'played' });
      const replyRequest = anthropicStreamMock.mock.calls.at(-1)![0];
      expect(JSON.parse(replyRequest.messages.at(-1).content).sessionResult.webAccess)
        .toEqual({ mode: 'user_links_only', allowedUrls: [], reads: [] });
      expect(send).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('reads only the current user links and forwards the same list to the API with web search off', async () => {
    const preference = vi.spyOn(webSearchPreference, 'isWebSearchEnabled').mockReturnValue(false);
    const page = 'https://example.org/score?edition=1';
    const image = 'https://images.example.net/score.png';
    const other = 'https://example.org/score?edition=2';
    const send = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      if (body.action === 'image') return Response.json({ observation: 'Printed music' });
      return Response.json({ url: page, title: 'Score', text: 'Notes',
        images: [{ url: 'https://example.org/derived.png' }] });
    });
    vi.stubGlobal('fetch', send);
    anthropicStreamMock.mockReturnValueOnce(respond('', 'readWebPage', { url: other }))
      .mockReturnValueOnce(respond('', 'readWebPage', { url: page + '#top' }))
      .mockReturnValueOnce(respond('', 'executeSession', editTask()));
    runAgentLoopMock.mockImplementationOnce(async (options: RunAgentOptions) => {
      await expect(options.readers!.read('readWebPage', { url: page })).resolves.toContain('Notes');
      await expect(options.readers!.read('readImage', { url: 'https://example.org/derived.png', focus: 'Read it' }))
        .rejects.toThrow('Only links supplied in the current user message');
      await expect(options.readers!.read('readImage', { url: image, page: other, focus: 'Read it' })).rejects.toThrow();
      await expect(options.readers!.read('readImage', { url: image, focus: 'Read it' })).resolves.toContain('Printed music');
      return { code: 's("bd").gain(0.4)', explanation: '', iterations: 1, committed: true };
    });
    try {
      await expect(runConversationTurn(request(`Play [the score](${page}) and <${image}>`)))
        .resolves.toMatchObject({ kind: 'execute' });
      expect(send.mock.calls.map(([, init]) => JSON.parse(String(init.body)))).toEqual([
        { action: 'page', url: page, allowedUrls: [page, image] },
        { action: 'image', url: image, focus: 'Read it', allowedUrls: [page, image] },
      ]);
      const returned = anthropicStreamMock.mock.calls[1][0].messages.at(-1).content[0].content;
      expect(returned).toContain('Only links supplied in the current user message');
    } finally {
      preference.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('gives the final reply the actual timeout for a user-provided link', async () => {
    const preference = vi.spyOn(webSearchPreference, 'isWebSearchEnabled').mockReturnValue(false);
    const url = 'https://example.org/score';
    const send = vi.fn(async () => Response.json({ code: 'fetch_failed', error: 'UND_ERR_CONNECT_TIMEOUT' }, { status: 502 }));
    vi.stubGlobal('fetch', send);
    anthropicStreamMock.mockReturnValueOnce(respond('', 'readWebPage', { url }))
      .mockReturnValueOnce(respond('I could not read the score.'))
      .mockReturnValueOnce(respond('The link timed out.'));
    try {
      await expect(runConversationTurn(request(`Read ${url}`))).resolves.toMatchObject({ text: 'The link timed out.' });
      const replyRequest = anthropicStreamMock.mock.calls.at(-1)![0];
      expect(JSON.parse(replyRequest.messages.at(-1).content).sessionResult.webAccess)
        .toEqual({ mode: 'user_links_only', allowedUrls: [url], reads: [{ url, kind: 'page', outcome: 'timeout' }] });
      expect(send).toHaveBeenCalledOnce();
    } finally {
      preference.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('continues to expose attachment analysis without exposing public image URLs', async () => {
    const preference = vi.spyOn(webSearchPreference, 'isWebSearchEnabled').mockReturnValue(false);
    const image = {
      id: 'score', name: 'score.jpg', path: 'owner/score.jpg', mimeType: 'image/jpeg',
      size: 100, width: 100, height: 100, publicUrl: 'https://storage.test/score.jpg',
    };
    const send = vi.fn(async () => Response.json({ choices: [{ message: { content: 'Printed music' } }] }));
    vi.stubGlobal('fetch', send);
    anthropicStreamMock.mockReturnValueOnce(respond('', 'readImage', { images: [1], focus: 'Read it' }))
      .mockReturnValueOnce(respond('Printed music'))
      .mockReturnValueOnce(respond('Printed music'));
    try {
      await runConversationTurn(request('What is in this attachment?', { images: [image] }));
      const schema = anthropicStreamMock.mock.calls[0][0].tools.find((tool: { name: string }) => tool.name === 'readImage');
      expect(Object.keys(schema.input_schema.properties)).toEqual(['replyLanguage', 'focus', 'images']);
      expect(send).toHaveBeenCalledOnce();
      expect(send).toHaveBeenCalledWith('/api/official/v1/chat/completions', expect.anything());
    } finally {
      preference.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('takes plain text without a tool call as the answer, with no reply tool offered or call forced', async () => {
    anthropicStreamMock
      .mockReturnValueOnce(respond('Hi there.'))
      .mockReturnValueOnce(respond('Hi there.'));
    await expect(runConversationTurn(request('Hello'))).resolves.toMatchObject({ kind: 'reply' });
    const routerRequest = anthropicStreamMock.mock.calls[0][0];
    expect(routerRequest.tool_choice).toBeUndefined();
    expect(routerRequest.tools.map((tool: { name: string }) => tool.name)).not.toContain('reply');
    expect(runAgentLoopMock).not.toHaveBeenCalled();
  });
});
