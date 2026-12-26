import { describe, expect, it, vi } from 'vitest';
import { officialRole, aiGatewayLimits, resolveOfficialRoute, toAiGatewayBody, withMandatoryReasoning } from '../../../server/official-model-route';

describe('official model routes', () => {
  it('reads humming notes on AI Gateway GPT-6.2 Sol unless the console or environment chooses', () => {
    expect(resolveOfficialRoute('humming', {})).toEqual({ upstream: 'gateway', model: 'openai/gpt-6.2-sol', source: 'default' });
    expect(resolveOfficialRoute('humming', { OFFICIAL_HUMMING_MODEL: 'deepseek:deepseek-flash' }))
      .toEqual({ upstream: 'deepseek', model: 'deepseek-flash', source: 'environment' });
    expect(resolveOfficialRoute('humming', {}, { humming: { model: 'gateway:zai/glm-5.4' } }))
      .toEqual({ upstream: 'gateway', model: 'zai/glm-5.4', source: 'console' });
  });

  it('reads only the roles it knows', () => {
    expect(officialRole('session')).toBe('session');
    expect(officialRole(['router'])).toBe('router');
    expect(officialRole('admin')).toBeUndefined();
    expect(officialRole(undefined)).toBeUndefined();
  });

  it('keeps DeepSeek as sent when no model is set, the role is unknown or the value is not understood', () => {
    expect(resolveOfficialRoute(undefined, { OFFICIAL_SESSION_MODEL: 'gateway:x/y' })).toEqual({ upstream: 'deepseek', source: 'default' });
    expect(resolveOfficialRoute('router', { OFFICIAL_SESSION_MODEL: 'gateway:x/y' })).toEqual({ upstream: 'deepseek', source: 'default' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(resolveOfficialRoute('session', { OFFICIAL_SESSION_MODEL: 'x/y' })).toEqual({ upstream: 'deepseek', source: 'default' });
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it('routes a role to the model its variable names, with AI Gateway upstreams when given', () => {
    expect(resolveOfficialRoute('session', { OFFICIAL_SESSION_MODEL: 'deepseek:deepseek-v4-pro' }))
      .toEqual({ upstream: 'deepseek', model: 'deepseek-v4-pro', source: 'environment' });
    expect(resolveOfficialRoute('session', {
      OFFICIAL_SESSION_MODEL: ' gateway:anthropic/claude-x ', OFFICIAL_SESSION_PROVIDERS: 'anthropic, google-vertex,',
    })).toEqual({ upstream: 'gateway', model: 'anthropic/claude-x', providers: ['anthropic', 'vertex'], source: 'environment' });
  });

  it('takes the console\'s model before the environment\'s, and passes over one it does not understand', () => {
    const env = { OFFICIAL_SESSION_MODEL: 'deepseek:deepseek-v4-pro' };
    expect(resolveOfficialRoute('session', env, { session: { model: 'gateway:moonshotai/kimi-k3.1-pro', providers: ['moonshotai'] } }))
      .toEqual({ upstream: 'gateway', model: 'moonshotai/kimi-k3.1-pro', providers: ['moonshot'], source: 'console' });
    expect(resolveOfficialRoute('session', env, { session: { model: 'nonsense' } }))
      .toEqual({ upstream: 'deepseek', model: 'deepseek-v4-pro', source: 'environment' });
    expect(resolveOfficialRoute('router', env, { session: { model: 'deepseek:x' } })).toEqual({ upstream: 'deepseek', source: 'default' });
  });

  it('takes the limits from the console, else the environment, else the defaults', () => {
    expect(aiGatewayLimits({}, {})).toEqual({ dailyRequests: 300, maxTokens: 65536 });
    expect(aiGatewayLimits({}, { OFFICIAL_AI_GATEWAY_DAILY_REQUESTS: '50', OFFICIAL_AI_GATEWAY_MAX_TOKENS: 'lots' }))
      .toEqual({ dailyRequests: 50, maxTokens: 65536 });
    expect(aiGatewayLimits({ dailyRequests: 0, maxTokens: 8000 }, { OFFICIAL_AI_GATEWAY_DAILY_REQUESTS: '50' }))
      .toEqual({ dailyRequests: 0, maxTokens: 8000 });
  });

  it('holds output tokens to the limit', () => {
    const route = { upstream: 'gateway', model: 'm' } as const;
    expect(toAiGatewayBody({ max_tokens: 131072 }, route, 32000)).toEqual({ model: 'm', max_tokens: 32000 });
    expect(toAiGatewayBody({ max_tokens: 1000 }, route, 32000)).toEqual({ model: 'm', max_tokens: 1000 });
    expect(toAiGatewayBody({ max_completion_tokens: 99999 }, route, 32000)).toEqual({ model: 'm', max_tokens: 32000 });
  });

  it('maps a legacy stored route and its provider names to Gateway', () => {
    const settings = { session: { model: 'openrouter:z-ai/glm-5.4', providers: ['google-vertex', 'amazon-bedrock'] } };
    expect(resolveOfficialRoute('session', {}, settings)).toMatchObject({
      upstream: 'gateway', model: 'zai/glm-5.4', providers: ['vertex', 'bedrock'], source: 'console',
    });
  });

  it('limits output and discards routing overrides from the client', () => {
    const body = { models: ['other'], providerOptions: { gateway: { models: ['other'] } }, max_completion_tokens: 20 };
    expect(toAiGatewayBody(body, { upstream: 'gateway', model: 'openai/gpt-6.2-sol' }, 100)).toEqual({
      model: 'openai/gpt-6.2-sol', max_tokens: 20,
    });
  });

  it('rewrites a DeepSeek request for AI Gateway', () => {
    const body = {
      model: 'deepseek-flash', temperature: 0.7, max_tokens: 1000, stream: true, stream_options: { include_usage: true },
      thinking: { type: 'enabled' }, reasoning_effort: 'max', tools: [{ type: 'function' }], tool_choice: 'auto',
      messages: [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: '', reasoning_content: 'thought', reasoning_details: [{ type: 'reasoning.text' }] },
      ],
    };
    expect(toAiGatewayBody(body, { upstream: 'gateway', model: 'anthropic/claude-x', providers: ['anthropic'] })).toEqual({
      model: 'anthropic/claude-x', max_tokens: 1000, stream: true, stream_options: { include_usage: true },
      tools: [{ type: 'function' }], tool_choice: 'auto',
      messages: [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: '', reasoning_details: [{ type: 'reasoning.text' }] },
      ],
      reasoning: { effort: 'high' },
      providerOptions: { gateway: { order: ['anthropic'], only: ['anthropic'], caching: 'auto' } },
    });
  });

  it('enables Gateway automatic caching for Claude', () => {
    const messages = [
      { role: 'system', content: 'Session prompt' },
      { role: 'user', content: 'hi' },
      { role: 'system', content: 'later note' },
    ];
    expect(toAiGatewayBody({ messages }, { upstream: 'gateway', model: 'anthropic/claude-opus-5.5' })).toEqual({
      model: 'anthropic/claude-opus-5.5',
      messages,
      providerOptions: { gateway: { caching: 'auto' } },
    });
    expect(toAiGatewayBody({ messages }, { upstream: 'gateway', model: 'openai/gpt-6.2-sol' })).toEqual({
      model: 'openai/gpt-6.2-sol', messages,
    });
  });

  it('turns reasoning off when DeepSeek thinking is off, and leaves it to the model when nothing is said', () => {
    const route = { upstream: 'gateway', model: 'm' } as const;
    expect(toAiGatewayBody({ thinking: { type: 'disabled' } }, route)).toEqual({ model: 'm', reasoning: { effort: 'none' } });
    expect(toAiGatewayBody({ thinking: { type: 'enabled' } }, route)).toEqual({ model: 'm', reasoning: { effort: 'medium' } });
    expect(toAiGatewayBody({ reasoning_effort: 'low' }, route)).toEqual({ model: 'm', reasoning: { effort: 'low' } });
    // The humming transcription's low thinking, as the official client writes it.
    expect(toAiGatewayBody({ thinking: { type: 'enabled' }, reasoning_effort: 'low' }, route)).toEqual({ model: 'm', reasoning: { effort: 'low' } });
    expect(toAiGatewayBody({}, route)).toEqual({ model: 'm' });
  });

  it('turns reasoning back on at low effort only for a model that refused it off', () => {
    const off = { model: 'm', reasoning: { effort: 'none' } };
    const refusal = '{"error":{"message":"Reasoning is mandatory for this endpoint and cannot be disabled."}}';
    expect(withMandatoryReasoning(off, 400, refusal)).toEqual({ model: 'm', reasoning: { effort: 'low' } });
    expect(withMandatoryReasoning(off, 400, '{"error":{"message":"bad tools"}}')).toBeUndefined();
    expect(withMandatoryReasoning({ model: 'm', reasoning: { effort: 'high' } }, 400, refusal)).toBeUndefined();
    expect(withMandatoryReasoning(off, 402, refusal)).toBeUndefined();
  });
});
