import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtemp, realpath, rm, stat, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { alphaCommands, alphaRelay } from '../server/codex/alpha-search';
import { NativeRouter, generationClock, type Wake } from '../server/codex/native-router';
import { Research } from '../server/codex/research';
import { browseCodexFiles } from '../server/codex-files';
import { Project } from '../server/codex/project';
import { MusicService } from '../server/codex/service';
import type { ResearchRef } from '../shared/codex-research';

let root: string;
const sessionId = '["user:a","s"]';
const scope = { web: true, refresh: false, refs: [] };
const project = (id = 's') => new Project(root, JSON.stringify(['user:a', id]));
const open = (turn: string, refs: ResearchRef[] = [], refresh = false, id = 's') =>
  Research.open(project(id), 'user:a', turn, { ...scope, refresh, refs });
const query = { q: '江南' };
const request = { commands: { search_query: [query], response_length: 'short' }, input: ['private chat'] };
const response = {
  output: JSON.stringify([{ query: query.q, results: [{ title: '谱', url: 'https://example.com/song', snippet: 'Piano' }] }]),
  results: [{ command: query, status: 'success' }],
};
const notify = vi.fn();
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'nova-research-test-')));
  notify.mockClear();
});
afterEach(async () => {
  vi.useRealTimers();
  await rm(root, { recursive: true, force: true });
});

it('preserves native command options and statuses, coalesces overlapping queries and reuses them in Session', async () => {
  const router = await open('one');
  const forward = vi.fn(async () => response);
  const search = () => alphaCommands(request, router, notify, forward);
  const [first, second] = await Promise.all([search(), search()]);
  expect(first).toEqual(response);
  expect(second).toEqual(response);
  expect(forward).toHaveBeenCalledWith(request);
  const session = await open('one');
  expect(await alphaCommands(request, session, notify, forward)).toEqual(response);
  expect(forward).toHaveBeenCalledTimes(1);
  expect(notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'research', cached: true }));
  const id = session.list()[0].id;
  expect(await session.read(id)).toEqual(response.output);
  expect(await readFile(join(project().dir, 'research', id + '.json'), 'utf8')).not.toContain('private chat');
  const batch = await alphaCommands({ commands: { ...request.commands, search_query: [query, { q: 'new' }] } }, session, notify, forward);
  expect(batch.results).toHaveLength(2);
  expect(forward).toHaveBeenCalledTimes(2);
});

it('reuses the same document across fragments but distinguishes find patterns and keeps the requested command', async () => {
  const store = await open('one');
  const url = 'https://example.com/page';
  const forward = vi.fn(async () => ({
    output: JSON.stringify([{ url, title: 'Song', content: 'Score' }]),
    results: [{ command: { ref_id: url + '#1' }, status: 'success' }],
  }));
  await alphaCommands({ commands: { open: [{ ref_id: url + '#1' }] } }, store, notify, forward);
  const hit = await alphaCommands({ commands: { open: [{ ref_id: url }] } }, store, notify, forward);
  expect(hit.results[0]).toEqual({ command: { ref_id: url }, status: 'success' });
  await alphaCommands({ commands: { find: [{ ref_id: url, pattern: 'piano' }, { ref_id: url, pattern: 'bass' }] } }, store, notify, forward);
  expect(forward).toHaveBeenCalledTimes(3);
});

it('does not save failures or mistake them for a successful search', async () => {
  const store = await open('one');
  const error = { output: '[]', results: [{ command: query, status: 'failed' }] };
  expect(await alphaCommands(request, store, notify, async () => error)).toEqual(error);
  expect(store.list()).toEqual([]);
  await expect(alphaCommands(request, store, notify, async () => { throw Error('offline'); })).rejects.toThrow('offline');
  expect(notify).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'failed' }));
});

it('refreshes once, restores the visible version on rollback, and forks only referenced evidence', async () => {
  const old = await open('initial');
  const get = vi.fn(async () => ({ kind: 'pages' as const, value: 'page', title: 'title', key: 'k' }));
  const original = (await old.resolve('k', get)).entry;
  const refs = [{ sessionId: 's', id: original.id }];
  const fresh = await open('refresh', refs, true);
  const updated = (await fresh.resolve('k', get)).entry;
  expect(updated.id).not.toBe(original.id);
  expect((await fresh.resolve('k', get)).cached).toBe(true);
  const rolled = await open('undo', refs);
  expect((await rolled.lookup('k'))?.id).toBe(original.id);
  await expect(rolled.read(updated.id)).rejects.toThrow('unknown');
  const hidden = await open('later');
  expect(hidden.list()).toEqual([]);
  expect((await hidden.resolve('k', get)).entry.id).toBe(updated.id);
  const fork = await open('fork', refs, false, 'branch');
  expect(fork.list().map(i => i.id)).toEqual([original.id]);
  await rm(project().dir, { recursive: true });
  expect(await (await open('next', refs, false, 'branch')).read(original.id)).toBe('page');
  expect(get).toHaveBeenCalledTimes(2);
});

it('isolates owners and denies anonymous access and disabled searches', async () => {
  const service = new MusicService(root);
  await expect(service.research(sessionId, undefined, 'one', scope)).rejects.toThrow('admin');
  await expect(service.research(sessionId, 'other', 'one', scope)).rejects.toThrow('admin');
  const offline = await service.research(sessionId, 'a', 'one', { ...scope, web: false });
  const path = ['songs', project().dir.slice(-64), 'research'];
  await expect(browseCodexFiles(root, root, path, 0, false)).rejects.toThrow();
  expect(await browseCodexFiles(root, root, path, 0, true)).toMatchObject({ entries: [] });
  const relay = await alphaRelay('dummy', offline, notify, new AbortController().signal);
  try {
    const call = (token: string) => fetch(relay.url + 'alpha/search', { method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: '{}' });
    expect((await call('wrong')).status).toBe(403);
    expect((await call(relay.token)).status).toBe(403);
    expect(notify).not.toHaveBeenCalled();
  } finally { relay.close(); }
});

it('shares the song directory, corrects a skipped explicit search and only cleans up Router state', async () => {
  const service = new MusicService(root);
  const research = await service.research(sessionId, 'a', 'one', scope);
  const failure = vi.fn();
  const wake: Wake = { sessionId, research, runId: 'run', adminId: 'a', webTurnId: 'one', sequence: 1, phase: 'decision', locale: 'zh',
    input: JSON.stringify({ messages: [{ role: 'user', content: JSON.stringify({ message: '你能上网搜索下《江南》的五线谱图片吗' }) }] }),
    onDecisionFailure: failure };
  let calls = 0;
  const router = new NativeRouter(async () => ({ engine: 'codex' }), async (thread, step) => {
    expect(thread.cwd).toBe(project().cwd);
    if (++calls === 2) {
      expect(step.input).toContain('web_search');
      await alphaCommands(request, research, event => step.onResearch?.(event), async () => response);
    }
    return '{"reply":"ok"}';
  });
  try {
    await router.wake(wake, new AbortController().signal, vi.fn(), 'dummy');
    expect(failure).toHaveBeenCalledTimes(1);
    expect(calls).toBe(2);
  } finally { await router.drain(); }
  expect((await stat(project().cwd)).isDirectory()).toBe(true);
});

it('pauses the generation clock across overlapping searches and restores the full allowance when the last finishes', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  const clock = generationClock(100);
  vi.advanceTimersByTime(60);
  clock.searching(true);
  clock.searching(true);
  // 2 -> 1 must not restart the clock.
  clock.searching(false);
  vi.advanceTimersByTime(500);
  expect(clock.signal.aborted).toBe(false);
  // 1 -> 0 restores a fresh full 100 ms continuous allowance.
  clock.searching(false);
  vi.advanceTimersByTime(99);
  expect(clock.signal.aborted).toBe(false);
  vi.advanceTimersByTime(1);
  expect(clock.signal.aborted).toBe(true);
  clock.close();
});
