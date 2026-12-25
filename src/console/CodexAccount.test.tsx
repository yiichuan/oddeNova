// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { CodexAccount } from './CodexAccount';
import { cloudPost } from '../services/cloud-codex';

vi.mock('../lib/i18n', () => ({ zh: true }));
const auth = vi.hoisted(() => ({ listener: (_event: string) => { void _event; } }));
vi.mock('../services/auth-service', () => ({
  onAuthStateChange: (listener: typeof auth.listener) => { auth.listener = listener; return () => {}; },
}));
vi.mock('../services/cloud-codex', () => ({ cloudPost: vi.fn() }));

it('shows the account catalog, saves only on confirmation and preserves the prior setting on failure', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const connected = (selected: string) => Response.json({
    state: 'connected', email: 'test@example.org', plan: 'plus',
    settings: { models: ['one', 'two'], defaultModel: 'one', selected },
  });
  const post = vi.mocked(cloudPost)
    .mockResolvedValueOnce(connected(''))
    .mockResolvedValueOnce(new Response(null, { status: 409 }))
    .mockResolvedValueOnce(connected('two'))
    .mockResolvedValueOnce(connected(''));
  const container = document.createElement('div');
  const root = createRoot(container);
  const button = (label: string) => [...container.querySelectorAll('button')].find(b => b.textContent === label)!;
  const change = (value: string) => act(async () => {
    const select = container.querySelector('select')!;
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  try {
    await act(async () => root.render(<CodexAccount />));
    expect(post).toHaveBeenCalledWith('account', {}, expect.anything());
    expect(container.textContent).toContain('跟随 Codex 默认 (one)');
    expect(button('保存模型').disabled).toBe(true);
    await change('two');
    expect(post).toHaveBeenCalledTimes(1);
    await act(async () => button('保存模型').click());
    expect(container.querySelector('[role=alert]')?.textContent).toContain('创作结束');
    expect(container.querySelector('code')?.textContent).toBe('one');
    await act(async () => button('保存模型').click());
    expect(post).toHaveBeenLastCalledWith('model', { model: 'two' }, expect.anything());
    expect(container.querySelector('code')?.textContent).toBe('two');
    expect(button('保存模型').disabled).toBe(true);
    await change('');
    await act(async () => button('保存模型').click());
    expect(post).toHaveBeenLastCalledWith('model', { model: '' }, expect.anything());
    expect(container.querySelector('code')?.textContent).toBe('one');
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  }
});

it('loads the cloud file browser on demand and clears its preview at sign-out', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const hash = 'a'.repeat(64);
  const root = '/home/test/workspaces';
  const latest = root + '/' + hash + '/song';
  const post = vi.mocked(cloudPost)
    .mockResolvedValueOnce(Response.json({ state: 'connected', settings: null }))
    .mockResolvedValueOnce(Response.json({ root, latest, entries: [] }))
    .mockResolvedValueOnce(Response.json({ root, latest, entries: [{ name: 'piece.js', directory: false, modified: 1, size: 4 }] }))
    .mockResolvedValueOnce(Response.json({ content: 'note("a")', truncated: false }));
  const container = document.createElement('div');
  const view = createRoot(container);
  const click = (label: string) => act(async () => {
    [...container.querySelectorAll('button')].find(b => b.textContent?.startsWith(label))!.click();
  });
  try {
    await act(async () => view.render(<CodexAccount />));
    expect(post).toHaveBeenCalledTimes(1);
    await click('浏览工作目录');
    expect(container.textContent).toContain(latest);
    expect(container.querySelectorAll('.mc-locations[aria-label="位置"] button')).toHaveLength(4);
    await click('最近运行的会话');
    await click('piece.js');
    expect(post).toHaveBeenLastCalledWith('files', { path: ['songs', hash, 'piece.js'] }, expect.anything());
    expect(container.querySelector('pre')?.textContent).toBe('note("a")');
    post.mockResolvedValueOnce(Response.json({ root: '/shared', entries: [{ name: 'styles', directory: true }] }))
      .mockResolvedValueOnce(Response.json({ root: '/shared', entries: [] }))
      .mockResolvedValueOnce(Response.json({ root: '/tools', entries: [] }))
      .mockResolvedValueOnce(Response.json({ root: '/samples', entries: [{ name: 'catalog.json', directory: false, size: 600000, modified: 1 }] }))
      .mockResolvedValueOnce(Response.json({ content: 'first', nextOffset: 5, truncated: true }))
      .mockResolvedValueOnce(Response.json({ content: 'last', truncated: false }));
    await click('共享知识库');
    expect(container.querySelector('pre')).toBeNull();
    await click('styles');
    expect(container.querySelector('.mc-path')?.textContent).toContain('/shared/styles');
    expect(container.querySelector('.cf-toolbar')?.textContent).toContain('共享知识库');
    await click('Nova 工具');
    expect(post).toHaveBeenLastCalledWith('files', { path: ['tools'] }, expect.anything());
    await click('音色标注');
    await click('catalog.json');
    await click('下一页');
    expect(post).toHaveBeenLastCalledWith('files', { path: ['samples', 'catalog.json'], offset: 5 }, expect.anything());
    expect(container.querySelector('pre')?.textContent).toBe('last');
    await act(async () => auth.listener('SIGNED_OUT'));
    expect(container.querySelector('pre')).toBeNull();
    expect(container.textContent).not.toContain(latest);
  } finally {
    await act(async () => view.unmount());
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  }
});
