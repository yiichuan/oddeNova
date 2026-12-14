import { describe, expect, it, vi } from 'vitest';
import { officialRole, openRouterLimits, resolveOfficialRoute, toOpenRouterBody, withMandatoryReasoning } from '../../../server/official-model-route';

describe('official model routes', () => {
  it('reads humming notes on OpenRouter GPT-6.2 Sol unless the console or environment chooses', () => {
    expect(resolveOfficialRoute('humming', {})).toEqual({ upstream: 'openrouter', model: 'openai/gpt-6.2-sol', source: 'default' });
    expect(resolveOfficialRoute('humming', { OFFICIAL_HUMMING_MODEL: 'deepseek:deepseek-flash' }))
      .toEqual({ upstream: 'deepseek', model: 'deepseek-flash', source: 'environment' });
    expect(resolveOfficialRoute('humming', {}, { humming: { model: 'openrouter:z-ai/glm-5.4' } }))
      .toEqual({ upstream: 'openrouter', model: 'z-ai/glm-5.4', source: 'console' });
  });

  it('reads only the roles it knows', () => {
    expect(officialRole('session')).toBe('session');
    expect(officialRole(['router'])).toBe('router');
    expect(officialRole('admin')).toBeUndefined();
    expect(officialRole(undefined)).toBeUndefined();
  });

  it('keeps DeepSeek as sent when no model is set, the role is unknown or the value is not understood', () => {
    expect(resolveOfficialRoute(undefined, { OFFICIAL_SESSION_MODEL: 'openrouter:x/y' })).toEqual({ upstream: 'deepseek', source: 'default' });
    expect(resolveOfficialRoute('router', { OFFICIAL_SESSION_MODEL: 'openrouter:x/y' })).toEqual({ upstream: 'deepseek', source: 'default' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(resolveOfficialRoute('session', { OFFICIAL_SESSION_MODEL: 'x/y' })).toEqual({ upstream: 'deepseek', source: 'default' });
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it('routes a role to the model its variable names, with OpenRouter upstreams when given', () => {
    expect(resolveOfficialRoute('session', { OFFICIAL_SESSION_MODEL: 'deepseek:deepseek-v4-pro' }))
      .toEqual({ upstream: 'deepseek', model: 'deepseek-v4-pro', source: 'environment' });
    expect(resolveOfficialRoute('session', {
      OFFICIAL_SESSION_MODEL: ' openrouter:anthropic/claude-x ', OFFICIAL_SESSION_PROVIDERS: 'anthropic, google-vertex,',
    })).toEqual({ upstream: 'openrouter', model: 'anthropic/claude-x', providers: ['anthropic', 'google-vertex'], source: 'environment' });
  });

  it('takes the console\'s model before the environment\'s, and passes over one it does not understand', () => {
    const env = { OFFICIAL_SESSION_MODEL: 'deepseek:deepseek-v4-pro' };
    expect(resolveOfficialRoute('session', env, { session: { model: 'openrouter:moonshotai/kimi-k3.1-pro', providers: ['moonshotai'] } }))
      .toEqual({ upstream: 'openrouter', model: 'moonshotai/kimi-k3.1-pro', providers: ['moonshotai'], source: 'console' });
    expect(resolveOfficialRoute('session', env, { session: { model: 'nonsense' } }))
      .toEqual({ upstream: 'deepseek', model: 'deepseek-v4-pro', source: 'environment' });
    expect(resolveOfficialRoute('router', env, { session: { model: 'deepseek:x' } })).toEqual({ upstream: 'deepseek', source: 'default' });
  });

  it('takes the limits from the console, else the environment, else the defaults', () => {
    expect(openRouterLimits({}, {})).toEqual({ dailyRequests: 300, maxTokens: 65536 });
    expect(openRouterLimits({}, { OFFICIAL_OPENROUTER_DAILY_REQUESTS: '50', OFFICIAL_OPENROUTER_MAX_TOKENS: 'lots' }))
      .toEqual({ dailyRequests: 50, maxTokens: 65536 });
    expect(openRouterLimits({ dailyRequests: 0, maxTokens: 8000 }, { OFFICIAL_OPENROUTER_DAILY_REQUESTS: '50' }))
      .toEqual({ dailyRequests: 0, maxTokens: 8000 });
  });

  it('holds output tokens to the limit', () => {
    const route = { upstream: 'openrouter', model: 'm' } as const;
    expect(toOpenRouterBody({ max_tokens: 131072 }, route, 32000)).toEqual({ model: 'm', max_tokens: 32000 });
    expect(toOpenRouterBody({ max_tokens: 1000 }, route, 32000)).toEqual({ model: 'm', max_tokens: 1000 });
    expect(toOpenRouterBody({ max_completion_tokens: 99999 }, route, 32000)).toEqual({ model: 'm', max_tokens: 32000 });
  });

  it('rewrites a DeepSeek request for OpenRouter', () => {
    const body = {
      model: 'deepseek-flash', temperature: 0.7, max_tokens: 1000, stream: true, stream_options: { include_usage: true },
      thinking: { type: 'enabled' }, reasoning_effort: 'max', tools: [{ type: 'function' }], tool_choice: 'auto',
      messages: [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: '', reasoning_content: 'thought', reasoning_details: [{ type: 'reasoning.text' }] },
      ],
    };
    expect(toOpenRouterBody(body, { upstream: 'openrouter', model: 'anthropic/claude-x', providers: ['anthropic'] })).toEqual({
      model: 'anthropic/claude-x', max_tokens: 1000, stream: true, stream_options: { include_usage: true },
      tools: [{ type: 'function' }], tool_choice: 'auto',
      messages: [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: '', reasoning_details: [{ type: 'reasoning.text' }] },
      ],
      cache_control: { type: 'ephemeral' },
      reasoning: { effort: 'high' },
      provider: { order: ['anthropic'], allow_fallbacks: false },
    });
  });

  it('marks a Claude request for caching at the first system message and at the end, and only a Claude request', () => {
    const messages = [
      { role: 'system', content: 'Session prompt' },
      { role: 'user', content: 'hi' },
      { role: 'system', content: 'later note' },
    ];
    expect(toOpenRouterBody({ messages }, { upstream: 'openrouter', model: 'anthropic/claude-opus-5.5' })).toEqual({
      model: 'anthropic/claude-opus-5.5',
      cache_control: { type: 'ephemeral' },
      messages: [
        { role: 'system', content: [{ type: 'text', text: 'Session prompt', cache_control: { type: 'ephemeral' } }] },
        { role: 'user', content: 'hi' },
        { role: 'system', content: 'later note' },
      ],
    });
    expect(toOpenRouterBody({ messages }, { upstream: 'openrouter', model: 'openai/gpt-6.2-sol' })).toEqual({
      model: 'openai/gpt-6.2-sol', messages,
    });
  });

  it('turns reasoning off when DeepSeek thinking is off, and leaves it to the model when nothing is said', () => {
    const route = { upstream: 'openrouter', model: 'm' } as const;
    expect(toOpenRouterBody({ thinking: { type: 'disabled' } }, route)).toEqual({ model: 'm', reasoning: { enabled: false } });
    expect(toOpenRouterBody({ thinking: { type: 'enabled' } }, route)).toEqual({ model: 'm', reasoning: { effort: 'medium' } });
    expect(toOpenRouterBody({ reasoning_effort: 'low' }, route)).toEqual({ model: 'm', reasoning: { effort: 'low' } });
    // The humming transcription's low thinking, as the official client writes it.
    expect(toOpenRouterBody({ thinking: { type: 'enabled' }, reasoning_effort: 'low' }, route)).toEqual({ model: 'm', reasoning: { effort: 'low' } });
    expect(toOpenRouterBody({}, route)).toEqual({ model: 'm' });
  });

  it('turns reasoning back on at low effort only for a model that refused it off', () => {
    const off = { model: 'm', reasoning: { enabled: false } };
    const refusal = '{"error":{"message":"Reasoning is mandatory for this endpoint and cannot be disabled."}}';
    expect(withMandatoryReasoning(off, 400, refusal)).toEqual({ model: 'm', reasoning: { effort: 'low' } });
    expect(withMandatoryReasoning(off, 400, '{"error":{"message":"bad tools"}}')).toBeUndefined();
    expect(withMandatoryReasoning({ model: 'm', reasoning: { effort: 'high' } }, 400, refusal)).toBeUndefined();
    expect(withMandatoryReasoning(off, 402, refusal)).toBeUndefined();
  });
});
