import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { expect, it, vi } from 'vitest';
import { createRouterProgress } from '../src/agent/router-progress';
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
    status: vi.fn(async () => ({ messageIds: [] as string[], latest: null })),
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
    expect(await rewindCodex('alice', 's', [{ id: 'm', role: 'user', codexTurnId: 'w' } as ChatMessage], 'm')).toBe('before');
    expect(service.rewind).toHaveBeenCalledWith(key, 'm', 'm', 'native', ['w']);
    expect(service.status).not.toHaveBeenCalled();
    // Once consumed, the receipt cannot authorize a second direct rewind.
    expect(await rewindCodex('alice', 's', [{ id: 'm', role: 'user' } as ChatMessage], 'm')).toBeUndefined();
    expect(service.status).toHaveBeenCalledOnce();
    expect(service.rewind).toHaveBeenCalledOnce();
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
  expect(result).toEqual([]);
  expect(toolSteps('unrecognized secret output')).toEqual([]);
  expect(toolSteps('# 作曲与编曲\n# Strudel\nnova · 当前工程默认入口')).toEqual([]);
  expect(toolSteps('city-pop · 城市流行 · city-pop.md')).toEqual([]);
  expect(toolSteps('# 风格资料 · city-pop\n### 配器')).toEqual([{ type: 'musicStep', action: 'style' }]);
});

it('keeps commentary in the trace and reports music events without duplicating the final answer', async () => {
  const events = [
    { type: 'started', threadId: 't', turnId: 'native' },
    { type: 'text', delta: '先看看已有的音乐' },
    { type: 'commentary', text: '先看看已有的音乐' },
    { type: 'commentary', text: '工作台还是空的，`nova` 入口的链接有点偏。我先找到正确命令，再继续搭曲式和声部。' },
    { type: 'commentary', text: '`nova` 暂时不在环境里，我会先把作品直接落在入口文件；同时翻一下风格和配器资料。' },
    { type: 'commentary', text: '我会用 composition、score 和 sound-design 技能写谱、选音色，再试听鼓和低音的推进感。' },
    { type: 'musicStep', action: 'help' },
    { type: 'musicStep', action: 'reference' },
    ...['samples guide', 'samples picked'].flatMap(kind =>
      ['started', 'completed'].map(stage => ({ type: 'activity', kind, stage, sampleSearch: true }))),
    { type: 'activity', stage: 'started', sampleSearch: true, command: 'nova samples search keys' },
    { type: 'activity', stage: 'completed', sampleSearch: true, command: 'nova samples search keys' },
    { type: 'musicStep', action: 'samples' },
    { type: 'musicStep', action: 'samples' },
    { type: 'musicStep', action: 'style' },
    { type: 'musicStep', action: 'inspect', tracks: 4, cycles: 16, seconds: 35.555 },
    ...['samples resolve', 'music mix'].flatMap(kind =>
      ['started', 'completed'].map(stage => ({ type: 'activity', kind, stage }))),
    { type: 'musicStep', action: 'render', started: true },
    { type: 'activity', kind: 'samples details', stage: 'started', sampleSearch: true },
    { type: 'activity', kind: 'samples details', stage: 'completed', sampleSearch: true },
    { type: 'musicStep', action: 'render', seconds: 12, peak: -9, previousPeak: -12, clipping: false, silentSeconds: 0, recheck: true },
    { type: 'musicStep', action: 'listen', started: true },
    { type: 'musicStep', action: 'listen', start: 24, seconds: 6 },
    { type: 'text', delta: '写好了' },
    { type: 'form', bpm: 84, summary: '开头留白，中间收住伴奏。', chords: ['Dm9', 'G13', 'Cmaj9', 'Am9', 'F', 'G', 'Am', 'C'],
      form: [{ name: '雨夜引子', from: 1, to: 4, about: 'Dm9 | G13 | Cmaj9 | Am9：主导旋律先留白后进入。' },
        { name: '霓虹延伸', from: 5, to: 8, about: '留出呼吸' }] },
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
  const trace = vi.fn();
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
        onProgress, trace,
      } as unknown as ConversationRequest,
      { code: '', revisionId: null },
      () => true,
    );
    const entries = onProgress.mock.calls
      .map(([e]) => e)
      .filter((e) => e.kind === 'router_progress')
      .map((e) => e.entry);
    expect(trace).toHaveBeenCalledWith(expect.objectContaining({ data: { type: 'commentary', text: '先看看已有的音乐' } }));
    expect(JSON.stringify(entries)).not.toContain('先看看已有的音乐');
    expect(entries.every(entry => entry.studio)).toBe(true);
    const form = entries.find(entry => entry.kind === 'strategy');
    expect(form.detail.match(/Dm9/g)).toHaveLength(1);
    expect(form.durationMs).toBeUndefined();
    expect(form.detail).not.toMatch(/第 1–4 小节|Bars 1–4|雨夜引子|F \| G \| Am \| C/);
    expect(form.detail).toContain('主导旋律先留白后进入。');
    const tools = onProgress.mock.calls.flatMap(([e]) => e.kind === 'session_progress' && e.entry.kind === 'tool' ? [e.entry] : []);
    expect(tools.map(e => e.facts)).toMatchObject([
      { action: 'searchSamples' }, { action: 'searchSamples' }, { action: 'styleGuide' },
      { action: 'read the piece', tracks: 4, loopSeconds: 35.555 },
      { action: 'prepare listening excerpt', startSeconds: 24, durationSeconds: 6 },
      { action: 'validate', ok: true },
    ]);
    expect(tools.every(e => !e.title && !e.fallback)).toBe(true);
    expect(entries).toMatchObject([
      { kind: 'strategy', showForm: true, bpm: 84, formBars: 8, summary: '开头留白，中间收住伴奏。', detail: expect.stringContaining('留出呼吸') },
    ]);
    const operations = onProgress.mock.calls.flatMap(([e]) =>
      e.kind === 'session_progress' && e.entry.kind === 'operation' ? [e.entry] : []);
    expect(operations.every(e => !e.title && !e.fallback)).toBe(true);
    expect(operations).toMatchObject([
      { facts: { layer: 'KEYS', action: 'added to draft' } },
      { codexToolAction: 'nova-arrange', facts: { layerNotes: ['电钢琴在反拍轻轻回应。'] } },
    ]);
    const stages = onProgress.mock.calls.map(([e]) => e).filter(e => e.kind === 'router_stage').map(e => e.stage);
    expect(stages.slice(0, 3)).toEqual(['routing', 'structure', 'search']);
    expect(stages[stages.indexOf('search') + 1]).toBe('structure');
    expect(stages).toEqual(expect.arrayContaining(['scoring', 'composition', 'preview', 'mixing']));
    expect(stages).not.toContain('rendering');
    expect(entries.some(entry => entry.toolAction === 'nova-render')).toBe(false);
    // Lookup, selection and details are all visible without a measurement stage masking details.
    expect(stages.filter(s => s === 'search')).toHaveLength(3);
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

it.each([
  ['', 'composition'],
  ['note("b3")', 'adjusting'],
])('only shows repair after validation fails with visible code (base %j)', async (base, stage) => {
  const code = 'note("c4")';
  const revised = 'note("d4")';
  const write = { type: 'musicStep', action: 'score', started: true };
  const failed = { type: 'musicStep', action: 'failed' };
  const events = [
    { type: 'started', threadId: 't', turnId: 'native' },
    write, failed, write, { type: 'scoreWritten' },
    ...(!base ? [{ ...failed, repair: true }] : []),
    { type: 'draft', code }, write, failed,
    { type: 'musicStep', action: 'validate', started: true }, { ...failed, failedAction: 'validate', repair: true },
    { type: 'draft', code: revised }, { type: 'musicStep', action: 'validate' }, { type: 'validating' },
    { type: 'candidate', code: revised, answer: '完成', changed: true, token: 'ticket' },
    { type: 'completed', turnId: 'native', messageId: 'm', changed: true, revisionId: 'rev-w' },
  ];
  const onProgress = vi.fn();
  vi.stubGlobal('fetch', async (path: string) => path.endsWith('/turn')
    ? new Response(events.map(e => JSON.stringify(e)).join('\n'), { headers: { 'content-type': 'application/x-ndjson' } }) : Response.json({}));
  try {
    await runCodexTurn({
      ref: { sessionId: 's', messageId: 'm', turnId: 'w' }, text: 'test', signal: AbortSignal.timeout(3000), onProgress,
    } as unknown as ConversationRequest, { code: base, revisionId: null }, () => true);
    const progress = onProgress.mock.calls.flat();
    const stages = progress.filter(e => e.kind === 'router_stage').map(e => e.stage);
    expect(stages.slice(stages.indexOf(stage))).toEqual([
      stage, ...(!base ? ['adjusting'] : []), 'validation', 'repair', 'adjusting', 'validation',
    ]);
    expect(progress.filter(e => e.kind === 'session_progress').map(e => e.entry.facts)).toMatchObject([
      { action: base ? 'changed in draft' : 'added to draft' },
      { action: 'validate', ok: false },
      { action: 'changed in draft', soundBefore: code, soundAfter: revised },
      { action: 'validate', ok: true },
    ]);
    expect(progress.filter(e => e.kind === 'code_draft').map(e => e.draft?.phase)).toEqual(['writing', 'repair', undefined]);
  } finally { vi.unstubAllGlobals(); }
});

it('forwards a waveform measurement even before the native turn starts', async () => {
  const takes = [{ recordingSeconds: 1.5, estimate: null }];
  const events = [
    { type: 'hummingWaveform', takes },
    { type: 'started', threadId: 't', turnId: 'native' },
    { type: 'candidate', code: '', answer: 'ok', changed: false, token: 'ticket' },
    { type: 'completed', turnId: 'native', messageId: 'm', changed: false, revisionId: null },
  ];
  const onProgress = vi.fn();
  vi.stubGlobal('fetch', async (path: string) => path.endsWith('/turn')
    ? new Response(events.map(e => JSON.stringify(e)).join('\n'), { headers: { 'content-type': 'application/x-ndjson' } }) : Response.json({}));
  try {
    await runCodexTurn({
      ref: { sessionId: 's', messageId: 'm', turnId: 'w' }, text: 'test', signal: AbortSignal.timeout(3000), onProgress,
    } as unknown as ConversationRequest, { code: '', revisionId: null }, () => true, 'brief');
    expect(onProgress).toHaveBeenCalledWith({ kind: 'humming_waveform', takes });
  } finally { vi.unstubAllGlobals(); }
});

it.each([true, false])('keeps musical feedback, changes and replays separate from arrangement (delegated=%s)', async delegated => {
  const code = 'stack(/* @layer KEYS */ note("c4").gain(0.4))';
  const revised = code.replace('0.4', '0.3');
  const clip = { type: 'musicStep', action: 'listen', auditionId: 1, start: 3, seconds: 4, purpose: '检查平衡' };
  const events = [
    { type: 'started', threadId: 't', turnId: 'native' },
    { type: 'musicStep', action: 'failed', repair: true },
    { type: 'scoreWritten' },
    { type: 'draft', code }, clip,
    { type: 'feedback', auditionId: 5, observation: '错位', decision: '跳过' },
    { type: 'feedback', auditionId: 1, observation: '偏响', decision: '调低' },
    { type: 'draft', code: revised, operations: [{ layer: 'KEYS', action: 'changed in draft' }] },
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
    } as unknown as ConversationRequest, { code: '', revisionId: null }, () => true, delegated ? 'brief' : undefined);
    const entries = onProgress.mock.calls.flatMap(([e]) => {
      if (e.kind === 'router_progress') return [e.entry];
      if (e.kind === 'session_progress') return [e.entry.fallback ?? e.entry];
      return [];
    });
    expect(entries.every(e => !e.title && !e.fallback)).toBe(true);
    expect(entries[0]).toMatchObject({
      kind: 'operation', facts: { layer: 'KEYS', action: 'added to draft', after: expect.stringContaining('c4') },
    });
    expect(entries.map(e => e.codexToolAction ?? e.toolAction)).toEqual([
      undefined, 'nova-review-clip', 'nova-review-feedback', 'nova-review-diff', 'nova-review-clip',
    ]);
    expect(entries[1].facts).toMatchObject({ purpose: '检查平衡', startSeconds: 3, durationSeconds: 4 });
    expect(entries[2].facts).toEqual({ auditionId: 1, observation: '偏响', decision: '调低' });
    expect(entries[3].facts).toMatchObject({ auditionId: 1, draftChanges: [expect.stringContaining('0.4 → 0.3')] });
    expect(entries[3].codexDetail).toContain('0.4 → 0.3');
    expect(entries[4].facts).toMatchObject({ auditionId: 2, replayOf: 1 });
  } finally { vi.unstubAllGlobals(); }
});

it('reports repeated reads of an existing arrangement only once until the score changes', async () => {
  const code = 'note("c4")';
  const revised = 'note("d4")';
  const read = { type: 'scoreRead' };
  const events = [
    { type: 'started', threadId: 't', turnId: 'native' },
    read, { type: 'activity', stage: 'completed', kind: 'command' }, read,
    { type: 'scoreWritten' }, { type: 'draft', code: revised }, read, read,
    { type: 'candidate', code: revised, answer: '完成', changed: true, token: 'ticket' },
    { type: 'completed', turnId: 'native', messageId: 'm', changed: true, revisionId: 'rev-w' },
  ];
  const onProgress = vi.fn();
  vi.stubGlobal('fetch', async (path: string) => path.endsWith('/turn')
    ? new Response(events.map(e => JSON.stringify(e)).join('\n'), { headers: { 'content-type': 'application/x-ndjson' } }) : Response.json({}));
  try {
    await runCodexTurn({
      ref: { sessionId: 's', messageId: 'm', turnId: 'w' }, text: 'test', signal: AbortSignal.timeout(3000), onProgress,
    } as unknown as ConversationRequest, { code, revisionId: null }, () => true);
    const tools = onProgress.mock.calls.flatMap(([e]) => e.kind === 'session_progress' && e.entry.kind === 'tool' ? [e.entry.facts.action] : []);
    expect(tools).toEqual(['inspect score versions', 'inspect score versions']);
  } finally { vi.unstubAllGlobals(); }
});

it('does not report a successful final check when the service rejects the draft', async () => {
  const events = [
    { type: 'started', threadId: 'thread', turnId: 'native' },
    { type: 'validating' },
    { type: 'error', error: 'invalid draft' },
  ];
  const onProgress = vi.fn();
  vi.stubGlobal('fetch', async () => new Response(events.map(event => JSON.stringify(event)).join('\n'),
    { headers: { 'content-type': 'application/x-ndjson' } }));
  try {
    await expect(runCodexTurn({
      ref: { sessionId: 's', messageId: 'm', turnId: 'w' }, current: { code: '' }, text: 'test',
      signal: AbortSignal.timeout(3000), onProgress,
    }, { code: '', revisionId: null }, () => true, 'brief')).rejects.toThrow();
    expect(onProgress).toHaveBeenCalledWith({ kind: 'router_stage', stage: 'validation' });
    expect(onProgress).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'session_progress' }));
  } finally { vi.unstubAllGlobals(); }
});

it('traces Codex Agent calls and the original rejection independently of chat progress', async () => {
  const trace = vi.fn();
  const events = [
    { type: 'started', threadId: 'thread', turnId: 'native', runId: 'run', model: 'deepseek-flash' },
    { type: 'activity', stage: 'completed', kind: 'commandExecution', exitCode: 1,
      command: "/bin/zsh -lc 'nova --help; echo private-value'" },
    { type: 'activity', stage: 'started', kind: 'music score' },
    { type: 'activity', stage: 'completed', kind: 'music score', error: 'invalid abc', durationMs: 12 },
    { type: 'error', error: '新旋律和鼓请用 music score 写入。' },
  ];
  vi.stubGlobal('fetch', async () => new Response(events.map(event => JSON.stringify(event)).join('\n'),
    { headers: { 'content-type': 'application/x-ndjson' } }));
  try {
    await expect(runCodexTurn({ ref: { sessionId: 's', messageId: 'm', turnId: 'w' },
      text: 'test', trace, signal: AbortSignal.timeout(3000) } as unknown as ConversationRequest,
    { code: '', revisionId: null }, () => true)).rejects.toThrow(/Codex/);
    expect(trace.mock.calls.map(([event]) => event)).toMatchObject([
      { data: { model: 'deepseek-flash', runId: 'run' } },
      { failed: true, data: { command: 'nova --help', exitCode: 1 } },
      { data: { stage: 'started' } },
      { failed: true, durationMs: 12, data: { error: 'invalid abc' } },
      { failed: true, data: { error: events.at(-1)!.error } },
    ]);
    expect(JSON.stringify(trace.mock.calls)).not.toContain('private-value');
  } finally {
    vi.unstubAllGlobals();
  }
});

it('passes musical decisions to Router at the right stage without leaking the Session reply', async () => {
  const events = [
    { type: 'started', threadId: 't', turnId: 'native' },
    { type: 'musicStep', action: 'samples', started: true, sampleQueries: ['dizi'] },
    { type: 'musicStep', action: 'samples', sampleQueries: ['dizi'] },
    { type: 'musicStep', action: 'samples', started: true, sampleQueries: ['flute'] },
    { type: 'musicStep', action: 'samples', sampleQueries: ['flute'], sampleDescriptions: ['Soft flute'] },
    { type: 'musicStep', action: 'samples', started: true, sampleQueries: ['piano'] },
    { type: 'musicStep', action: 'samples', sampleQueries: ['piano'], sampleDescriptions: ['Warm keys'] },
    { type: 'form', durationMs: 49000, bpm: 66, rationale: 'Leave space', chords: ['Dm', 'Gm'], form: [{ name: 'A', from: 1, to: 8 }] },
    { type: 'draft', code: 'note("c4")', operations: [{ layer: 'Piano', action: 'added to draft', bars: ['1| C4:4'] }] },
    { type: 'validating' },
    { type: 'candidate', code: 'note("c4")', answer: 'Private note', layerNotes: { layer_0: 'Piano' }, changed: true, token: 'ticket' },
    { type: 'completed', turnId: 'native', messageId: 'm', changed: true, revisionId: 'rev-w' },
  ];
  const onProgress = vi.fn();
  vi.stubGlobal('fetch', async (path: string) => path.endsWith('/turn')
    ? new Response(events.map(e => JSON.stringify(e)).join('\n'), { headers: { 'content-type': 'application/x-ndjson' } }) : Response.json({}));
  try {
    const result = await runCodexTurn({
      ref: { sessionId: 's', messageId: 'm', turnId: 'w' }, current: { code: '' }, text: 'test',
      signal: AbortSignal.timeout(3000), onProgress,
    }, { code: '', revisionId: null }, () => true, 'brief');
    const entries = onProgress.mock.calls.flatMap(([e]) => e.kind === 'session_progress' ? [e.entry] : []);
    expect(entries.filter(e => e.facts.action === 'validate final draft')).toEqual([
      { kind: 'tool', facts: { action: 'validate final draft', phase: 'finished', ok: true,
        result: expect.stringContaining('silent dry run') } },
    ]);
    expect(entries.filter(e => e.kind === 'operation')).toEqual([
      { kind: 'operation', facts: { layer: 'Piano', action: 'added to draft', bars: ['1| C4:4'] } },
    ]);
    expect(entries.find(e => e.kind === 'strategy')).toMatchObject({
      durationMs: 49000, facts: { musicalDecisions: { rationale: 'Leave space', chords: ['Dm', 'Gm'], form: [{ name: 'A', from: 1, to: 8 }] }, bpm: 66, bars: 8 },
      fallback: { studio: true, durationMs: 49000, formBars: 8, bpm: 66 },
    });
    expect(entries.filter(e => e.kind === 'plan' || e.facts.action === 'searchSamples')).toMatchObject([
      { kind: 'plan', immediate: true, facts: { nextStep: expect.any(String), queries: ['dizi'] } },
      { kind: 'tool', facts: { queries: ['dizi'], searchEvidence: [] } },
      { kind: 'tool', facts: { queries: ['flute'], searchEvidence: ['Soft flute'] } },
      { kind: 'tool', facts: { queries: ['piano'], searchEvidence: ['Warm keys'] } },
    ]);
    expect(entries.filter(e => e.kind === 'tool').every(e => !e.title && !e.fallback)).toBe(true);
    expect(JSON.stringify(onProgress.mock.calls)).not.toContain('Private note');
    expect(result.routed).toMatchObject({ kind: 'execute', result: { layerNotes: { layer_0: 'Piano' } } });
    expect(result.summary).toBe('Private note');
  } finally { vi.unstubAllGlobals(); }
});

it('narrates piece readings through Router without publishing a fixed tool row', async () => {
  const events = [
    { type: 'started', threadId: 't', turnId: 'native' },
    { type: 'musicStep', action: 'web', purpose: 'flute range' },
    { type: 'musicStep', action: 'webpage', purpose: 'https://example.org/music', observation: 'Register and timbre' },
    { type: 'musicStep', action: 'piece', started: true },
    { type: 'musicStep', action: 'piece', view: 'notes', ranges: [{ from: 1, to: 2 }], observation: 'Piano 1| C4 - E4 -' },
    { type: 'musicStep', action: 'inspect', view: 'tracks', observation: 'Piano' },
    { type: 'candidate', code: '', answer: 'Done', changed: false, token: 'ticket' },
    { type: 'completed', turnId: 'native', messageId: 'm', changed: false, revisionId: null },
  ];
  const onProgress = vi.fn();
  vi.stubGlobal('fetch', async (path: string) => path.endsWith('/turn')
    ? new Response(events.map(e => JSON.stringify(e)).join('\n'), { headers: { 'content-type': 'application/x-ndjson' } }) : Response.json({}));
  try {
    await runCodexTurn({
      ref: { sessionId: 's', messageId: 'm', turnId: 'w' }, current: { code: '' }, text: 'test',
      signal: AbortSignal.timeout(3000), onProgress,
    }, { code: '', revisionId: null }, () => true, 'brief');
    const entries = onProgress.mock.calls.flatMap(([e]) => e.kind === 'session_progress' ? [e.entry] : []);
    expect(onProgress.mock.calls.some(([e]) => e.kind === 'router_progress' && e.entry.kind === 'tool')).toBe(false);
    expect(entries.filter(e => e.facts.action === 'search the web' || e.facts.action === 'read a web page'))
      .toMatchObject([
        { facts: { action: 'search the web', query: 'flute range' } },
        { facts: { action: 'read a web page', sources: [{ url: 'https://example.org/music' }], observation: 'Register and timbre' } },
      ]);
    expect(entries.filter(e => e.facts.action === 'read the piece')).toEqual([
      { kind: 'tool', facts: { action: 'read the piece', view: 'notes', ranges: [{ from: 1, to: 2 }], observation: 'Piano 1| C4 - E4 -' } },
      { kind: 'tool', facts: { action: 'read the piece', view: 'tracks', observation: 'Piano' } },
    ]);
    const publish = vi.fn();
    const narration = { index: 0, title: '查看钢琴旋律', detail: '钢琴从 C4 上行到 E4。' };
    const chatWithTools = vi.fn().mockResolvedValue({ toolCalls: [], content: JSON.stringify([narration]) });
    const progress = createRouterProgress({ chatWithTools }, '检查钢琴', { name: 'Test' }, new AbortController().signal, publish);
    progress.add(entries.find(e => e.facts.view === 'notes'));
    await progress.finish();
    expect(chatWithTools.mock.calls[0][0][1].content).toContain('Piano 1| C4 - E4 -');
    expect(publish).toHaveBeenCalledWith({
      kind: 'tool', toolAction: 'read the piece', title: narration.title, detail: narration.detail,
    });
  } finally { vi.unstubAllGlobals(); }
});
