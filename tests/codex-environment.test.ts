import { resolve } from 'node:path';
import { expect, it, vi } from 'vitest';
import { AppRuntime, launchSettings, localEnvironment } from '../server/codex/runtime';

vi.mock('../server/codex/audio', () => ({
  audioQueue: async () => ({ dir: '/queue', close: async () => {} }),
}));
vi.mock('../server/codex/rpc', () => ({
  prepareCloudWorkspace: async () => {},
  Rpc: class {
    async initialize() {}
    async close() {}
    async request(method: string, params: { cwd: string }) {
      if (method === 'config/read') return { config: { plugins: { secretPlugin: {} } } };
      return {
        cwd: params.cwd, instructionSources: [params.cwd + '/AGENTS.md'],
        thread: { id: 'privateThread', historyMode: 'paginated' }, modelProvider: 'openai', model: 'test-model',
        activePermissionProfile: { id: 'nova' }, approvalPolicy: 'never',
        sandbox: { networkAccess: params.cwd === '/invalid' },
      };
    }
  },
}));

it('reports only verified thread settings and keeps the newest lifecycle across concurrent workspaces', async () => {
  const environment = localEnvironment('/projects', 'chatgpt');
  expect(environment.read().cwd).toContain('<会话哈希>');
  const first = new AppRuntime('/one', environment.opened);
  const second = new AppRuntime('/two', environment.opened);
  await first.open();
  await second.open(undefined, undefined, 'zh', true);
  await first.close();
  const current = environment.read();
  expect(current).toMatchObject({
    cwd: '/two', thread: { model: 'test-model', webSearch: 'live', instructions: ['/two/AGENTS.md'] },
    filesystem: { '/two': 'write', '/two/.codex': 'deny', '/two/AGENTS.md': 'read' },
    shell: { HOME: '/two', TMPDIR: '/queue' },
  });
  expect(Object.keys(current.shell).sort()).toEqual(['HOME', 'LANG', 'NOVA_AUDIO_QUEUE', 'PATH', 'TMPDIR']);
  expect(JSON.stringify(current)).not.toMatch(/secretPlugin|privateThread|developerInstructions|closedAt/);
  await second.close();
  const invalid = new AppRuntime('/invalid', environment.opened);
  await expect(invalid.open()).rejects.toThrow(/权限/);
  await invalid.close();
  expect(environment.read()).toMatchObject({ cwd: '/two', thread: { closedAt: expect.any(Number) } });
});

it.each(['0', '1'])('limits project access to bundled runtime assets (cloud=%s)', cloud => {
  vi.stubEnv('NOVA_CHATGPT_ONLY', cloud);
  try {
    const { config } = launchSettings('/tmp/song', '/tmp/queue');
    const paths = config.permissions.nova.filesystem;
    expect(config.shell_environment_policy.set.PATH.split(':')[0]).toBe(resolve('node_modules/.nova-agent'));
    for (const path of ['.', 'music', 'src', 'node_modules', 'public', 'package.json', 'tsconfig.json', 'server/vcsl-proxy.ts'])
      expect(paths[resolve(path)]).toBeUndefined();
    for (const path of ['node_modules/.nova-agent', 'node_modules/.nova-knowledge', 'public/sample-annotations/catalog.json'])
      expect(paths[resolve(path)]).toBe('read');
  } finally {
    vi.unstubAllEnvs();
  }
});
