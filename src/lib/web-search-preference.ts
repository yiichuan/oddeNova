const STORAGE_KEY = 'vibe_web_search_enabled';
const CHANGE_EVENT = 'vibe:web-search-change';

export function isWebSearchEnabled(): boolean {
  return globalThis.localStorage?.getItem(STORAGE_KEY) !== 'false';
}

export function setWebSearchEnabled(enabled: boolean): void {
  localStorage.setItem(STORAGE_KEY, String(enabled));
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export function subscribeToWebSearchPreference(onChange: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY || event.key === null) onChange();
  };
  window.addEventListener('storage', onStorage);
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener('storage', onStorage);
    window.removeEventListener(CHANGE_EVENT, onChange);
  };
}
