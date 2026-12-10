import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import {
  allowProviderChoice,
  getActiveModelConfig,
  getSelectedModel,
  getSelectedThinkingLevel,
  setSelectedThinkingLevel,
  hasApiKeyConfigured,
  normalizeProvider,
  PROVIDER_PRESETS,
  THINKING_LEVELS,
} from '../llm-config';

function installLocalStorage(): void {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: vi.fn((key: string) => store.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => { store.set(key, value); }),
    removeItem: vi.fn((key: string) => { store.delete(key); }),
    clear: vi.fn(() => { store.clear(); }),
  });
}

beforeEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.stubEnv('VITE_API_KEY', '');
  vi.stubEnv('VITE_BASE_URL', '');
  installLocalStorage();
  allowProviderChoice(false);
});

afterEach(() => vi.unstubAllGlobals());

describe('normalizeProvider', () => {
  it('returns "official" when raw is null', () => {
    expect(normalizeProvider(null)).toBe('official');
  });

  it('returns "official" when raw is empty string', () => {
    expect(normalizeProvider('')).toBe('official');
  });

  it('returns known provider IDs unchanged', () => {
    expect(normalizeProvider('deepseek')).toBe('deepseek');
    expect(normalizeProvider('kimi')).toBe('kimi');
    expect(normalizeProvider('openai')).toBe('openai');
    expect(normalizeProvider('anthropic')).toBe('anthropic');
    expect(normalizeProvider('official')).toBe('official');
    expect(normalizeProvider('glm')).toBe('glm');
  });

  it('returns "official" for unknown / legacy provider strings', () => {
    expect(normalizeProvider('openai-compat')).toBe('official');
    expect(normalizeProvider('custom')).toBe('official');
    expect(normalizeProvider('qiniu')).toBe('official');
    expect(normalizeProvider('unknown-provider')).toBe('official');
  });
});

describe('PROVIDER_PRESETS', () => {
  const requiredKeys = ['label', 'baseURL', 'model', 'protocol'] as const;
  const expectedProviders = ['deepseek', 'kimi', 'openai', 'anthropic', 'official', 'glm'] as const;

  it('defines all expected providers', () => {
    for (const provider of expectedProviders) {
      expect(PROVIDER_PRESETS).toHaveProperty(provider);
    }
  });

  it.each(expectedProviders)('"%s" preset has all required fields', (provider) => {
    const preset = PROVIDER_PRESETS[provider];
    for (const key of requiredKeys) {
      expect(preset[key], `${provider}.${key} should be a non-empty string`).toBeTruthy();
    }
  });

  it.each(expectedProviders)('"%s" preset has valid protocol', (provider) => {
    const { protocol } = PROVIDER_PRESETS[provider];
    expect(['anthropic', 'openai']).toContain(protocol);
  });

  it.each(expectedProviders)('"%s" baseURL uses the expected transport', (provider) => {
    if (provider === 'official') {
      expect(PROVIDER_PRESETS[provider].baseURL).toMatch(/^\/api\//);
      return;
    }
    expect(PROVIDER_PRESETS[provider].baseURL).toMatch(/^https:\/\//);
  });
});

describe('PROVIDER_PRESETS models lists', () => {
  const providersWithModels = ['deepseek', 'kimi', 'openai', 'anthropic', 'glm'] as const;

  it.each(providersWithModels)('"%s" has a non-empty models list', (provider) => {
    expect(PROVIDER_PRESETS[provider].models?.length).toBeGreaterThan(0);
  });

  it('"official" does not define a models list', () => {
    expect(PROVIDER_PRESETS.official.models).toBeUndefined();
  });

  it.each(['deepseek', 'kimi', 'openai', 'glm'] as const)('"%s" models list includes its preset.model', (provider) => {
    const preset = PROVIDER_PRESETS[provider];
    expect(preset.models).toContain(preset.model);
  });

  it('glm models list includes glm-5.2 as a selectable model', () => {
    expect(PROVIDER_PRESETS.glm.models).toContain('glm-5.2');
  });

  it('anthropic models[0] matches the built-in anthropic default', () => {
    expect(PROVIDER_PRESETS.anthropic.models?.[0]).toBe('claude-opus-5');
  });

  it('drops retired / unconfirmed model ids from every selectable list', () => {
    const allModels = (Object.keys(PROVIDER_PRESETS) as (keyof typeof PROVIDER_PRESETS)[])
      .flatMap((provider) => PROVIDER_PRESETS[provider].models ?? []);
    for (const retired of ['deepseek-v4-flash', 'kimi-k2.5', 'gpt-5.5-mini']) {
      expect(allModels).not.toContain(retired);
    }
  });

  it('lists the catalogued options per provider in display order', () => {
    expect(PROVIDER_PRESETS.deepseek.models).toEqual(['deepseek-flash', 'deepseek-v4-pro']);
    expect(PROVIDER_PRESETS.kimi.models).toEqual(['kimi-k2.6', 'kimi-k3', 'kimi-k2.7-code']);
    expect(PROVIDER_PRESETS.openai.models).toEqual([
      'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna', 'gpt-5.5', 'gpt-5.4', 'gpt-5.4-mini', 'gpt-5.1', 'gpt-5',
    ]);
    expect(PROVIDER_PRESETS.anthropic.models).toEqual([
      'claude-opus-5', 'claude-opus-5-5', 'claude-fable-5-1', 'claude-sonnet-5', 'claude-haiku-4-5', 'claude-sonnet-4-6', 'claude-opus-4-8',
    ]);
    expect(PROVIDER_PRESETS.glm.models).toEqual(['glm-5.2', 'glm-5.3', 'glm-5.1', 'glm-5.1-air', 'glm-5']);
  });
});

describe('official provider API key defaults', () => {
  it('treats missing provider as official and already configured', () => {
    expect(normalizeProvider(null)).toBe('official');
    expect(hasApiKeyConfigured()).toBe(true);
  });

  it('uses the same-origin official proxy and a placeholder API key', () => {
    localStorage.setItem('vibe_provider', 'official');

    const cfg = getActiveModelConfig();

    expect(cfg.provider).toBe('official');
    expect(cfg.baseURL).toBe('/api/official/v1');
    expect(cfg.apiKey).toBe('official-proxy');
  });

  it('expands official proxy baseURL to the current origin in browsers', () => {
    localStorage.setItem('vibe_provider', 'official');
    vi.stubGlobal('window', {
      location: { origin: 'https://www.oddenova.com' },
    });

    expect(getActiveModelConfig().baseURL).toBe('https://www.oddenova.com/api/official/v1');
  });

  it('runs on the official models whatever provider is stored', () => {
    localStorage.setItem('vibe_provider', 'deepseek');
    localStorage.setItem('vibe_api_key', 'user-key');

    expect(getActiveModelConfig()).toMatchObject({ provider: 'official', apiKey: 'official-proxy' });
    expect(hasApiKeyConfigured()).toBe(true);
  });

  it('still requires a user key for non-official providers in a tool that allows the choice', () => {
    allowProviderChoice();
    localStorage.setItem('vibe_provider', 'deepseek');
    localStorage.removeItem('vibe_api_key');

    expect(hasApiKeyConfigured()).toBe(false);
  });
});

describe('getSelectedModel', () => {
  it('returns preset.model when no override is stored', () => {
    expect(getSelectedModel('deepseek')).toBe('deepseek-flash');
  });

  it('returns glm-5.2 as the default GLM model when no override is stored', () => {
    expect(getSelectedModel('glm')).toBe('glm-5.2');
  });

  it('returns the stored override when it is a valid model for the provider', () => {
    localStorage.setItem('vibe_model_deepseek', 'deepseek-v4-pro');
    expect(getSelectedModel('deepseek')).toBe('deepseek-v4-pro');
  });

  it('ignores an override that is not in the provider models list', () => {
    localStorage.setItem('vibe_model_deepseek', 'not-a-real-model');
    expect(getSelectedModel('deepseek')).toBe('deepseek-flash');
  });

  it('falls back to the provider default when a retired alias is stored', () => {
    localStorage.setItem('vibe_model_deepseek', 'deepseek-v4-flash');
    expect(getSelectedModel('deepseek')).toBe('deepseek-flash');
    localStorage.setItem('vibe_model_kimi', 'kimi-k2.5');
    expect(getSelectedModel('kimi')).toBe('kimi-k2.6');
    localStorage.setItem('vibe_model_openai', 'gpt-5.5-mini');
    expect(getSelectedModel('openai')).toBe('gpt-5.5');
  });

  it('falls back to the built-in anthropic default when no override is stored', () => {
    expect(getSelectedModel('anthropic')).toBe('claude-opus-5');
  });

  it('uses the exact VITE_LLM_MODEL value for anthropic when it is set', () => {
    vi.stubEnv('VITE_LLM_MODEL', 'claude-opus-5');
    expect(getSelectedModel('anthropic')).toBe('claude-opus-5');
  });

  it('does not map legacy anthropic aliases from VITE_LLM_MODEL', () => {
    vi.stubEnv('VITE_LLM_MODEL', 'sonnet');
    expect(getSelectedModel('anthropic')).toBe('sonnet');
  });

  it('returns a valid stored override for anthropic', () => {
    localStorage.setItem('vibe_model_anthropic', 'claude-opus-5');
    expect(getSelectedModel('anthropic')).toBe('claude-opus-5');
  });

  it('returns preset.model for official regardless of any stored override', () => {
    localStorage.setItem('vibe_model_official', 'whatever');
    expect(getSelectedModel('official')).toBe('deepseek-flash');
  });
});

describe('getActiveModelConfig with model overrides', () => {
  beforeEach(() => allowProviderChoice());

  it('uses the stored model override for an openai-compat provider', () => {
    localStorage.setItem('vibe_provider', 'deepseek');
    localStorage.setItem('vibe_api_key', 'sk-test');
    localStorage.setItem('vibe_model_deepseek', 'deepseek-v4-pro');

    expect(getActiveModelConfig().model).toBe('deepseek-v4-pro');
  });

  it('uses the stored model override for anthropic', () => {
    localStorage.setItem('vibe_provider', 'anthropic');
    localStorage.setItem('vibe_model_anthropic', 'claude-haiku-4-5');

    expect(getActiveModelConfig().model).toBe('claude-haiku-4-5');
  });

  it('falls back to preset.model for an openai-compat provider with no override', () => {
    localStorage.setItem('vibe_provider', 'kimi');
    localStorage.setItem('vibe_api_key', 'sk-test');

    expect(getActiveModelConfig().model).toBe('kimi-k2.6');
  });
});

describe('getSelectedThinkingLevel / setSelectedThinkingLevel', () => {
  it('defaults to medium when nothing is stored', () => {
    expect(getSelectedThinkingLevel()).toBe('medium');
  });

  it('returns the stored level when valid', () => {
    localStorage.setItem('vibe_thinking_level', 'high');
    expect(getSelectedThinkingLevel()).toBe('high');
  });

  it('falls back to medium for an invalid stored value', () => {
    localStorage.setItem('vibe_thinking_level', 'ultra');
    expect(getSelectedThinkingLevel()).toBe('medium');
  });

  it('setSelectedThinkingLevel persists a level that getSelectedThinkingLevel then returns', () => {
    setSelectedThinkingLevel('high');
    expect(localStorage.setItem).toHaveBeenCalledWith('vibe_thinking_level', 'high');
    expect(getSelectedThinkingLevel()).toBe('high');
  });

  it('reads a legacy stored "extreme" as high, the new top of the dial', () => {
    localStorage.setItem('vibe_thinking_level', 'extreme');
    expect(getSelectedThinkingLevel()).toBe('high');
  });
});

describe('THINKING_LEVELS', () => {
  it('lists all three levels in low-to-high order', () => {
    expect(THINKING_LEVELS).toEqual(['low', 'medium', 'high']);
  });
});
