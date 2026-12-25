import { isLoopbackHost } from './routes';

export const cloudCodex = import.meta.env.PROD && import.meta.env.VITE_CODEX_CLOUD === '1';

export function isCodexMode(): boolean {
  if (typeof window === 'undefined') return false;
  if (!cloudCodex && !(import.meta.env.DEV && isLoopbackHost(window.location.hostname))) return false;
  const params = new URLSearchParams(window.location.search);
  return (params.get('agent') === 'codex' || params.get('agent') === 'studio') && params.get('demo') !== 'true';
}
