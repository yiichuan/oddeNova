import { afterEach, describe, expect, it, vi } from 'vitest';

describe('i18n', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('keeps the Studio page name distinct from the agent and its roles', async () => {
    const { t } = await import('../i18n');
    const names = (language: string) => ['navHome', 'builtInAgent', 'agentRouter', 'agentSession', 'agentSoundPicker']
      .map(key => t(key, language));
    expect(names('zh')).toEqual(['工作室', '内置 Agent', '对话 Agent', '创作 Agent', '选音助手']);
    expect(names('en')).toEqual(['Studio', 'Built-in Agent', 'Router', 'Session Agent', 'Sound Picker']);
  });

  it('persists explicit choices across loads and restores the browser locale on reset', async () => {
    const data = new Map<string, string>([['vibe_lang', 'unsupported']]);
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => data.get(key), setItem: (key: string, value: string) => data.set(key, value),
      removeItem: (key: string) => data.delete(key),
    });
    vi.stubGlobal('navigator', { language: 'zh-Hans' });
    const initial = await import('../language-preferences');
    expect(initial.getLanguageSnapshot()).toEqual({ preference: 'system', language: 'zh' });
    initial.setLanguagePreference('en');
    vi.resetModules();
    const reloaded = await import('../language-preferences');
    const ui = await import('../i18n');
    expect(reloaded.getLanguageSnapshot()).toEqual({ preference: 'en', language: 'en' });
    expect(ui.zh).toBe(false);
    expect(ui.t('navHome')).toBe('Studio');
    reloaded.setLanguagePreference('system');
    expect(ui.zh).toBe(true);
    expect(ui.isZh()).toBe(true);
    expect(ui.t('navHome')).toBe('工作室');
    expect(data.has('vibe_lang')).toBe(false);
  });

  it('keeps a choice in memory if storage is denied', async () => {
    const blocked = () => { throw new Error('blocked'); };
    vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked, removeItem: blocked });
    vi.stubGlobal('navigator', { language: 'es-MX' });
    const ui = await import('../language-preferences');
    expect(ui.getLanguageSnapshot()).toEqual({ preference: 'system', language: 'en' });
    ui.setLanguagePreference('zh');
    expect(ui.zh).toBe(true);
    ui.setLanguagePreference('system');
    expect(ui.zh).toBe(false);
  });

  it('shows the network retry message in Chinese', async () => {
    vi.stubGlobal('navigator', { language: 'zh-CN' });
    vi.resetModules();

    const { t } = await import('../i18n');

    expect(t('agentResponseFailed')).toBe('网络发生错误，请重试');
  });
});
