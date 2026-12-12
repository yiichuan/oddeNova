let webSearchEnabled = false;
const listeners = new Set<() => void>();

export function isWebSearchEnabled(): boolean {
  return webSearchEnabled;
}

export function setWebSearchEnabled(enabled: boolean): void {
  webSearchEnabled = enabled;
  for (const listener of listeners) listener();
}

export function subscribeToWebSearchPreference(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
}
