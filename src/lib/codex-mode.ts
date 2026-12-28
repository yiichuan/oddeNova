import { isLoopbackHost } from './routes';

export const cloudCodex = import.meta.env.PROD && import.meta.env.VITE_CODEX_CLOUD === '1';

export function isCodexMode(): boolean {
  if (typeof window === 'undefined') return false;
  if (!cloudCodex && !(import.meta.env.DEV && isLoopbackHost(window.location.hostname))) return false;
  const params = new URLSearchParams(window.location.search);
  return params.get('agent') === 'codex' && params.get('demo') !== 'true';
}

const runKey = (owner: string, id: string) => 'oddenova:codex-run:' + JSON.stringify([owner, id]);

export function forgetServiceRun(owner: string, id: string) {
  try { localStorage.removeItem(runKey(owner, id)); } catch { /* Preferences can be unavailable. */ }
}

// Sample once before accepting a submission. A preference change affects only
// the next turn. An absent or inaccessible preference retains the legacy path.
export function serviceRunEnabled(owner: string | undefined, id: string): boolean {
  try {
    return !!owner?.startsWith('user:') && localStorage.getItem(runKey(owner, id)) === '1';
  } catch { return false; }
}
