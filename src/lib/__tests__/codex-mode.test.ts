import { afterEach, expect, it, vi } from 'vitest';
import { CODEX_AGENT_URL } from '../routes';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it.each([
  { host: 'localhost', development: true, cloud: false, enabled: true },
  { host: 'example.test', development: true, cloud: false, enabled: false },
  { host: 'example.test', development: false, cloud: true, enabled: true },
  { host: 'example.test', development: false, cloud: false, enabled: false },
])('only enables the Codex Agent link in supported environments on $host (cloud=$cloud)', async ({ host, development, cloud, enabled }) => {
  vi.stubEnv('DEV', development);
  vi.stubEnv('PROD', !development);
  vi.stubEnv('VITE_CODEX_CLOUD', cloud ? '1' : '0');
  const { isCodexMode } = await import('../codex-mode');
  function open(path: string) {
    vi.stubGlobal('window', { location: new URL(path, 'https://' + host) });
    return isCodexMode();
  }
  expect(CODEX_AGENT_URL).toBe('/?agent=codex');
  expect(open('/')).toBe(false);
  expect(open('/?agent=studio')).toBe(false);
  expect(open(CODEX_AGENT_URL)).toBe(enabled);
  expect(open(CODEX_AGENT_URL + '&demo=true')).toBe(false);
});
