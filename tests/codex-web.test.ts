import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { expect, it, vi } from 'vitest';
import { toolSteps } from '../server/codex/progress';
import { codexProxy } from '../server/codex-proxy';
import { listen } from '../server/codex/http';
import type { MusicService } from '../server/codex/service';
import { runCodexTurn, rewindCodex } from '../src/services/codex-client';
import type { ConversationRequest } from '../src/services/llm';
import type { ChatMessage } from '../src/hooks/useChat';

async function serve(server: Server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw Error();
  return 'http://127.0.0.1:' + addr.port;
}

it('isolates the proxy, streams a candidate and rewinds the correct native turn', async () => {
  const accepted = Promise.withResolvers<void>();
  const service = {
    turn: vi.fn(async (input, emit) => {
      emit({ type: 'started', threadId: 'thread', turnId: 'native' });
      emit({ type: 'candidate', code: 'after', answer: '完成', token: 'ticket', changed: true });
      await accepted.promise;
      return {
        type: 'completed',
        turnId: 'native',
        messageId: input.messageId,
        revisionId: 'rev-' + input.webTurnId,
        changed: true,
      };
    }),
    accept: vi.fn(() => accepted.resolve()),
    status: vi.fn(async () => ({ messageIds: ['m'], latest: { messageId: 'm', turnId: 'native' } })),
    rewind: vi.fn(async () => ({ code: 'before' })),
  };
  const api = await listen(service as unknown as MusicService);
  const target = vi.fn(async () => api);
  const proxy = codexProxy(target);
  const server = createServer((q, s) => void proxy(q, s, () => s.writeHead(404).end()));
  const origin = await serve(server);
  const native = globalThis.fetch;
  try {
    const headers = { 'Content-Type': 'application/json', 'X-Nova-Client': 'studio', Origin: origin };
    for (const [path, extra] of [
      ['turn', { Origin: 'https://example.com' }],
      ['status', { 'X-Nova-Client': '' }],
      ['unknown', {}],
    ] as const) {
      const response = await native(origin + '/api/local/codex/' + path, {
        method: 'POST',
        headers: { ...headers, ...extra },
      });
      expect(response.status).toBe(403);
    }
    expect(target).not.toHaveBeenCalled();
    vi.stubGlobal('fetch', (path: string, opts: RequestInit) =>
      native(origin + path, { ...opts, headers: { ...opts.headers, Origin: origin } }),
    );
    const request = {
      ownerKey: 'alice',
      ref: { sessionId: 's', messageId: 'm', turnId: 'w' },
      text: 'test',
      signal: AbortSignal.timeout(3000),
    };
    const base = { code: 'before', revisionId: 'manual' };
    const result = await runCodexTurn(request as ConversationRequest, base, () => true);
    expect(result.routed).toMatchObject({ kind: 'execute', result: { code: 'after' } });
    const key = JSON.stringify(['alice', 's']);
    expect(service.accept).toHaveBeenCalledWith(key, 'm', { ...base, token: 'ticket' });
    expect(await rewindCodex('alice', 's', [{ id: 'm', role: 'user' } as ChatMessage], 'm')).toBe('before');
    expect(service.rewind).toHaveBeenCalledWith(key, 'm', 'm', 'native');
  } finally {
    accepted.resolve();
    vi.unstubAllGlobals();
    server.close();
    server.closeAllConnections();
    await api.close();
  }
});

it('keeps named steps from batched exec results without exposing arguments or output', () => {
  const result = toolSteps([
    { text: 'nova · 当前工程默认入口 music.strudel\nname: composition\nname: strudel\n/private/example' },
    { text: 'Structure & combination: stack, seq' },
    { text: JSON.stringify({ output: '{"peakDbFS":-11.14,"possibleClipping":false}' }) },
  ]);
  expect(result).toEqual([
    { type: 'musicStep', action: 'composition' },
    { type: 'musicStep', action: 'strudel' },
    { type: 'musicStep', action: 'reference' },
    { type: 'musicStep', action: 'analyze', peak: -11.14, clipping: false },
  ]);
  expect(toolSteps('unrecognized secret output')).toEqual([]);
});

it('stores commentary and measured results in order without duplicating the final answer', async () => {
  const events = [
    { type: 'started', threadId: 't', turnId: 'native' },
    { type: 'text', delta: '先看看已有的音乐' },
    { type: 'commentary', text: '先看看已有的音乐' },
    { type: 'musicStep', action: 'inspect', tracks: 4, cycles: 16, seconds: 35.555 },
    { type: 'musicStep', action: 'render', seconds: 12 },
    { type: 'musicStep', action: 'listen', start: 24, seconds: 6 },
    { type: 'text', delta: '写好了' },
    { type: 'musicStep', action: 'edit', lines: 67 },
    {
      type: 'candidate',
      token: 'ticket',
      code: 'music',
      changed: true,
      answer: '写好了\n\n[试听《檐下迟书》](../audio-M9vx42/song.wav)',
    },
    { type: 'completed', turnId: 'native', messageId: 'm', changed: true, revisionId: 'rev-w' },
  ];
  const onProgress = vi.fn();
  vi.stubGlobal('fetch', async (path: string) =>
    path.endsWith('/turn')
      ? new Response(events.map((e) => JSON.stringify(e)).join('\n'), {
          headers: { 'content-type': 'application/x-ndjson' },
        })
      : Response.json({}),
  );
  try {
    const result = await runCodexTurn(
      {
        ref: { sessionId: 's', messageId: 'm', turnId: 'w' },
        text: 'test',
        signal: AbortSignal.timeout(3000),
        onProgress,
      } as unknown as ConversationRequest,
      { code: '', revisionId: null },
      () => true,
    );
    const entries = onProgress.mock.calls
      .map(([e]) => e)
      .filter((e) => e.kind === 'router_progress')
      .map((e) => e.entry);
    expect(entries).toMatchObject([
      { kind: 'plan', title: '先看看已有的音乐' },
      { toolAction: 'nova-inspect', detail: expect.stringMatching(/4.*36/) },
      { toolAction: 'nova-render', detail: expect.stringContaining('12') },
      { toolAction: 'nova-listen', detail: expect.stringContaining('0:24–0:30') },
      { toolAction: 'nova-edit', detail: expect.stringContaining('67') },
    ]);
    expect(result.summary).toBe('写好了');
    expect(onProgress).toHaveBeenCalledWith({ kind: 'router_reply_complete', text: '写好了' });
    expect(JSON.stringify(entries)).not.toContain('写好了');
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each([
  ['zh-CN', 'usage_limit_exceeded', 200],
  ['zh-CN', 'usageLimitExceeded', 429],
  ['zh-CN', 'You’ve hit your usage limit. Try again at 4:07 AM.', 200],
  ['en-US', 'usage_limit_exceeded', 200],
] as const)('shows the localized usage limit for %s %s', async (language, error, status) => {
  vi.resetModules();
  vi.stubGlobal('navigator', { language });
  vi.stubGlobal(
    'fetch',
    async () =>
      new Response(JSON.stringify({ type: 'error', error }), {
        status,
        headers: { 'content-type': status === 200 ? 'application/x-ndjson' : 'application/json' },
      }),
  );
  try {
    const client = await import('../src/services/codex-client');
    await expect(
      client.runCodexTurn(
        {
          ref: { sessionId: 's', messageId: 'm', turnId: 'w' },
          text: 'test',
          signal: AbortSignal.timeout(3000),
        } as ConversationRequest,
        { code: '', revisionId: null },
        () => true,
      ),
    ).rejects.toThrow(
      new Error(
        language === 'zh-CN'
          ? '当前账号的 Codex 额度已用完，请等额度恢复后重试。'
          : 'This account has reached its Codex usage limit. Try again after the limit resets.',
      ),
    );
  } finally {
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});
