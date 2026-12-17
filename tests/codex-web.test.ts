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
  const proxy = codexProxy(target, process.cwd());
  const server = createServer((q, s) => void proxy(q, s, () => s.writeHead(404).end()));
  const origin = await serve(server);
  const native = globalThis.fetch;
  try {
    const headers = { 'Content-Type': 'application/json', 'X-Nova-Client': 'studio', Origin: origin };
    for (const [path, extra] of [
      ['turn', { Origin: 'https://example.com' }],
      ['status', { 'X-Nova-Client': '' }],
      ['files', { Origin: 'https://example.com' }],
      ['unknown', {}],
    ] as const) {
      const response = await native(origin + '/api/local/codex/' + path, {
        method: 'POST',
        headers: { ...headers, ...extra },
      });
      expect(response.status).toBe(403);
    }
    const files = await native(origin + '/api/local/codex/files', {
      method: 'POST', headers, body: JSON.stringify(['samples', 'guide.json']),
    });
    expect(files.headers.get('cache-control')).toBe('no-store');
    expect(await files.json()).toMatchObject({ content: expect.any(String), truncated: false });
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
    { type: 'musicStep', action: 'analyze', peak: -11.14, clipping: false },
  ]);
  expect(toolSteps('unrecognized secret output')).toEqual([]);
  expect(toolSteps('# 作曲与编曲\n# Strudel\nnova · 当前工程默认入口')).toEqual([]);
  expect(toolSteps('city-pop · 城市流行 · city-pop.md')).toEqual([]);
  expect(toolSteps('# 风格资料 · city-pop\n### 配器')).toEqual([{ type: 'musicStep', action: 'style' }]);
});

it('stores commentary and measured results in order without duplicating the final answer', async () => {
  const events = [
    { type: 'started', threadId: 't', turnId: 'native' },
    { type: 'text', delta: '先看看已有的音乐' },
    { type: 'commentary', text: '先看看已有的音乐' },
    { type: 'commentary', text: '我会用 composition、score 和 sound-design 技能写谱、选音色，再试听鼓和低音的推进感。' },
    { type: 'musicStep', action: 'help' },
    { type: 'musicStep', action: 'reference' },
    { type: 'activity', stage: 'started', sampleSearch: true, command: 'nova samples search keys' },
    { type: 'activity', stage: 'completed', sampleSearch: true, command: 'nova samples search keys' },
    { type: 'musicStep', action: 'samples' },
    { type: 'musicStep', action: 'samples' },
    { type: 'musicStep', action: 'style' },
    { type: 'musicStep', action: 'inspect', tracks: 4, cycles: 16, seconds: 35.555 },
    { type: 'musicStep', action: 'render', started: true },
    { type: 'musicStep', action: 'render', seconds: 12 },
    { type: 'musicStep', action: 'listen', started: true },
    { type: 'musicStep', action: 'listen', start: 24, seconds: 6 },
    { type: 'text', delta: '写好了' },
    { type: 'form', form: [{ name: '主歌', from: 1, to: 8, about: '留出呼吸' }] },
    { type: 'scoreWritten' },
    { type: 'draft', code: 'stack(/* @layer KEYS */ note("c4"))' },
    { type: 'musicStep', action: 'validate', seconds: 4 },
    {
      type: 'candidate',
      token: 'ticket',
      code: 'stack(/* @layer KEYS */ note("c4"))',
      layerNotes: { KEYS: '电钢琴在反拍轻轻回应。' },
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
      { kind: 'tool', toolAction: 'searchSamples' },
      { kind: 'tool', toolAction: 'styleGuide' },
      { toolAction: 'nova-inspect', detail: expect.stringMatching(/4.*36/) },
      { toolAction: 'nova-render', detail: expect.stringContaining('12') },
      { toolAction: 'nova-listen', detail: expect.stringContaining('0:24–0:30') },
      { kind: 'strategy', summary: '主歌', detail: expect.stringContaining('留出呼吸') },
      { kind: 'tool', toolAction: 'writeScore' },
      { kind: 'operation', title: expect.stringContaining('KEYS') },
      { kind: 'tool', toolAction: 'nova-validate' },
      { kind: 'operation', detail: '电钢琴在反拍轻轻回应。' },
    ]);
    const stages = onProgress.mock.calls.map(([e]) => e).filter(e => e.kind === 'router_stage').map(e => e.stage);
    expect(stages.slice(0, 3)).toEqual(['routing', 'structure', 'search']);
    expect(stages[stages.indexOf('search') + 1]).toBe('structure');
    expect(stages).toEqual(expect.arrayContaining(['scoring', 'composition', 'rendering', 'preview']));
    expect(stages.filter(s => s === 'search')).toHaveLength(1);
    expect(result.summary).toBe('写好了');
    expect(onProgress).toHaveBeenCalledWith({ kind: 'router_stage', stage: 'routing' });
    expect(onProgress).toHaveBeenCalledWith({ kind: 'code_draft', draft: expect.objectContaining({ phase: 'writing' }) });
    expect(onProgress).toHaveBeenLastCalledWith({ kind: 'code_draft' });
    expect(onProgress).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'router_reply_complete' }));
    expect(onProgress).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'router_reply_delta' }));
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

it('keeps musical feedback, score changes and replays in order without recovered errors', async () => {
  const code = 'stack(/* @layer KEYS */ note("c4").gain(0.4))';
  const revised = code.replace('0.4', '0.3');
  const clip = { type: 'musicStep', action: 'listen', auditionId: 1, start: 3, seconds: 4, purpose: '检查平衡' };
  const events = [
    { type: 'started', threadId: 't', turnId: 'native' },
    { type: 'musicStep', action: 'failed', repair: true },
    { type: 'scoreWritten', arrangements: [{ layers: ['KEYS'], title: '和声', detail: '让出空间' }] },
    { type: 'draft', code }, clip,
    { type: 'feedback', auditionId: 5, observation: '错位', decision: '跳过' },
    { type: 'feedback', auditionId: 1, observation: '偏响', decision: '调低' },
    { type: 'draft', code: revised },
    { ...clip, auditionId: 2, replayOf: 1 },
    { type: 'candidate', code: revised, answer: '完成', changed: true, token: 'ticket' },
    { type: 'completed', turnId: 'native', messageId: 'm', changed: true, revisionId: 'rev-w' },
  ];
  const onProgress = vi.fn();
  vi.stubGlobal('fetch', async (path: string) => path.endsWith('/turn')
    ? new Response(events.map(e => JSON.stringify(e)).join('\n'), { headers: { 'content-type': 'application/x-ndjson' } }) : Response.json({}));
  try {
    await runCodexTurn({
      ref: { sessionId: 's', messageId: 'm', turnId: 'w' }, text: 'test', signal: AbortSignal.timeout(3000), onProgress,
    } as unknown as ConversationRequest, { code: '', revisionId: null }, () => true);
    const entries = onProgress.mock.calls.flatMap(([e]) => e.kind === 'router_progress' ? [e.entry] : []);
    expect(entries.map(e => e.toolAction)).toEqual([
      'writeScore', 'nova-arrange', 'nova-review-clip', 'nova-review-feedback', 'nova-review-diff', 'nova-review-clip',
    ]);
    expect(entries[2].application).toBe('检查平衡');
    expect(entries[3].detail).toContain('偏响');
    expect(entries[4].detail).toContain('0.3');
    expect(entries[5].title).not.toEqual(entries[2].title);
  } finally { vi.unstubAllGlobals(); }
});
