import { useSyncExternalStore } from 'react';
import { getLanguageSnapshot, subscribeLanguage } from '../lib/language-preferences';

export function useLanguage() {
  return useSyncExternalStore(subscribeLanguage, getLanguageSnapshot, getLanguageSnapshot);
}
