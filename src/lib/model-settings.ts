import { t } from './i18n';
import { DEFAULT_OFFICIAL_MODEL, isOpenRouterModelId } from '../../shared/official-model';
import {
  PROVIDER_PRESETS,
  getSelectedModel,
  normalizeProvider,
  type ProviderType,
} from '../services/llm-config';

export const SETTINGS_PROVIDERS: ProviderType[] = [
  'official',
  'deepseek',
  'glm',
  'kimi',
  'anthropic',
  'openai',
];

export function providerLabel(provider: ProviderType): string {
  return provider === 'official' ? t('officialLabel') : PROVIDER_PRESETS[provider].label;
}

/** Id of a provider's tab in the model settings window, shared with its panel. */
export function providerTabId(idBase: string, provider: ProviderType): string {
  return `${idBase}-tab-${provider}`;
}

export interface ProviderSettingsDraft {
  apiKey: string;
  model: string;
}

export type ProviderSettingsDrafts = Record<ProviderType, ProviderSettingsDraft>;

export interface ModelSettingsSnapshot {
  activeProvider: ProviderType;
  drafts: ProviderSettingsDrafts;
}

function getStoredProviderKey(provider: ProviderType): string {
  return localStorage.getItem(`vibe_api_key_${provider}`) || '';
}

export function readModelSettingsSnapshot(): ModelSettingsSnapshot {
  const drafts = Object.fromEntries(
    (Object.keys(PROVIDER_PRESETS) as ProviderType[]).map((provider) => [
      provider,
      {
        apiKey: provider === 'official' ? '' : getStoredProviderKey(provider),
        model: getSelectedModel(provider),
      },
    ]),
  ) as ProviderSettingsDrafts;

  return {
    activeProvider: normalizeProvider(localStorage.getItem('vibe_provider')),
    drafts,
  };
}

export function isProviderSettingsDirty(
  provider: ProviderType,
  draft: ProviderSettingsDraft,
  snapshot: ModelSettingsSnapshot,
): boolean {
  const saved = snapshot.drafts[provider];
  return (
    snapshot.activeProvider !== provider
    || saved.apiKey !== draft.apiKey
    || saved.model !== draft.model
  );
}

export function hasProviderDraftChanges(
  provider: ProviderType,
  draft: ProviderSettingsDraft,
  snapshot: ModelSettingsSnapshot,
): boolean {
  const saved = snapshot.drafts[provider];
  return saved.apiKey !== draft.apiKey || saved.model !== draft.model;
}

export function saveProviderSettings(
  provider: ProviderType,
  draft: ProviderSettingsDraft,
): ProviderSettingsDraft {
  const preset = PROVIDER_PRESETS[provider];
  const model = provider === 'official'
    ? draft.model.trim() || DEFAULT_OFFICIAL_MODEL
    : preset.models?.includes(draft.model) ? draft.model : preset.model;
  const apiKey = provider === 'official' ? '' : draft.apiKey.trim();

  if (provider === 'official' && !isOpenRouterModelId(model)) {
    throw new Error('INVALID_OPENROUTER_MODEL');
  }

  if (provider !== 'official' && !apiKey) {
    throw new Error('API_KEY_REQUIRED');
  }

  localStorage.setItem('vibe_provider', provider);
  if (provider === 'official' || preset.models) {
    localStorage.setItem(`vibe_model_${provider}`, model);
  }

  if (provider === 'official') {
    localStorage.removeItem('vibe_api_key');
  } else {
    localStorage.setItem(`vibe_api_key_${provider}`, apiKey);
    localStorage.setItem('vibe_api_key', apiKey);
  }

  localStorage.removeItem('vibe_base_url');
  localStorage.removeItem('vibe_model');

  return { apiKey, model };
}
