// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { flushCodexRollbacks, queueCodexRollback } from '../codex-rollback';
import { runCodexTurn } from '../codex-client';
import type { ConversationRequest } from '../llm';

afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
  vi.unstubAllGlobals();
});

function gate() {
  let open!: () => void;
  const pending = new Promise<void>(resolve => { open = resolve; });
  return { open, pending };
}

it('waits for cancellation and serializes further clicks while the sandbox is busy', async () => {
  vi.useFakeTimers();
  const cancellation = gate();
  const sandbox = gate();
  const rewound: string[] = [];
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith('/status')) {
      const messageId = rewound.length ? 'earlier' : 'latest';
      return Response.json({ latest: { messageId, turnId: 'native' }, messageIds: [messageId] });
    }
    rewound.push(JSON.parse(String(init.body)).messageId);
    await sandbox.pending;
    return Response.json({ code: 'ignored' });
  });
  vi.stubGlobal('fetch', fetch);
  const first = queueCodexRollback('a', 'song', ['latest'], cancellation.pending);
  await vi.advanceTimersByTimeAsync(1200);
  expect(fetch).not.toHaveBeenCalled();
  cancellation.open();
  await vi.waitFor(() => expect(rewound).toEqual(['latest']));
  const second = queueCodexRollback('a', 'song', ['earlier']);
  await flushCodexRollbacks('b', 'song');
  await flushCodexRollbacks('a', 'other');
  expect(fetch).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1200);
  sandbox.open();
  await Promise.all([first, second]);
  expect(rewound).toEqual(['latest', 'earlier']);
  expect(localStorage.length).toBe(0);
});

it('retains a failed rewind across reload and prevents a new turn on stale context', async () => {
  vi.useFakeTimers();
  const fetch = vi.fn().mockRejectedValue(new Error('offline'));
  vi.stubGlobal('fetch', fetch);
  const failure = expect(queueCodexRollback('a', 'song', ['m'])).rejects.toThrow('offline');
  await vi.advanceTimersByTimeAsync(1200);
  await failure;
  vi.useRealTimers();
  vi.resetModules();
  const reloaded = await import('../codex-rollback');
  await expect(reloaded.flushCodexRollbacks('a', 'song')).rejects.toThrow('offline');
  await expect(runCodexTurn({
    ownerKey: 'a', ref: { sessionId: 'song', messageId: 'next', turnId: 'turn' },
    signal: new AbortController().signal, text: 'go',
  } as ConversationRequest, { code: 'before', revisionId: 'v' }, () => true)).rejects.toThrow('offline');
  expect(fetch.mock.calls.map(([url]) => url.split('/').pop())).toEqual(['status', 'status', 'turn']);
  fetch.mockResolvedValueOnce(Response.json({ latest: null, messageIds: [] }));
  await reloaded.flushCodexRollbacks('a', 'song');
  expect(localStorage.length).toBe(0);
});

it('combines rapid rollbacks and a new instruction in one request and keeps the new message retryable', async () => {
  const fetch = vi.fn(async () => new Response(
    '{"type":"started","turnId":"native","threadId":"thread"}\n{"type":"error","error":"failed"}\n',
    { headers: { 'content-type': 'application/x-ndjson' } },
  ));
  vi.stubGlobal('fetch', fetch);
  const first = queueCodexRollback('a', 'song', ['last']);
  const second = queueCodexRollback('a', 'song', ['earlier']);
  await expect(runCodexTurn({
    ownerKey: 'a', ref: { sessionId: 'song', messageId: 'next', turnId: 'turn' },
    signal: new AbortController().signal, text: 'go',
  } as ConversationRequest, { code: 'before', revisionId: 'v' }, () => true)).rejects.toThrow();
  await Promise.all([first, second]);
  expect(fetch).toHaveBeenCalledOnce();
  expect(fetch).toHaveBeenCalledWith('/api/local/codex/turn', expect.objectContaining({
    body: expect.stringContaining('"rewind":{"messageIds":["last","earlier"],"revisionId":"v"}'),
  }));
  expect(localStorage.length).toBe(0);
});

it('falls back only when an older sandbox rejects the combined request before starting', async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ error: '无效字段 revisionId' }, { status: 400 }))
    .mockResolvedValueOnce(Response.json({ messageIds: ['m'], latest: { messageId: 'm', turnId: 'native' } }))
    .mockResolvedValueOnce(Response.json({ code: 'before' }))
    .mockRejectedValueOnce(new Error('offline'));
  vi.stubGlobal('fetch', fetch);
  const scheduled = queueCodexRollback('a', 'song', ['m']);
  await expect(runCodexTurn({
    ownerKey: 'a', ref: { sessionId: 'song', messageId: 'next', turnId: 'turn' },
    signal: new AbortController().signal, text: 'go',
  } as ConversationRequest, { code: 'before', revisionId: null }, () => true)).rejects.toThrow('offline');
  await scheduled;
  expect(fetch.mock.calls.map(([url]) => url.split('/').pop())).toEqual(['turn', 'status', 'rewind', 'turn']);
  expect(localStorage.length).toBe(0);
});
