import { expect, it, vi } from 'vitest';
import { stat } from 'node:fs/promises';
import { NativeRouter, type Wake } from '../server/codex/native-router';
import { parseCodexAgentConfig, defaultRouterSettings } from '../shared/codex-agent';
import { parseCodexDecision, createCodexRouter } from '../src/services/codex-router';
import { InvalidRouterResponse, routeConversation, answerWithSessionResult } from '../src/agent/router';
import { createRouterProgress } from '../src/agent/router-progress';
import { listen } from '../server/codex/http';
import { MusicService } from '../server/codex/service';

const input: Wake = { sessionId: '["user:a","song"]', runId: 'r', webTurnId: 'w', sequence: 1, phase: 'decision',
  locale: 'zh', input: '{}', adminId: 'a' };

it('clears only the deleted session’s temporary Router threads', async () => {
  const router = new NativeRouter(async () => ({ engine: 'codex' }), async thread => JSON.stringify({ reply: thread.cwd }));
  const signal = new AbortController().signal;
  try {
    const first = JSON.parse(await router.wake(input, signal, vi.fn(), 'dummy')).reply;
    const other = JSON.parse(await router.wake({ ...input, sessionId: '["user:a","other"]' }, signal, vi.fn(), 'dummy')).reply;
    await router.drain(input.sessionId);
    await expect(stat(first)).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await stat(other)).isDirectory()).toBe(true);
  } finally { await router.drain(); }
});

it('pins the engine independently and checks the administrator before invoking the driver', async () => {
  const agent = parseCodexAgentConfig({ engine: 'codex', router: 'claude-code' });
  expect(agent.router).toBeUndefined();
  expect(() => parseCodexAgentConfig({ engine: 'codex', router: 'bad' })).toThrow();
  const driver = vi.fn();
  const router = new NativeRouter(async () => agent, driver);
  try {
    await expect(router.wake({ ...input, adminId: 'b' }, new AbortController().signal, vi.fn(), 'dummy')).rejects.toThrow('admin');
    await expect(router.wake(input, new AbortController().signal, vi.fn())).rejects.toThrow('unavailable');
    expect(driver).not.toHaveBeenCalled();
  } finally { await router.drain(); }
});

it('serializes wakes, rejects stale events and cancels only the active generation', async () => {
  const seen: number[] = [];
  const started = Promise.withResolvers<void>();
  const router = new NativeRouter(async () => ({ engine: 'codex' }), async (thread, wake, signal) => {
    seen.push(wake.sequence);
    if (wake.sequence === 1) thread.id = 'router';
    else expect(thread.id).toBe('router');
    if (wake.sequence === 2) {
      started.resolve();
      await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    }
    return wake.phase === 'decision' ? JSON.stringify({ reply: thread.cwd }) : thread.cwd;
  });
  const signal = new AbortController().signal;
  const stop = new AbortController();
  try {
    const cwd = JSON.parse(await router.wake(input, signal, vi.fn(), 'dummy')).reply;
    const pending = router.wake({ ...input, phase: 'progress', sequence: 2 }, stop.signal, vi.fn(), 'dummy');
    await started.promise;
    await expect(router.wake(input, signal, vi.fn(), 'dummy')).rejects.toThrow('invalid_wake');
    const delivery = router.wake({ ...input, phase: 'delivery', sequence: 3 }, signal, vi.fn(), 'dummy');
    expect(seen).toEqual([1, 2]);
    stop.abort();
    await expect(pending).rejects.toThrow();
    expect(await delivery).toBe(cwd);
    expect(seen).toEqual([1, 2, 3]);
    await expect(stat(cwd)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(router.wake({ ...input, phase: 'progress', sequence: 4 }, signal, vi.fn(), 'dummy')).rejects.toThrow();
  } finally { await router.drain(); }
});

it('rejects empty, ambiguous, oversized, malformed and unavailable decisions', () => {
  const functions = [{ name: 'executeSession', description: '', parameters: {
    properties: { instruction: { type: 'string' }, needsSynthesis: { type: 'boolean' } },
    required: ['instruction', 'needsSynthesis'],
  } }];
  for (const value of ['', 'bad', '{}', '{"reply":" "}', '{"name":"share","arguments":{}}',
    '{"reply":"go","name":"executeSession","arguments":{}}', '{"name":"executeSession","arguments":[]}',
    '{"name":"executeSession","instruction":"write","needsSynthesis":true}',
    '{"name":"executeSession","arguments":{"instruction":"write","needsSynthesis":"true"}}',
    '{"name":"executeSession","arguments":{"instruction":"write","needsSynthesis":true,"extra":1}}',
    '{"name":"executeSession","arguments":{"instruction":"write"}}',
    JSON.stringify({ reply: 'a'.repeat(100001) })]) {
    expect(() => parseCodexDecision(value, functions)).toThrow(InvalidRouterResponse);
  }
  expect(parseCodexDecision('{"reply":"hi"}', [])).toEqual({ content: 'hi', toolCalls: [] });
});

it.each([true, false])('retries a flat decision on the server with scoped feedback (corrected %s)', async corrected => {
  const calls: Wake[] = [];
  const args = { instruction: 'write piano', needsSynthesis: true };
  const readHumming = vi.fn();
  const server = new NativeRouter(async () => ({ engine: 'codex' }), async (_thread, wake) => {
    calls.push(wake);
    const text = JSON.stringify({ name: 'executeSession', ...(corrected && calls.length === 2
      ? { arguments: args } : { ...args, instruction: 'untrusted-output' }) });
    return text;
  });
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    const wake = JSON.parse(String(init.body));
    const text = await server.wake({ ...wake, sequence: Number(wake.sequence), adminId: 'a', sessionId: input.sessionId }, init.signal!, vi.fn(), 'dummy');
    return new Response(JSON.stringify({ type: 'result', text }) + '\n', { headers: { 'Content-Type': 'application/x-ndjson' } });
  });
  vi.stubGlobal('fetch', fetch);
  try {
    const signal = AbortSignal.timeout(5000);
    const router = createCodexRouter({ ref: { sessionId: 's', messageId: 'm', turnId: 'w' }, text: 'piano', signal, current: { code: '' } });
    const result = routeConversation(router('decision'), [], 'piano', { hasCode: false, hasHumming: true,
      hummingTakes: [{ number: 1, from: 'this message', durationSeconds: 7, read: false }] }, { signal, readHumming });
    if (corrected) await expect(result).resolves.toMatchObject({ kind: 'execute', task: args });
    else await expect(result).rejects.toThrow('decision_invalid');
    expect(fetch).toHaveBeenCalledOnce();
    expect(readHumming).not.toHaveBeenCalled();
    expect(calls).toHaveLength(corrected ? 2 : 4);
    expect(new Set(calls.map(w => w.sequence)).size).toBe(1);
    const [first, retry] = calls.map(w => JSON.parse(w.input));
    expect(retry.messages).toEqual(first.messages);
    expect(retry.instructions.slice(first.instructions.length)).toContain('arguments');
    expect(retry.instructions).not.toContain('untrusted-output');
  } finally { vi.unstubAllGlobals(); await server.drain(); }
});

it('carries decisions, live events and a receipt over the Router endpoint in one run', async () => {
  const service = new MusicService('unused');
  const events: Wake[] = [];
  const row = JSON.stringify([{ index: 0, title: '鼓点', detail: '第二拍回应。' }]);
  vi.spyOn(service, 'wakeRouter').mockImplementation(async (wake, _signal, delta) => {
    events.push(wake);
    if (wake.phase === 'decision') return JSON.stringify({ name: 'executeSession', arguments: { instruction: 'write drums', needsSynthesis: true } });
    const text = wake.phase === 'progress' ? row : '完成了';
    delta(text);
    return text;
  });
  const api = await listen(service);
  const native = globalThis.fetch;
  vi.stubGlobal('fetch', (path: string, init: RequestInit) => {
    expect(path).toBe('/api/local/codex/router');
    return native(api.url + '/router', { ...init, headers: { ...init.headers, 'x-nova-admin': 'a', Authorization: 'Bearer ' + api.token } });
  });
  try {
    const signal = AbortSignal.timeout(5000);
    const router = createCodexRouter({ ref: { sessionId: 's', messageId: 'm', turnId: 'w' }, text: '鼓点', signal, current: { code: '' } });
    const decision = await routeConversation(router('decision'), [], '鼓点', { hasCode: false, hasHumming: false }, { signal });
    expect(decision.kind).toBe('execute');
    const publish = vi.fn();
    const progress = createRouterProgress(router('progress'), '鼓点', { name: 'test' }, signal, publish);
    progress.add({ kind: 'operation', facts: { action: '手鼓' } });
    await vi.waitFor(() => expect(publish).toHaveBeenCalledOnce());
    await progress.finish();
    const delta = vi.fn();
    expect(await answerWithSessionResult(router('delivery'), [], '鼓点', { status: 'saved' }, signal, undefined, delta)).toBe('完成了');
    expect(delta).toHaveBeenCalledOnce();
    expect(events.map(e => e.phase)).toEqual(['decision', 'progress', 'delivery']);
    expect(new Set(events.map(e => e.runId)).size).toBe(1);
    expect(events.map(e => e.sequence)).toEqual([1, 2, 3]);
    expect(events[2].input).toContain('saved');
  } finally { vi.unstubAllGlobals(); await api.close(); }
});

it.each([true, false])('advertises the composing agent independently of the router (DeepSeek %s)', async deepSeek => {
  const onSession = vi.fn();
  const router = new NativeRouter(async () => deepSeek
    ? { engine: 'codex', provider: 'deepseek', model: 'deepseek-v4-pro' }
    : { engine: 'codex' }, async thread => {
    expect(thread.settings).toEqual(defaultRouterSettings);
    return '{"reply":"ok"}';
  });
  try {
    await router.wake({ ...input, onSession }, new AbortController().signal, vi.fn(), 'dummy');
    expect(onSession).toHaveBeenCalledWith(deepSeek);
  } finally { await router.drain(); }
});

it.each([true, false])('correlates concurrent reads once through malformed decisions and traces each failure (recovered %s)', async recovered => {
  const service = new MusicService('unused');
  const outputs = [
    '找到了谱子', '{"reply":"找到了"}}', '',
    recovered ? '{"reply":"找到了"}' : '{}',
  ];
  const calls: Wake[] = [];
  const server = new NativeRouter(async () => ({ engine: 'codex' }), async (thread, wake) => {
    if (!calls.length) thread.id = 'same-thread';
    expect(thread.id).toBe('same-thread');
    if (!calls.length) {
      const results = await Promise.all(['one', 'two'].map(path =>
        wake.read!('readWebPage', { url: 'https://example.com/' + path }, new AbortController().signal)));
      expect(results).toEqual(['one', 'two'].map(path => ({ success: true, text: path })));
    }
    calls.push(wake);
    return outputs[calls.length - 1];
  });
  vi.spyOn(service, 'wakeRouter').mockImplementation((wake, signal, delta) =>
    server.wake({ ...wake, adminId: 'a', sessionId: input.sessionId }, signal, delta, 'dummy'));
  const api = await listen(service);
  const native = globalThis.fetch;
  const fetch = vi.fn((_path: string, init: RequestInit) =>
    native(api.url + '/router', { ...init, headers: { ...init.headers, 'x-nova-admin': 'a', Authorization: 'Bearer ' + api.token } }));
  vi.stubGlobal('fetch', fetch);
  try {
    const signal = AbortSignal.timeout(5000);
    const trace = vi.fn();
    const readWebPage = vi.fn(async (url: string) => {
      if (url.endsWith('one')) await new Promise(resolve => setTimeout(resolve, 20));
      return url.split('/').pop()!;
    });
    const onRetry = vi.fn();
    const router = createCodexRouter({ ref: { sessionId: 's', messageId: 'm', turnId: 'w' }, text: '江南', signal, trace, current: { code: '' } });
    const result = routeConversation(router('decision'), [], '江南', { hasCode: false, hasHumming: false }, { signal, readWebPage, onRetry });
    if (recovered) await expect(result).resolves.toMatchObject({ kind: 'reply', text: '找到了' });
    else await expect(result).rejects.toThrow(/没能生成回复|couldn’t generate a reply/);
    expect(fetch).toHaveBeenCalledTimes(3);
    const duplicate = await fetch('', fetch.mock.calls[1][1]);
    expect(duplicate.ok).toBe(false);
    expect(onRetry).not.toHaveBeenCalled();
    expect(readWebPage).toHaveBeenCalledTimes(2);
    expect(calls.map(w => w.sequence)).toEqual([1, 1, 1, 1]);
    for (const call of calls.slice(2)) {
      expect(JSON.parse(call.input).messages).toEqual(JSON.parse(calls[1].input).messages);
    }
    const failures = trace.mock.calls.map(([event]) => event).filter(event => event.failed);
    expect(failures.map(event => event.data.raw)).toEqual(outputs.slice(0, recovered ? 3 : 4));
    expect(failures[1].data).toMatchObject({ retryCount: 1, durationMs: expect.any(Number), reason: expect.stringMatching(/16/) });
  } finally {
    vi.unstubAllGlobals();
    await api.close();
    await server.drain();
  }
});

it('stops before the next correction when the user cancels', async () => {
  const stop = new AbortController();
  const drive = vi.fn(async () => 'invalid');
  const server = new NativeRouter(async () => ({ engine: 'codex' }), drive);
  try {
    await expect(server.wake({ ...input, onDecisionFailure: () => stop.abort() }, stop.signal, vi.fn(), 'dummy'))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(drive).toHaveBeenCalledOnce();
  } finally { await server.drain(); }
});

it.each([35_000, 210_000])('bounds corrections by the %i ms deadline', async ms => {
  const timer = new AbortController();
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(delay =>
    delay === ms ? timer.signal : new AbortController().signal);
  const drive = vi.fn(async () => {
    if (drive.mock.calls.length === 2) timer.abort(new DOMException('expired', 'TimeoutError'));
    return 'invalid';
  });
  const server = new NativeRouter(async () => ({ engine: 'codex' }), drive);
  try {
    await expect(server.wake(input, new AbortController().signal, vi.fn(), 'dummy')).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(drive).toHaveBeenCalledTimes(2);
    expect(timeout.mock.calls.flat()).toEqual([210_000, 35_000, 35_000]);
  } finally {
    timeout.mockRestore();
    await server.drain();
  }
});

it('starts Codex Agent client timers only when the serialized phase is sent', async () => {
  const first = Promise.withResolvers<Response>();
  const response = (text: string) => new Response(JSON.stringify({ type: 'result', text }) + '\n',
    { headers: { 'Content-Type': 'application/x-ndjson' } });
  const fetch = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValueOnce(response('[]')).mockResolvedValueOnce(response('ok'));
  vi.stubGlobal('fetch', fetch);
  const timeout = vi.spyOn(AbortSignal, 'timeout');
  try {
    const signal = new AbortController().signal;
    const router = createCodexRouter({ ref: { sessionId: 's', messageId: 'm', turnId: 'w' }, text: 'hi', signal, current: { code: '' } });
    const decision = routeConversation(router('decision'), [], 'hi', { hasCode: false, hasHumming: false }, { signal });
    const progress = router('progress').chatWithTools([], []);
    const delivery = answerWithSessionResult(router('delivery'), [], 'hi', {}, signal);
    await Promise.resolve();
    expect(timeout.mock.calls.flat()).toEqual([225_000]);
    first.resolve(response('{"reply":"ok"}'));
    await Promise.all([decision, progress, delivery]);
    expect(timeout.mock.calls.flat()).toEqual([225_000, 20_000, 45_000]);
  } finally {
    timeout.mockRestore();
    vi.unstubAllGlobals();
  }
});

it.each([true, false])('requires a real image read only when a score is available (link %s)', async linked => {
  const drive = vi.fn(async (_thread: unknown, wake: Wake) => {
    if (drive.mock.calls.length === 1) {
      wake.onRead?.('readResearch', true);
      return JSON.stringify({ reply: '请提供图片' });
    }
    wake.onRead?.('readImage', false);
    return JSON.stringify({ reply: '识别超时' });
  });
  const server = new NativeRouter(async () => ({ engine: 'codex' }), drive);
  const messages = [
    ...(linked ? [{ role: 'assistant', content: '[谱图](https://example.org/score.png)' }] : []),
    { role: 'user', content: JSON.stringify({ message: '请识别右手音高和时值' }) },
  ];
  try {
    const result = await server.wake({ ...input, read: vi.fn(),
      input: JSON.stringify({ messages, functions: [{ name: 'readImage', parameters: {} }] }) },
    AbortSignal.timeout(5000), vi.fn(), 'dummy');
    expect(JSON.parse(result).reply).toBe(linked ? '识别超时' : '请提供图片');
    expect(drive).toHaveBeenCalledTimes(linked ? 2 : 1);
  } finally { await server.drain(); }
});

it('intercepts pseudo-tool JSON and header-only empty replies even when prefixed with legacy replyLanguage headers', async () => {
  const outputs = [
    JSON.stringify({ reply: 'replyLanguage: zh\n{"name":"executeSession","arguments":{}}' }),
    JSON.stringify({ reply: 'replyLanguage: zh' }),
    JSON.stringify({ reply: '好的，我先保持现有编曲。' }),
  ];
  const drive = vi.fn(async () => outputs.shift()!);
  const server = new NativeRouter(async () => ({ engine: 'codex' }), drive);
  try {
    const result = await server.wake(input, AbortSignal.timeout(5000), vi.fn(), 'dummy');
    expect(JSON.parse(result).reply).toBe('好的，我先保持现有编曲。');
    expect(drive).toHaveBeenCalledTimes(3);
  } finally { await server.drain(); }

  const rejectDrive = vi.fn(async () => JSON.stringify({ reply: 'replyLanguage: zh\n{"name":"executeSession","arguments":{}}' }));
  const rejectingServer = new NativeRouter(async () => ({ engine: 'codex' }), rejectDrive);
  try {
    await expect(rejectingServer.wake(input, AbortSignal.timeout(5000), vi.fn(), 'dummy')).rejects.toThrow('decision_invalid');
    expect(rejectDrive).toHaveBeenCalledTimes(4);
  } finally { await rejectingServer.drain(); }
});

it('keeps Codex same-thread decision -> delivery free of replyLanguage protocol, strips split headers, and passes normal first chunks through immediately', async () => {
  const service = new MusicService('unused');
  const wakes: Wake[] = [];
  let mode: 'dirty' | 'clean' = 'dirty';
  vi.spyOn(service, 'wakeRouter').mockImplementation(async (wake, _signal, delta) => {
    wakes.push(wake);
    const parsed = JSON.parse(wake.input);
    expect(parsed.instructions ?? '').not.toMatch(/\breplyLanguage\b/i);
    if (wake.phase === 'decision') {
      return JSON.stringify({ reply: 'replyLanguage: zh\n烟雨江南' });
    }
    if (mode === 'dirty') {
      delta('reply');
      delta('Language: zh\n');
      delta('烟雨');
      delta('江南');
      return 'replyLanguage: zh\n烟雨江南';
    }
    delta('烟雨');
    delta('江南');
    return '烟雨江南';
  });
  const api = await listen(service);
  const native = globalThis.fetch;
  vi.stubGlobal('fetch', (path: string, init: RequestInit) => {
    expect(path).toBe('/api/local/codex/router');
    return native(api.url + '/router', { ...init, headers: { ...init.headers, 'x-nova-admin': 'a', Authorization: 'Bearer ' + api.token } });
  });
  try {
    const signal = AbortSignal.timeout(5000);
    const router = createCodexRouter({ ref: { sessionId: 's', messageId: 'm', turnId: 'w1' }, text: '写一段烟雨江南', uiLanguage: 'zh', signal, current: { code: '' } });
    const decision = await routeConversation(router('decision'), [], '写一段烟雨江南', { hasCode: false, hasHumming: false, uiLanguage: 'zh' }, { signal, locale: 'zh' });
    expect(decision).toEqual({ kind: 'reply', text: '烟雨江南' });

    const dirtyDeltas: string[] = [];
    const dirtyReply = await answerWithSessionResult(router('delivery'), [], '写一段烟雨江南', { conversationDraft: '烟雨江南', scoreChanged: false }, signal, undefined, chunk => dirtyDeltas.push(chunk), 'zh', 'zh');
    expect(dirtyReply).toBe('烟雨江南');
    expect(dirtyDeltas.join('')).toBe('烟雨江南');
    expect(dirtyDeltas.join('')).not.toContain('replyLanguage');

    mode = 'clean';
    const router2 = createCodexRouter({ ref: { sessionId: 's', messageId: 'm2', turnId: 'w2' }, text: '写一段烟雨江南', uiLanguage: 'zh', signal, current: { code: '' } });
    await routeConversation(router2('decision'), [], '写一段烟雨江南', { hasCode: false, hasHumming: false, uiLanguage: 'zh' }, { signal, locale: 'zh' });
    const cleanDeltas: string[] = [];
    const cleanReply = await answerWithSessionResult(router2('delivery'), [], '写一段烟雨江南', { conversationDraft: '烟雨江南', scoreChanged: false }, signal, undefined, chunk => cleanDeltas.push(chunk), 'zh', 'zh');
    expect(cleanReply).toBe('烟雨江南');
    // Normal first chunk passes through immediately without waiting for subsequent chunks.
    expect(cleanDeltas[0]).toBe('烟雨');
    expect(cleanDeltas.join('')).toBe('烟雨江南');
    expect(wakes.map(w => w.phase)).toEqual(['decision', 'delivery', 'decision', 'delivery']);
  } finally { vi.unstubAllGlobals(); await api.close(); }
});
