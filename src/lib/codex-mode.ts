import { isLoopbackHost } from './routes';

export function isCodexMode(): boolean {
  if (!import.meta.env.DEV || typeof window === 'undefined' || !isLoopbackHost(window.location.hostname)) return false;
  const params = new URLSearchParams(window.location.search);
  return params.get('agent') === 'codex' && params.get('demo') !== 'true';
}
