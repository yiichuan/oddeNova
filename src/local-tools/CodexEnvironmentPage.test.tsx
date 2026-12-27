// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import CodexEnvironmentPage from './CodexEnvironmentPage';

it('retries a failed local read and distinguishes launch defaults from a closed thread', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const defaults = { cwd: '<会话哈希>/song', filesystem: {}, shell: {} };
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(new Response('', { status: 503 }))
    .mockResolvedValueOnce(Response.json(defaults))
    .mockResolvedValueOnce(Response.json({
      ...defaults, cwd: '/project/song',
      thread: { openedAt: 1, closedAt: 2, model: 'test-model', instructions: ['/project/song/AGENTS.md'] },
    }));
  vi.stubGlobal('fetch', (url: string, options: RequestInit) => url.endsWith('/files')
    ? Promise.resolve(Response.json({ entries: [] })) : fetchMock(url, options));
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<CodexEnvironmentPage />));
    expect(container.querySelector('[role=alert]')?.textContent).toContain('无法读取');
    const refresh = () => act(async () => container.querySelector<HTMLButtonElement>('details button')!.click());
    await refresh();
    expect(container.textContent).toContain('默认启动配置');
    expect(container.querySelector('h1')?.textContent).toBe('本机 Codex Agent 运行环境');
    expect(container.querySelector('a[href="/?agent=codex"]')?.textContent).toContain('本机 Codex Agent');
    await refresh();
    expect(container.textContent).toContain('已关闭');
    expect(container.textContent).toContain('test-model');
    expect(container.textContent).toContain('/project/song/AGENTS.md');
    expect(fetchMock).toHaveBeenCalledWith('/api/local/codex/environment', expect.objectContaining({
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Nova-Client': 'studio' },
    }));
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('opens folders, previews text safely, and clears the preview on parent and location changes', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const hash = 'b'.repeat(64);
  const entry = (name: string, directory: boolean) => ({ name, directory, modified: 1234, size: 23 });
  const results = new Map<string, unknown>([
    ['songs', { entries: [entry(hash, true)] }],
    ['songs/' + hash, { entries: [entry('AGENTS.md', false)] }],
    ['songs/' + hash + '/AGENTS.md', { content: '<b>示例</b>', truncated: false }],
    ['knowledge', { entries: [entry('composition', true)] }],
  ]);
  vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
    if (url.endsWith('/environment')) return new Response('', { status: 503 });
    return Response.json(results.get(JSON.parse(String(options.body)).join('/')));
  });
  const container = document.createElement('div');
  const root = createRoot(container);
  const click = (selector: string) => act(async () => container.querySelector<HTMLButtonElement>(selector)!.click());
  try {
    await act(async () => root.render(<CodexEnvironmentPage />));
    await click('.cf-list button');
    expect(container.textContent).toContain('AGENTS.md');
    await click('.cf-list button');
    expect(container.querySelector('pre')?.textContent).toBe('<b>示例</b>');
    expect(container.querySelector('pre b')).toBeNull();
    await click('[aria-label="上一级"]');
    expect(container.querySelector('pre')).toBeNull();
    expect(container.querySelector('.cf-list')?.textContent).toContain(hash.slice(0, 12));
    await click('nav button:nth-child(2)');
    expect(container.textContent).toContain('composition');
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
