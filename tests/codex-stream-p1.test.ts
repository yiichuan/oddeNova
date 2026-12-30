import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { Sandbox } from '@vercel/sandbox';
import {
  CODEX_KEEPALIVE_MS_HEADER,
  CODEX_RUN_TOTAL_BUDGET_MS,
  CODEX_SERVER_KEEPALIVE_MS,
  CODEX_TRACE_ID_HEADER,
  DETACHED_DRAIN_MAX_MS,
  HEADER_TIMEOUT_MS,
  READ_IDLE_TIMEOUT_MS,
  RUN_STATUS_PROBE_TIMEOUT_MS,
} from '../shared/codex-stream';
import {
  CodexStreamError,
  readEvents,
  runCodexTurn,
  subscribeCodexStreamTelemetry,
} from '../src/services/codex-client';
import { cloudPost } from '../src/services/cloud-codex';
import { createCodexRouter } from '../src/services/codex-router';
import { runCodexConversation } from '../src/services/codex-run';
import { routeConversation } from '../src/agent/router';
import { isAbortError } from '../src/lib/errors';
import { listen } from '../server/codex/http';
import type { MusicService } from '../server/codex/service';
import gateway from '../server/codex-gateway';
import { authenticateUser } from '../server/session-utils';
import type { RunControl, RunFrame, RunState } from '../shared/codex-run';
import type { ConversationRequest } from '../src/services/llm';
import { getAccessToken } from '../src/services/auth-service';

vi.mock('../server/session-utils', () => ({ authenticateUser: vi.fn() }));
vi.mock('../src/services/auth-service', () => ({ getAccessToken: vi.fn(async () => 'token-alice') }));

function createControlledStream(headers?: Record<string, string>) {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
    cancel() {
      cancelled = true;
    },
  });
  return {
    response: new Response(stream, {
      status: 200,
      headers: {
        'content-type': 'application/x-ndjson; charset=utf-8',
        ...headers,
      },
    }),
    push(text: string) {
      controller.enqueue(encoder.encode(text));
    },
    pushBytes(bytes: Uint8Array) {
      controller.enqueue(bytes);
    },
    close() {
      controller.close();
    },
    error(err: unknown) {
      controller.error(err);
    },
    get cancelled() {
      return cancelled;
    },
  };
}

function makeRunRequest(signal: AbortSignal, onProgress = vi.fn()): ConversationRequest {
  return {
    ref: { sessionId: 'song-1', messageId: 'msg-1', turnId: 'turn-1' },
    ownerKey: 'user:alice',
    text: '帮我听一下主旋律',
    uiLanguage: 'zh',
    current: { code: 'note("c4")', revisionId: 'rev-0' },
    signal,
    onProgress,
  };
}

function makeRunFrame(seq: number, event: RunFrame['event']): string {
  return JSON.stringify({
    sessionId: JSON.stringify(['user:alice', 'song-1']),
    messageId: 'msg-1',
    webTurnId: 'turn-1',
    seq,
    event,
  }) + '\n';
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('P1: Server keepalive, capability negotiation, 3-layer timeouts, and Service Run silent /run-status probe', () => {
  it('emits keepalive capability & anti-buffering headers, writes initial + periodic keepalive lines only at line boundaries, and never splits >64KiB JSON lines through relay+gateway', async () => {
    const home = await mkdtemp(join(tmpdir(), 'nova-p1-ka-'));
    const hugeText = '音'.repeat(28_000); // > 84 KiB UTF-8, spans > 5 x 16KiB relay chunks
    const fakeService = {
      wakeRouter: async (_wake: unknown, _signal: AbortSignal, delta: (t: string) => void) => {
        // Hold stream open across multiple keepalive ticks (test keepaliveMs = 40ms)
        await new Promise(resolve => setTimeout(resolve, 110));
        delta(hugeText);
        await new Promise(resolve => setTimeout(resolve, 60));
        return hugeText;
      },
    } as unknown as MusicService;

    // 1) Default keepaliveMs check on http.ts directly: must advertise X-Codex-Keepalive-Ms: 10000
    const defaultApi = await listen(fakeService, 0, undefined, async () => true);
    try {
      const quickRes = await fetch(defaultApi.url + '/router', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + defaultApi.token,
          'x-codex-trace-id': 'trace-default-check-1234',
        },
        body: JSON.stringify({
          phase: 'delivery',
          sessionId: '["user:alice","s"]',
          webTurnId: 'w1',
          runId: 'r1',
          sequence: '1',
          locale: 'zh',
          input: '{}',
        }),
      });
      expect(quickRes.headers.get(CODEX_KEEPALIVE_MS_HEADER)).toBe(String(CODEX_SERVER_KEEPALIVE_MS));
      expect(quickRes.headers.get('cache-control')).toBe('no-cache, no-transform');
      expect(quickRes.headers.get('x-accel-buffering')).toBe('no');
      expect(quickRes.headers.get(CODEX_TRACE_ID_HEADER)).toBe('trace-default-check-1234');
      await quickRes.body?.cancel();
    } finally {
      await defaultApi.close();
    }

    // 2) Full http.ts -> cloud-relay.mjs (16KiB chunks) -> codex-gateway.ts with fast 40ms keepalive & >84KiB JSON line
    const api = await listen(fakeService, 0, undefined, async () => true, undefined, 210_000, 40);
    try {
      await writeFile(join(home, '.nova-endpoint'), JSON.stringify(api));
      vi.stubEnv('CODEX_SANDBOX_SNAPSHOT', 'snap-p1');
      vi.stubEnv('CONSOLE_ADMIN_USER_IDS', 'alice');
      vi.mocked(authenticateUser).mockResolvedValue({ user: { id: 'alice' } } as Awaited<ReturnType<typeof authenticateUser>>);

      const vm = {
        runCommand({ cmd, args, stdin }: { cmd: string; args: string[]; stdin: NodeJS.ReadableStream }) {
          if (cmd === 'flock') return {};
          const child = spawn(process.execPath, args, { env: { HOME: home } });
          const exit = new Promise(resolve => child.once('exit', resolve));
          stdin.pipe(child.stdin);
          return {
            async *logs() {
              for await (const chunk of child.stdout) yield { stream: 'stdout', data: String(chunk) };
            },
            wait: async () => ({ exitCode: await exit }),
            kill: async () => { child.kill(); },
          };
        },
      } as unknown as Awaited<ReturnType<typeof Sandbox.get>>;
      vi.spyOn(Sandbox, 'get').mockResolvedValue(vm);

      const req = {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-codex-trace-id': 'trace-gw-keepalive-9999',
        },
        query: { codex: 'router' },
        body: {
          phase: 'delivery',
          sessionId: '["user:alice","s"]',
          webTurnId: 'w2',
          runId: 'r2',
          sequence: '1',
          locale: 'zh',
          input: '{}',
        },
      } as unknown as VercelRequest;

      const respHeaders = new Headers();
      const rawChunks: Buffer[] = [];
      let statusCode = 0;
      const res = Object.assign(new EventEmitter(), {
        writableEnded: false,
        headersSent: false,
        destroyed: false,
        setHeader(name: string, value: string) { respHeaders.set(name, value); },
        status(code: number) { statusCode = code; return this; },
        flushHeaders() { this.headersSent = true; },
        write(chunk: Buffer | string) {
          rawChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          return true;
        },
        end(chunk?: Buffer | string) {
          if (chunk) this.write(chunk);
          this.writableEnded = true;
          this.emit('close');
        },
        json(obj: unknown) { this.end(JSON.stringify(obj)); },
        destroy() { this.destroyed = true; },
      });

      await gateway(req, res as unknown as VercelResponse);

      expect(statusCode).toBe(200);
      expect(respHeaders.get(CODEX_KEEPALIVE_MS_HEADER)).toBe('40');
      expect(respHeaders.get('cache-control')).toBe('no-cache, no-transform');
      expect(respHeaders.get('x-accel-buffering')).toBe('no');
      expect(respHeaders.get(CODEX_TRACE_ID_HEADER)).toBe('trace-gw-keepalive-9999');

      // Initial keepalive blank line written before first JSON line, plus periodic blank lines
      const fullText = Buffer.concat(rawChunks).toString('utf8');
      expect(fullText.startsWith('\n')).toBe(true);
      const rawLines = fullText.split('\n');
      const blankLineCount = rawLines.filter(l => l === '').length;
      expect(blankLineCount).toBeGreaterThanOrEqual(3);

      // Every non-empty line must be 100% valid JSON (no '\n' injected mid-chunk on the >84KiB line!)
      const legacyParsed: Array<{ type: string; text?: string }> = [];
      for (const line of rawLines) {
        if (line.trim()) legacyParsed.push(JSON.parse(line));
      }
      expect(legacyParsed).toEqual([
        { type: 'delta', text: hugeText },
        { type: 'result', text: hugeText },
      ]);

      // Also verify current readEvents parses the exact same buffered stream cleanly
      const readParsed: Array<{ type: string; text?: string }> = [];
      for await (const ev of readEvents<{ type: string; text?: string }>(new Response(fullText, {
        status: 200,
        headers: respHeaders,
      }))) {
        readParsed.push(ev);
      }
      expect(readParsed).toEqual(legacyParsed);
    } finally {
      await api.close();
      await rm(home, { recursive: true, force: true });
    }
  }, 15_000);

  it('triggers header timeout at 35s (without deducting auth lookup time), triggers read-idle timeout at 35s after headers or after a frame, and blocks outer retry', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] });

    // A) Hung response headers -> auth lookup takes 5s, then fetch hangs -> header timeout fires at 5s + 35s = 40s!
    vi.mocked(getAccessToken).mockImplementationOnce(
      () => new Promise(resolve => setTimeout(() => resolve('delayed-token'), 5_000)),
    );
    const fetchMockA = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
    }));
    vi.stubGlobal('fetch', fetchMockA);
    const onRetry = vi.fn();

    const routerA = createCodexRouter({
      ref: { sessionId: 's', messageId: 'm', turnId: 't' },
      ownerKey: 'user:alice',
      text: 'hung headers',
      uiLanguage: 'zh',
      signal: new AbortController().signal,
      current: { code: '' },
    });
    let errA: unknown;
    const promiseA = routeConversation(
      routerA('decision'), [], 'test',
      { hasCode: false, hasHumming: false, uiLanguage: 'zh' },
      { onRetry, locale: 'zh' },
    ).catch(e => { errA = e; });

    // 5s auth + 34_999ms header wait -> NOT timed out yet!
    await vi.advanceTimersByTimeAsync(5_000 + HEADER_TIMEOUT_MS - 1);
    expect(errA).toBeUndefined();
    // +1ms -> header timeout triggers at exactly 35s after fetch started!
    await vi.advanceTimersByTimeAsync(1);
    await promiseA;
    expect(errA).toBeInstanceOf(CodexStreamError);
    expect(errA).toMatchObject({ streamKind: 'header_timeout', noRetry: true });
    expect(fetchMockA).toHaveBeenCalledTimes(1);
    expect(onRetry).not.toHaveBeenCalled();

    // B) Zero bytes after response headers (capability negotiated: X-Codex-Keepalive-Ms: 10000) -> 35s read-idle timeout!
    const zeroBytesStream = createControlledStream({ [CODEX_KEEPALIVE_MS_HEADER]: '10000' });
    const fetchMockB = vi.fn(async () => zeroBytesStream.response);
    vi.stubGlobal('fetch', fetchMockB);
    const routerB = createCodexRouter({
      ref: { sessionId: 's', messageId: 'm', turnId: 't' },
      text: 'zero bytes',
      uiLanguage: 'zh',
      signal: new AbortController().signal,
      current: { code: '' },
    });
    let errB: unknown;
    const promiseB = routeConversation(
      routerB('decision'), [], 'test',
      { hasCode: false, hasHumming: false, uiLanguage: 'zh' },
      { onRetry, locale: 'zh' },
    ).catch(e => { errB = e; });

    await vi.advanceTimersByTimeAsync(READ_IDLE_TIMEOUT_MS - 1);
    expect(errB).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    await promiseB;
    expect(errB).toBeInstanceOf(CodexStreamError);
    expect(errB).toMatchObject({
      streamKind: 'read_idle_timeout',
      noRetry: true,
      systemNotice: 'codexResultUnconfirmed',
      message: '暂时无法确认本轮结果，请先核对作品，勿重复发送。',
    });
    expect(fetchMockB).toHaveBeenCalledTimes(1);
    expect(onRetry).not.toHaveBeenCalled();

    // C) Silence after normal progress frame (with X-Codex-Keepalive-Ms: 10000) -> 35s read-idle timeout!
    const afterFrameStream = createControlledStream({ [CODEX_KEEPALIVE_MS_HEADER]: '10000' });
    vi.stubGlobal('fetch', vi.fn(async () => afterFrameStream.response));
    const routerC = createCodexRouter({
      ref: { sessionId: 's', messageId: 'm', turnId: 't' },
      text: 'mid silence',
      uiLanguage: 'zh',
      signal: new AbortController().signal,
      current: { code: '' },
    });
    let errC: unknown;
    const promiseC = routerC('decision').chatWithTools([{ role: 'system', content: 'sys' }], []).catch(e => { errC = e; });
    await vi.advanceTimersByTimeAsync(10_000);
    afterFrameStream.push(JSON.stringify({ type: 'researchStatus', action: 'search', phase: 'started' }) + '\n');
    await vi.advanceTimersByTimeAsync(READ_IDLE_TIMEOUT_MS - 1);
    expect(errC).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    await promiseC;
    expect(errC).toBeInstanceOf(CodexStreamError);
    expect(errC).toMatchObject({ streamKind: 'read_idle_timeout', noRetry: true });
  });

  it('keeps stream alive >90s with 10s keepalive blank lines without resetting total budget or emitting progress, pauses idle timer while suspended at yield, and degrades gracefully on old snapshots without capability header', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] });

    // A) Continuous 10s keepalive '\n' for 100s on decision (total budget 225s) -> zero false kills, zero progress events!
    const kaStream = createControlledStream({ [CODEX_KEEPALIVE_MS_HEADER]: '10000' });
    const onDelta = vi.fn();
    vi.stubGlobal('fetch', vi.fn(async () => kaStream.response));
    const routerA = createCodexRouter({
      ref: { sessionId: 's', messageId: 'm', turnId: 't' },
      text: 'long keepalive',
      uiLanguage: 'zh',
      signal: new AbortController().signal,
      current: { code: '' },
    });
    const promiseA = routerA('decision').chatWithTools([{ role: 'system', content: 'sys' }], [], onDelta);
    for (let i = 0; i < 10; i++) {
      await vi.advanceTimersByTimeAsync(10_000);
      kaStream.push('\n');
    }
    expect(onDelta).not.toHaveBeenCalled();
    kaStream.push(JSON.stringify({ type: 'result', text: JSON.stringify({ reply: '百秒保活成功' }) }) + '\n');
    expect(await promiseA).toEqual({ content: '百秒保活成功', toolCalls: [] });

    // B) Keepalives MUST NOT reset total budget! delivery total budget is 45s -> even with 10s keepalives, aborts at 45s!
    const budgetStream = createControlledStream({ [CODEX_KEEPALIVE_MS_HEADER]: '10000' });
    vi.stubGlobal('fetch', vi.fn(async () => budgetStream.response));
    const routerB = createCodexRouter({
      ref: { sessionId: 's', messageId: 'm', turnId: 't' },
      text: 'total budget',
      uiLanguage: 'zh',
      signal: new AbortController().signal,
      current: { code: '' },
    });
    let errB: unknown;
    const promiseB = routerB('delivery').chatWithTools([{ role: 'system', content: 'sys' }], []).catch(e => { errB = e; });
    for (let i = 0; i < 4; i++) {
      await vi.advanceTimersByTimeAsync(10_000);
      budgetStream.push('\n');
    }
    expect(errB).toBeUndefined();
    await vi.advanceTimersByTimeAsync(5_000);
    await promiseB;
    expect(errB).toBeInstanceOf(CodexStreamError);
    expect(errB).toMatchObject({ streamKind: 'total_timeout', noRetry: true });

    // C) Old snapshot without X-Codex-Keepalive-Ms (or invalid '0' / 'abc'): 50s silence -> ZERO false kills -> succeeds!
    for (const badHeader of [undefined, '0', '-100', 'invalid']) {
      const legacyStream = createControlledStream(badHeader !== undefined ? { [CODEX_KEEPALIVE_MS_HEADER]: badHeader } : {});
      vi.stubGlobal('fetch', vi.fn(async () => legacyStream.response));
      const routerLegacy = createCodexRouter({
        ref: { sessionId: 's', messageId: 'm', turnId: 't' },
        text: 'old snapshot',
        uiLanguage: 'zh',
        signal: new AbortController().signal,
        current: { code: '' },
      });
      const legacyPromise = routerLegacy('decision').chatWithTools([{ role: 'system', content: 'sys' }], []);
      await vi.advanceTimersByTimeAsync(50_000);
      legacyStream.push(JSON.stringify({ type: 'result', text: JSON.stringify({ reply: '旧快照兼容成功' }) }) + '\n');
      expect(await legacyPromise).toEqual({ content: '旧快照兼容成功', toolCalls: [] });
    }

    // D) Idle timer pauses while consumer is suspended at yield (e.g. 50s local save/playback) -> zero false kill!
    const pauseStream = createControlledStream({ [CODEX_KEEPALIVE_MS_HEADER]: '10000' });
    const gen = readEvents<{ type: string; n: number }>(pauseStream.response);
    pauseStream.push(JSON.stringify({ type: 'tick', n: 1 }) + '\n');
    expect((await gen.next()).value).toEqual({ type: 'tick', n: 1 });
    // Consumer spends 50s (>35s) doing local playback/IndexedDB work while generator is paused!
    await vi.advanceTimersByTimeAsync(50_000);
    // Resume consuming -> gets fresh 35s idle window
    const secondNext = gen.next();
    await vi.advanceTimersByTimeAsync(20_000);
    pauseStream.push(JSON.stringify({ type: 'tick', n: 2 }) + '\n');
    pauseStream.close();
    expect((await secondNext).value).toEqual({ type: 'tick', n: 2 });
    expect((await gen.next()).done).toBe(true);
  });

  it('preserves /turn candidate+nativeId recovery on read-idle timeout while reporting unconfirmed before candidate', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });

    // 1) Read-idle AFTER candidate + accept -> runs status + rewind recovery!
    const turnStream = createControlledStream({ [CODEX_KEEPALIVE_MS_HEADER]: '10000' });
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const route = url.split('/').pop()!;
      calls.push(route);
      if (route === 'turn') return turnStream.response;
      if (route === 'accept') return Response.json({ accepted: true });
      if (route === 'status') return Response.json({ latest: { messageId: 'm', turnId: 'native-1' } });
      if (route === 'rewind') return Response.json({ code: '' });
      return Response.json({});
    }));

    const turnPromise = runCodexTurn({
      ref: { sessionId: 's', messageId: 'm', turnId: 'w' },
      text: 'compose',
      uiLanguage: 'zh',
      signal: new AbortController().signal,
      current: { code: '' },
    }, { code: '', revisionId: null }, () => true).catch(e => e);

    turnStream.push(JSON.stringify({ type: 'started', threadId: 't', turnId: 'native-1' }) + '\n');
    turnStream.push(JSON.stringify({ type: 'candidate', code: 'note("c4")', answer: 'ok', changed: true, token: 'tok' }) + '\n');
    // Flush microtasks for accept, then go silent for 35s
    await vi.advanceTimersByTimeAsync(READ_IDLE_TIMEOUT_MS);
    const err = await turnPromise;
    expect(err).toBeInstanceOf(CodexStreamError);
    expect(calls).toContain('status');
    expect(calls).toContain('rewind');
  });

  describe('Service Run 35s read-idle silent /run-status probe — all 6 branches', () => {
    const fakeResearch = { scope: { web: false, refs: [], refresh: false }, remember: vi.fn() } as never;
    const base = { revisionId: 'rev-0', revisionIds: ['rev-0'] };

    it('Branch 1 (running): keeps original stream open, stays UI-silent, resets next probe to 35s with zero tight polling, and completes when stream resumes', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
      const runStream = createControlledStream({ [CODEX_KEEPALIVE_MS_HEADER]: '10000' });
      const onProgress = vi.fn();
      const statusTimes: number[] = [];
      const controls: RunControl[] = [];

      vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        const route = url.split('/').pop()!;
        if (route === 'run') return runStream.response;
        if (route === 'run-status') {
          statusTimes.push(Math.round(performance.now()));
          return Response.json({ state: { phase: 'running' } satisfies RunState });
        }
        if (route === 'run-control') {
          controls.push(JSON.parse(String(init?.body)).control);
          return Response.json({ ok: true });
        }
        return Response.json({});
      }));

      const stop = new AbortController();
      const runPromise = runCodexConversation(
        makeRunRequest(stop.signal, onProgress), fakeResearch, base, () => true, () => true,
      );

      // Deliver one real progress frame then go silent
      runStream.push(makeRunFrame(1, { type: 'aligned' }));
      runStream.push(makeRunFrame(2, { type: 'progress', event: { kind: 'router_stage', stage: 'routing' } }));
      await vi.advanceTimersByTimeAsync(0);
      expect(onProgress).toHaveBeenCalledTimes(1);

      // 35s silence -> 1st /run-status probe at 35_000ms (returns running), UI stays completely silent, NO cancel, stream stays open!
      await vi.advanceTimersByTimeAsync(READ_IDLE_TIMEOUT_MS);
      expect(statusTimes).toEqual([READ_IDLE_TIMEOUT_MS]);
      expect(runStream.cancelled).toBe(false);
      expect(controls).toEqual([]);
      expect(onProgress).toHaveBeenCalledTimes(1);

      // Next 34_999ms (t=69_999ms) -> NO second probe (proves zero tight polling!)
      await vi.advanceTimersByTimeAsync(READ_IDLE_TIMEOUT_MS - 1);
      expect(statusTimes).toEqual([READ_IDLE_TIMEOUT_MS]);

      // +1ms (t=70_000ms) -> 2nd /run-status probe at 70s
      await vi.advanceTimersByTimeAsync(1);
      expect(statusTimes).toEqual([READ_IDLE_TIMEOUT_MS, READ_IDLE_TIMEOUT_MS * 2]);
      expect(runStream.cancelled).toBe(false);
      expect(controls).toEqual([]);

      // 5s later, stream delivers finished frame -> completes cleanly!
      await vi.advanceTimersByTimeAsync(5_000);
      runStream.push(makeRunFrame(3, { type: 'finished', route: 'reply', text: '流恢复后正常完成' }));
      const serviceRun = await runPromise;
      expect(serviceRun.routed).toMatchObject({ kind: 'reply', text: '流恢复后正常完成' });
      expect(controls).toEqual([]);
      await serviceRun.close(true);
    });

    it('Branch 2 (completed): resolves via server finished state with zero duplicate writes/playback and zero cancel (both read-only reply and post-receipt synthesize)', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });

      // 2a) Read-only reply already finished on server
      const streamA = createControlledStream({ [CODEX_KEEPALIVE_MS_HEADER]: '10000' });
      const controlsA: RunControl[] = [];
      vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        const route = url.split('/').pop()!;
        if (route === 'run') return streamA.response;
        if (route === 'run-status') {
          return Response.json({
            state: { phase: 'finished', route: 'reply', final: '服务端已完成的回复' } satisfies RunState,
          });
        }
        if (route === 'run-control') {
          controlsA.push(JSON.parse(String(init?.body)).control);
          return Response.json({ ok: true });
        }
        return Response.json({});
      }));

      const stopA = new AbortController();
      const promiseA = runCodexConversation(makeRunRequest(stopA.signal), fakeResearch, base, () => true, () => true);
      await vi.advanceTimersByTimeAsync(READ_IDLE_TIMEOUT_MS);
      const resA = await promiseA;
      expect(resA.routed).toMatchObject({ kind: 'reply', text: '服务端已完成的回复' });
      await resA.close(true);
      expect(controlsA).toEqual([]);
      expect(streamA.cancelled).toBe(true);

      // 2b) Execute round: saved + played once, sent receipt, then stream stalls waiting for finished -> probe sees finished with matching finalReceipt!
      const streamB = createControlledStream({ [CODEX_KEEPALIVE_MS_HEADER]: '10000' });
      const controlsB: RunControl[] = [];
      let statusPhase: RunState = {
        phase: 'accepted',
        accepted: { nativeId: 'native-1', revisionId: 'rev-turn-1', changed: true },
      };
      vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        const route = url.split('/').pop()!;
        if (route === 'run') return streamB.response;
        if (route === 'run-control') {
          const ctrl = JSON.parse(String(init?.body)).control as RunControl;
          controlsB.push(ctrl);
          if (ctrl.action === 'claim') return Response.json({ remainingMs: 60_000 });
          if (ctrl.action === 'receipt') {
            statusPhase = {
              phase: 'finished',
              route: 'execute',
              accepted: { nativeId: 'native-1', revisionId: 'rev-turn-1', changed: true },
              receipt: ctrl.receipt,
              finalReceipt: ctrl.receipt,
              final: '已保存并完成润色',
            };
          }
          return Response.json({ ok: true });
        }
        if (route === 'run-status') return Response.json({ state: statusPhase });
        return Response.json({});
      }));

      const stopB = new AbortController();
      const promiseB = runCodexConversation(makeRunRequest(stopB.signal), fakeResearch, base, () => true, () => true);
      streamB.push(makeRunFrame(1, { type: 'aligned' }));
      streamB.push(makeRunFrame(2, { type: 'candidate', token: 'tok-1', code: 'note("e4")', changed: true }));
      streamB.push(makeRunFrame(3, {
        type: 'apply',
        token: 'tok-1',
        nativeId: 'native-1',
        revisionId: 'rev-turn-1',
        execution: {
          kind: 'execute',
          created: false,
          status: 'candidate',
          result: { code: 'note("e4")', iterations: 1, committed: true, terminationReason: 'committed' },
        },
      }));
      const resB = await promiseB;
      expect(resB.routed.kind).toBe('execute');
      if (resB.routed.kind !== 'execute') throw new Error('expected execute');
      resB.saved('rev-turn-1');
      // Now synthesize sends receipt, then stream goes silent for 35s -> probe recovers finished without re-claim/cancel!
      const synthPromise = resB.routed.synthesize!({
        ref: { sessionId: 'song-1', messageId: 'msg-1', turnId: 'turn-1' },
        status: 'saved',
        revisionId: 'rev-turn-1',
        playback: 'played',
      });
      await vi.advanceTimersByTimeAsync(READ_IDLE_TIMEOUT_MS);
      expect(await synthPromise).toBe('已保存并完成润色');
      await resB.close(true);
      expect(controlsB.filter(c => c.action === 'claim')).toHaveLength(1);
      expect(controlsB.filter(c => c.action === 'cancel')).toHaveLength(0);
    });

    it('Branch 3 (failed/interrupted): settles cleanly with zero duplicate cancel and zero retry', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
      const runStream = createControlledStream({ [CODEX_KEEPALIVE_MS_HEADER]: '10000' });
      const controls: RunControl[] = [];
      let runCalls = 0;

      vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        const route = url.split('/').pop()!;
        if (route === 'run') {
          runCalls++;
          return runStream.response;
        }
        if (route === 'run-status') {
          return Response.json({ state: { phase: 'interrupted' } satisfies RunState });
        }
        if (route === 'run-control') {
          controls.push(JSON.parse(String(init?.body)).control);
          return Response.json({ ok: true });
        }
        return Response.json({});
      }));

      const stop = new AbortController();
      const promise = runCodexConversation(makeRunRequest(stop.signal), fakeResearch, base, () => true, () => true).catch(e => e);
      await vi.advanceTimersByTimeAsync(READ_IDLE_TIMEOUT_MS);
      const err = await promise;
      expect(err).toMatchObject({ systemNotice: 'codexTurnUnconfirmed' });
      expect(runCalls).toBe(1);
      expect(controls).toEqual([]);
    });

    it('Branch 4 (probe timeout at 8s / network error): aborts only the probe, never sends cancel, never retries, and surfaces PM-confirmed unconfirmed copy', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
      const runStream = createControlledStream({ [CODEX_KEEPALIVE_MS_HEADER]: '10000' });
      const controls: RunControl[] = [];
      let probeAborted = false;
      let statusCalls = 0;

      vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        const route = url.split('/').pop()!;
        if (route === 'run') return runStream.response;
        if (route === 'run-status') {
          statusCalls++;
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              probeAborted = true;
              reject(init.signal!.reason);
            }, { once: true });
          });
        }
        if (route === 'run-control') {
          controls.push(JSON.parse(String(init?.body)).control);
          return Response.json({ ok: true });
        }
        return Response.json({});
      }));

      const stop = new AbortController();
      let settledErr: unknown;
      const promise = runCodexConversation(makeRunRequest(stop.signal), fakeResearch, base, () => true, () => true)
        .catch(e => { settledErr = e; });

      // 35s read-idle fires -> probe starts (original stream NOT aborted yet)
      await vi.advanceTimersByTimeAsync(READ_IDLE_TIMEOUT_MS);
      expect(statusCalls).toBe(1);
      expect(runStream.cancelled).toBe(false);
      expect(settledErr).toBeUndefined();

      // 7_999ms into probe -> still waiting
      await vi.advanceTimersByTimeAsync(RUN_STATUS_PROBE_TIMEOUT_MS - 1);
      expect(probeAborted).toBe(false);
      expect(settledErr).toBeUndefined();

      // 8_000ms -> probe times out, original stream stays open (not cancelled!) WITHOUT /run-control cancel!
      await vi.advanceTimersByTimeAsync(1);
      await promise;
      expect(probeAborted).toBe(true);
      expect(runStream.cancelled).toBe(false);
      expect(statusCalls).toBe(1);
      expect(controls).toEqual([]);
      expect(settledErr).toMatchObject({
        systemNotice: 'codexResultUnconfirmed',
        message: '暂时无法确认本轮结果，请先核对作品，勿重复发送。',
      });
    });

    it('Branch 5 (stream receives bytes during in-flight probe): aborts and discards stale probe result, continues reading original stream seamlessly', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
      const runStream = createControlledStream({ [CODEX_KEEPALIVE_MS_HEADER]: '10000' });
      const controls: RunControl[] = [];
      let probeAborted = false;
      const resolveStaleProbe = Promise.withResolvers<Response>();

      vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        const route = url.split('/').pop()!;
        if (route === 'run') return runStream.response;
        if (route === 'run-status') {
          init?.signal?.addEventListener('abort', () => { probeAborted = true; }, { once: true });
          // Deliberately returns a stale 'interrupted' response if not ignored!
          return resolveStaleProbe.promise;
        }
        if (route === 'run-control') {
          controls.push(JSON.parse(String(init?.body)).control);
          return Response.json({ ok: true });
        }
        return Response.json({});
      }));

      const stop = new AbortController();
      const promise = runCodexConversation(makeRunRequest(stop.signal), fakeResearch, base, () => true, () => true);

      // 35s read-idle -> probe is in flight
      await vi.advanceTimersByTimeAsync(READ_IDLE_TIMEOUT_MS);
      expect(probeAborted).toBe(false);

      // 2s into probe, original stream receives a keepalive byte!
      await vi.advanceTimersByTimeAsync(2_000);
      runStream.push('\n');
      await Promise.resolve();
      await Promise.resolve();
      expect(probeAborted).toBe(true);

      // Even if the stale probe resolves with 'interrupted', it MUST be discarded!
      resolveStaleProbe.resolve(Response.json({ state: { phase: 'interrupted' } satisfies RunState }));
      await Promise.resolve();

      // Original stream continues and completes normally!
      runStream.push(makeRunFrame(1, { type: 'finished', route: 'reply', text: '原流恢复胜出' }));
      const res = await promise;
      expect(res.routed).toMatchObject({ kind: 'reply', text: '原流恢复胜出' });
      expect(controls).toEqual([]);
      await res.close(true);
    });

    it('Branch 6 (user clicks Stop during in-flight probe): aborts probe + original stream immediately and sends /run-control cancel without waiting for probe timeout', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
      const runStream = createControlledStream({ [CODEX_KEEPALIVE_MS_HEADER]: '10000' });
      const controls: RunControl[] = [];
      let probeAborted = false;

      vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        const route = url.split('/').pop()!;
        if (route === 'run') return runStream.response;
        if (route === 'run-status') {
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              probeAborted = true;
              reject(init.signal!.reason);
            }, { once: true });
          });
        }
        if (route === 'run-control') {
          controls.push(JSON.parse(String(init?.body)).control);
          return Response.json({ ok: true });
        }
        return Response.json({});
      }));

      const stop = new AbortController();
      const promise = runCodexConversation(makeRunRequest(stop.signal), fakeResearch, base, () => true, () => true)
        .catch(e => e);

      // 35s read-idle -> probe is in flight
      await vi.advanceTimersByTimeAsync(READ_IDLE_TIMEOUT_MS);
      expect(probeAborted).toBe(false);

      // 1s into probe -> user clicks Stop! Must settle immediately without waiting remaining 7s!
      await vi.advanceTimersByTimeAsync(1_000);
      stop.abort(new DOMException('User stopped', 'AbortError'));
      const err = await promise;
      expect(isAbortError(err, stop.signal)).toBe(true);
      expect(probeAborted).toBe(true);
      expect(runStream.cancelled).toBe(true);
      expect(controls).toEqual([{ action: 'cancel' }]);
    });

    it('F1 (real local HTTP /run): probe 8s timeout settles with codexResultUnconfirmed while server business AbortSignal.aborted remains false and explicit control count is 0', async () => {
      const gate = Promise.withResolvers<void>();
      let serverSignal: AbortSignal | undefined;
      let disconnectAborted = false;
      let statusQueries = 0;
      let controlCalls = 0;

      const api = await listen(
        {
          run: async (_input: unknown, _admin: unknown, _send: unknown, disconnect: AbortSignal) => {
            serverSignal = disconnect;
            disconnect.addEventListener('abort', () => {
              disconnectAborted = true;
              gate.resolve();
            }, { once: true });
            await gate.promise;
          },
          runStatus: async () => {
            statusQueries++;
            await gate.promise;
            return { phase: 'running' } satisfies RunState;
          },
          control: () => {
            controlCalls++;
          },
        } as unknown as MusicService,
        0,
        undefined,
        async () => true,
        undefined,
        210_000,
        60_000, // Keepalive set to 60s so 35s read-idle fires naturally over real HTTP
      );

      const nativeFetch = globalThis.fetch;
      vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
        const path = url.split('/').pop()!;
        return nativeFetch(api.url + '/' + path, {
          ...init,
          headers: {
            ...(init?.headers as Record<string, string>),
            Authorization: 'Bearer ' + api.token,
            'x-nova-admin': 'alice',
          },
        });
      });

      try {
        const stop = new AbortController();
        const err = await runCodexConversation(
          makeRunRequest(stop.signal),
          fakeResearch,
          base,
          () => true,
          () => true,
        ).catch(e => e);

        // Wait 300ms after client settles to ensure no delayed TCP FIN/RST arrives at http.ts
        await new Promise(resolve => setTimeout(resolve, 300));

        expect(err).toMatchObject({
          systemNotice: 'codexResultUnconfirmed',
          message: '暂时无法确认本轮结果，请先核对作品，勿重复发送。',
        });
        expect(statusQueries).toBe(1);
        expect(controlCalls).toBe(0);
        expect(serverSignal).toBeDefined();
        expect(serverSignal!.aborted).toBe(false);
        expect(disconnectAborted).toBe(false);
      } finally {
        gate.resolve();
        await api.close();
      }
    }, 55_000);

    it('F2 (980s -> 1015s -> 1020s total budget vs probe race and 1020s pure-keepalive total budget): strictly 1 /run-status on race, 0 cancel, stream stays uncancelled, exact codexResultUnconfirmed copy', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });

      // A) Heartbeat every 10s until 980s -> 35s idle at 1015s starts probe (5s left) -> 1020s budget hits!
      const streamA = createControlledStream({ [CODEX_KEEPALIVE_MS_HEADER]: '10000' });
      const statusTimesA: number[] = [];
      const controlsA: RunControl[] = [];
      let probeAbortedAt: number | undefined;

      vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        const route = url.split('/').pop()!;
        if (route === 'run') return streamA.response;
        if (route === 'run-status') {
          statusTimesA.push(Math.round(performance.now()));
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              probeAbortedAt = Math.round(performance.now());
              reject(init.signal!.reason);
            }, { once: true });
          });
        }
        if (route === 'run-control') {
          controlsA.push(JSON.parse(String(init?.body)).control);
          return Response.json({ ok: true });
        }
        return Response.json({});
      }));

      const stopA = new AbortController();
      let errA: unknown;
      const promiseA = runCodexConversation(makeRunRequest(stopA.signal), fakeResearch, base, () => true, () => true)
        .catch(e => { errA = e; });

      await vi.advanceTimersByTimeAsync(0);
      for (let i = 0; i < 98; i++) {
        await vi.advanceTimersByTimeAsync(10_000);
        streamA.push('\n');
      }
      await vi.advanceTimersByTimeAsync(0);
      // 980s + 35s = 1015s -> triggers 1st and only /run-status with 5s remaining budget
      await vi.advanceTimersByTimeAsync(READ_IDLE_TIMEOUT_MS);
      expect(statusTimesA).toEqual([1_015_000]);
      expect(errA).toBeUndefined();

      // +5s = 1020s (total budget) -> probe aborts, NO 2nd /run-status, NO cancel, stream stays open!
      await vi.advanceTimersByTimeAsync(5_002);
      await promiseA;
      expect(probeAbortedAt).toBe(CODEX_RUN_TOTAL_BUDGET_MS);
      expect(statusTimesA).toEqual([1_015_000]);
      expect(controlsA).toEqual([]);
      expect(streamA.cancelled).toBe(false);
      expect(errA).toMatchObject({
        systemNotice: 'codexResultUnconfirmed',
        message: '暂时无法确认本轮结果，请先核对作品，勿重复发送。',
      });

      // B) Pure 10s keepalive all the way to 17m (1_020_000ms) -> 0 /run-status, 0 cancel, exact codexResultUnconfirmed!
      const streamB = createControlledStream({ [CODEX_KEEPALIVE_MS_HEADER]: '10000' });
      const statusCallsB: number[] = [];
      const controlsB: RunControl[] = [];
      vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        const route = url.split('/').pop()!;
        if (route === 'run') return streamB.response;
        if (route === 'run-status') {
          statusCallsB.push(Math.round(performance.now()));
          return Response.json({ state: { phase: 'running' } satisfies RunState });
        }
        if (route === 'run-control') {
          controlsB.push(JSON.parse(String(init?.body)).control);
          return Response.json({ ok: true });
        }
        return Response.json({});
      }));

      const stopB = new AbortController();
      let errB: unknown;
      const promiseB = runCodexConversation(makeRunRequest(stopB.signal), fakeResearch, base, () => true, () => true)
        .catch(e => { errB = e; });
      for (let i = 0; i < CODEX_RUN_TOTAL_BUDGET_MS; i += 10_000) {
        streamB.push('\n');
        await vi.advanceTimersByTimeAsync(Math.min(10_000, CODEX_RUN_TOTAL_BUDGET_MS - i - 1));
      }
      expect(errB).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      await promiseB;
      expect(statusCallsB).toEqual([]);
      expect(controlsB).toEqual([]);
      expect(streamB.cancelled).toBe(false);
      expect(errB).toMatchObject({
        systemNotice: 'codexResultUnconfirmed',
        message: '暂时无法确认本轮结果，请先核对作品，勿重复发送。',
      });
    });

    it('F3 (pending auth bounded by probe 8s, progress 20s, and cloudPost header timeout)', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });

      // 1) /run-status probe getAccessToken hangs forever -> settles at 35s + 8s = 43s with codexResultUnconfirmed, 0 cancel!
      const streamAuth = createControlledStream({ [CODEX_KEEPALIVE_MS_HEADER]: '10000' });
      const controls: RunControl[] = [];
      let statusFetchCalls = 0;
      vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        const route = url.split('/').pop()!;
        if (route === 'run') return streamAuth.response;
        if (route === 'run-status') {
          statusFetchCalls++;
          return Response.json({ state: { phase: 'running' } satisfies RunState });
        }
        if (route === 'run-control') {
          controls.push(JSON.parse(String(init?.body)).control);
          return Response.json({ ok: true });
        }
        return Response.json({});
      }));

      const stop = new AbortController();
      let probeAuthErr: unknown;
      const runPromise = runCodexConversation(makeRunRequest(stop.signal), fakeResearch, base, () => true, () => true)
        .catch(e => { probeAuthErr = e; });
      await vi.advanceTimersByTimeAsync(0);
      // Next getAccessToken (for /run-status probe) hangs forever!
      vi.mocked(getAccessToken).mockImplementationOnce(() => new Promise(() => {}));
      await vi.advanceTimersByTimeAsync(READ_IDLE_TIMEOUT_MS + RUN_STATUS_PROBE_TIMEOUT_MS - 1);
      expect(probeAuthErr).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      await runPromise;
      expect(statusFetchCalls).toBe(0);
      expect(controls).toEqual([]);
      expect(streamAuth.cancelled).toBe(false);
      expect(probeAuthErr).toMatchObject({
        systemNotice: 'codexResultUnconfirmed',
        message: '暂时无法确认本轮结果，请先核对作品，勿重复发送。',
      });

      // 2) progress initial getAccessToken hangs forever -> settles at 20s total budget!
      vi.mocked(getAccessToken).mockImplementationOnce(() => new Promise(() => {}));
      const router = createCodexRouter({
        ref: { sessionId: 's', messageId: 'm', turnId: 't' },
        ownerKey: 'user:alice',
        text: 'pending auth progress',
        uiLanguage: 'zh',
        signal: new AbortController().signal,
        current: { code: '' },
      });
      let progressErr: unknown;
      const progressPromise = router('progress').chatWithTools([], []).catch(e => { progressErr = e; });
      await vi.advanceTimersByTimeAsync(19_999);
      expect(progressErr).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      await progressPromise;
      expect(progressErr).toBeInstanceOf(CodexStreamError);
      expect(progressErr).toMatchObject({ streamKind: 'total_timeout', noRetry: true });

      // 3) cloudPost getAccessToken hangs forever -> bounded by HEADER_TIMEOUT_MS (35s)!
      vi.mocked(getAccessToken).mockImplementationOnce(() => new Promise(() => {}));
      let cloudErr: unknown;
      const cloudPromise = cloudPost(
        'router',
        { sessionId: JSON.stringify(['user:alice', 'song']) },
        new AbortController().signal,
        { uiLanguage: 'zh' },
      ).catch(e => { cloudErr = e; });
      await vi.advanceTimersByTimeAsync(HEADER_TIMEOUT_MS - 1);
      expect(cloudErr).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      await cloudPromise;
      expect(cloudErr).toBeInstanceOf(CodexStreamError);
      expect(cloudErr).toMatchObject({ streamKind: 'header_timeout', noRetry: true });
    });

    it('F4 (terminal business error at 19_999ms with hanging reader.cancel colliding with 20_000ms progress budget): preserves exact business error instead of timeout', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });

      for (const kind of ['error', 'result'] as const) {
        let ctrl!: ReadableStreamDefaultController<Uint8Array>;
        const stream = new ReadableStream<Uint8Array>({
          start(c) { ctrl = c; },
          cancel() { return new Promise(() => {}); }, // Permanently hangs for 1s cleanup
        });
        vi.stubGlobal('fetch', vi.fn(async () => new Response(stream, {
          status: 200,
          headers: { 'content-type': 'application/x-ndjson; charset=utf-8' },
        })));

        const router = createCodexRouter({
          ref: { sessionId: 's', messageId: 'm', turnId: 't' },
          text: 'near deadline ' + kind,
          uiLanguage: 'zh',
          signal: new AbortController().signal,
          current: { code: '' },
        });

        let settled: string | undefined;
        const promise = router('progress').chatWithTools([], []).then(
          res => { settled = res.content ?? ''; },
          err => { settled = (err as Error).message; },
        );

        await vi.advanceTimersByTimeAsync(19_999);
        ctrl.enqueue(new TextEncoder().encode(JSON.stringify({ type: kind, text: 'ok', error: 'busy' }) + '\n'));
        // 1_000ms bounded cancel crosses the 20_000ms progress deadline!
        await vi.advanceTimersByTimeAsync(1_000);
        await promise;
        expect(settled).toBe(kind === 'error' ? '上一项操作尚未结束，请稍候。' : 'ok');
      }
    });

    it('F5 (synthetic 0-byte chunk during in-flight /run-status probe): strictly ignores empty Uint8Array(0) and does not cancel probe', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
      const runStream = createControlledStream({ [CODEX_KEEPALIVE_MS_HEADER]: '10000' });
      const controls: RunControl[] = [];
      let probeAbortedAt: number | undefined;

      vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        const route = url.split('/').pop()!;
        if (route === 'run') return runStream.response;
        if (route === 'run-status') {
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              probeAbortedAt = Math.round(performance.now());
              reject(init.signal!.reason);
            }, { once: true });
          });
        }
        if (route === 'run-control') {
          controls.push(JSON.parse(String(init?.body)).control);
          return Response.json({ ok: true });
        }
        return Response.json({});
      }));

      const stop = new AbortController();
      let err: unknown;
      const promise = runCodexConversation(makeRunRequest(stop.signal), fakeResearch, base, () => true, () => true)
        .catch(e => { err = e; });

      // 35s read-idle fires -> probe starts
      await vi.advanceTimersByTimeAsync(READ_IDLE_TIMEOUT_MS);
      // Inject synthetic 0-byte non-EOF chunk while probe is in flight!
      runStream.pushBytes(new Uint8Array(0));
      await vi.advanceTimersByTimeAsync(0);
      expect(probeAbortedAt).toBeUndefined();
      expect(err).toBeUndefined();

      // Probe MUST still time out at 35s + 8s = 43s!
      await vi.advanceTimersByTimeAsync(RUN_STATUS_PROBE_TIMEOUT_MS);
      await promise;
      expect(probeAbortedAt).toBe(READ_IDLE_TIMEOUT_MS + RUN_STATUS_PROBE_TIMEOUT_MS);
      expect(controls).toEqual([]);
      expect(runStream.cancelled).toBe(false);
      expect(err).toMatchObject({
        systemNotice: 'codexResultUnconfirmed',
        message: '暂时无法确认本轮结果，请先核对作品，勿重复发送。',
      });
    });

    it.each(['pure', 'remaining', 'timeout'] as const)(
      'F2-ext (post-receipt synthesize %s): never issues extra /run-status at 1020s, never aborts live HTTP /run signal, never sends cancel, and returns codexResultUnconfirmed',
      async mode => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
        const stream = createControlledStream({ [CODEX_KEEPALIVE_MS_HEADER]: '10000' });
        const queries: number[] = [];
        const runSignals: AbortSignal[] = [];
        const controls: RunControl[] = [];
        let statusPhase: RunState = {
          phase: 'accepted',
          accepted: { nativeId: 'native-1', revisionId: 'rev-turn-1', changed: true },
        };

        vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
          const route = url.split('/').pop()!;
          if (route === 'run') {
            if (init?.signal) runSignals.push(init.signal);
            return stream.response;
          }
          if (route === 'run-control') {
            const ctrl = JSON.parse(String(init?.body)).control as RunControl;
            controls.push(ctrl);
            if (ctrl.action === 'claim') return Response.json({ remainingMs: 60_000 });
            if (ctrl.action === 'receipt') {
              statusPhase = {
                phase: 'finished',
                route: 'execute',
                accepted: { nativeId: 'native-1', revisionId: 'rev-turn-1', changed: true },
                receipt: ctrl.receipt,
                finalReceipt: ctrl.receipt,
                final: '已保存并完成润色',
              };
            }
            return Response.json({ ok: true });
          }
          if (route === 'run-status') {
            const now = Math.round(performance.now());
            queries.push(now);
            if (now === 0) return Response.json({ state: statusPhase });
            return new Promise<Response>((_resolve, reject) => {
              init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
            });
          }
          return Response.json({});
        }));

        const stop = new AbortController();
        const runPromise = runCodexConversation(makeRunRequest(stop.signal), fakeResearch, base, () => true, () => true);
        stream.push(makeRunFrame(1, { type: 'aligned' }));
        stream.push(makeRunFrame(2, { type: 'candidate', token: 'tok-1', code: 'note("e4")', changed: true }));
        stream.push(makeRunFrame(3, {
          type: 'apply',
          token: 'tok-1',
          nativeId: 'native-1',
          revisionId: 'rev-turn-1',
          execution: {
            kind: 'execute',
            created: false,
            status: 'candidate',
            result: { code: 'note("e4")', iterations: 1, committed: true, terminationReason: 'committed' },
          },
        }));
        const serviceRun = await runPromise;
        expect(serviceRun.routed.kind).toBe('execute');
        if (serviceRun.routed.kind !== 'execute') throw new Error('expected execute');
        serviceRun.saved('rev-turn-1');

        let synthErr: unknown;
        const synthPromise = serviceRun.routed.synthesize!({
          ref: { sessionId: 'song-1', messageId: 'msg-1', turnId: 'turn-1' },
          status: 'saved',
          revisionId: 'rev-turn-1',
          playback: 'played',
        }).catch(e => { synthErr = e; });
        await vi.advanceTimersByTimeAsync(0);

        if (mode !== 'timeout') {
          const keepalives = mode === 'pure' ? 101 : 98;
          for (let i = 0; i < keepalives; i++) {
            await vi.advanceTimersByTimeAsync(10_000);
            stream.push('\n');
            await vi.advanceTimersByTimeAsync(0);
          }
        }
        await vi.advanceTimersByTimeAsync(mode === 'pure' ? 10_002 : mode === 'remaining' ? 40_002 : 43_002);
        await synthPromise;
        await serviceRun.close(true);

        expect(synthErr).toMatchObject({
          systemNotice: 'codexResultUnconfirmed',
          message: '暂时无法确认本轮结果，请先核对作品，勿重复发送。',
        });
        // queries[0] is the initial claim verification at t=0.
        // pure: no extra probe at 1020s (len=1); remaining: only 1015s probe (len=2); timeout: only 35s probe (len=2).
        expect(queries).toHaveLength(mode === 'pure' ? 1 : 2);
        expect(controls.map(c => c.action)).toEqual(['confirm', 'claim', 'receipt']);
        expect(runSignals[0]?.aborted).toBe(false);
        expect(stream.cancelled).toBe(false);
      },
    );

    it.each(['shared', 'sharedHang', 'initial', 'probe'] as const)(
      'F3-ext (explicit Stop %s): immediately dispatches /run-control cancel using run token without blocking on hung shared getAccessToken Promise',
      async mode => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
        const gate = Promise.withResolvers<string>();
        const stream = createControlledStream({ [CODEX_KEEPALIVE_MS_HEADER]: '10000' });
        const events: Array<[number, string]> = [];
        const ctrl = new AbortController();

        vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
          const path = url.split('/').pop()!;
          events.push([Math.round(performance.now()), path]);
          if (path === 'run') return stream.response;
          if (path === 'run-control') {
            events.push([Math.round(performance.now()), JSON.parse(String(init?.body)).control.action]);
            return Response.json({});
          }
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              events.push([Math.round(performance.now()), 'probeAborted']);
              reject(init.signal!.reason);
            }, { once: true });
          });
        }));

        if (mode === 'initial') {
          vi.mocked(getAccessToken).mockImplementationOnce(() => gate.promise);
        }
        let end: [number, string] | undefined;
        const promise = runCodexConversation(makeRunRequest(ctrl.signal), fakeResearch, base, () => true, () => true)
          .catch(e => { end = [Math.round(performance.now()), (e as Error).name]; });
        await vi.advanceTimersByTimeAsync(0);

        if (mode === 'probe' || mode.startsWith('shared')) {
          vi.mocked(getAccessToken).mockImplementationOnce(() => gate.promise);
        }
        if (mode.startsWith('shared')) {
          vi.mocked(getAccessToken).mockImplementationOnce(() => gate.promise);
        }
        if (mode !== 'initial') {
          await vi.advanceTimersByTimeAsync(READ_IDLE_TIMEOUT_MS);
        }

        const stopAt = Math.round(performance.now());
        ctrl.abort(new DOMException('User stopped', 'AbortError'));
        await vi.advanceTimersByTimeAsync(0);
        const immediateEnd = end;
        await vi.advanceTimersByTimeAsync(mode === 'sharedHang' ? 5_100 : 750);
        gate.resolve('fixture');
        await vi.advanceTimersByTimeAsync(50);
        await promise;

        // Explicit Stop MUST settle IMMEDIATELY at stopAt with AbortError AND dispatch cancel at stopAt!
        expect(immediateEnd).toEqual([stopAt, 'AbortError']);
        expect(events.filter(e => e[1] === 'cancel')).toEqual([[stopAt, 'cancel']]);
      },
    );

    it('detached background drain drains 20+ MiB in O(1) without cancelling active stream, releases lock on late EOF, and enforces 20m zombie-socket backstop', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });

      // 1) 20 × 1 MiB late chunks + late EOF at 1135s: NEVER calls reader.cancel(), releases lock on EOF
      const streamEof = createControlledStream({ [CODEX_KEEPALIVE_MS_HEADER]: '10000' });
      let runSignalEof: AbortSignal | undefined;
      vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        if (url.endsWith('/run')) {
          runSignalEof = init?.signal ?? undefined;
          return streamEof.response;
        }
        return Response.json({});
      }));
      let errEof: unknown;
      const pEof = runCodexConversation(makeRunRequest(new AbortController().signal), fakeResearch, base, () => true, () => true)
        .catch(e => { errEof = e; });
      await vi.advanceTimersByTimeAsync(READ_IDLE_TIMEOUT_MS);
      await pEof;
      expect(errEof).toMatchObject({ systemNotice: 'codexResultUnconfirmed' });
      for (let i = 0; i < 20; i++) {
        streamEof.pushBytes(new Uint8Array(1024 * 1024));
        await vi.advanceTimersByTimeAsync(0);
      }
      expect(streamEof.cancelled).toBe(false);
      expect(runSignalEof?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1_100_000);
      expect(streamEof.response.body!.locked).toBe(true);
      expect(streamEof.cancelled).toBe(false);
      expect(runSignalEof?.aborted).toBe(false);
      streamEof.push(makeRunFrame(1, { type: 'candidate', token: 'late', changed: true, code: 'late' }));
      streamEof.close();
      await vi.advanceTimersByTimeAsync(0);
      expect(streamEof.response.body!.locked).toBe(false);
      expect(streamEof.cancelled).toBe(false);
      expect(runSignalEof?.aborted).toBe(false);

      // 2) Zombie stream that NEVER sends EOF -> backstop cancels and releases lock at DETACHED_DRAIN_MAX_MS (20m)
      const streamZombie = createControlledStream({ [CODEX_KEEPALIVE_MS_HEADER]: '10000' });
      let runSignalZombie: AbortSignal | undefined;
      vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        if (url.endsWith('/run')) {
          runSignalZombie = init?.signal ?? undefined;
          return streamZombie.response;
        }
        return Response.json({});
      }));
      const pZombie = runCodexConversation(makeRunRequest(new AbortController().signal), fakeResearch, base, () => true, () => true)
        .catch(e => e);
      await vi.advanceTimersByTimeAsync(READ_IDLE_TIMEOUT_MS);
      await pZombie;
      expect(streamZombie.response.body!.locked).toBe(true);
      await vi.advanceTimersByTimeAsync(DETACHED_DRAIN_MAX_MS - 1);
      expect(streamZombie.response.body!.locked).toBe(true);
      expect(streamZombie.cancelled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await vi.advanceTimersByTimeAsync(0);
      expect(streamZombie.cancelled).toBe(true);
      expect(streamZombie.response.body!.locked).toBe(false);
      expect(runSignalZombie?.aborted).toBe(false);
    });

    it('real local HTTP: 17x1 MiB late frames after 35s unknown probe NEVER trigger reader.cancel() or server disconnect abort', async () => {
      const realFetch = globalThis.fetch;
      const gate = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      let serverSignal: AbortSignal | undefined;
      let disconnectAborted = false;
      let controlCalls = 0;
      let runBody: ReadableStream<Uint8Array> | null = null;
      let fetchSignal: AbortSignal | undefined;

      const fakeService = {
        run: async (
          input: { sessionId: string; messageId: string; webTurnId: string },
          _admin: string,
          emit: (frame: RunFrame) => void,
          signal: AbortSignal,
        ) => {
          serverSignal = signal;
          signal.addEventListener('abort', () => {
            disconnectAborted = true;
          });
          await gate.promise;
          const payload = 'x'.repeat(1024 * 1024);
          for (let i = 1; i <= 17; i++) {
            emit({
              webTurnId: input.webTurnId,
              messageId: input.messageId,
              sessionId: input.sessionId,
              seq: i,
              event: { type: 'progress', event: { kind: 'code_draft', code: payload } },
            });
          }
          await release.promise;
        },
        runStatus: async () => undefined,
        control: async () => {
          controlCalls++;
          return {};
        },
      } as unknown as MusicService;

      // 60s server keepalive so client 35s read-idle probe fires over real local HTTP.
      const api = await listen(fakeService, 0, undefined, async () => true, undefined, 210_000, 60_000);
      vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        const path = url.split('/').pop()!;
        const res = await realFetch(`${api.url}/${path}`, {
          ...init,
          headers: {
            ...(init?.headers as Record<string, string> | undefined),
            Authorization: `Bearer ${api.token}`,
            'x-nova-admin': 'alice',
          },
        });
        if (path === 'run') {
          runBody = res.body;
          fetchSignal = init?.signal ?? undefined;
        }
        return res;
      }));

      try {
        const err = await runCodexConversation(
          makeRunRequest(new AbortController().signal),
          fakeResearch,
          base,
          () => true,
          () => true,
        ).catch(e => e);

        expect(err).toMatchObject({
          systemNotice: 'codexResultUnconfirmed',
          message: '暂时无法确认本轮结果，请先核对作品，勿重复发送。',
        });
        expect(serverSignal?.aborted).toBe(false);
        expect(disconnectAborted).toBe(false);

        // Emit 17 × 1 MiB (> 17 MiB) late frames while server work is still active!
        gate.resolve();
        await new Promise(resolve => setTimeout(resolve, 1_400));

        expect(serverSignal?.aborted).toBe(false);
        expect(disconnectAborted).toBe(false);
        expect(controlCalls).toBe(0);
        expect(fetchSignal?.aborted).toBe(false);

        // Server finishes naturally -> EOF releases reader lock cleanly.
        release.resolve();
        await vi.waitFor(() => expect(runBody?.locked).toBe(false), { timeout: 3_000 });
        expect(serverSignal?.aborted).toBe(false);
        expect(disconnectAborted).toBe(false);
        expect(controlCalls).toBe(0);
      } finally {
        gate.resolve();
        release.resolve();
        await api.close();
      }
    }, 46_000);

    it.each([
      'success',
      'deny',
      'empty',
      'noContent',
      'badBody',
      '401',
      'twice',
      'offline',
      '500',
      'echo',
      '4999',
      '5000',
      '5001',
      'timeout',
    ] as const)(
      'run-control cancel confirmation (%s): enforces HTTP 200 + ok:true protocol, JWT TTL boundary, and zero trace leak',
      async mode => {
        vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
        const token = 'qa-private-marker';
        const syntheticJwt = (expSec: number) =>
          `stub.${Buffer.from(JSON.stringify({ exp: expSec })).toString('base64url')}.stub`;
        const stream = createControlledStream({ [CODEX_KEEPALIVE_MS_HEADER]: '10000' });
        const ctrl = new AbortController();
        const events: Array<[number, 'cached' | 'fresh']> = [];
        const traces: Array<{ data?: Record<string, unknown> }> = [];
        const ttl = Number(mode) > 4000 ? Number(mode) : 0;
        vi.spyOn(Date, 'now').mockReturnValue(2_000_000 - (ttl || 6_000));
        const cached = ttl ? syntheticJwt(2_000) : token;
        const auth = vi.mocked(getAccessToken).mockReset().mockResolvedValueOnce(cached).mockResolvedValue('fresh-marker');

        vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
          if (url.endsWith('/run')) return stream.response;
          const authHeader = (init?.headers as Record<string, string> | undefined)?.Authorization;
          events.push([Math.round(performance.now()), authHeader === `Bearer ${cached}` ? 'cached' : 'fresh']);
          if (mode === 'offline') throw new Error('offline');
          if (mode === 'timeout') {
            return new Promise<Response>((_resolve, reject) => {
              init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
            });
          }
          if (mode === 'deny') return Response.json({ ok: false, cancelled: false });
          if (mode === 'empty') return Response.json({});
          if (mode === 'noContent') return new Response(null, { status: 204 });
          if (mode === 'badBody') return new Response('not json');
          if (mode === 'twice' || (mode === '401' && events.length === 1)) {
            return Response.json({ error: 'denied' }, { status: 401 });
          }
          if (mode === 'echo' || mode === '500') {
            return Response.json({ error: mode === 'echo' ? `Bearer ${token}` : 'down' }, { status: 500 });
          }
          return Response.json({ ok: true });
        }));

        const request = makeRunRequest(ctrl.signal);
        request.trace = e => traces.push(e as { data?: Record<string, unknown> });
        const promise = runCodexConversation(request, fakeResearch, base, () => true, () => true).catch(e => (e as Error).name);
        await vi.advanceTimersByTimeAsync(0);
        ctrl.abort(new DOMException('User stopped', 'AbortError'));
        await vi.advanceTimersByTimeAsync(5_001);
        const end = await promise;

        const flags = traces
          .filter(t => t.data?.localStopped === true)
          .map(t => [t.data!.localStopped, t.data!.serverCancelConfirmed]);
        const serializedTraces = JSON.stringify(traces);

        expect(end).toBe('AbortError');
        expect(serializedTraces).not.toContain(cached);
        expect(serializedTraces).not.toContain('Bearer');
        expect(flags).toEqual([[true, ['success', '401', '4999', '5000', '5001'].includes(mode)]]);
        expect(events).toHaveLength(['401', 'twice'].includes(mode) ? 2 : 1);
        if (ttl) {
          expect(events[0][1]).toBe(ttl > 5_000 ? 'cached' : 'fresh');
          expect(auth).toHaveBeenCalledTimes(ttl > 5_000 ? 1 : 2);
        }
      },
    );

    it.each(['retry', 'reject'] as const)(
      'cloudPost preferredToken 401 fallback refreshes once (%s)',
      async mode => {
        vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
        const cached = 'qa-private-marker';
        const auth = vi.mocked(getAccessToken).mockReset().mockResolvedValue('fresh-marker');
        const calls: Array<'cached' | 'fresh'> = [];

        vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
          const authHeader = (init?.headers as Record<string, string> | undefined)?.Authorization;
          calls.push(authHeader === `Bearer ${cached}` ? 'cached' : 'fresh');
          return Response.json({}, { status: calls.length === 1 || mode === 'reject' ? 401 : 200 });
        }));

        const res = await cloudPost(
          'run-control',
          { sessionId: '["user:alice","s"]' },
          new AbortController().signal,
          { preferredToken: cached },
        );
        expect(res.status).toBe(mode === 'retry' ? 200 : 401);
        expect(calls).toEqual(['cached', 'fresh']);
        expect(auth).toHaveBeenCalledOnce();
      },
    );

    it.each(['body', '401body', '500body', '201', '202', 'string', 'one', 'echo', 'refresh'] as const)(
      'stop boundary (%s): bounds synthetic 200/401/500 stalled response bodies strictly by 5s cancel budget with zero trace leak',
      async mode => {
        vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
        const ctrl = new AbortController();
        const stream = createControlledStream({ [CODEX_KEEPALIVE_MS_HEADER]: '10000' });
        const requests: Array<[number, string, string | undefined]> = [];
        const traces: Array<{ data?: Record<string, unknown> }> = [];
        const rows: unknown[] = [];
        let end: [number, string] | undefined;
        let wireSignal: AbortSignal | undefined;
        let held: ReadableStreamDefaultController<Uint8Array> | undefined;

        const auth = vi.mocked(getAccessToken)
          .mockReset()
          .mockResolvedValueOnce('fixture-only')
          .mockImplementation(async () => {
            await new Promise(resolve => setTimeout(resolve, 1_200));
            return 'new-fixture';
          });
        const off = subscribeCodexStreamTelemetry(t => rows.push(t));

        vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
          const path = url.split('/').pop()!;
          const headers = init?.headers as Record<string, string> | undefined;
          requests.push([Math.round(performance.now()), path, headers?.['X-Codex-Trace-Id'] ?? headers?.['x-codex-trace-id']]);
          if (path === 'run') {
            wireSignal = init?.signal ?? undefined;
            return stream.response;
          }
          if (['401body', 'refresh'].includes(mode) && requests.length === 2) {
            await new Promise(resolve => setTimeout(resolve, 1_600));
            return Response.json({}, { status: 401 });
          }
          if (mode.endsWith('body')) {
            const stalledBody = new ReadableStream<Uint8Array>({
              start(c) {
                held = c;
              },
            });
            return new Response(stalledBody, { status: mode === '500body' ? 500 : 200 });
          }
          if (mode === 'echo') {
            return Response.json(
              { code: 'sk-QATESTFIXTURE', error: 'Authorization: Bearer fixture-only prompt-TEST-MARKER' },
              { status: 500 },
            );
          }
          return Response.json(
            { ok: mode === 'string' ? 'true' : mode === 'one' ? 1 : true },
            { status: ['201', '202'].includes(mode) ? Number(mode) : 200 },
          );
        }));

        const req = makeRunRequest(ctrl.signal);
        req.trace = e => traces.push(e as { data?: Record<string, unknown> });
        const runPromise = runCodexConversation(req, fakeResearch, base, () => true, () => true)
          .catch(e => { end = [Math.round(performance.now()), (e as Error).name]; });

        await vi.advanceTimersByTimeAsync(0);
        ctrl.abort(new DOMException('User stopped', 'AbortError'));
        await vi.advanceTimersByTimeAsync(4_999);
        const before = end;
        await vi.advanceTimersByTimeAsync(1);
        const after = end;

        if (mode === '500body') await vi.advanceTimersByTimeAsync(5_000);
        if (held) {
          held.enqueue(new TextEncoder().encode('{"ok":true}'));
          held.close();
        }
        await vi.advanceTimersByTimeAsync(100);
        await runPromise;
        off();

        const flags = traces
          .filter(e => e.data?.localStopped === true)
          .map(e => [e.data!.localStopped, e.data!.serverCancelConfirmed]);
        const leaked = /QATESTFIXTURE|fixture-only|TEST-MARKER|Bearer/.test(JSON.stringify({ rows, traces }));

        expect(leaked).toBe(false);
        expect(flags).toEqual([[true, mode === 'refresh']]);
        expect(wireSignal?.aborted).toBe(true);
        expect(auth).toHaveBeenCalledTimes(['401body', 'refresh'].includes(mode) ? 2 : 1);
        if (held) {
          expect(before).toBeUndefined();
          expect(after).toEqual([5_000, 'AbortError']);
        }
      },
    );

    it('bounds synthetic stalled /run-status 200 JSON body by RUN_STATUS_PROBE_TIMEOUT_MS (8s) without hanging', async () => {
      vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
      const stream = createControlledStream({ [CODEX_KEEPALIVE_MS_HEADER]: '10000' });
      let statusHeld: ReadableStreamDefaultController<Uint8Array> | undefined;
      let runSignal: AbortSignal | undefined;

      vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        if (url.endsWith('/run')) {
          runSignal = init?.signal ?? undefined;
          return stream.response;
        }
        const stalled = new ReadableStream<Uint8Array>({
          start(c) {
            statusHeld = c;
          },
        });
        return new Response(stalled, { status: 200 });
      }));

      let settledAt: number | undefined;
      let settledErr: unknown;
      const promise = runCodexConversation(makeRunRequest(new AbortController().signal), fakeResearch, base, () => true, () => true)
        .catch(e => {
          settledAt = Math.round(performance.now());
          settledErr = e;
        });

      await vi.advanceTimersByTimeAsync(READ_IDLE_TIMEOUT_MS + RUN_STATUS_PROBE_TIMEOUT_MS - 1);
      expect(settledAt).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      await promise;

      expect(settledAt).toBe(READ_IDLE_TIMEOUT_MS + RUN_STATUS_PROBE_TIMEOUT_MS);
      expect(settledErr).toMatchObject({
        systemNotice: 'codexResultUnconfirmed',
        message: '暂时无法确认本轮结果，请先核对作品，勿重复发送。',
      });
      expect(runSignal?.aborted).toBe(false);
      expect(stream.cancelled).toBe(false);

      // Late close on stalled probe body must not cause unhandled rejections.
      statusHeld?.enqueue(new TextEncoder().encode('{"state":{"phase":"running"}}'));
      statusHeld?.close();
      await vi.advanceTimersByTimeAsync(10);
    });

    it.each([0, 3_000, 11_000])(
      'claim single combined 12s budget (headerDelay=%ims): headers + stalled JSON body settle at exact 12000ms without restarting a second 12s window',
      async headerDelay => {
        vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
        const stream = createControlledStream({ [CODEX_KEEPALIVE_MS_HEADER]: '10000' });
        const gate = Promise.withResolvers<unknown>();
        let settled: [number, string] | undefined;

        vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
          const path = url.split('/').pop()!;
          const action = JSON.parse(String(init?.body ?? '{}')).control?.action;
          if (path === 'run') return stream.response;
          if (action === 'claim') {
            await new Promise(resolve => setTimeout(resolve, headerDelay));
            return { ok: true, status: 200, headers: new Headers(), json: () => gate.promise } as unknown as Response;
          }
          if (path === 'run-status') return Response.json({ state: { phase: 'interrupted' } });
          return Response.json({ ok: true });
        }));

        const p = runCodexConversation(makeRunRequest(new AbortController().signal), fakeResearch, base, () => true, () => true)
          .catch(e => { settled = [Math.round(performance.now()), (e as Error).message]; });

        stream.push(makeRunFrame(1, { type: 'aligned' }));
        stream.push(makeRunFrame(2, { type: 'candidate', token: 'tok-1', code: 'note("e4")', changed: true }));
        stream.push(makeRunFrame(3, {
          type: 'apply',
          token: 'tok-1',
          nativeId: 'native-1',
          revisionId: 'rev-turn-1',
          execution: {
            kind: 'execute',
            created: false,
            status: 'candidate',
            result: { code: 'note("e4")', iterations: 1, committed: true, terminationReason: 'committed' },
          },
        }));

        await vi.advanceTimersByTimeAsync(11_999);
        expect(settled).toBeUndefined();
        await vi.advanceTimersByTimeAsync(1);
        await p;
        gate.reject(new Error('late-claim-body'));
        await vi.advanceTimersByTimeAsync(100);

        expect(settled?.[0]).toBe(12_000);
      },
    );

    it.each([
      { headerDelay: 3_000, statusMode: 'interrupted' as const },
      { headerDelay: 11_000, statusMode: 'interrupted' as const },
      { headerDelay: 3_000, statusMode: 'hang' as const },
      { headerDelay: 11_000, statusMode: 'hang' as const },
    ])(
      'claim entering at 1010s (headerDelay=$headerDelay, status=$statusMode): caps strictly at 1020s with codexResultUnconfirmed, zero not_applied, zero abort, and zero reader.cancel',
      async ({ headerDelay, statusMode }) => {
        vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
        const stream = createControlledStream({ [CODEX_KEEPALIVE_MS_HEADER]: '10000' });
        const gate = Promise.withResolvers<unknown>();
        void gate.promise.catch(() => {});
        const calls: string[] = [];
        let wireSignal: AbortSignal | undefined;
        let settled: [number, string] | undefined;

        vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
          const path = url.split('/').pop()!;
          const body = JSON.parse(String(init?.body ?? '{}'));
          const action = body.control?.receipt?.status ?? body.control?.action ?? path;
          calls.push(action);
          if (path === 'run') {
            wireSignal = init?.signal ?? undefined;
            return stream.response;
          }
          if (body.control?.action === 'claim') {
            await new Promise(resolve => setTimeout(resolve, headerDelay));
            return { ok: true, status: 200, headers: new Headers(), json: () => gate.promise } as unknown as Response;
          }
          if (path === 'run-status') {
            if (statusMode === 'hang') {
              return { ok: true, status: 200, headers: new Headers(), json: () => gate.promise } as unknown as Response;
            }
            return Response.json({ state: { phase: 'interrupted' } });
          }
          return Response.json({ ok: true });
        }));

        const p = runCodexConversation(makeRunRequest(new AbortController().signal), fakeResearch, base, () => true, () => true)
          .catch(e => { settled = [Math.round(performance.now()), (e as Error).message]; });

        // Keepalives up to 1010s (10s remaining in 1020s total budget)
        for (let i = 0; i < 101; i++) {
          await vi.advanceTimersByTimeAsync(10_000);
          stream.push('\n');
          await vi.advanceTimersByTimeAsync(0);
        }
        stream.push(makeRunFrame(1, { type: 'aligned' }));
        stream.push(makeRunFrame(2, { type: 'candidate', token: 'tok-1', code: 'note("e4")', changed: true }));
        stream.push(makeRunFrame(3, {
          type: 'apply',
          token: 'tok-1',
          nativeId: 'native-1',
          revisionId: 'rev-turn-1',
          execution: {
            kind: 'execute',
            created: false,
            status: 'candidate',
            result: { code: 'note("e4")', iterations: 1, committed: true, terminationReason: 'committed' },
          },
        }));

        await vi.advanceTimersByTimeAsync(9_999);
        expect(settled).toBeUndefined();
        await vi.advanceTimersByTimeAsync(1);
        await p;
        await vi.advanceTimersByTimeAsync(14_000);
        gate.reject(new Error('late'));
        await vi.advanceTimersByTimeAsync(100);

        expect(settled).toEqual([1_020_000, '暂时无法确认本轮结果，请先核对作品，勿重复发送。']);
        expect(calls).not.toContain('not_applied');
        expect(calls).not.toContain('cancel');
        expect(wireSignal?.aborted).toBe(false);
        expect(stream.cancelled).toBe(false);
      },
    );

    it.each([0, 3_000, 11_000])(
      'claim HTTP 500 with stalled JSON body (headerDelay=%i) and empty /run-status: settles at 12s with codexResultUnconfirmed, zero not_applied, zero abort, and zero reader.cancel',
      async headerDelay => {
        vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
        const stream = createControlledStream({ [CODEX_KEEPALIVE_MS_HEADER]: '10000' });
        const gate = Promise.withResolvers<unknown>();
        void gate.promise.catch(() => {});
        const calls: string[] = [];
        let wireSignal: AbortSignal | undefined;
        let settled: [number, string] | undefined;

        vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
          const path = url.split('/').pop()!;
          const body = JSON.parse(String(init?.body ?? '{}'));
          const action = body.control?.receipt?.status ?? body.control?.action ?? path;
          calls.push(action);
          if (path === 'run') {
            wireSignal = init?.signal ?? undefined;
            return stream.response;
          }
          if (body.control?.action === 'claim') {
            if (headerDelay > 0) await new Promise(resolve => setTimeout(resolve, headerDelay));
            return {
              ok: false,
              status: 500,
              headers: new Headers(),
              json: () => gate.promise,
            } as unknown as Response;
          }
          if (path === 'run-status') {
            return Response.json({});
          }
          return Response.json({ ok: true });
        }));

        const p = runCodexConversation(makeRunRequest(new AbortController().signal), fakeResearch, base, () => true, () => true)
          .catch(e => { settled = [Math.round(performance.now()), (e as Error).message]; });

        stream.push(makeRunFrame(1, { type: 'aligned' }));
        stream.push(makeRunFrame(2, { type: 'candidate', token: 'tok-1', code: 'note("e4")', changed: true }));
        stream.push(makeRunFrame(3, {
          type: 'apply',
          token: 'tok-1',
          nativeId: 'native-1',
          revisionId: 'rev-turn-1',
          execution: {
            kind: 'execute',
            created: false,
            status: 'candidate',
            result: { code: 'note("e4")', iterations: 1, committed: true, terminationReason: 'committed' },
          },
        }));

        await vi.advanceTimersByTimeAsync(11_999);
        expect(settled).toBeUndefined();
        await vi.advanceTimersByTimeAsync(1);
        await p;
        gate.reject(new Error('late-500-body'));
        await vi.advanceTimersByTimeAsync(100);

        expect(settled).toEqual([12_000, '暂时无法确认本轮结果，请先核对作品，勿重复发送。']);
        expect(calls).not.toContain('not_applied');
        expect(calls).not.toContain('cancel');
        expect(wireSignal?.aborted).toBe(false);
        expect(stream.cancelled).toBe(false);
      },
    );
  });
});
