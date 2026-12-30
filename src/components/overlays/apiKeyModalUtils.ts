import type { ProviderType } from '../../services/llm-config';
import { zh } from '../../lib/i18n';

export function isApiKeyRequiredForProvider(p: ProviderType): boolean {
  return p !== 'official';
}

export function getCommunityInviteText(language?: string): { alt: string; title: string } {
  const isChinese = language !== undefined
    ? language.toLowerCase().startsWith('zh')
    : zh;
  return isChinese
    ? { alt: '欢迎加入 oddeNova 音乐制作社群', title: '欢迎加入我们的音乐制作社群' }
    : {
      alt: 'Join our music community on Discord QR code',
      title: 'Join our music community on Discord',
    };
}
