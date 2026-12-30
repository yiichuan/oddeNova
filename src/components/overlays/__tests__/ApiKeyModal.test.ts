import { afterEach, describe, expect, it } from 'vitest';
import { getCommunityInviteText, isApiKeyRequiredForProvider } from '../apiKeyModalUtils';
import { zh } from '../../../lib/i18n';
import { setLanguagePreference } from '../../../lib/language-preferences';

describe('ApiKeyModal official provider behavior', () => {
  afterEach(() => {
    setLanguagePreference('system');
  });

  it('does not require an API key for official provider', () => {
    expect(isApiKeyRequiredForProvider('official')).toBe(false);
  });

  it('requires an API key for user-configured providers', () => {
    expect(isApiKeyRequiredForProvider('deepseek')).toBe(true);
    expect(isApiKeyRequiredForProvider('kimi')).toBe(true);
    expect(isApiKeyRequiredForProvider('anthropic')).toBe(true);
    expect(isApiKeyRequiredForProvider('glm')).toBe(true);
  });

  it('keeps Chinese WeChat community copy and uses Discord copy for English and non-Chinese fallback', () => {
    expect(getCommunityInviteText()).toEqual(
      zh
        ? { alt: '欢迎加入 oddeNova 音乐制作社群', title: '欢迎加入我们的音乐制作社群' }
        : {
          alt: 'Join our music community on Discord QR code',
          title: 'Join our music community on Discord',
        },
    );

    expect(getCommunityInviteText('zh')).toEqual({
      alt: '欢迎加入 oddeNova 音乐制作社群',
      title: '欢迎加入我们的音乐制作社群',
    });
    expect(getCommunityInviteText('zh-CN')).toEqual({
      alt: '欢迎加入 oddeNova 音乐制作社群',
      title: '欢迎加入我们的音乐制作社群',
    });
    expect(getCommunityInviteText('en')).toEqual({
      alt: 'Join our music community on Discord QR code',
      title: 'Join our music community on Discord',
    });
    expect(getCommunityInviteText('ja-JP')).toEqual({
      alt: 'Join our music community on Discord QR code',
      title: 'Join our music community on Discord',
    });

    setLanguagePreference('zh');
    expect(getCommunityInviteText()).toEqual({
      alt: '欢迎加入 oddeNova 音乐制作社群',
      title: '欢迎加入我们的音乐制作社群',
    });
    setLanguagePreference('en');
    expect(getCommunityInviteText()).toEqual({
      alt: 'Join our music community on Discord QR code',
      title: 'Join our music community on Discord',
    });
  });
});
