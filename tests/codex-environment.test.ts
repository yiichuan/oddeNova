import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { ScoreTurn } from '../server/codex/score';
import { AppRuntime, launchSettings, localEnvironment } from '../server/codex/runtime';

const opened = vi.hoisted(() => vi.fn());
vi.mock('../server/codex/rpc', () => ({
  prepareCloudWorkspace: async () => {},
  Rpc: class {
    async connect() {}
    async initialize() {}
    async close() {}
    async request(method: string, params: { cwd: string; modelProvider?: string; model?: string }) {
      if (method === 'model/list') return { data: [
        { model: 'test-model', isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: 'high' }] },
        { model: 'gpt-6.3-astra' },
        { model: 'picker-model', supportedReasoningEfforts: [{ reasoningEffort: 'low' }] },
      ], nextCursor: null };
      if (method === 'config/read') return { config: { model: 'gpt-6.3-astra', plugins: { secretPlugin: {} }, mcp_servers: { unrelated: {} } } };
      opened(method, params);
      return {
        cwd: params.cwd, instructionSources: [params.cwd + '/AGENTS.md'],
        thread: { id: 'privateThread', historyMode: 'paginated' }, modelProvider: params.cwd === '/wrong-provider' ? 'openai' : params.modelProvider,
        model: params.modelProvider === 'deepseek' || params.model === 'gpt-6.3-astra' ? params.model : 'test-model',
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
    shell: { HOME: '/two', TMPDIR: expect.stringContaining('nova-shell-') },
  });
  expect(Object.keys(current.shell).sort()).toEqual(['HOME', 'LANG', 'PATH', 'TMPDIR']);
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
    expect(config.shell_environment_policy.set.PATH).not.toContain('.nova-agent');
    expect(paths[resolve('node_modules/.nova-agent')]).toBeUndefined();
    for (const path of ['.', 'music', 'src', 'node_modules', 'public', 'package.json', 'tsconfig.json', 'server/vcsl-proxy.ts'])
      expect(paths[resolve(path)]).toBeUndefined();
    for (const path of ['node_modules/.nova-knowledge', 'public/sample-annotations/catalog.json'])
      expect(paths[resolve(path)]).toBe('read');
  } finally {
    vi.unstubAllEnvs();
  }
});

it.each([undefined, 'privateThread'])('passes and checks the cloud model for thread %s', async id => {
  const models = { resolve: vi.fn(async () => 'gpt-6.3-astra') };
  const runtime = new AppRuntime('/song', undefined, models);
  await runtime.open(id, { auditions: {} } as ScoreTurn);
  expect(opened).toHaveBeenLastCalledWith(id ? 'thread/resume' : 'thread/start',
    expect.objectContaining({ model: 'gpt-6.3-astra', modelProvider: 'openai' }));
  const config = opened.mock.calls.at(-1)![1].config;
  expect(opened.mock.calls.at(-1)![1].developerInstructions).toContain('直接试听有代表性的片段');
  expect(opened.mock.calls.at(-1)![1].developerInstructions).not.toContain('测量电平');
  expect(config.features).toMatchObject({ file_backed_tool_audio: true, multi_agent: true, multi_agent_v2: false });
  expect(config.agents).toMatchObject({ max_depth: 1, max_threads: 2, picker: { config_file: expect.stringContaining('picker.toml') } });
  expect(config.permissions.nova.filesystem[':workspace_roots']['.']).toBe('read');
  expect(config.mcp_servers).toEqual({
    unrelated: { enabled: false },
    nova: expect.objectContaining({ enabled: true, required: true, enabled_tools: ['music', 'readSampleDetails', 'returnCandidates', 'getPickedSamples', 'listen'],
      tools: { music: { approval_mode: 'approve' }, readSampleDetails: { approval_mode: 'approve' }, returnCandidates: { approval_mode: 'approve' }, getPickedSamples: { approval_mode: 'approve' }, listen: { approval_mode: 'approve' } }, url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:/) }),
  });
  expect(JSON.stringify(config.shell_environment_policy)).not.toContain(config.mcp_servers.nova.http_headers.Authorization);
  await runtime.close();
  models.resolve.mockResolvedValue('another-model');
  const mismatch = new AppRuntime('/song', undefined, models);
  await expect(mismatch.open(id, { auditions: {} } as ScoreTurn)).rejects.toThrow('model_unavailable');
  await mismatch.close();
  const rewind = new AppRuntime('/song', undefined, models);
  await rewind.open('privateThread');
  expect(models.resolve).toHaveBeenCalledTimes(2);
  expect(opened.mock.calls.at(-1)![1].config.mcp_servers.nova).toBeUndefined();
  await rewind.close();
});

it.each(['zh', 'en'] as const)('isolates DeepSeek threads from the ChatGPT catalog and audio inputs (%s)', async locale => {
  const models = { resolve: vi.fn() };
  const ds = { model: 'deepseek-flash', key: 'private-test-key' } as const;
  const runtime = new AppRuntime('/song', undefined, models, ds);
  await runtime.open('privateThread', { auditions: {} } as ScoreTurn, locale);
  expect(models.resolve).not.toHaveBeenCalled();
  const params = opened.mock.calls.at(-1)![1];
  expect(params).toMatchObject({ model: ds.model, modelProvider: 'deepseek',
    config: { features: { file_backed_tool_audio: false }, shell_environment_policy: { inherit: 'none' } } });
  expect(params.config.model_reasoning_effort).toBe('high');
  const toml = await readFile(params.config.agents.picker.config_file, 'utf8');
  expect(toml).toContain('model="deepseek-flash"\nmodel_reasoning_effort="none"');
  const instructions = JSON.parse(toml.match(/^developer_instructions=(.*)$/m)![1]);
  const { pickerCatalog } = await import('../music/mcp/samples');
  const { guide } = await pickerCatalog();
  expect(guide.length).toBeGreaterThan(190000);
  expect(instructions.endsWith('\n' + guide)).toBe(true);
  expect(instructions).toContain(locale === 'zh' ? '音色导览' : 'Sound guide');
  const brief = instructions.slice(0, -guide.length);
  expect(brief).toContain(locale === 'zh' ? '文件查阅指引只供创作 Agent 使用' : 'file lookup instructions apply only to the Session Agent');
  expect(brief).toContain(locale === 'zh' ? '你是选音助手' : 'You are the Sound Picker');
  expect(brief).toContain('readSampleDetails');
  expect(brief).toContain('returnCandidates');
  expect(brief).not.toMatch(/exec_command|samples\/selection\.md/);
  expect(params.developerInstructions).not.toMatch(/readSampleDetails|returnCandidates/);
  expect(params.developerInstructions).not.toContain('Columns: sound name|overview');
  expect(params.developerInstructions).toContain('getPickedSamples');
  expect(JSON.stringify(params)).not.toContain(ds.key);
  expect(params.config.shell_environment_policy.set.PATH).not.toContain('.nova-agent');
  expect(params.developerInstructions).toContain(locale === 'zh' ? '无法试听' : 'Listening is unavailable');
  expect(params.developerInstructions).not.toMatch(/nova listen|mcp__nova__listen|集中测量|measure once|音频测量|audio measurements/);
  expect(params.config.mcp_servers.nova.enabled_tools).toEqual(['music', 'readSampleDetails', 'returnCandidates', 'getPickedSamples']);
  await runtime.close();
  const mismatch = new AppRuntime('/wrong-provider', undefined, models, ds);
  await expect(mismatch.open()).rejects.toThrow('Codex 未加载指定工程');
  await mismatch.close();
});

it.each(['zh', 'en'] as const)('shares the Codex Agent delivery policy across Codex providers (%s)', async locale => {
  const { codexReply } = await import('../shared/codex-reply');
  for (const deepSeek of [undefined, { model: 'deepseek-flash' as const, key: 'fake' }]) {
    const runtime = new AppRuntime('/song', undefined, undefined, deepSeek);
    await runtime.open(undefined, undefined, locale);
    const instructions = opened.mock.calls.at(-1)![1].developerInstructions;
    expect(instructions.split(codexReply[locale])).toHaveLength(2);
    expect(instructions).toContain(locale === 'zh' ? '创作 Agent' : 'Session Agent');
    expect(instructions).toContain(locale === 'zh' ? '对话 Agent（Router）' : 'Router');
    expect(instructions).toContain(locale === 'zh' ? '选音助手' : 'Sound Picker');
    expect(instructions).toContain('music.strudel');
    expect(instructions).toContain('score/');
    expect(instructions).toContain('.nova-knowledge');
    expect(instructions).not.toMatch(/nova (score|samples|validate|piece|page)/);
    await runtime.close();
  }
});

it('applies independent DeepSeek settings on new threads', async () => {
  const runtime = new AppRuntime('/song', undefined, undefined, {
    model: 'deepseek-flash', options: { effort: 'none', pickerModel: 'deepseek-v4-pro', pickerEffort: 'max' },
  });
  try {
    await runtime.open(undefined, { auditions: {} } as ScoreTurn);
    const { config } = opened.mock.calls.at(-1)![1];
    expect(config.model_reasoning_effort).toBe('none');
    expect(await readFile(config.agents.picker.config_file, 'utf8'))
      .toContain('model="deepseek-v4-pro"\nmodel_reasoning_effort="max"');
  } finally { await runtime.close(); }
});

it('uses the configured local Astra model when the main model is unset', async () => {
  const runtime = new AppRuntime('/song');
  try {
    await runtime.open(undefined, { auditions: {} } as ScoreTurn, 'en');
    const { model, config, developerInstructions } = opened.mock.calls.at(-1)![1];
    expect(model).toBe('gpt-6.3-astra');
    expect(config.mcp_servers.nova.enabled_tools).toContain('listen');
    expect(developerInstructions).toContain('listen directly to a representative passage');
    expect(developerInstructions).not.toMatch(/measure once|Checking levels/);
  } finally { await runtime.close(); }
});

it('validates the ChatGPT model and effort pair for each role before launching', async () => {
  const options = { mainModel: 'test-model', effort: 'high', pickerModel: 'picker-model', pickerEffort: 'low' };
  const runtime = new AppRuntime('/song');
  try {
    await runtime.open(undefined, { auditions: {} } as ScoreTurn, 'zh', true, options);
    const { config, model } = opened.mock.calls.at(-1)![1];
    expect(model).toBe(options.mainModel);
    expect(config.features.file_backed_tool_audio).toBe(false);
    expect(config.mcp_servers.nova.enabled_tools).not.toContain('listen');
    expect(config.model_reasoning_effort).toBe('high');
    expect(await readFile(config.agents.picker.config_file, 'utf8'))
      .toContain('model="picker-model"\nmodel_reasoning_effort="low"');
  } finally { await runtime.close(); }
  const invalid = new AppRuntime('/song');
  try {
    await expect(invalid.open(undefined, undefined, 'zh', true, { ...options, pickerEffort: 'high' }))
      .rejects.toThrow('model_unavailable');
  } finally { await invalid.close(); }
});

it.each(['zh', 'en'] as const)('keeps the picker but hides writing and listening for a Codex Agent audition (%s)', async locale => {
  const runtime = new AppRuntime('/song', undefined, { resolve: async () => 'gpt-6.3-astra' });
  try {
    await runtime.open('privateThread', { auditions: {}, auditionOnly: true } as ScoreTurn, locale, true);
    const { config, developerInstructions } = opened.mock.calls.at(-1)![1];
    expect(config.features).toMatchObject({ file_backed_tool_audio: false, multi_agent: true });
    expect(config.permissions.nova.filesystem[':workspace_roots']['.']).toBe('read');
    expect(config.web_search).toBe('disabled');
    expect(config.mcp_servers.nova.enabled_tools).toEqual(['music', 'readSampleDetails', 'returnCandidates', 'getPickedSamples']);
    expect(developerInstructions).toContain('recommendations');
    expect(developerInstructions).toContain('agent_type=picker');
    expect(developerInstructions).not.toContain('music score');
  } finally { await runtime.close(); }
});
