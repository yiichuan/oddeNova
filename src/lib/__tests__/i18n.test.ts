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

  it('shows the unified fallback failure message in Chinese and English', async () => {
    vi.stubGlobal('navigator', { language: 'zh-CN' });
    vi.resetModules();

    const { t } = await import('../i18n');

    expect(t('agentResponseFailed', 'zh')).toBe('请求未能完成，请稍后重试。');
    expect(t('agentResponseFailed', 'en')).toBe('Something went wrong. Please try again.');
  });

  it('keeps cycle wording in export cycle copy and strips internal jargon from user-facing copy', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const source = fs.readFileSync(path.resolve(process.cwd(), 'src/lib/i18n.ts'), 'utf8');
    const {
      t,
      FAVORITES_EMPTY_ZH,
      THEME_SONG_INTRO_ZH,
      FEATURED_OPENED_INTRO_ZH,
      ONBOARDING_PRACTICE_INTRO_ZH,
    } = await import('../i18n');

    expect(t('startCycle', 'zh')).toContain('cycle');
    expect(t('endCycle', 'zh')).toContain('cycle');
    expect(t('cycleError', 'zh')).toContain('cycle');
    expect(t('startCycle', 'en').toLowerCase()).toContain('cycle');
    expect(t('endCycle', 'en').toLowerCase()).toContain('cycle');
    expect(t('cycleError', 'en').toLowerCase()).toContain('cycle');

    expect(FAVORITES_EMPTY_ZH).toBeTruthy();
    expect(THEME_SONG_INTRO_ZH).toBeTruthy();
    expect(FEATURED_OPENED_INTRO_ZH).toBeTruthy();
    expect(ONBOARDING_PRACTICE_INTRO_ZH).toBeTruthy();

    const dictMatch = source.match(/const S: Record<string, readonly \[string, string\]> = \{([\s\S]*?)\n\};/);
    expect(dictMatch).not.toBeNull();
    const keys = [...dictMatch![1].matchAll(/^\s*([a-zA-Z0-9_]+)\s*:/gm)].map(m => m[1]);
    expect(keys.length).toBeGreaterThan(50);

    const forbidden = /千问|\bqwen\b|supabase|oddenova-strudel|桥接\s*helper|previousBindingId|\boutbox\b|\bcheckpoint\b|\bpaperang\b|对话\s*Agent|chat\s*agent|\bagent\b|\bMiB\b|\bcodex\b|\bdeepseek\b|\bchatgpt\b|codex\s+login|DEEPSEEK_API_KEY|\/console|\brouter\b|sign\s+in\s+required/i;
    const adminToolKeys = new Set(['builtInAgent', 'agentRouter', 'agentSession', 'agentSoundPicker']);
    for (const key of keys) {
      if (key.startsWith('agentTrace') || adminToolKeys.has(key)) continue;
      for (const lang of ['zh', 'en'] as const) {
        const value = t(key, lang);
        expect(value, `key "${key}" (${lang}) leaked internal jargon: ${value}`).not.toMatch(forbidden);
      }
    }
  });
});
