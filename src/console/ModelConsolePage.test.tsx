// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cloudPost } from '../services/cloud-codex';
import ModelConsolePage from './ModelConsolePage';
import { consoleApi, type ConsoleState } from './console-api';

vi.mock('../services/cloud-codex', () => ({ cloudPost: vi.fn() }));
vi.mock('../lib/language-preferences', () => ({ zh: true, isZh: () => true }));
const mode = vi.hoisted(() => ({ cloudCodex: true }));
vi.mock('../lib/codex-mode', () => mode);
vi.mock('../services/auth-service', () => ({ getAccessToken: async () => 'admin-token', onAuthStateChange: () => () => {} }));
vi.mock('./console-api', () => ({ consoleApi: { state: vi.fn(), test: vi.fn(), setModel: vi.fn() } }));

const state: ConsoleState = {
  environment: 'preview', environmentGroup: 'nonproduction',
  storeConfigured: true, aiGatewayConfigured: false, officialVisionConfigured: true,
  hummingAudio: { model: 'audio', configured: true },
  roles: [
    { role: 'session', model: null, source: 'default', providers: [] },
    { role: 'image', model: 'backup', source: 'environment', providers: [], fallback: true },
  ],
  choices: [{ model: 'deepseek:test', label: 'Test model' }], visionChoices: [],
  limits: { dailyRequests: 10, maxTokens: 500, dailyRequestsSource: 'default', maxTokensSource: 'default' },
};
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const button = (name: string) => [...container.querySelectorAll('button')].find(b => b.textContent?.startsWith(name))!;
const defaults = () => Response.json({ agent: { engine: 'codex' }, keyConfigured: true });
const click = (name: string) => act(async () => button(name).click());
const field = (name: string) => container.querySelector<HTMLSelectElement>(`fieldset select[name="${name}"]`)!;
const changeField = (name: string, value: string) => act(async () => {
  const select = field(name);
  select.value = value;
  select.dispatchEvent(new Event('change', { bubbles: true }));
});
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div');
  root = createRoot(container);
  vi.mocked(consoleApi.test).mockResolvedValue({ ok: true, durationMs: 50, rounds: [] });
});
afterEach(async () => {
  await act(async () => root.unmount());
  mode.cloudCodex = true;
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

async function editModel() {
  await act(async () => container.querySelector<HTMLButtonElement>('tbody button')!.click());
  await act(async () => {
    const select = container.querySelector('select')!;
    select.value = 'deepseek:test';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

it('keeps edits and test results across pages and filters, and saves only a tested model', async () => {
  vi.mocked(consoleApi.state).mockResolvedValue(state);
  vi.mocked(consoleApi.setModel).mockResolvedValue({
    ...state, roles: [{ ...state.roles[0], model: 'deepseek:test', source: 'console' }, state.roles[1]],
  });
  await act(async () => root.render(<ModelConsolePage />));
  expect(container.querySelector('h1')!.textContent).toBe('内置 Agent');
  expect(container.querySelector('tbody th')?.textContent).toContain('创作 Agent');
  expect(container.querySelectorAll('tbody button')).toHaveLength(1);
  await editModel();
  expect(button('保存').disabled).toBe(true);
  await click('测试');
  expect(cloudPost).not.toHaveBeenCalled();
  vi.mocked(cloudPost).mockResolvedValueOnce(defaults()).mockResolvedValueOnce(Response.json({ state: 'offline' }));
  await click('Codex Agent');
  expect(cloudPost).toHaveBeenCalledWith('account', {}, expect.anything());
  expect(container.querySelector('table')!.closest('[hidden]')).toBeTruthy();
  expect(button('连接 ChatGPT').closest('[hidden]')).toBeNull();
  await click('调用上限');
  await click('Codex Agent');
  expect(cloudPost).toHaveBeenCalledTimes(2);
  await click('内置 Agent');
  await click('可配置');
  expect(container.querySelector('table')!.textContent).not.toContain('backup');
  expect(button('保存').disabled).toBe(false);
  await click('保存');
  expect(consoleApi.setModel).toHaveBeenCalledWith('session', 'deepseek:test', []);
  expect(container.querySelector('table code')?.textContent).toBe('deepseek:test');
  await click('全部');
  expect(container.querySelector('table')!.textContent).toContain('backup');
});

it('links missing storage to diagnostics and blocks role and limit saves while allowing tests', async () => {
  vi.mocked(consoleApi.state).mockResolvedValue({ ...state, storeConfigured: false });
  await act(async () => root.render(<ModelConsolePage />));
  await editModel();
  await click('测试');
  expect(button('保存').disabled).toBe(true);
  await click('配置存储未启用');
  expect(container.querySelector('h1')!.textContent).toBe('服务状态');
  expect(container.textContent).toContain('SUPABASE_SERVICE_ROLE_KEY');
  await click('调用上限');
  expect(button('保存上限').disabled).toBe(true);
});

it('opens only the local Codex Agent in development without an environment switch', async () => {
  mode.cloudCodex = false;
  vi.mocked(consoleApi.state).mockResolvedValue(state);
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ models: ['test'] })).mockResolvedValueOnce(Response.json({ agent: { engine: 'codex' }, keyConfigured: true }));
  vi.stubGlobal('fetch', fetch);
  await act(async () => root.render(<ModelConsolePage />));
  await click('Codex Agent');
  expect(container.querySelector('h1')!.textContent).toBe('Codex Agent');
  expect(container.querySelector('nav')?.textContent).not.toContain('云端 Codex');
  expect(container.querySelector('.mc-heading button')).toBeNull();
  expect(container.textContent).toContain('本机工作目录');
  expect(container.textContent).not.toContain('云端工作目录');
  const groups = container.querySelectorAll('fieldset');
  expect(Array.from(groups, group => group.querySelector('h3')?.textContent))
    .toEqual(['对话 Agent · DeepSeek', '创作与选音']);
  expect(groups[0].querySelectorAll('select')).toHaveLength(6);
  expect(groups[1].contains(field('provider'))).toBe(true);
  expect(field('mainModel').closest('[role=group]')?.getAttribute('aria-label')).toBe('创作 Agent');
  expect(field('pickerModel').closest('[role=group]')?.getAttribute('aria-label')).toBe('选音助手');
  expect(field('pickerModel').options[0].textContent).toBe('跟随创作 Agent');
  expect(cloudPost).not.toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledTimes(2);
  const link = container.querySelector('a[href="/?agent=codex"]')!;
  expect(link.closest('[hidden]')).toBeNull();
  expect(link.textContent).toBe('进入本机 Codex Agent');
});

it('shows progress and allows manual retry after an automatic check fails', async () => {
  vi.mocked(consoleApi.state).mockResolvedValue(state);
  let finish!: (response: Response) => void;
  const check = new Promise<Response>(resolve => { finish = resolve; });
  vi.mocked(cloudPost).mockResolvedValueOnce(defaults()).mockReturnValueOnce(check).mockResolvedValueOnce(Response.json({ state: 'offline' }));
  await act(async () => root.render(<ModelConsolePage />));
  await click('Codex Agent');
  expect(container.textContent).toContain('正在检查 ChatGPT 连接');
  await act(async () => finish(new Response(null, { status: 502 })));
  expect(container.querySelector('[role=alert]')).toBeTruthy();
  await click('重新检查连接');
  expect(cloudPost).toHaveBeenCalledTimes(3);
  expect(button('连接 ChatGPT').disabled).toBe(false);
  expect(container.querySelector('[role=alert]')).toBeNull();
});

it('saves a local Codex DeepSeek default without sending a provider key and allows switching back', async () => {
  mode.cloudCodex = false;
  vi.mocked(consoleApi.state).mockResolvedValue(state);
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    const { agent = { engine: 'codex' } } = JSON.parse(String(init.body));
    return Response.json({ agent, keyConfigured: true });
  });
  vi.stubGlobal('fetch', fetch);
  await act(async () => root.render(<ModelConsolePage />));
  await click('Codex Agent');
  await changeField('provider', 'deepseek');
  await changeField('mainModel', 'deepseek-v4-pro');
  await changeField('effort', 'none');
  await changeField('pickerModel', 'deepseek-v4-pro');
  await changeField('pickerEffort', 'max');
  await click('内置 Agent');
  await click('Codex Agent');
  expect(field('mainModel')).toHaveProperty('value', 'deepseek-v4-pro');
  await click('保存设置');
  expect(fetch).toHaveBeenLastCalledWith('/api/local/codex/agent', expect.objectContaining({
    body: JSON.stringify({ agent: { engine: 'codex', provider: 'deepseek', model: 'deepseek-v4-pro',
      options: { effort: 'none', pickerModel: 'deepseek-v4-pro', pickerEffort: 'max' } } }),
  }));
  expect(container.querySelector('h2')?.textContent).toContain('本机 · deepseek-v4-pro');
  expect(container.querySelector('a[href="/?agent=codex"]')).toBeTruthy();
  await changeField('provider', 'openai');
  await click('保存设置');
  expect(container.querySelector('h2')?.textContent).toContain('本机 · OpenAI');
});

it('browses local sessions from both Codex providers', async () => {
  mode.cloudCodex = false;
  vi.mocked(consoleApi.state).mockResolvedValue(state);
  const codex = 'c'.repeat(64);
  const deepSeekSong = 'a'.repeat(64);
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ models: ['test'] }))
    .mockResolvedValueOnce(Response.json({ agent: { engine: 'codex' }, keyConfigured: true }))
    .mockResolvedValueOnce(Response.json({ root: '/local/workspaces', entries: [
      { name: codex, directory: true, modified: 1, agent: { engine: 'codex' } },
      { name: deepSeekSong, directory: true, modified: 2, agent: { engine: 'codex', provider: 'deepseek', model: 'deepseek-flash' } },
    ] }))
    .mockResolvedValueOnce(Response.json({ root: '/local/workspaces', entries: [{ name: 'music.strudel', directory: false, modified: 3, size: 16 }] }))
    .mockResolvedValueOnce(Response.json({ content: 'note("c4")', truncated: true, nextOffset: 10 }))
    .mockResolvedValueOnce(Response.json({ content: '.gain(1)', truncated: false }));
  vi.stubGlobal('fetch', fetch);
  await act(async () => root.render(<ModelConsolePage />));
  await click('Codex Agent');
  expect(fetch).toHaveBeenCalledTimes(2);
  await click('浏览工作目录');
  expect(container.querySelectorAll('.cf-list button')).toHaveLength(2);
  expect(container.querySelector('.cf-list')?.textContent).toContain('Codex Agent · deepseek-flash');
  await click(deepSeekSong.slice(0, 12));
  expect(container.querySelector('.mc-path')?.textContent).toContain('/local/workspaces/' + deepSeekSong + '/song');
  await click('music.strudel');
  expect(container.querySelector('pre')?.textContent).toBe('note("c4")');
  await click('下一页');
  expect(fetch).toHaveBeenLastCalledWith('/api/local/codex/files', expect.objectContaining({
    body: JSON.stringify({ path: ['songs', deepSeekSong, 'music.strudel'], offset: 10 }),
  }));
  expect(container.querySelector('pre')?.textContent).toBe('.gain(1)');
  await click('收起目录');
  expect(container.querySelector('pre')).toBeNull();
  expect(cloudPost).not.toHaveBeenCalled();
});

it('configures cloud Codex DeepSeek without a ChatGPT connection and browses its own session files', async () => {
  vi.mocked(consoleApi.state).mockResolvedValue(state);
  const post = vi.mocked(cloudPost);
  const hash = 'a'.repeat(64);
  const agent = { engine: 'codex', provider: 'deepseek', model: 'deepseek-v4-pro',
    options: { effort: 'high', pickerModel: 'deepseek-flash', pickerEffort: 'none' } };
  post.mockResolvedValueOnce(Response.json({
    agent: { engine: 'codex' }, keyConfigured: true,
  })).mockResolvedValueOnce(Response.json({ state: 'offline' }))
    .mockResolvedValueOnce(Response.json({ agent, keyConfigured: true }))
    .mockResolvedValueOnce(Response.json({ root: '/cloud/workspaces', entries: [
      { name: hash, directory: true, modified: 1, agent },
      { name: 'b'.repeat(64), directory: true, modified: 2, agent: { engine: 'codex' } },
    ] }));
  await act(async () => root.render(<ModelConsolePage />));
  await click('Codex Agent');
  expect(post).toHaveBeenCalledWith('agent', {}, expect.anything());
  expect(field('provider').selectedOptions[0].textContent).toBe('OpenAI（ChatGPT 登录）');
  await changeField('provider', 'deepseek');
  expect(container.querySelector('option[value="codex"]')).toBeNull();
  await changeField('mainModel', agent.model);
  expect(post).toHaveBeenCalledTimes(2);
  await click('保存设置');
  expect(post).toHaveBeenLastCalledWith('agent', { agent }, expect.anything());
  expect(container.querySelector('h2')?.textContent).toContain('云端 · deepseek-v4-pro');
  expect(container.querySelector('.mc-heading button')).toBeNull();
  expect(container.textContent).not.toContain('本机工作目录');
  expect(container.querySelector('a[href="/?agent=codex"]')?.textContent).toBe('进入云端 Codex Agent');
  await click('浏览工作目录');
  expect(post).toHaveBeenLastCalledWith('files', { path: ['songs'] }, expect.anything());
  expect(container.querySelector('.cf-list')?.textContent).toContain('Codex Agent · deepseek-v4-pro');
});

it('keeps cloud Codex available when the DeepSeek key is missing', async () => {
  vi.mocked(consoleApi.state).mockResolvedValue(state);
  vi.mocked(cloudPost).mockResolvedValueOnce(Response.json({
    agent: { engine: 'codex' }, keyConfigured: false,
  })).mockResolvedValueOnce(Response.json({ state: 'offline' }));
  await act(async () => root.render(<ModelConsolePage />));
  await click('Codex Agent');
  expect(field('decision.model').closest('fieldset')?.textContent).toContain('对话 Agent 需要 DEEPSEEK_API_KEY');
  await changeField('provider', 'deepseek');
  expect(button('保存设置').disabled).toBe(true);
  expect(container.textContent).toContain('Vercel');
  expect(button('连接 ChatGPT').disabled).toBe(false);
});

it('selects Codex with DeepSeek without ChatGPT, then switches back', async () => {
  vi.mocked(consoleApi.state).mockResolvedValue(state);
  const post = vi.mocked(cloudPost);
  const agent = { engine: 'codex', provider: 'deepseek', router: {
    decision: { model: 'deepseek-v4-pro', effort: 'low' },
    progress: { model: 'deepseek-flash', effort: 'none' },
    delivery: { model: 'deepseek-flash', effort: 'high' },
  }, model: 'deepseek-v4-pro',
    options: { effort: 'max', pickerModel: 'deepseek-v4-pro', pickerEffort: 'low' } };
  const defaults = { agent: { engine: 'codex' }, keyConfigured: true };
  post.mockResolvedValueOnce(Response.json(defaults)).mockResolvedValueOnce(Response.json({ state: 'offline' }))
    .mockResolvedValueOnce(Response.json({ ...defaults, agent })).mockResolvedValueOnce(Response.json(defaults));
  await act(async () => root.render(<ModelConsolePage />));
  await click('Codex Agent');
  await changeField('provider', 'deepseek');
  await changeField('mainModel', agent.model);
  expect(['effort', 'pickerModel', 'pickerEffort', 'decision.model', 'decision.effort',
    'progress.model', 'progress.effort', 'delivery.model', 'delivery.effort'].map(name => field(name).value))
    .toEqual(['high', 'deepseek-flash', 'none', 'deepseek-flash', 'none', 'deepseek-flash', 'none', 'deepseek-flash', 'none']);
  await changeField('decision.model', 'deepseek-v4-pro');
  await changeField('decision.effort', 'low');
  await changeField('delivery.effort', 'high');
  await changeField('effort', 'max');
  await changeField('pickerModel', 'deepseek-v4-pro');
  await changeField('pickerEffort', 'low');
  await click('保存设置');
  expect(post).toHaveBeenLastCalledWith('agent', { agent }, expect.anything());
  expect(container.querySelector('h2')?.textContent).toContain('云端 · deepseek-v4-pro');
  expect(button('保存设置').disabled).toBe(true);
  await changeField('pickerEffort', 'none');
  expect(button('保存设置').disabled).toBe(false);
  await changeField('decision.model', 'deepseek-flash');
  await changeField('decision.effort', 'none');
  await changeField('delivery.effort', 'none');
  await changeField('provider', 'openai');
  await click('保存设置');
  expect(post).toHaveBeenLastCalledWith('agent', { agent: defaults.agent }, expect.anything());
});

it('opens admin-only runtime records on demand and navigates straight to the matching cloud folder', async () => {
  vi.mocked(consoleApi.state).mockResolvedValue(state);
  const post = vi.mocked(cloudPost);
  const workspace = 'e'.repeat(64);
  post.mockResolvedValueOnce(defaults()).mockResolvedValueOnce(Response.json({ state: 'offline' }))
    .mockResolvedValueOnce(Response.json({ runs: [{
      id: 'turn', workspace, title: '月光下', startedAt: 1000, endedAt: 2000, status: 'completed',
      engine: 'codex', provider: 'deepseek', models: ['reported-model'], source: 'thread',
    }] })).mockResolvedValueOnce(Response.json({ root: '/cloud/workspaces', entries: [] }));
  await act(async () => root.render(<ModelConsolePage />));
  await click('Codex Agent');
  expect(post).toHaveBeenCalledTimes(2);
  await click('查看记录');
  expect(post).toHaveBeenLastCalledWith('runs', {}, expect.anything());
  expect(container.querySelector('.mc-run')?.textContent).toContain('月光下');
  expect(container.querySelector('.mc-run')?.textContent).toContain('reported-model · Codex 线程回执');
  await click('工作目录');
  expect(post).toHaveBeenLastCalledWith('files', { path: ['songs', workspace] }, expect.anything());
  await click('收起记录');
  expect(container.textContent).not.toContain('reported-model');
});

it('uses the ChatGPT catalog for both roles and drops incompatible effort when switching models', async () => {
  vi.mocked(consoleApi.state).mockResolvedValue(state);
  const post = vi.mocked(cloudPost);
  const agent = { engine: 'codex', openai: { mainModel: 'large', effort: 'ultra', pickerModel: 'small', pickerEffort: 'low' } };
  post.mockResolvedValueOnce(Response.json({ agent: { engine: 'codex' }, keyConfigured: true }))
    .mockResolvedValueOnce(Response.json({ state: 'connected', settings: {
      models: ['large', 'small'], selected: '', defaultModel: 'large', efforts: { large: ['high', 'ultra'], small: ['low'] },
    } })).mockResolvedValueOnce(Response.json({ agent }));
  await act(async () => root.render(<ModelConsolePage />));
  await click('Codex Agent');
  await changeField('mainModel', 'large');
  await changeField('effort', 'ultra');
  await changeField('pickerEffort', 'high');
  await changeField('pickerModel', 'small');
  expect(field('pickerEffort').value).toBe('');
  expect(Array.from(field('pickerEffort').options, o => o.value)).toEqual(['', 'low']);
  await changeField('pickerEffort', 'low');
  await click('保存设置');
  expect(post).toHaveBeenLastCalledWith('agent', { agent }, expect.anything());
  expect(button('保存设置').disabled).toBe(true);
});
