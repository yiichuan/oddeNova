import { useId, useState } from 'react';
import { isOpenRouterModelId } from '../../../shared/official-model';
import { saveProviderSettings } from '../../lib/model-settings';
import { type ProviderType, PROVIDER_PRESETS, getSelectedModel } from '../../services/llm-config';
import qrCode from '../../assets/oddeNova音乐制作社区二维码.png';
import { t, zh } from '../../lib/i18n';
import { getCommunityInviteText, isApiKeyRequiredForProvider } from './apiKeyModalUtils';

interface ApiKeyModalProps {
  onClose: () => void;
  onSaved?: () => void;
  /** When true, hides the "cancel" button and forces the user to fill in the key (first-run, no config). */
  required?: boolean;
}

const PROVIDER_ORDER: ProviderType[] = zh
  ? ['official', 'deepseek', 'glm', 'kimi', 'anthropic', 'openai']
  : ['official', 'anthropic', 'openai', 'deepseek', 'glm', 'kimi'];

/** Read the saved API Key for each provider separately. */
function getProviderKey(p: ProviderType): string {
  return localStorage.getItem(`vibe_api_key_${p}`) || '';
}

export default function ApiKeyModal({ onClose, onSaved, required = false }: ApiKeyModalProps) {
  const rawProvider = localStorage.getItem('vibe_provider');
  const savedProvider: ProviderType =
    rawProvider && rawProvider in PROVIDER_PRESETS ? (rawProvider as ProviderType) : 'official';
  const savedKey = getProviderKey(savedProvider);

  const [provider, setProvider] = useState<ProviderType>(
    PROVIDER_ORDER.includes(savedProvider) ? savedProvider : 'official'
  );
  const [apiKey, setApiKey] = useState(getProviderKey(savedProvider));
  const [model, setModel] = useState(getSelectedModel(
    PROVIDER_ORDER.includes(savedProvider) ? savedProvider : 'official'
  ));
  const [officialModel, setOfficialModel] = useState(() => getSelectedModel('official'));
  const officialModelInputId = useId();
  const apiKeyRequired = isApiKeyRequiredForProvider(provider);
  const modelInvalid = provider === 'official' && !!officialModel.trim() && !isOpenRouterModelId(officialModel.trim());
  const canSave = !modelInvalid && (!apiKeyRequired || !!apiKey.trim());
  const communityInvite = getCommunityInviteText();

  const handleProviderChange = (p: ProviderType) => {
    if (apiKey.trim()) {
      localStorage.setItem(`vibe_api_key_${provider}`, apiKey.trim());
    }
    if (PROVIDER_PRESETS[provider].models) {
      localStorage.setItem(`vibe_model_${provider}`, model);
    }
    setProvider(p);
    setApiKey(getProviderKey(p));
    setModel(getSelectedModel(p));
  };

  const handleSave = () => {
    if (!canSave) return;
    saveProviderSettings(provider, { apiKey, model: provider === 'official' ? officialModel : model });

    onSaved?.();
    onClose();
  };

  const hasCurrentProviderConfig = savedProvider === 'official' || !!savedKey;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--color-overlay-backdrop)] backdrop-blur-[2px]">
      <div className="bg-bg-secondary border border-border rounded-dialog p-6 w-[420px] max-w-[90vw] shadow-dialog-overlay">
        <h2 className="text-lg font-semibold text-text-primary mb-2">{t('settingsModel')}</h2>
        <p className="text-xs text-text-muted mb-7">
          {t(provider === 'official' ? 'officialProviderDescription' : 'apiKeyDesc')}
        </p>

        {/* Current active status */}
        {hasCurrentProviderConfig && (
          <div className="flex items-center gap-2 mb-7">
            <span className="w-1.5 h-1.5 rounded-full bg-green-400 shrink-0 mt-px" />
            <span className="text-xs text-text-muted">{t('currentUsing')}</span>
            <span className="text-xs text-text-secondary font-medium">{savedProvider === 'official' ? t('officialLabel') : PROVIDER_PRESETS[savedProvider].label}</span>
            <span className="text-text-muted/40 text-xs">·</span>
            <span className="min-w-0 truncate text-xs text-text-muted font-mono">{getSelectedModel(savedProvider)}</span>
          </div>
        )}

        <div className="space-y-3">
          {/* Provider selection */}
          <div>
            <label className="text-xs text-text-secondary mb-1 block">{t('provider')}</label>
            <div className="relative">
              <select
                value={provider}
                onChange={(e) => handleProviderChange(e.target.value as ProviderType)}
                className="w-full appearance-none bg-bg-primary text-text-primary text-base rounded-lg px-3 py-2.5 pr-9 outline-none border border-border focus:border-accent/50 cursor-pointer"
              >
                {PROVIDER_ORDER.map((p) => (
                  <option key={p} value={p}>{p === 'official' ? t('officialLabel') : PROVIDER_PRESETS[p].label}</option>
                ))}
              </select>
              <svg
                className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-text-muted"
                width="12" height="12" viewBox="0 0 12 12" fill="none"
                stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"
              >
                <polyline points="2,4 6,8 10,4" />
              </svg>
            </div>
          </div>

          {/* API Key */}
          {apiKeyRequired && (
            <div>
              <label className="text-xs text-text-secondary mb-1 block">API Key *</label>
              <ApiKeyInput
                value={apiKey}
                onChange={setApiKey}
                onEnter={handleSave}
                placeholder="sk-..."
              />
            </div>
          )}

          {/* Model selection */}
          {provider === 'official' ? (
            <div>
              <label htmlFor={officialModelInputId} className="text-xs text-text-secondary mb-1 block">{t('model')}</label>
              <input
                id={officialModelInputId}
                value={officialModel}
                onChange={(e) => setOfficialModel(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleSave()}
                placeholder={PROVIDER_PRESETS.official.model}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                aria-invalid={modelInvalid}
                aria-describedby={`${officialModelInputId}-hint`}
                className="w-full bg-bg-primary text-text-primary text-base rounded-lg px-3 py-2.5 outline-none border border-border focus:border-accent/50"
              />
              <p id={`${officialModelInputId}-hint`} className="mt-1 text-xs text-text-muted">
                {t(modelInvalid ? 'officialModelInvalid' : 'officialModelHint')}
              </p>
            </div>
          ) : PROVIDER_PRESETS[provider].models && (
            <div>
              <label className="text-xs text-text-secondary mb-1 block">{t('model')}</label>
              <div className="relative">
                <select
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  className="w-full appearance-none bg-bg-primary text-text-primary text-base rounded-lg px-3 py-2.5 pr-9 outline-none border border-border focus:border-accent/50 cursor-pointer"
                >
                  {PROVIDER_PRESETS[provider].models!.map((m) => (
                    <option key={m} value={m}>{m}</option>
                  ))}
                </select>
                <svg
                  className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-text-muted"
                  width="12" height="12" viewBox="0 0 12 12" fill="none"
                  stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"
                >
                  <polyline points="2,4 6,8 10,4" />
                </svg>
              </div>
            </div>
          )}
        </div>

        {/* QR code banner */}
        <div className="flex items-center gap-3 mt-5 pt-5 border-t border-border">
          <img src={qrCode} alt={communityInvite.alt} className="qr-plate w-16 h-16 rounded-lg p-1 shrink-0 object-contain" />
          <div>
            <p className="text-sm font-medium text-text-secondary">{communityInvite.title}</p>
          </div>
        </div>

        <div className="flex gap-3 mt-5">
          {!required && (
            <button
              onClick={onClose}
              className="flex-1 py-2.5 text-sm text-text-secondary bg-bg-tertiary rounded-lg hover:bg-border transition-colors"
            >
              {t('cancel')}
            </button>
          )}
          {required && (
            <button
              onClick={onClose}
              className="flex-1 py-2.5 text-sm text-text-secondary bg-bg-tertiary rounded-lg hover:bg-border transition-colors"
            >
              {t('setUpLater')}
            </button>
          )}
          <button
            onClick={handleSave}
            disabled={!canSave}
            className="flex-1 py-2.5 text-sm text-on-accent bg-accent rounded-lg hover:bg-accent-light transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {t('save')}
          </button>
        </div>
      </div>
    </div>
  );
}

function ApiKeyInput({
  value, onChange, onEnter, placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  onEnter: () => void;
  placeholder: string;
}) {
  const [show, setShow] = useState(false);
  return (
    <div className="relative">
      <input
        type={show ? 'text' : 'password'}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && onEnter()}
        placeholder={placeholder}
        className="w-full bg-bg-primary text-text-primary text-base rounded-lg px-3 py-2.5 pr-9 outline-none border border-border focus:border-accent/50"
        autoFocus
      />
      <button
        type="button"
        onClick={() => setShow(v => !v)}
        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-text-muted hover:text-text-secondary transition-colors"
        tabIndex={-1}
      >
        {show ? (
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
            <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
            <line x1="1" y1="1" x2="23" y2="23" />
          </svg>
        ) : (
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
            <circle cx="12" cy="12" r="3" />
          </svg>
        )}
      </button>
    </div>
  );
}
