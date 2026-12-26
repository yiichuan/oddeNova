// Router supplies the language. Only canonical, recognised language codes
// cross the boundary into subsequent model instructions.
const languages = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' });

export function parseReplyLanguage(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^[a-z]{2,3}(?:-[a-z]{4})?(?:-[a-z]{2}|-\d{3})?$/i.test(value)) return;
  try {
    const locale = new Intl.Locale(value);
    if (locale.language && !['und', 'zxx', 'mul', 'mis'].includes(locale.language)
      && languages.of(locale.language)) return locale.toString();
  } catch { /* Unsupported language tag. */ }
}

export function replyLanguageName(tag: string): string {
  const language = parseReplyLanguage(tag);
  if (!language) throw new Error('Invalid reply language');
  return languages.of(language) ?? languages.of(language.split('-')[0]) ?? language;
}

export function promptLocale(language: string) {
  return language.split('-')[0] === 'zh' ? 'zh' : 'en';
}
