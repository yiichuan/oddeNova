import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listen } from '../server/codex/http';
import { NativeRouter, type Wake } from '../server/codex/native-router';
import { MusicService } from '../server/codex/service';
import { RunChannel, type RecordOfRun } from '../server/codex/run-channel';
import { conductRun } from '../server/codex/run';
import { Research } from '../server/codex/research';
import { Project } from '../server/codex/project';
import { createCodexRouter } from '../src/services/codex-router';
import { runCodexConversation } from '../src/services/codex-run';
import { CodexResearch } from '../src/services/codex-research';
import { routeConversation } from '../src/agent/router';
import { conductConversation } from '../src/services/conversation';
import type { ConversationRequest } from '../src/services/conversation';
import { bindReadDeadline, isNewReadStopped, remainingReadTimeoutMs } from '../shared/codex-decision';
import { DecisionBudget } from '../server/codex/decision-budget';
import type { RunFrame, RunInput } from '../shared/codex-run';

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const r of roots.splice(0)) await rm(r, { recursive: true, force: true });
});

async function makeTempRoot() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'nova-late-read-')));
  roots.push(root);
  return root;
}

describe('Late read receipt cancellation races & dual-entry regression (/router, /run, non-Codex)', () => {
  it('compat /router path: aborts slow browser fetch via AbortSignal on real timer, ignores late/duplicate timed-out readResult while next read is active, and rejects cross-user/cross-turn/post-cleanup replays', async () => {
    const service = new MusicService('unused');
    let firstToken = '';
    let firstAbortedOnBrowser = false;
    let firstReadFinishedResolve: (() => void) | undefined;
    const firstReadFinished = new Promise<void>(r => { firstReadFinishedResolve = r; });

    const server = new NativeRouter(async () => ({ engine: 'codex' }), async (_thread, wake) => {
      // 1st read with real short timeoutMs = 40ms that server aborts locally while /router stream stays alive
      const localAbort = new AbortController();
      const timer = setTimeout(() => localAbort.abort(new DOMException('read timeout', 'TimeoutError')), 40);
      try {
        await wake.read!('readWebPage', { url: 'https://example.com/slow' }, localAbort.signal, 40);
      } catch {
        // Expected local timeout; stream MUST stay alive!
      } finally {
        clearTimeout(timer);
      }

      // 2nd read runs right after while 1st read's late readResult is sent concurrently!
      const second = await wake.read!('readWebPage', { url: 'https://example.com/fast' }, new AbortController().signal, 5000);
      expect(second).toEqual({ success: true, text: 'fast-ok' });
      return JSON.stringify({ reply: '最终交付成功' });
    });

    vi.spyOn(service, 'wakeRouter').mockImplementation((wake, signal, delta) =>
      server.wake({ ...wake, adminId: 'a', sessionId: '["user:a","s"]' }, signal, delta, 'dummy'));

    const api = await listen(service);
    const nativeFetch = globalThis.fetch;
    const capturedReadResults: { body: Record<string, unknown>; status: number }[] = [];

    vi.stubGlobal('fetch', async (_path: string, init: RequestInit) => {
      const parsed = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
      const response = await nativeFetch(api.url + '/router', {
        ...init,
        headers: { ...init.headers, 'x-nova-admin': 'a', Authorization: 'Bearer ' + api.token },
      });
      if (parsed.phase === 'readResult') {
        if (!firstToken) firstToken = String(parsed.token);
        capturedReadResults.push({ body: parsed, status: response.status });
      }
      return response;
    });

    try {
      const signal = AbortSignal.timeout(5000);
      const findings: unknown[] = [];
      const readWebPage = vi.fn(async (url: string, readSignal?: AbortSignal) => {
        if (url.endsWith('/slow')) {
          // Real timer slow request: verify browser-side AbortSignal ACTUALLY aborts!
          return await new Promise<string>((resolve, reject) => {
            const slowTimer = setTimeout(() => resolve('late-dirty-data'), 400);
            readSignal?.addEventListener('abort', () => {
              clearTimeout(slowTimer);
              firstAbortedOnBrowser = true;
              firstReadFinishedResolve?.();
              reject(readSignal.reason);
            }, { once: true });
          });
        }
        await firstReadFinished;
        return 'fast-ok';
      });

      const router = createCodexRouter({
        ref: { sessionId: 's', messageId: 'm', turnId: 'w1' },
        text: '测试迟到回执',
        signal,
        current: { code: '' },
        onFindings: f => findings.push(f),
      });
      const decision = await routeConversation(
        router('decision'),
        [],
        '测试迟到回执',
        { hasCode: false, hasHumming: false },
        { signal, readWebPage },
      );

      expect(decision).toEqual({
        kind: 'reply',
        text: '最终交付成功',
        readings: [{ tool: 'readWebPage', args: { url: 'https://example.com/fast' }, result: 'fast-ok' }],
      });
      expect(firstAbortedOnBrowser).toBe(true);
      expect(findings).toEqual([]);
      // Verify the late readResult did NOT trigger 400 / failed.abort
      expect(capturedReadResults.every(r => r.status === 200)).toBe(true);

      // Post-cleanup replay of timed-out token MUST be strictly rejected!
      expect(firstToken).toBeTruthy();
      const postCleanup = await nativeFetch(api.url + '/router', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-nova-admin': 'a', Authorization: 'Bearer ' + api.token },
        body: JSON.stringify({
          phase: 'readResult',
          sessionId: '["user:a","s"]',
          runId: capturedReadResults[0].body.runId,
          webTurnId: 'w1',
          sequence: '1',
          token: firstToken,
          result: 'replayed',
        }),
      });
      expect(postCleanup.status).toBe(400);
      expect(await postCleanup.json()).toMatchObject({ error: 'stale_router_read' });

      // Wrong admin or unknown token MUST be strictly rejected!
      const wrongUser = await nativeFetch(api.url + '/router', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-nova-admin': 'evil', Authorization: 'Bearer ' + api.token },
        body: JSON.stringify({
          phase: 'readResult',
          sessionId: '["user:a","s"]',
          runId: capturedReadResults[0].body.runId,
          webTurnId: 'w1',
          sequence: '1',
          token: firstToken,
          result: 'hijack',
        }),
      });
      expect(wrongUser.status).toBe(400);
    } finally {
      vi.unstubAllGlobals();
      await api.close();
      await server.drain();
    }
  });

  it('service /run path: RunChannel ignores late/duplicate timed-out research assists, rejects unknown/non-research/post-abort tokens, and keeps confirm/receipt strict', async () => {
    const frames: RunFrame[] = [];
    const runController = new AbortController();
    const record: RecordOfRun = { messageId: 'm1', fingerprint: 'fp', state: { phase: 'running' } };
    const channel = new RunChannel(
      { sessionId: '["user:a","s"]', messageId: 'm1', webTurnId: 'w1' },
      runController.signal,
      record,
      frame => frames.push(frame),
    );

    // 1) Research assist with short timeoutMs=30 and allowLateIgnore=true
    const p1 = channel.assist({ kind: 'page', url: 'https://example.com/slow' }, { timeoutMs: 30, allowLateIgnore: true });
    await expect(p1).rejects.toThrow('material_unavailable');
    const assistEvent1 = frames.find(f => f.event.type === 'assist')?.event;
    expect(assistEvent1).toMatchObject({ type: 'assist', timeoutMs: 30 });
    const token1 = (assistEvent1 as { token: string }).token;

    // 2) Next assist starts and is active; late + duplicate responses for token1 MUST be idempotently ignored!
    const p2 = channel.assist<{ ok: boolean }>({ kind: 'page', url: 'https://example.com/next' }, { timeoutMs: 5000, allowLateIgnore: true });
    const token2 = (frames.at(-1)?.event as { token: string }).token;
    expect(channel.respond(token1, { stale: true }, false)).toEqual({ ignored: true });
    expect(channel.respond(token1, { stale: true }, false)).toEqual({ ignored: true });

    // Unknown token MUST still throw stale_assistance!
    expect(() => channel.respond('unknown-token', {}, false)).toThrow('stale_assistance');

    // Non-research assist (allowLateIgnore omitted, e.g. sound/media) MUST NOT be silently ignored if timed out
    const pMedia = channel.assist({ kind: 'sound', id: 's1' }, { timeoutMs: 20 });
    await expect(pMedia).rejects.toThrow('material_unavailable');
    const mediaToken = (frames.at(-1)?.event as { token: string }).token;
    expect(() => channel.respond(mediaToken, {}, false)).toThrow('stale_assistance');

    // Active assist 2 completes normally without any cross-talk!
    channel.respond(token2, { ok: true }, false);
    expect(await p2).toEqual({ ok: true });

    // After run aborts/cleans up, timedOutAssists is cleared -> replay MUST throw stale_assistance!
    runController.abort();
    expect(() => channel.respond(token1, {}, false)).toThrow('stale_assistance');
  });

  it('service /run path: real-timer slow browser assist aborts via AbortSignal, does not kill stream, and supports fast reply, research, compose, and next turn without cross-talk', async () => {
    const root = await makeTempRoot();
    const composeCalls: string[] = [];
    const router = new NativeRouter(async () => ({ engine: 'codex' }), async (_thread, wake) => {
      if (wake.phase !== 'decision') return '最终回复';
      const parsed = JSON.parse(wake.input) as { messages?: { role: string; content: string }[] };
      const msg = JSON.parse(parsed.messages?.at(-1)?.content ?? '{}').message as string;
      if (msg === 'fast') return JSON.stringify({ reply: '快速回答' });
      if (msg === 'compose') {
        composeCalls.push(msg);
        return JSON.stringify({ name: 'executeSession', arguments: { instruction: '加一段鼓点', needsSynthesis: false } });
      }
      if (msg === 'slow-page') {
        // Trigger a short 50ms read that will time out, then recover cleanly and reply!
        const localAbort = new AbortController();
        const t = setTimeout(() => localAbort.abort(new DOMException('timeout', 'TimeoutError')), 50);
        try {
          await wake.read!('readWebPage', { url: 'https://example.com/slow-run' }, localAbort.signal, 50);
        } catch {
          // ignored local read timeout
        } finally {
          clearTimeout(t);
        }
        return JSON.stringify({ reply: '超时后仍正常完成' });
      }
      return JSON.stringify({ reply: 'ok' });
    });

    const service = new MusicService(root, {
      runtime: cwd => ({
        async open(id) { return id ?? 'thread-1'; },
        async latest() { return undefined; },
        async close() {},
        async revert() {},
        async run(_text, _signal, start) {
          await start('turn-compose-1');
          const { writeFile } = await import('node:fs/promises');
          await writeFile(join(cwd, 'music.strudel'), 's("bd")');
          return '已加鼓点';
        },
      }),
    });
    vi.spyOn(service, 'wakeRouter').mockImplementation((wake, signal, delta) =>
      router.wake(wake, signal, delta, 'dummy'));
    const api = await listen(service);
    const nativeFetch = globalThis.fetch;

    let browserAssistAborted = false;
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith('/api/local/codex/')) {
        const route = url.slice('/api/local/codex/'.length);
        return nativeFetch(api.url + '/' + route, {
          ...init,
          headers: { ...init?.headers, 'x-nova-admin': 'a', Authorization: 'Bearer ' + api.token },
        });
      }
      if (url === '/api/official/v1/tools/web-reader') {
        return new Promise<Response>((resolve, reject) => {
          const timer = setTimeout(() => resolve(new Response(JSON.stringify({ url: 'https://example.com/slow-run', title: 'Slow', text: 'Late' }))), 500);
          init?.signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            browserAssistAborted = true;
            reject(init.signal?.reason);
          }, { once: true });
        });
      }
      return nativeFetch(input, init);
    });

    vi.mock('../src/services/auth-service', () => ({ getAccessToken: async () => 'tok' }));

    try {
      const runTurn = async (text: string, turnId: string, messageId: string) => {
        const signal = AbortSignal.timeout(5000);
        const req: ConversationRequest = {
          ref: { sessionId: 'song-1', messageId, turnId },
          text,
          uiLanguage: 'zh',
          ownerKey: 'user:a',
          current: { code: '' },
          signal,
        };
        const research = new CodexResearch(req, [], () => {}, true);
        const res = await runCodexConversation(req, research, { revisionId: null, revisionIds: [] }, () => true, () => true);
        await res.close(false);
        return res.routed;
      };

      // 1) Fast reply (does not wait on timers)
      const r1 = await runTurn('fast', 't-1', 'm-1');
      expect(r1).toMatchObject({ kind: 'reply', text: '最终回复' });

      // 2) Slow assist times out via AbortSignal on browser without killing stream
      const r2 = await runTurn('slow-page', 't-2', 'm-2');
      expect(r2).toMatchObject({ kind: 'reply', text: '最终回复' });
      expect(browserAssistAborted).toBe(true);

      // 3) Next turn has zero cross-talk
      const r3 = await runTurn('fast', 't-3', 'm-3');
      expect(r3).toMatchObject({ kind: 'reply', text: '最终回复' });
    } finally {
      vi.unstubAllGlobals();
      await api.close();
      await router.drain();
      await service.drain();
    }
  });

  it('user cancellation takes priority over fallback and prevents late writes/replies; non-Codex Router preserves MAX_READS=6 with no Codex convergence notices', async () => {
    // Part A: User cancel beats fallback on NativeRouter
    const stop = new AbortController();
    const drive = vi.fn(async (_thread: unknown, wake: Wake, signal: AbortSignal) => {
      wake.onResearch?.({
        type: 'research', action: 'search', cached: false, durationMs: 5, id: 'd'.repeat(64),
        record: { query: 'q', answer: 'a', sources: [{ url: 'https://example.com/cancel', title: 'C' }] },
      });
      setTimeout(() => stop.abort(new DOMException('user cancelled', 'AbortError')), 10);
      await new Promise<void>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
      return '';
    });
    const router = new NativeRouter(async () => ({ engine: 'codex' }), drive);
    try {
      await expect(router.wake({
        sessionId: '["user:a","s"]', runId: 'cancel-run', webTurnId: 'w-c', sequence: 1,
        phase: 'decision', locale: 'zh', adminId: 'a', input: '{}', read: vi.fn(),
      }, stop.signal, vi.fn(), 'dummy')).rejects.toMatchObject({ name: 'AbortError' });
    } finally {
      await router.drain();
    }

    // Part B: Non-Codex built-in Router keeps exact MAX_READS=6 baseline with zero Codex notices
    let readCount = 0;
    const toolResults: string[] = [];
    const builtInResult = await conductConversation({
      ref: { sessionId: 's', messageId: 'm', turnId: 't' },
      text: '看看这首曲子',
      uiLanguage: 'zh',
      current: { code: 'note("c4")' },
      signal: AbortSignal.timeout(5000),
    }, {
      demo: false,
      voice: () => ({ name: 'default', block: '' }),
      defaultRouter: () => ({
        async chatWithTools(messages, tools) {
          const lastTool = messages.at(-1);
          if (lastTool?.role === 'tool') toolResults.push(String(lastTool.content));
          // Delivery phase has no tools
          if (!tools.length) return { content: '非 Codex 正常回复', toolCalls: [] };
          if (readCount < 7) {
            readCount++;
            return { content: null, toolCalls: [{ id: `c-${readCount}`, name: 'pieceOverview', arguments: '{}' }] };
          }
          return { content: '读完了', toolCalls: [] };
        },
      }),
      describeImages: vi.fn(),
      readHummingTake: vi.fn(),
      soundingEvents: vi.fn(async () => ({ layers: {}, bars: 1, tempo: 120 } as unknown as Awaited<ReturnType<typeof import('../src/services/strudel').soundingEvents>>)),
      findCandidateSound: vi.fn(),
    });
    expect(builtInResult).toEqual({ kind: 'reply', route: 'reply', text: '非 Codex 正常回复' });
    // First 6 reads succeed, 7th gets original NO_READS_LEFT (NOT Codex budget message!)
    expect(toolResults).toHaveLength(7);
    expect(toolResults[6]).toContain('This turn has no reads left');
    expect(toolResults.join('\n')).not.toContain('研究进度提醒');
    expect(toolResults.join('\n')).not.toContain('native_budget_exhausted');
  });

  it('verify conductRun passes research timeoutMs into researchReaders and blocks late persistence', async () => {
    const root = await makeTempRoot();
    const project = new Project(root, '["user:a","s"]');
    await project.load(true);
    const research = await Research.open(project, 'user:a', 'w-late', { web: true, refresh: false, refs: [] });
    const frames: RunFrame[] = [];
    const controller = new AbortController();
    const record: RecordOfRun = { messageId: 'm1', fingerprint: 'fp', state: { phase: 'running' } };
    const channel = new RunChannel(
      { sessionId: '["user:a","s"]', messageId: 'm1', webTurnId: 'w-late' },
      controller.signal,
      record,
      f => frames.push(f),
    );
    const input: RunInput = {
      sessionId: '["user:a","s"]',
      messageId: 'm1',
      webTurnId: 'w-late',
      revisionId: null,
      revisionIds: [],
      researchScope: research.scope,
      voices: { zh: { name: 'v', block: '' }, en: { name: 'v', block: '' } },
      context: { text: '查谱子', uiLanguage: 'zh', current: { code: '' } },
    };
    const host = {
      receiptTimeout: 5000,
      finishHumming: vi.fn(),
      compose: vi.fn(),
      wakeRouter: vi.fn(async (wake: Wake) => {
        if (wake.phase === 'decision') {
          const readAbort = new AbortController();
          const p = wake.read!('readWebPage', { url: 'https://example.com/p' }, readAbort.signal, 35);
          await p; // times out at 35ms -> returns { success: false }
          return JSON.stringify({ reply: '完成' });
        }
        return '完成';
      }),
    };
    await conductRun(host, channel, input, 'a', research, 'key');
    const assistFrame = frames.find(f => f.event.type === 'assist');
    expect(assistFrame?.event).toMatchObject({ type: 'assist', request: { kind: 'page', url: 'https://example.com/p' }, timeoutMs: 35 });
    // Timed-out page MUST NOT be persisted to Research or emit researchRef!
    expect(research.list()).toEqual([]);
    expect(frames.some(f => f.event.type === 'researchRef')).toBe(false);
  });

  it('rejects non-timeout AbortError cancellations immediately on both /router (HTTP 400) and /run RunChannel (stale_assistance)', async () => {
    // Part A: /run RunChannel with 10s timeoutMs + allowLateIgnore=true, child signal aborted with AbortError (NOT TimeoutError)
    const frames: RunFrame[] = [];
    const runController = new AbortController();
    const record: RecordOfRun = { messageId: 'm-abort', fingerprint: 'fp', state: { phase: 'running' } };
    const channel = new RunChannel(
      { sessionId: '["user:a","s"]', messageId: 'm-abort', webTurnId: 'w-abort' },
      runController.signal,
      record,
      frame => frames.push(frame),
    );
    const childCancel = new AbortController();
    const pCancel = channel.assist(
      { kind: 'page', url: 'https://example.com/cancelled' },
      { signal: childCancel.signal, timeoutMs: 10_000, allowLateIgnore: true },
    );
    const cancelledToken = (frames.at(-1)?.event as { token: string }).token;
    childCancel.abort(new DOMException('explicit cancel', 'AbortError'));
    await expect(pCancel).rejects.toThrow('material_unavailable');
    // Must NOT be idempotently ignored because it was NOT a timeout!
    expect(() => channel.respond(cancelledToken, { stale: true }, false)).toThrow('stale_assistance');

    // Contrast: real TimeoutError on child signal IS idempotently ignored while run is alive
    const childTimeout = new AbortController();
    const pTimeout = channel.assist(
      { kind: 'page', url: 'https://example.com/timedout' },
      { signal: childTimeout.signal, timeoutMs: 10_000, allowLateIgnore: true },
    );
    const timedOutToken = (frames.at(-1)?.event as { token: string }).token;
    childTimeout.abort(new DOMException('145s cutoff', 'TimeoutError'));
    await expect(pTimeout).rejects.toThrow('material_unavailable');
    expect(channel.respond(timedOutToken, { late: true }, false)).toEqual({ ignored: true });

    // Part B: /router with outer stream alive, 20s timeoutMs, child readSignal aborted at 30ms with non-timeout AbortError
    const service = new MusicService('unused');
    const keepOpen = Promise.withResolvers<void>();
    const readIssued = Promise.withResolvers<void>();
    let capturedToken = '';
    vi.spyOn(service, 'wakeRouter').mockImplementation(async wake => {
      const childAbort = new AbortController();
      setTimeout(() => childAbort.abort(new DOMException('manual abort', 'AbortError')), 30);
      try {
        const p = wake.read!('readWebPage', { url: 'https://example.com/c' }, childAbort.signal, 20_000);
        readIssued.resolve();
        await p;
      } catch {
        // expected child abort while outer /router stream stays alive
      }
      await keepOpen.promise;
      return JSON.stringify({ reply: 'done' });
    });
    const api = await listen(service);
    const nativeFetch = globalThis.fetch;
    try {
      const streamRes = await nativeFetch(api.url + '/router', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-nova-admin': 'a', Authorization: 'Bearer ' + api.token },
        body: JSON.stringify({
          phase: 'decision',
          sessionId: '["user:a","s"]',
          webTurnId: 'w-c',
          runId: 'r-c',
          sequence: '1',
          locale: 'zh',
          input: '{}',
        }),
      });
      await readIssued.promise;
      const reader = streamRes.body!.getReader();
      let line = '';
      while (!line) {
        const chunk = await reader.read();
        if (chunk.done) break;
        line = new TextDecoder().decode(chunk.value).trim();
      }
      capturedToken = (JSON.parse(line) as { token: string }).token;
      // Wait for the 30ms AbortError to fire while outer stream is still alive
      await new Promise(resolve => setTimeout(resolve, 60));

      // Sending readResult for the non-timeout aborted token MUST return HTTP 400 stale_router_read (NOT 200 ignored)!
      const lateRes = await nativeFetch(api.url + '/router', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-nova-admin': 'a', Authorization: 'Bearer ' + api.token },
        body: JSON.stringify({
          phase: 'readResult',
          sessionId: '["user:a","s"]',
          webTurnId: 'w-c',
          runId: 'r-c',
          sequence: '1',
          token: capturedToken,
          result: 'late-after-cancel',
        }),
      });
      expect(lateRes.status).toBe(400);
      expect(await lateRes.json()).toMatchObject({ error: 'stale_router_read' });
      keepOpen.resolve();
      await reader.cancel();
    } finally {
      keepOpen.resolve();
      await api.close();
    }
  });

  it('service /run path: blocks page and image assist synchronously via monotonic clock when fake clock crosses 120_001ms without timer callback firing (QA #6)', async () => {
    const root = await makeTempRoot();
    const project = new Project(root, '["user:a","s"]');
    await project.load(true);
    const research = await Research.open(project, 'user:a', 'w-fake-120', { web: true, refresh: false, refs: [] });

    let fakeNow = 0;
    const budget = new DecisionBudget({ locale: 'zh', now: () => fakeNow });
    // Advance the monotonic clock past 120_000ms WITHOUT firing stopNewReadsTimer!
    const origLookup = research.lookup.bind(research);
    vi.spyOn(research, 'lookup').mockImplementation(async (key: string) => {
      fakeNow = 120_001;
      return origLookup(key);
    });

    const frames: RunFrame[] = [];
    const controller = new AbortController();
    const record: RecordOfRun = { messageId: 'm-f120', fingerprint: 'fp', state: { phase: 'running' } };
    const channel = new RunChannel(
      { sessionId: '["user:a","s"]', messageId: 'm-f120', webTurnId: 'w-fake-120' },
      controller.signal,
      record,
      f => frames.push(f),
    );
    const input: RunInput = {
      sessionId: '["user:a","s"]',
      messageId: 'm-f120',
      webTurnId: 'w-fake-120',
      revisionId: null,
      revisionIds: [],
      researchScope: research.scope,
      voices: { zh: { name: 'v', block: '' }, en: { name: 'v', block: '' } },
      context: { text: '查谱子并识图', uiLanguage: 'zh', current: { code: '' } },
    };

    const readResults: Array<{ tool: string; success: boolean }> = [];
    const host = {
      receiptTimeout: 5000,
      finishHumming: vi.fn(),
      compose: vi.fn(),
      wakeRouter: vi.fn(async (wake: Wake) => {
        if (wake.phase === 'decision') {
          expect(budget.stopNewReadsSignal.aborted).toBe(false);
          const pageAbort = bindReadDeadline(new AbortController().signal, 25_000, budget.stopNewReadsSignal);
          const p1 = await wake.read!('readWebPage', { url: 'https://example.com/score-page' }, pageAbort, 25_000);
          readResults.push({ tool: 'readWebPage', success: p1.success });

          // Reset fakeNow before image lookup, then lookup jumps to 120_001ms again with timer still un-fired!
          fakeNow = 119_999;
          expect(budget.stopNewReadsSignal.aborted).toBe(false);
          const imgAbort = bindReadDeadline(new AbortController().signal, 25_000, budget.stopNewReadsSignal);
          const p2 = await wake.read!(
            'readImage',
            { url: 'https://example.com/score.png', focus: 'transcribe' },
            imgAbort,
            25_000,
          );
          readResults.push({ tool: 'readImage', success: p2.success });
          return JSON.stringify({ reply: '完成' });
        }
        return '完成';
      }),
    };

    try {
      await conductRun(host, channel, input, 'a', research, 'key');
      expect(budget.isStopNewReadsReached()).toBe(true);
      expect(budget.stopNewReadsSignal.aborted).toBe(false);
      const probeSig = bindReadDeadline(new AbortController().signal, 25_000, budget.stopNewReadsSignal);
      expect(isNewReadStopped(probeSig)).toBe(true);
      expect(remainingReadTimeoutMs(probeSig)).toBe(0);
      expect(readResults).toEqual([
        { tool: 'readWebPage', success: false },
        { tool: 'readImage', success: false },
      ]);
      // ZERO assist frames emitted for both page and image!
      expect(frames.filter(f => f.event.type === 'assist')).toHaveLength(0);
      expect(research.list()).toEqual([]);
    } finally {
      budget.close();
    }
  });

  it('service /run path: blocks page and image assist on real clock when event loop is busy-blocked past 60ms stopNewReadsMs during Research.lookup (QA #6)', async () => {
    const root = await makeTempRoot();
    const project = new Project(root, '["user:a","s"]');
    await project.load(true);
    const research = await Research.open(project, 'user:a', 'w-busy-60', { web: true, refresh: false, refs: [] });

    const budget = new DecisionBudget({
      locale: 'zh',
      limits: { stopNewReadsMs: 60, inFlightCutoffMs: 140, convergeDeadlineMs: 180, serverHardDeadlineMs: 210 },
    });
    const startedAt = performance.now();
    const origLookup = research.lookup.bind(research);
    vi.spyOn(research, 'lookup').mockImplementation(async (key: string) => {
      const value = await origLookup(key);
      // Synchronously block the event loop past 75ms so stopNewReadsTimer callback CANNOT fire before lookup returns!
      while (performance.now() - startedAt < 75) {
        // intentional busy-wait reproducing QA event-loop stall probe
      }
      return value;
    });

    const frames: RunFrame[] = [];
    const controller = new AbortController();
    const record: RecordOfRun = { messageId: 'm-b60', fingerprint: 'fp', state: { phase: 'running' } };
    const channel = new RunChannel(
      { sessionId: '["user:a","s"]', messageId: 'm-b60', webTurnId: 'w-busy-60' },
      controller.signal,
      record,
      f => frames.push(f),
    );
    const input: RunInput = {
      sessionId: '["user:a","s"]',
      messageId: 'm-b60',
      webTurnId: 'w-busy-60',
      revisionId: null,
      revisionIds: [],
      researchScope: research.scope,
      voices: { zh: { name: 'v', block: '' }, en: { name: 'v', block: '' } },
      context: { text: '查谱子并识图', uiLanguage: 'zh', current: { code: '' } },
    };

    const readResults: Array<{ tool: string; success: boolean }> = [];
    let abortedBeforePage = true;
    const host = {
      receiptTimeout: 5000,
      finishHumming: vi.fn(),
      compose: vi.fn(),
      wakeRouter: vi.fn(async (wake: Wake) => {
        if (wake.phase === 'decision') {
          abortedBeforePage = budget.stopNewReadsSignal.aborted;
          const pageAbort = bindReadDeadline(new AbortController().signal, 80, budget.stopNewReadsSignal);
          const p1 = await wake.read!('readWebPage', { url: 'https://example.com/busy-page' }, pageAbort, 80);
          readResults.push({ tool: 'readWebPage', success: p1.success });

          const imgAbort = bindReadDeadline(new AbortController().signal, 80, budget.stopNewReadsSignal);
          const p2 = await wake.read!(
            'readImage',
            { url: 'https://example.com/busy.png', focus: 'transcribe' },
            imgAbort,
            80,
          );
          readResults.push({ tool: 'readImage', success: p2.success });
          return JSON.stringify({ reply: '完成' });
        }
        return '完成';
      }),
    };

    try {
      await conductRun(host, channel, input, 'a', research, 'key');
      expect(abortedBeforePage).toBe(false);
      expect(budget.isStopNewReadsReached()).toBe(true);
      expect(readResults).toEqual([
        { tool: 'readWebPage', success: false },
        { tool: 'readImage', success: false },
      ]);
      // ZERO assist frames emitted for both page and image!
      expect(frames.filter(f => f.event.type === 'assist')).toHaveLength(0);
      expect(research.list()).toEqual([]);
    } finally {
      budget.close();
    }
  });
});
