// The entry screen and the app share the same browser-local preference.
export type InterfaceLanguage = 'zh' | 'en';
export type LanguagePreference = 'system' | InterfaceLanguage;
const STORAGE_KEY = 'vibe_lang';

function readPreference(): LanguagePreference {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return stored === 'zh' || stored === 'en' ? stored : 'system';
  } catch {
    return 'system';
  }
}

function resolve(preference: LanguagePreference): InterfaceLanguage {
  if (preference !== 'system') return preference;
  try {
    const language = navigator.language || navigator.languages?.[0];
    return language?.toLowerCase().startsWith('zh') ? 'zh' : 'en';
  } catch {
    return 'en';
  }
}

function snapshot(preference: LanguagePreference) {
  return { preference, language: resolve(preference) };
}

let current = snapshot(readPreference());
// Keep existing non-React readers on an ES module live binding.
export let zh = current.language === 'zh';
export const isZh = () => zh;
export const getLanguageSnapshot = () => current;
const listeners = new Set<() => void>();

function apply(preference: LanguagePreference) {
  const next = snapshot(preference);
  if (typeof document !== 'undefined') document.documentElement.lang = next.language === 'zh' ? 'zh-CN' : 'en';
  if (next.preference === current.preference && next.language === current.language) return;
  current = next;
  zh = current.language === 'zh';
  for (const notify of listeners) notify();
}

function systemChanged() {
  if (current.preference === 'system') apply('system');
}

function storageChanged(event: StorageEvent) {
  if (event.key !== STORAGE_KEY && event.key !== null) return;
  try {
    if (event.storageArea && event.storageArea !== window.localStorage) return;
  } catch {
    return;
  }
  apply(event.newValue === 'zh' || event.newValue === 'en' ? event.newValue : 'system');
}

/** Also used at startup to keep document.lang live outside the React studio. */
export function subscribeLanguage(notify: () => void = () => {}) {
  if (listeners.size === 0 && typeof window !== 'undefined') {
    window.addEventListener('languagechange', systemChanged);
    window.addEventListener('storage', storageChanged);
    apply(current.preference);
  }
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
    if (!listeners.size && typeof window !== 'undefined') {
      window.removeEventListener('languagechange', systemChanged);
      window.removeEventListener('storage', storageChanged);
    }
  };
}

export function setLanguagePreference(preference: LanguagePreference) {
  try {
    if (preference === 'system') localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, preference);
  } catch {
    // Private browsing can deny storage. The current tab still follows the choice.
  }
  apply(preference);
}
